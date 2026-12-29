// ============================================================================
//  Sổ Sạch — server. Sổ sách kế toán AI cho hộ kinh doanh.
//  Foto scontrino → voce di sổ → soglie fiscali → tờ khai trimestrale.
//  Near-final: account (SĐT+PIN), ruoli hộ/đại lý thuế, storage JSON↔Postgres,
//  billing payOS (env-gated, pilot mode senza chiavi), export CSV, Zalo OA.
// ============================================================================
import express from "express";
import crypto from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import {
  THRESHOLDS, CATEGORIES, totals, quarterlyTax, yearPicture, duePeriod,
  thresholdStatus, quarterOf, nextDeadline, partsOf,
} from "./src/tax.js";
import { extractReceipt, extractionMode } from "./src/extract.js";
import { zaloEnabled, verifyWebhook, webhookSecretStatus, sendText, sentByBot, fetchImageBase64, formatEntryMessage, entriesPreview, formatQuarterMessage, formatYearMessage, formatLowConfidenceMessage, tokenStatus, sendHealth } from "./src/zalo.js";
import { matchCommand, matchCommandFuzzy, matchLangCommand, normalize, menuText, firstStepText, parseKhaiCommand, parsePeriod, suggestCommands, suggestionText } from "./src/commands.js";
import { makePendingStore } from "./src/pending.js";
import { buildDeclaration, taxStatus } from "./src/declaration.js";
import { TERMS_VERSION, TERMS_URL, termsAccepted, termsRecord, termsText, isAgreement } from "./src/terms.js";
import { bootstrapFromEnv, exchangeOaCode, getAccessToken, keepTokenFresh, refreshHealth } from "./src/zalo_token.js";
import {
  initStore, storeMode, books, accounts, leads, settings, getBook,
  persistBook, persistAccount, persistSetting, removeBook, removeAccount,
  mutateBookDurable, mergeBooksDurable, persistAccountDurable, persistLeadDurable, _durability,
} from "./src/store.js";
import { register, login, checkPin, publicAccount, findAgentByCode, findAccountByZaloId, createLinkCode, consumeLinkCode, authOptional, requireAuth, normalizePhone } from "./src/auth.js";
import { PLANS, payosEnabled, createPaymentLink, verifyPayosWebhook, activateSub, subActive } from "./src/billing.js";
import { sosachScore } from "./src/score.js";
import { parseMoneyCommand, parseAmount, completeMoney } from "./src/amount.js";
import { todayVN, realDate } from "./src/vndate.js";
import { applyOpening, openingOf, declaredRevenue, latestCorrectable } from "./src/opening.js";
import { sampleEntries, SAMPLE_PROFILE } from "./src/sample.js";
import { demoAgency } from "./src/demo_agency.js";
import { validateSheetsUrl, buildSheetsPayload, makePushQueue, pushToSheet } from "./src/sheets.js";
import { assistantEnabled, looksLikeQuestion, makeAssistant, decorate } from "./src/assistant.js";
import { mintClaimToken, verifyClaimToken, claimPromptFor, claimReminderLine, makeClaimLinkSource } from "./src/claim.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
// Dietro il proxy di Render req.ip sarebbe l'IP del proxy per tutti — senza
// questo il rate limit sotto sarebbe un unico secchio globale.
app.set("trust proxy", 1);
app.disable("x-powered-by");

// Express 4 non cattura gli errori delle rotte async: una sola richiesta
// malformata diventava una unhandledRejection e spegneva il processo.
for (const m of ["get", "post", "delete"]) {
  const orig = app[m].bind(app);
  app[m] = (path, ...hs) => hs.length
    ? orig(path, ...hs.map((h) => (req, res, next) => { const r = h(req, res, next); if (r?.catch) r.catch(next); }))
    : orig(path);
}
process.on("unhandledRejection", (e) => console.error("unhandledRejection:", e?.message || e));

// Cosa si è rotto e quando: /healthz lo dice, invece di rispondere sempre ok.
const health = { extract: null };

app.use((_req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    // no-referrer: il link di collegamento porta un token nell'indirizzo.
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=15552000",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
      "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  next();
});
const PORT = process.env.PORT || 3500;
const DATA_DIR = process.env.DATA_DIR || join(__dirname, "data");

// ---- Rate limit (finestra scorrevole in memoria, zero dipendenze) --------------
// /api/extract è pubblico E spende crediti Anthropic a ogni chiamata: senza
// limite chiunque abbia l'URL può prosciugare il budget API. Doppio argine:
// per-IP (abuso singolo) + tetto globale giornaliero (protegge la bolletta).
const buckets = new Map();
let globalDay = "", globalCount = 0;

function rateLimit({ windowMs, max, globalMax, name, keyFor }) {
  return (req, res, next) => {
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== globalDay) { globalDay = today; globalCount = 0; }
    if (globalMax && globalCount >= globalMax) {
      return res.status(429).json({ error: "Hôm nay đã đạt giới hạn dùng thử. Vui lòng thử lại ngày mai." });
    }
    const key = name + ":" + (keyFor ? keyFor(req) : (req.ip || "?"));
    const b = buckets.get(key);
    if (!b || now > b.reset) buckets.set(key, { n: 1, reset: now + windowMs });
    else if (b.n >= max) {
      res.setHeader("Retry-After", Math.ceil((b.reset - now) / 1000));
      return res.status(429).json({ error: "Bạn thao tác hơi nhanh. Vui lòng thử lại sau ít phút." });
    } else b.n++;
    if (globalMax) globalCount++;
    // potatura opportunistica: la mappa non deve crescere all'infinito
    if (buckets.size > 5000) for (const [k, v] of buckets) if (now > v.reset) buckets.delete(k);
    next();
  };
}

// uid del libro: account autenticato → "u:<phone>"; altrimenti sandbox anonima.
// ?uid= arriva dal client e NON deve mai poter indirizzare i namespace
// riservati ("u:<phone>", "zalo:<id>"): senza questo filtro chiunque, senza
// token, leggeva e scriveva il libro di un account reale indovinando il
// telefono. Le sandbox anonime del sito sono id opachi senza ":" (public/app.js),
// quindi ammettiamo solo quelli; tutto il resto ricade su "demo".
const SANDBOX_UID = /^[A-Za-z0-9_-]{1,64}$/;
const uidFor = (req) => {
  if (req.phone) return "u:" + req.phone;
  const q = String(req.query.uid || "");
  return SANDBOX_UID.test(q) ? q : "demo";
};

// Libro per un utente Zalo: se il suo zaloId è collegato a un account →
// "u:<phone>" (visibile su web e all'đại lý thuế); altrimenti "zalo:<id>".
const zaloBookUid = (zaloId) => {
  const acct = findAccountByZaloId(zaloId);
  return acct ? "u:" + acct.phone : "zalo:" + zaloId;
};

// Fonde il libro Zalo pre-collegamento nell'account e rimuove l'orfano.
// Gira sotto ENTRAMBE le code (mergeBooksDurable): una voce concorrente sulla
// sorgente o arriva prima (fusa) o si accoda dopo (sorgente già rimossa —
// vedi writeZaloEntries per il re-instradamento). La destinazione è durevole
// PRIMA della rimozione della sorgente: un crash in mezzo lascia al peggio un
// doppione visibile al riavvio, mai una perdita.
// Torna { ok:true, moved } oppure { ok:false, error } (niente merge avvenuto).
async function mergeZaloBook(zaloId, phone) {
  const srcUid = "zalo:" + zaloId, dstUid = "u:" + phone;
  if (!books[srcUid]) return { ok: true, moved: 0 };
  const out = await mergeBooksDurable(srcUid, dstUid, (src, dst) => {
    if (!src) return 0;
    if (src.profile?.terms && !dst.profile.terms) dst.profile.terms = src.profile.terms;
    dst.entries.push(...src.entries);
    // L'eventuale config Google Sheets migra sul libro di destinazione PRIMA
    // della rimozione: un timer di push pendente sul libro cancellato non deve
    // poterlo ricreare vuoto (Code.gs fa clearContents — spazzerebbe il foglio).
    if (src.profile?.sheets && !dst.profile.sheets) dst.profile.sheets = src.profile.sheets;
    return src.entries.length;
  });
  if (!out.ok) return { ok: false, error: out.error };
  // Il libro fuso è appena cambiato (voci nuove e/o config Sheets migrata):
  // senza questo touch il foglio dell'account resta indietro fino alla
  // PROSSIMA mutazione — che può arrivare fra giorni.
  sheetsQueue.touch(dstUid);
  return { ok: true, moved: out.result };
}

// Scrive le voci (tutte o nessuna) sul libro Zalo giusto anche quando un claim/link fonde il
// libro DURANTE l'elaborazione: l'estrazione foto dura secondi, e "manda la
// ricevuta, tocca subito il claim-link" è la sequenza canonica. Dopo la
// scrittura durevole si ricontrolla l'instradamento: se nel frattempo lo
// zaloId si è collegato a un account, la voce non deve restare su un libro
// orfano invisibile — la si sposta (dedup per id: se il merge l'ha già
// copiata, non si duplica).
async function writeZaloEntries(zaloId, entries) {
  const ids = new Set(entries.map((e) => e.id));
  const writeUid = zaloBookUid(zaloId);
  let saved = await mutateBookDurable(writeUid, (b) => { b.entries.push(...entries); });
  if (!saved.ok) return { ok: false, uid: writeUid };
  const freshUid = zaloBookUid(zaloId);
  if (freshUid === writeUid) return { ok: true, uid: writeUid };
  if (books[writeUid]?.entries?.some((e) => ids.has(e.id))) {
    await mutateBookDurable(writeUid, (b) => { b.entries = b.entries.filter((e) => !ids.has(e.id)); });
  }
  saved = await mutateBookDurable(freshUid, (b) => {
    const have = new Set(b.entries.map((e) => e.id));
    b.entries.push(...entries.filter((e) => !have.has(e.id)));
  });
  return { ok: saved.ok, uid: freshUid };
}

// I due volti di "non ho potuto salvare": la promessa del prodotto è che una
// voce CONFERMATA è nel sổ, quindi quando la persistenza fallisce l'unica
// risposta onesta è "niente è stato registrato, riprova" — mai la conferma.
const SAVE_FAIL_VI = "Chưa lưu được vào sổ — hệ thống lưu trữ đang gặp sự cố, chưa có gì được ghi. Bạn thử lại giúp mình nhé.";
const saveFailText = (lang) => lang === "en"
  ? "⚠️ I couldn't save that to your book (storage hiccup) — nothing was recorded. Please try again in a minute."
  : "⚠️ Mình chưa lưu được vào sổ (hệ thống lưu trữ đang gặp sự cố) — chưa có gì được ghi. Bạn thử lại sau một phút nhé.";

// Rifiuto DENTRO una mutazione durevole: lanciare questo dentro il callback di
// mutateBookDurable ripristina lo snapshot e NON persiste nulla — serve al
// "khai", dove applyOpening può applicare il thu e scartare il chi, e il
// messaggio all'utente dice "chưa ghi được": la memoria deve dire lo stesso.
class RefuseMutation extends Error {
  constructor(payload) { super("refused"); this.payload = payload; }
}

// ---- Google Sheets: motore di push ------------------------------------------------
// Il libro è la fonte di verità, il foglio è una vista: un push fallito si
// logga e finisce in lastPushOk, MAI blocca la scrittura contabile.
// retries: 2 con backoff sul push automatico, 0 su config/push manuale
// (lì l'utente vede l'errore in chiaro e riprova).
async function sheetsPushNow(uid, { retries = 0 } = {}) {
  // books[uid] diretto, NON getBook: un libro rimosso (merge Zalo→account)
  // non va MAI ricreato vuoto da un push in ritardo — Code.gs fa clearContents
  // e un libro vuoto spazzerebbe le tab del foglio dell'utente.
  const b = books[uid];
  if (!b) return { ok: false, error: "Sổ không tồn tại" };
  const cfg = b.profile?.sheets;
  if (!cfg?.url || !cfg?.secret) return { ok: false, error: "Chưa kết nối Google Sheets" };
  const payload = buildSheetsPayload(b);
  let out = { ok: false, error: "?" };
  for (let i = 0; i <= retries; i++) {
    if (i) await new Promise((r) => setTimeout(r, i * 2000)); // backoff 2s, 4s
    try { out = await pushToSheet(cfg.url, cfg.secret, payload); }
    catch (e) { out = { ok: false, error: e.message }; }
    if (out.ok) break;
  }
  cfg.lastPushAt = new Date().toISOString();
  cfg.lastPushOk = !!out.ok;
  persistBook(uid);
  if (!out.ok) console.error(`sheets push ${uid}:`, out.error);
  return out;
}

// Push AUTOMATICO: 30 s di quiete dopo l'ULTIMA mutazione, un timer per uid
// (un fiume di foto non produce un fiume di push). La pushFn non lancia mai
// verso l'esterno e ignora "demo" (libro condiviso fra tutti gli anonimi:
// il foglio di uno non deve ricevere i libri di tutti) e i libri senza config.
const SHEETS_DEBOUNCE_MS = Number(process.env.SHEETS_DEBOUNCE_MS) || 30_000;
const sheetsQueue = makePushQueue(async (uid) => {
  try {
    if (uid === "demo") return;
    if (!books[uid]?.profile?.sheets) return;
    await sheetsPushNow(uid, { retries: 2 });
  } catch (e) { console.error("sheets auto-push:", e.message); }
}, { delayMs: SHEETS_DEBOUNCE_MS });

// ---- Claim-link: onboarding Zalo-first → account (docs/ONBOARDING_SPEC.md) --------
// L'utente solo-Zalo riceve, DOPO la prima voce registrata, un link firmato a
// un tocco che porta il suo libro dentro un account web — mai un codice da
// copiare. Stesso segreto delle sessioni: il token claim è a tutti gli effetti
// una credenziale a scadenza (72h) per il SOLO libro zalo:<id>.
const CLAIM_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || "https://sosach.com.vn").replace(/\/+$/, "");

// Registro monouso del claim. La verità PERSISTITA vive sul libro zalo
// (claimTokenHash / claimTokenUsedAt: sopravvivono al riavvio); la mappa in
// memoria copre solo l'uid che un libro non ce l'ha ancora (reminder da
// "menu" prima della prima voce). Un account già collegato vale "usato" anche
// quando il merge ha rimosso il libro zalo: è il backstop contro il riuso.
const claimHashMem = new Map();
const claimRegistry = {
  getCurrentHash: (zaloId) => books["zalo:" + zaloId]?.claimTokenHash || claimHashMem.get(zaloId) || null,
  setCurrentHash: (zaloId, hash) => {
    claimHashMem.set(zaloId, hash);
    const b = books["zalo:" + zaloId];
    if (b) { b.claimTokenHash = hash; persistBook("zalo:" + zaloId); }
  },
  isUsed: (zaloId) => !!findAccountByZaloId(zaloId) || !!books["zalo:" + zaloId]?.claimTokenUsedAt,
  markUsed: (zaloId) => {
    const b = books["zalo:" + zaloId];
    if (b) { b.claimTokenUsedAt = new Date().toISOString(); persistBook("zalo:" + zaloId); }
  },
};

// Ogni link coniato registra il proprio hash: UN token per uid alla volta,
// rigenerare invalida il precedente (spec, Guardie). Ma il link si RIUSA
// finché è vivo: prima di questa factory ogni «menu» e ogni testo sconosciuto
// coniava (e quindi ruotava) il token, uccidendo il link della CTA appena
// l'utente scriveva qualunque cosa non riconosciuta — il tocco di conversione
// più prezioso moriva in mano all'utente. Si conia solo se assente/scaduto/
// superato/consumato (vedi makeClaimLinkSource in src/claim.js).
const claimLinkFor = makeClaimLinkSource({
  secret: CLAIM_SECRET, registry: claimRegistry, origin: PUBLIC_ORIGIN,
});

// CTA una-tantum in coda alla PRIMA conferma di scrittura di un uid NON
// collegato (flag claimPromptedAt sul libro — la decisione vive in
// claimPromptFor, testabile da sola). Il mint avviene solo se la CTA esce.
function claimCtaFor(zaloId, bookUid, lang) {
  if (bookUid !== "zalo:" + zaloId) return "";   // collegato: il libro è "u:<phone>"
  const b = books[bookUid];
  if (!b || b.claimPromptedAt) return "";
  const cta = claimPromptFor(b, claimLinkFor(zaloId), lang);
  if (cta) persistBook(bookUid);                 // il flag deve sopravvivere al riavvio
  return cta;
}

// Re-prompt breve: SOLO in coda al menu e a "quý" (spec, Flusso §2 — mai su
// ogni risposta), e solo per uid non collegati.
function claimReminderFor(zaloId, lang) {
  if (findAccountByZaloId(zaloId)) return "";
  return "\n\n" + claimReminderLine(claimLinkFor(zaloId), lang);
}

// Le risposte d'errore del claim, in vietnamita garbato + fallback sul flusso
// codice esistente (che RESTA, per chi parte dal web). `code` è per la pagina:
// la copia bilingue vive in claim.html, il testo qui è la rete di sicurezza.
const CLAIM_ERROR_VI = {
  expired: 'Đường dẫn đã hết hạn (72 giờ). Bạn gõ "menu" trong Zalo Sổ Sạch để nhận đường dẫn mới nhé.',
  used: "Đường dẫn này đã được dùng rồi — sổ của bạn đã kết nối. Bạn chỉ cần đăng nhập trên web là thấy sổ.",
  invalid: 'Đường dẫn không hợp lệ hoặc đã được thay bằng đường dẫn mới hơn. Bạn gõ "menu" trong Zalo Sổ Sạch để nhận đường dẫn mới nhé.',
};
const CLAIM_ERROR_STATUS = { expired: 410, used: 409, invalid: 400 };

// ---- Zalo webhook (raw body PRIMA del json parser, per la firma) ---------------
// Deduplica gli eventi Zalo. "Webhook Retry" è ATTIVO lato Zalo: se non
// rispondiamo in fretta, lo stesso messaggio arriva 2-3 volte e la stessa
// ricevuta finisce nel sổ due o tre volte — davanti a un cliente sembra che il
// prodotto conti male. La finestra dei retry è di minuti, quindi basta una
// mappa in memoria con TTL (un riavvio la svuota: è accettabile).
const seenEvents = new Map();
const EVENT_TTL_MS = 10 * 60 * 1000;

// Estrazioni foto a bassa confidenza in attesa di conferma ("1" entro 10 min):
// la voce NON è nel libro finché l'utente non conferma. In memoria per scelta,
// come seenEvents — vedi src/pending.js per la semantica di scarto.
const pendingPhotos = makePendingStore();

// Conferme di CANCELLAZIONE in sospeso ("sửa" ora chiede prima di toccare il
// registro: un typo o un fuzzy non devono più poter cancellare una voce
// fiscale senza un "1" esplicito). Store SEPARATO dalle foto — namespace
// diversi, così un "1" non può mai confermare la cosa sbagliata — e in più i
// due rami si escludono a vicenda: una nuova foto scarta la cancellazione in
// sospeso, e un "sửa" arriva sempre DOPO che lo step 0 ha consumato la foto.
const pendingDeletes = makePendingStore();
function alreadyHandled(key) {
  if (!key) return false;                       // senza id non possiamo dedurre: meglio processare
  const now = Date.now();
  for (const [k, t] of seenEvents) if (now - t > EVENT_TTL_MS) seenEvents.delete(k);
  if (seenEvents.has(key)) return true;
  seenEvents.set(key, now);
  return false;
}

app.post("/webhooks/zalo", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => {
  const raw = req.body.toString("utf8");
  const mac = req.headers["x-zevent-signature"];
  let event;
  try { event = JSON.parse(raw); } catch { return res.status(400).json({ error: "bad json" }); }
  // Traccia di ricezione PRIMA di qualunque logica: durante i test di Zalo la
  // domanda è sempre "l'evento è arrivato?" e senza questa riga non è
  // distinguibile da "arrivato ma ignorato".
  console.log(`zalo webhook ← ${event?.event_name || "(no event_name)"} ` +
              `sender=${event?.sender?.id || "-"} sig=${mac ? "present" : "absent"}`);
  const check = verifyWebhook(raw, event.timestamp, mac);
  // Fail-CLOSED: prima la firma si esigeva solo con la catena token OA viva
  // (zaloEnabled) — con la SOLA chiave di firma configurata i webhook falsi
  // passavano. Ora basta UNA delle due configurazioni per rifiutare una firma
  // che non torna. NODE_ENV=test resta permissivo: l'e2e posta eventi non
  // firmati, e deve continuare a farlo anche se la shell di chi lo lancia ha
  // le env Zalo vere esportate.
  const enforceSig = process.env.NODE_ENV !== "test"
    && (zaloEnabled() || webhookSecretStatus().configured);
  if (!check.ok && enforceSig) return res.status(401).json({ error: "invalid signature" });

  // ACK SUBITO, poi lavora. Leggere l'immagine e chiamare Claude vision prende
  // secondi; se l'ACK aspettasse la fine, Zalo considererebbe l'endpoint lento
  // e rispedirebbe l'evento. L'elaborazione prosegue dopo la risposta.
  res.json({ ok: true });
  const msgId = event?.message?.msg_id || event?.msg_id || null;
  if (alreadyHandled(msgId)) {
    console.log(`zalo webhook ↺ duplicate msg_id=${msgId} — ignorato`);
    return;
  }
  handleZaloEvent(event).catch((e) => console.error("zalo webhook:", e.message));
});

// ---- Assistente AI (src/assistant.js) ---------------------------------------
const assistant = makeAssistant();
const OWNER_ZALO_ID = process.env.OWNER_ZALO_ID || "";
const OA_ID = "764694199561771441";
// Fino a quando risponde una persona al posto dell'assistente. Sta nello store
// e non in memoria: sul piano gratuito Render riavvia il processo decine di
// volte al giorno.
const PAUSE_KEY = "assistant_pause", PAUSE_MS = 12 * 60 * 60_000;
const assistantPaused = (uid) => (settings[PAUSE_KEY]?.[uid] || 0) > Date.now();
async function pauseAssistant(uid) {
  const now = Date.now();
  settings[PAUSE_KEY] = { ...Object.fromEntries(
    Object.entries(settings[PAUSE_KEY] || {}).filter(([, until]) => until > now)), [uid]: now + PAUSE_MS };
  await persistSetting(PAUSE_KEY).catch((e) => console.error("assistant pause:", e.message));
}
const lastHandoff = new Map();   // uid → ts: un avviso a Yuri all'ora per persona

// Chiama Yuri e torna la frase VERA da dire all'utente: "l'ho avvisato" solo
// se l'avviso è partito davvero.
async function handoffLine(uid, text, lang) {
  const recent = Date.now() - (lastHandoff.get(uid) || 0) < 60 * 60_000;
  let told = recent;
  if (!recent && OWNER_ZALO_ID && uid !== OWNER_ZALO_ID) {
    const r = await sendText(OWNER_ZALO_ID,
      `👤 Sổ Sạch: una persona ha bisogno di te.\n\n«${text.slice(0, 300)}»\n\n` +
      `Rispondi da qui: https://oa.zalo.me/chat?uid=${uid}&oaid=${OA_ID}`).catch(() => ({ ok: false }));
    told = !!r.ok;
    if (told) lastHandoff.set(uid, Date.now());
  }
  if (told) return lang === "en"
    ? "👤 I've let Yuri, who makes Sổ Sạch, know. Yuri will answer you right here."
    : "👤 Mình đã báo cho Yuri, người làm Sổ Sạch. Yuri sẽ trả lời bạn ngay tại đây.";
  return lang === "en"
    ? "👤 Yuri, who makes Sổ Sạch, reads this chat and will answer you here."
    : "👤 Yuri, người làm Sổ Sạch, có đọc khung chat này và sẽ trả lời bạn ở đây.";
}

// true = la persona ha avuto risposta (o la sta dando Yuri); false = il
// chiamante prosegue col comportamento di sempre.
async function assistantReplied(uid, text, lang) {
  if (!assistantEnabled()) return false;
  if (assistantPaused(uid)) { console.log("assistant: in pausa, risponde una persona"); return true; }
  const book = books[zaloBookUid(uid)];
  const { year } = quarterOf(new Date());
  const t = book ? totals(book.entries, { year }) : null;
  const out = await assistant.answer(uid, text, {
    today: todayVN(), lang, linked: !!findAccountByZaloId(uid),
    snapshot: t && { entries: book.entries.length, year, revenue: t.revenue, expenses: t.expenses },
  });
  if (!out) return false;
  const handoff = out.needsHuman ? await handoffLine(uid, text, lang) : "";
  await sendText(uid, decorate(out, { lang, handoff }));
  return true;
}

// ---- Conversazione su Zalo ---------------------------------------------------
const YES = new Set(["1", "co", "ok", "oke", "dung", "dung roi", "u", "uh", "um", "vang", "da", "yes", "dong y"]);
const NO = new Set(["khong", "ko", "k", "huy", "thoi", "no", "khong xoa", "dung xoa", "bo qua"]);
const DELETE_ALL = new Set(["xoa du lieu", "xoa het du lieu", "xoa du lieu cua toi", "xoa het du lieu cua toi",
  "xoa tat ca du lieu", "xoa tai khoan", "delete my data", "delete all my data"]);

// In attesa dell'accettazione dei termini: ciò che la persona voleva fare. Un
// giorno intero, perché "đồng ý" può arrivare la sera dopo la chiusura.
const pendingTerms = makePendingStore({ ttlMs: 24 * 60 * 60_000 });
// L'importo o la direzione capiti a metà: il bot chiede UNA cosa e la risposta
// completa la voce. Prima dimenticava, e "200k" dopo «thu hay chi?» ripartiva
// da capo.
const pendingMoney = makePendingStore();
const pendingWipe = makePendingStore();

const L = (lang, vi, en) => (lang === "en" ? en : vi);
const vndText = (n) => Number(n || 0).toLocaleString("vi-VN") + "đ";

function makeEntry(m, extra = {}) {
  return {
    id: "e" + Date.now() + crypto.randomBytes(3).toString("hex"),
    type: m.type, amount: m.amount,
    // "hôm qua"/"hôm kia" → ieri/l'altro ieri VIETNAMITI (parser)
    date: m.date || todayVN(),
    counterparty: m.type === "thu" ? "Khách lẻ" : "",
    description: m.description || (m.type === "thu" ? "Bán hàng" : "Mua hàng, chi phí"),
    source: "zalo", provenance: "manual", createdAt: new Date().toISOString(), ...extra,
  };
}

// Registra una o più voci, o le mette in attesa dei termini. È l'unica strada
// da Zalo al libro: nessun ramo può saltare l'accettazione.
async function recordZalo(uid, lang, entries) {
  if (!termsAccepted(books[zaloBookUid(uid)])) {
    const held = pendingTerms.take(uid);
    const all = [...(held?.entries || []), ...entries].slice(-20);
    pendingTerms.put(uid, { entries: all });
    await sendText(uid, termsText(lang, entriesPreview(all, lang)));
    return;
  }
  // Durevole PRIMA della conferma: "✅ Đã ghi" si dice solo a voce su disco.
  const saved = await writeZaloEntries(uid, entries);
  if (!saved.ok) { await sendText(uid, saveFailText(lang)); return; }
  sheetsQueue.touch(saved.uid);   // vista Sheets: push dopo la quiete
  // Prima voce di un uid non collegato → CTA claim UNA volta (spec).
  await sendText(uid, formatEntryMessage(entries, lang) + claimCtaFor(uid, saved.uid, lang));
}

async function acceptTermsZalo(uid, lang) {
  const saved = await mutateBookDurable(zaloBookUid(uid), (b) => { b.profile.terms = termsRecord("zalo"); });
  if (!saved.ok) { await sendText(uid, saveFailText(lang)); return; }
  const held = pendingTerms.take(uid);
  if (held?.entries) return recordZalo(uid, lang, held.entries);
  if (held?.photoUrl) return onPhoto(uid, held.photoUrl, lang);
  if (held?.text) return onText(uid, held.text);
  await sendText(uid, L(lang, "✅ Cảm ơn bạn, mình đã ghi nhận.\n\n", "✅ Thank you, noted.\n\n") + firstStepText(lang));
}

// Ogni foto costa una chiamata AI: un tetto per persona e uno per tutti.
const photoUse = { day: "", all: 0, by: new Map() };
function takePhotoQuota(uid, perUser = 40, total = 400) {
  const day = todayVN();
  if (photoUse.day !== day) Object.assign(photoUse, { day, all: 0, by: new Map() });
  const n = photoUse.by.get(uid) || 0;
  if (n >= perUser || photoUse.all >= total) return false;
  photoUse.by.set(uid, n + 1); photoUse.all++;
  return true;
}

async function onPhoto(uid, url, lang) {
  // Una nuova foto scarta qualunque proposta rimasta in sospeso: se restasse
  // viva, un "1" tardivo salverebbe la voce VECCHIA sbagliata.
  pendingPhotos.take(uid); pendingDeletes.take(uid); pendingMoney.take(uid);
  if (!url) {
    // Zalo consegna alcuni dati solo a IP vietnamiti: se un giorno tagliasse
    // anche l'allegato, questa riga è l'unico modo di accorgersene.
    console.error("zalo image: NESSUN url nell'allegato");
    await sendText(uid, L(lang,
      "😕 Mình nhận được ảnh nhưng chưa tải về được. Bạn gửi lại giúp mình nhé, hoặc gõ số tiền, ví dụ \"chi 500k\".",
      "😕 I got the photo but couldn't download it. Please send it again, or type the amount, e.g. \"chi 500k\"."));
    return;
  }
  // La foto va a un servizio AI fuori dal Việt Nam: prima il consenso.
  if (!termsAccepted(books[zaloBookUid(uid)])) {
    pendingTerms.put(uid, { photoUrl: url });
    await sendText(uid, termsText(lang, L(lang, "📷 ảnh hoá đơn bạn vừa gửi", "📷 the receipt photo you just sent")));
    return;
  }
  if (!takePhotoQuota(uid)) {
    await sendText(uid, L(lang, "📷 Hôm nay bạn đã gửi nhiều ảnh rồi, mai mình đọc tiếp nhé. Giờ bạn gõ số tiền giúp mình, ví dụ \"chi 500k\".",
      "📷 That's a lot of photos for one day; I'll read more tomorrow. For now please type the amount, e.g. \"chi 500k\"."));
    return;
  }
  let entry;
  try {
    const { base64, mediaType } = await fetchImageBase64(url);
    const extracted = await extractReceipt(base64, mediaType);
    // `source` dice DA DOVE è arrivata la voce, `provenance` QUANTO fidarsene.
    entry = { id: "e" + Date.now() + crypto.randomBytes(3).toString("hex"), ...extracted,
      source: "zalo", provenance: "photo", createdAt: new Date().toISOString() };
  } catch (e) {
    console.error("zalo image pipeline:", e.message);
    // Guasto nostro o foto illeggibile sono due cose diverse: non si dà la
    // colpa alla foto quando è il lettore a non rispondere.
    const ours = !/^(bad |no JSON)/.test(e.message);
    health.extract = ours ? { at: new Date().toISOString(), error: e.message.slice(0, 120) } : null;
    await sendText(uid, ours
      ? L(lang, "😕 Máy đọc ảnh đang trục trặc, không phải do ảnh của bạn. Bạn gõ số tiền giúp mình nhé, ví dụ \"chi 500k rau\".",
        "😕 The photo reader is not working right now; your photo is fine. Please type the amount, e.g. \"chi 500k rau\".")
      : L(lang, "😕 Mình chưa đọc được hoá đơn này. Bạn chụp lại rõ số tiền rồi gửi lại, hoặc gõ \"chi 500k\".",
        "😕 I couldn't read this receipt. Take a clearer photo with the amount visible, or type \"chi 500k\"."));
    return;
  }
  health.extract = null;
  // Confidenza bassa → NIENTE scrittura: una voce incerta scritta zitta è il
  // guasto peggiore possibile (sembra giusta). Si propone, e aspetta un sì.
  if (Number(entry.confidence ?? 1) < 0.6) {
    pendingPhotos.put(uid, entry);
    await sendText(uid, formatLowConfidenceMessage(entry, lang));
    return;
  }
  await recordZalo(uid, lang, [entry]);
}

// Una domanda sola per volta, e la risposta la completa (completeMoney).
async function onMoney(uid, lang, money) {
  if (money.suggestions) return sendText(uid, suggestionText(money.suggestions, lang));
  if (money.entries) return recordZalo(uid, lang, money.entries.map((m) => makeEntry(m)));
  if (!money.needsConfirm && !money.needsType && !money.needsAmount && !money.needsUnit && !money.needsDate)
    return recordZalo(uid, lang, [makeEntry(money)]);

  pendingMoney.put(uid, money);
  if (money.needsConfirm) return sendText(uid, L(lang,
    `Mình hiểu là:\n${entriesPreview([makeEntry(money)], lang)}\n\nĐúng thì trả lời 1. Chưa đúng thì gõ lại, ví dụ "chi 200k rau".`,
    `I understood:\n${entriesPreview([makeEntry(money)], lang)}\n\nReply 1 if it's right, or type it again, e.g. "chi 200k rau".`));
  if (money.needsType) return sendText(uid, L(lang,
    `${vndText(money.amount)} là tiền bán hay tiền mua? Trả lời "thu" (bán) hoặc "chi" (mua).`,
    `Is ${vndText(money.amount)} money in or out? Reply "thu" (in) or "chi" (out).`));
  if (money.needsUnit) return sendText(uid, L(lang,
    `Bạn muốn ghi số nào?\n${money.options.map((o, i) => `${i + 1}. ${vndText(o)}`).join("\n")}\nTrả lời 1 hoặc 2.`,
    `Which amount?\n${money.options.map((o, i) => `${i + 1}. ${vndText(o)}`).join("\n")}\nReply 1 or 2.`));
  if (money.needsDate) return sendText(uid, L(lang,
    `Khoản ${vndText(money.amount)} là ngày nào? Trả lời ví dụ "22/12" hoặc "hôm qua".`,
    `What date was the ${vndText(money.amount)}? Reply e.g. "22/12" or "hôm qua".`));
  // "xị": ambiguo per regione (vedi src/amount.js) → si chiede il numero.
  if (money.ambiguousUnit) return sendText(uid, L(lang,
    `Mỗi vùng hiểu "xị" khác nhau (10 nghìn hay 100 nghìn). Bạn gõ số cụ thể nhé, ví dụ 20k hoặc 200k.`,
    `"xị" means 10 nghìn or 100 nghìn depending on the region. Please type the number, e.g. 20k or 200k.`));
  return sendText(uid, L(lang,
    `Bạn ${money.type === "thu" ? "bán được" : "chi"} bao nhiêu? Gõ số tiền, ví dụ 500k hoặc 2tr4.`,
    `How much ${money.type === "thu" ? "came in" : "went out"}? Type the amount, e.g. 500k or 2tr4.`));
}

// A gennaio (e nel mese dopo ogni trimestre) si guarda il periodo appena
// chiuso, che è quello in scadenza; se lì non c'è niente, quello corrente.
function viewPeriod(entries, now = new Date()) {
  const due = duePeriod(now), cur = quarterOf(now);
  const has = (p) => entries.some((e) => { const d = partsOf(e.date); return d && d.year === p.year && Math.floor((d.month - 1) / 3) + 1 === p.q; });
  return has(due) || !has(cur) ? due : { year: cur.year, q: cur.q };
}

async function onText(uid, rawText) {
  const bookUid = zaloBookUid(uid);          // account collegato o libro Zalo
  const lang = books[bookUid]?.profile?.lang || "vi";
  const n = normalize(rawText);
  const now = new Date();

  // -3) "xoá dữ liệu": un diritto di chi ci dà i suoi dati, con doppio sì.
  if (pendingWipe.take(uid) && n === "xoa het") {
    if (findAccountByZaloId(uid)) {
      await sendText(uid, L(lang, "Sổ của bạn đã gắn với tài khoản web. Bạn vào sosach.com.vn → Tài khoản → \"Xoá tài khoản và dữ liệu\" nhé.",
        "Your book is tied to a web account. Go to sosach.com.vn → Account → \"Delete account and data\"."));
      return;
    }
    await removeBook("zalo:" + uid);
    [pendingTerms, pendingMoney, pendingPhotos, pendingDeletes].forEach((s) => s.take(uid));
    assistant.forget(uid);
    await sendText(uid, L(lang, "✅ Mình đã xoá toàn bộ sổ của bạn trên Sổ Sạch. Tin nhắn trong khung chat này do Zalo lưu, bạn tự xoá trên máy nhé.",
      "✅ I've deleted your whole book from Sổ Sạch. The messages in this chat are kept by Zalo; delete them on your phone."));
    return;
  }
  if (DELETE_ALL.has(n)) {
    pendingWipe.put(uid, true);
    await sendText(uid, L(lang, "Bạn muốn xoá TOÀN BỘ sổ trên Sổ Sạch? Xoá rồi không lấy lại được. Trả lời XOÁ HẾT để xoá, hoặc bỏ qua tin này.",
      "Delete your ENTIRE book from Sổ Sạch? This cannot be undone. Reply XOÁ HẾT to delete, or ignore this message."));
    return;
  }

  // -2) Accettazione dei termini.
  if (!termsAccepted(books[bookUid])) {
    const held = pendingTerms.take(uid);
    if (isAgreement(rawText) || (held && YES.has(n))) {
      if (held) pendingTerms.put(uid, held);
      return acceptTermsZalo(uid, lang);
    }
    if (held) pendingTerms.put(uid, held);
  } else if (isAgreement(rawText) && !YES_PENDING(uid)) {
    await sendText(uid, L(lang, "✅ Bạn đã đồng ý rồi, cứ ghi tiếp nhé. Ví dụ: \"thu 500k\".", "✅ You have already agreed. Go ahead, e.g. \"thu 500k\"."));
    return;
  }

  // -1) Cancellazione in attesa di conferma ("sửa" ha chiesto): solo un sì
  //     entro 10 minuti cancella. Un no si conferma, il resto prosegue.
  const pendingDelete = pendingDeletes.take(uid);
  if (pendingDelete && (YES.has(n) || n === "xoa")) {
    // Ricerca e splice DENTRO la mutazione: atomici rispetto alla coda.
    const saved = await mutateBookDurable(bookUid, (b) => {
      const idx = b.entries.findIndex((e) => e.id === pendingDelete.entryId);
      return idx === -1 ? null : b.entries.splice(idx, 1)[0];
    });
    if (!saved.ok) { await sendText(uid, saveFailText(lang)); return; }
    if (!saved.result) {
      await sendText(uid, L(lang, "Khoản đó không còn trong sổ nữa, không có gì để xoá.", "That entry is no longer in the book: nothing to delete."));
      return;
    }
    sheetsQueue.touch(bookUid);
    await sendText(uid, L(lang, "🗑️ Đã xoá:\n", "🗑️ Deleted:\n") + entriesPreview([saved.result], lang) +
      L(lang, "\n\nBạn gửi lại ảnh hoặc gõ lại số đúng nhé.", "\n\nSend the photo again or type the right amount."));
    return;
  }
  if (pendingDelete && NO.has(n)) { await sendText(uid, L(lang, "Ok, chưa xoá gì.", "OK, nothing was deleted.")); return; }

  // 0) Proposta foto in sospeso: si consuma A OGNI messaggio.
  const pendingEntry = pendingPhotos.take(uid);
  if (pendingEntry) {
    if (YES.has(n)) return recordZalo(uid, lang, [pendingEntry]);
    if (n === "2" || n === "3" || NO.has(n)) {
      await sendText(uid, n === "2"
        ? L(lang, "👍 Bạn chụp lại rõ hơn rồi gửi vào đây nhé.", "👍 Take a clearer photo and send it here.")
        : L(lang, "Mình bỏ ảnh đó. Bạn gõ giúp mình: \"thu 2tr4\" nếu là tiền bán, \"chi 500k\" nếu là tiền mua.",
          "I dropped that photo. Type it instead: \"thu 2tr4\" for money in, \"chi 500k\" for money out."));
      return;
    }
  }

  // 0b) Il bot aveva chiesto thu/chi, l'importo o la data: questa è la risposta?
  const partial = pendingMoney.take(uid);
  if (partial) {
    if (NO.has(n)) { await sendText(uid, L(lang, "Ok, mình không ghi.", "OK, nothing recorded.")); return; }
    const done = completeMoney(partial, rawText, { today: todayVN() });
    if (done) return onMoney(uid, lang, done);
  }

  // 1) Codice di collegamento valido? PRIMA di tutto il resto, fuzzy compreso.
  const linkRes = /^[A-Z0-9]{6}$/.test(rawText.toUpperCase()) ? consumeLinkCode(rawText, uid) : null;
  if (linkRes) return linkZalo(uid, linkRes, lang);

  // 1b) Un numero di telefono è una richiesta di contatto, non 901 milioni.
  if (/^(0|\+?84)\d{9}$/.test(rawText.replace(/[\s.-]/g, ""))) {
    await sendText(uid, await handoffLine(uid, rawText, lang));
    return;
  }

  // 2) Cambio lingua: ESATTO dopo normalize, mai fuzzy (commands.js).
  const langSwitch = matchLangCommand(rawText);
  if (langSwitch) {
    const saved = await mutateBookDurable(bookUid, (b) => { b.profile.lang = langSwitch; });
    if (!saved.ok) { await sendText(uid, saveFailText(lang)); return; }
    await sendText(uid, langSwitch === "en"
      ? `✅ English it is. Tax terms stay in Vietnamese (tờ khai, GTGT, TNCN): those are the names your tax office uses.\nType "menu" to see the commands · gõ "tiếng việt" để quay lại.`
      : `✅ Đã chuyển sang tiếng Việt.\nGõ "menu" để xem các lệnh · type "english" for English.`);
    return;
  }

  // 3) Comandi e importi. Il fuzzy (distanza ≤ 1) si tenta SOLO quando niente
  //    altro riconosce il testo: mai su importi, mai su "khai".
  const cur = quarterOf(now);
  const khai = parseKhaiCommand(rawText);
  const period = khai ? null : parsePeriod(rawText, cur);
  const money = khai || period ? null : parseMoneyCommand(rawText, { today: todayVN() });
  const cmd = period?.cmd || matchCommand(rawText) || (khai || money ? null : matchCommandFuzzy(rawText));
  const entries = books[bookUid]?.entries || [];

  if (cmd === "fix") {
    const i = latestCorrectable(entries);
    if (i === -1) {
      await sendText(uid, entries.length
        ? L(lang, `Sổ chỉ có số tự khai. Muốn chỉnh, gõ "khai" để xem cách khai lại.`, `The book only holds self-declared figures. Type "khai" to see how to redeclare.`)
        : firstStepText(lang));
      return;
    }
    // NIENTE cancellazione immediata: un typo non deve cancellare una voce.
    pendingDeletes.put(uid, { entryId: entries[i].id });
    await sendText(uid, L(lang, "Xoá khoản vừa ghi này?\n", "Delete this latest entry?\n") + entriesPreview([entries[i]], lang) +
      L(lang, `\n\nTrả lời "1" để xoá. Bỏ qua thì giữ nguyên.`, `\n\nReply "1" to delete. Ignore this to keep it.`));
    return;
  }

  if (khai || cmd === "khai") return onKhai(uid, rawText, khai || { help: true }, lang);

  if (cmd === "year") {
    if (!entries.length) { await sendText(uid, emptyBookText(uid, lang)); return; }
    const Y = period?.year || viewPeriod(entries, now).year;
    const next = !period && Y < cur.year ? yearPicture(entries, { year: cur.year, now }) : null;
    await sendText(uid, formatYearMessage(yearPicture(entries, { year: Y, now }), lang, next));
    return;
  }

  if (cmd === "quarter") {
    if (!entries.length) { await sendText(uid, emptyBookText(uid, lang)); return; }
    const p = period || viewPeriod(entries, now);
    const past = !period && (p.year !== cur.year || p.q !== cur.q);
    // In coda a "quý": re-prompt claim di UNA riga per gli uid non collegati.
    await sendText(uid, formatQuarterMessage(buildDeclaration(books[bookUid], { ...p, now }), lang) +
      (past ? L(lang, `\nQuý mới: gõ "quý ${cur.q}/${cur.year}".`, `\nNew quarter: type "quarter ${cur.q} ${cur.year}".`) : "") +
      claimReminderFor(uid, lang));
    return;
  }

  if (cmd === "menu") {
    await sendText(uid, menuText({ linked: !!findAccountByZaloId(uid), lang }) + (entries.length ? claimReminderFor(uid, lang) : ""));
    return;
  }

  if (money) {
    // Una DOMANDA non diventa mai una voce ("bán 500k có phải đóng thuế
    // không?"): risponde l'assistente, o si ripropone il comando.
    if (!looksLikeQuestion(rawText)) return onMoney(uid, lang, money);
    if (await assistantReplied(uid, rawText, lang)) return;
    if (money.amount && money.type) { await sendText(uid, suggestionText([`${money.type} ${money.amount}`], lang)); return; }
  } else {
    // "sửa thu 500k thành 600k": una voce non si riscrive, si toglie e si rifà.
    if (/^(s[uử]a|xo[aá]|xóa|hu[yỷ]|hủy|đổi)\s.*\d/i.test(rawText.normalize("NFC"))) {
      await sendText(uid, L(lang, "Mình chưa sửa trực tiếp được. Bạn gõ \"sửa\" để xoá khoản vừa ghi, rồi gõ lại số đúng, ví dụ \"thu 600k\".",
        "I can't edit an entry in place. Type \"undo\" to delete the latest one, then type the right amount, e.g. \"thu 600k\"."));
      return;
    }
    const suggestions = suggestCommands(rawText, lang);
    if (suggestions.length) { await sendText(uid, suggestionText(suggestions, lang)); return; }
    if (await assistantReplied(uid, rawText, lang)) return;
  }
  // Niente di riconosciuto e niente assistente: a libro vuoto un esempio da
  // copiare, altrimenti il menu.
  await sendText(uid, entries.length ? menuText({ linked: !!findAccountByZaloId(uid), lang }) : emptyBookText(uid, lang));
}
// Libro vuoto: o c'è una voce che aspetta "đồng ý", o serve un primo esempio.
function emptyBookText(uid, lang) {
  const held = pendingTerms.take(uid);
  if (!held) return firstStepText(lang);
  pendingTerms.put(uid, held);
  return L(lang, `⏳ Còn chờ bạn trả lời ĐỒNG Ý để ghi:\n`, `⏳ Waiting for your AGREE to record:\n`) +
    (held.entries ? entriesPreview(held.entries, lang) : held.text || L(lang, "📷 ảnh hoá đơn", "📷 the receipt photo")) +
    L(lang, `\n\nĐiều khoản: ${TERMS_URL}`, `\n\nTerms: ${TERMS_URL}`);
}
const YES_PENDING = (uid) => [pendingDeletes, pendingPhotos, pendingMoney].some((s) => s.has(uid));

// "khai": saldi dei trimestri prima di usare Sổ Sạch. Resta in vietnamita
// anche col profilo inglese: è sintassi fiscale vietnamita per scelta.
async function onKhai(uid, rawText, k, lang) {
  if (k.help) {
    await sendText(uid,
      `📥 Khai thu chi các quý trước\n\nBạn đã bán hàng từ trước khi dùng Sổ Sạch? Thêm số các quý trước thì tổng cả năm mới đúng.\n\n` +
      `Cách gõ:\n• khai quý 1 thu 360tr\n• khai quý 4/2026 thu 360tr chi 90tr\n• khai quý 1 thu 0: xoá số đã khai\n\n` +
      `Số tự khai được ghi riêng (chưa có chứng từ).`);
    return;
  }
  if (!termsAccepted(books[zaloBookUid(uid)])) {
    pendingTerms.put(uid, { text: rawText });
    await sendText(uid, termsText(lang, `📥 ${rawText.slice(0, 80)}`));
    return;
  }
  const now = new Date(), cur = quarterOf(now);
  // Da gennaio a marzo "khai quý 4" vuol dire quello appena finito.
  const year = k.year || (cur.q === 1 && k.q > 1 ? cur.year - 1 : cur.year);
  const bookUid = zaloBookUid(uid);
  let saved;
  try {
    // Un rifiuto lancia RefuseMutation → rollback: la memoria dice lo stesso
    // che dice il messaggio.
    saved = await mutateBookDurable(bookUid, (b) => {
      const r = applyOpening(b, { year, quarters: { [k.q]: { revenue: k.revenue, expenses: k.expenses } } });
      if (r.error || r.skipped?.length) throw new RefuseMutation(r);
      return r;
    });
  } catch (e) {
    if (!(e instanceof RefuseMutation)) throw e;
    const why = e.payload.error || e.payload.skipped?.[0]?.why || "";
    await sendText(uid, `⛔ Chưa ghi được số tự khai.\n` + (
      /future/.test(why) ? `Quý ${k.q}/${year} chưa tới: chỉ khai được các quý đã qua hoặc quý hiện tại.`
        : /1-4/.test(why) ? `Quý phải từ 1 đến 4 (bạn gõ quý ${k.q}).`
          : `Bạn kiểm tra lại cách gõ giúp mình: "khai quý 1 thu 360tr".`));
    return;
  }
  if (!saved.ok) { await sendText(uid, saveFailText(lang)); return; }
  sheetsQueue.touch(bookUid);
  const res = saved.result;
  const head = res.entries === 0
    ? (res.replaced > 0 ? `✅ Đã xoá số tự khai của Quý ${k.q}/${year}.` : `Quý ${k.q}/${year} chưa có số tự khai nào.`)
    : `✅ Đã ghi số tự khai cho Quý ${k.q}/${year}:\n📈 Thu: ${vndText(k.revenue)}` + (k.hasChi ? `\n📉 Chi: ${vndText(k.expenses)}` : "");
  await sendText(uid, head + "\n\n" + taxStatus(yearPicture(getBook(bookUid).entries, { year, now })).vi);
}

// Collega lo zaloId a un account web e fonde il libro.
async function linkZalo(uid, linkRes, lang) {
  // ORDINE: prima il MERGE (durevole), poi il collegamento (durevole). Così un
  // fallimento a metà non lascia mai un collegamento con un libro non fuso.
  const phone = linkRes.phone, acct = accounts[phone];
  const unlink = () => { if (linkRes.prevZaloId) acct.zaloId = linkRes.prevZaloId; else delete acct.zaloId; };
  const merged = await mergeZaloBook(uid, phone);
  if (!merged.ok) {
    unlink();
    await sendText(uid, L(lang, "⚠️ Mình chưa kết nối được, chưa có gì thay đổi. Bạn lấy mã mới trên web rồi gửi lại nhé.",
      "⚠️ I couldn't complete the link; nothing changed. Get a fresh code on the website and try again."));
    return;
  }
  const acctSaved = await persistAccountDurable(phone);
  if (!acctSaved.ok) {
    unlink();
    persistAccount(phone);   // best effort, coerenza memoria↔disco
    await sendText(uid, L(lang, "⚠️ Các khoản đã được chuyển nhưng kết nối chưa lưu được. Bạn lấy mã mới trên web rồi gửi lại nhé.",
      "⚠️ Your entries were moved but the link didn't stick. Get a fresh code on the website and send it again."));
    return;
  }
  // Dopo il merge il libro è quello dell'ACCOUNT: la lingua giusta è la sua.
  const l2 = books["u:" + phone]?.profile?.lang || "vi";
  await sendText(uid, L(l2,
    `✅ Đã kết nối với tài khoản ${acct?.name || phone}.\n` + (merged.moved ? `Đã chuyển ${merged.moved} khoản từ Zalo vào sổ của bạn.\n` : "") + "Từ giờ sổ trên Zalo và trên web là một.",
    `✅ Linked to the account ${acct?.name || phone}.\n` + (merged.moved ? `Moved ${merged.moved} entries from Zalo into your book.\n` : "") + "From now on the Zalo and web books are one."));
}

async function handleZaloEvent(event) {
  const name = String(event?.event_name || "");
  // Yuri ha scritto a mano dalla chat OA: per 12 ore l'assistente non si mette
  // in mezzo (i comandi continuano a funzionare). La scheda di benvenuto la
  // manda Zalo da sola e non conta come una persona.
  if (name === "oa_send_text") {
    const to = event?.recipient?.id, text = event?.message?.text || "";
    if (to && !sentByBot(to, event.message) && !text.startsWith("Sổ Sạch — trợ lý ghi sổ")) await pauseAssistant(to);
    return;
  }
  const uid = event?.sender?.id;
  // Ricevute, seen, follow e altri eventi di piattaforma: MAI una risposta. Il
  // benvenuto lo manda Zalo (OA Manager → Tin nhắn chào mừng).
  if (!uid || !name.startsWith("user_send")) { console.debug(`zalo: evento ignorato ${name || "(no event_name)"}`); return; }
  try {
    const lang = books[zaloBookUid(uid)]?.profile?.lang || "vi";
    if (name === "user_send_text") return await onText(uid, (event?.message?.text || "").trim());
    if (name === "user_send_image") return await onPhoto(uid, event?.message?.attachments?.[0]?.payload?.url, lang);
    // Sticker/GIF sono un gesto, non un contenuto da leggere: ack muto.
    if (name === "user_send_sticker" || name === "user_send_gif") return;
    // Vocale, file, video: il silenzio qui è indistinguibile da un bot morto.
    await sendText(uid, L(lang, "🎤 Mình chưa nghe được tin thoại và chưa đọc được tệp. Bạn chụp hoá đơn hoặc gõ số tiền nhé, ví dụ \"thu 2tr4\".",
      "🎤 I can't listen to voice messages or read files yet. Send a photo of the receipt or type the amount, e.g. \"thu 2tr4\"."));
  } catch (e) { console.error("zalo webhook:", e.message); }
}

app.use(express.json({ limit: "12mb" }));
app.use(authOptional);
// Un token presente ma non valido non deve ricadere in silenzio sul libro
// anonimo: chi ha la sessione scaduta salverebbe le voci altrove.
app.use("/api", (req, res, next) => (req.badToken && !/^\/(auth|config|claim)\b/.test(req.path)
  ? res.status(401).json({ code: "login_required", error: "Phiên đăng nhập đã hết hạn. Bạn đăng nhập lại nhé." }) : next()));

// Nessuna scrittura senza termini accettati (src/terms.js).
const needTerms = (req, res, next) => (termsAccepted(books[uidFor(req)]) ? next()
  : res.status(403).json({ code: "terms_required", error: "Bạn cần đồng ý điều khoản dùng thử trước khi ghi sổ." }));
// Gli anonimi possono provare, non riempire il database.
const anonBucket = rateLimit({ windowMs: 15 * 60_000, max: 150, name: "anon-write" });
const anonLimit = (req, res, next) => (req.phone ? next() : anonBucket(req, res, next));

app.post("/api/terms/accept", anonLimit, async (req, res) => {
  if (req.body?.version !== TERMS_VERSION) return res.status(400).json({ error: "Điều khoản đã thay đổi. Bạn tải lại trang nhé." });
  const saved = await mutateBookDurable(uidFor(req), (b) => { b.profile.terms = termsRecord("web"); });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  res.json({ ok: true, version: TERMS_VERSION });
});

app.post("/api/amount", (req, res) => res.json({ ok: true, amount: parseAmount(String(req.body?.text ?? "").slice(0, 60)) }));

// ---- Zalo domain ownership -------------------------------------------------------
// Zalo offre due prove: meta tag nell'index e file HTML alla radice. Le serviamo
// ENTRAMBE: il crawler dichiara di leggere solo i primi 512kb e di poter metterci
// fino a 72 ore, quindi due strade indipendenti riducono i giri a vuoto.
// Il token non è un segreto — è un valore pubblico di proprietà del dominio.
//
// ⚠️ Zalo emette un token DIVERSO per ogni dominio, e lo stesso servizio risponde
// su PIÙ domini (sosach.com.vn e so-sach.onrender.com). Un token solo non basta:
// scrivendo quello nuovo si romperebbe la verifica del dominio già approvato —
// e quello vecchio è il dominio su cui gira l'app in revisione. Quindi il token
// si sceglie in base all'Host della richiesta.
//
//   ZALO_VERIFY_TOKENS = "sosach.com.vn:TOKEN_A,so-sach.onrender.com:TOKEN_B"
//   ZALO_VERIFY_TOKEN  = "TOKEN"   ← forma vecchia, vale per ogni host
//
const ZALO_VERIFY_DEFAULT = "OixcA-RyFGWdzfqtmVCCBa3ntIgiXmTmE3Kv";

const VERIFY_BY_HOST = new Map();
for (const pair of (process.env.ZALO_VERIFY_TOKENS || "").split(",")) {
  const i = pair.indexOf(":");
  if (i < 1) continue;
  const host = pair.slice(0, i).trim().toLowerCase();
  const token = pair.slice(i + 1).trim();
  if (host && token) VERIFY_BY_HOST.set(host, token);
}
if (process.env.ZALO_VERIFY_TOKEN) {
  VERIFY_BY_HOST.set("*", process.env.ZALO_VERIFY_TOKEN.trim());
}
const ALL_VERIFY_TOKENS = new Set([ZALO_VERIFY_DEFAULT, ...VERIFY_BY_HOST.values()]);
if (VERIFY_BY_HOST.size) {
  console.log("zalo: token di verifica per host →",
    [...VERIFY_BY_HOST].map(([h, t]) => `${h}=${t.slice(0, 8)}…`).join(" "));
}

function verifyTokenFor(req) {
  const host = String(req.headers.host || "").split(":")[0].toLowerCase();
  return VERIFY_BY_HOST.get(host) || VERIFY_BY_HOST.get("*") || ZALO_VERIFY_DEFAULT;
}

// Serviamo il file di verifica per OGNI token conosciuto: il crawler lo chiede
// sul proprio dominio, e rispondere solo all'ultimo configurato è ciò che
// romperebbe il dominio precedente.
app.use((req, res, next) => {
  const m = req.path.match(/^\/zalo_verifier(.+)\.html$/);
  if (m && ALL_VERIFY_TOKENS.has(m[1])) return res.type("html").send(m[1]);
  next();
});

// Il meta tag vive in public/index.html con il token di default; per gli altri
// host lo riscriviamo al volo. Il file si legge una volta, le varianti si
// costruiscono una volta per token.
const INDEX_PATH = join(__dirname, "public", "index.html");
let indexRaw = null;
try {
  indexRaw = readFileSync(INDEX_PATH, "utf8");
} catch (e) {
  console.error("zalo verify meta:", e.message);     // si ricade sul file statico
}
const indexByToken = new Map();
app.get(["/", "/index.html"], (req, res, next) => {
  if (!indexRaw) return next();
  const token = verifyTokenFor(req);
  if (token === ZALO_VERIFY_DEFAULT) return next();  // il file statico ha già questo
  if (!indexByToken.has(token)) {
    indexByToken.set(token, indexRaw.replaceAll(ZALO_VERIFY_DEFAULT, token));
  }
  res.type("html").send(indexByToken.get(token));
});

// ---- Zalo OA: rilascio iniziale dei token ----------------------------------------
// L'admin OA concede i permessi su oauth.zaloapp.com; Zalo rimanda qui con un
// `oa_code` monouso che scambiamo subito per access + refresh token. Da quel
// momento la catena vive nello store e si rinnova da sola: NON serve incollare
// ZALO_OA_ACCESS_TOKEN / ZALO_OA_REFRESH_TOKEN nelle env.
//
// Non protetta da token admin di proposito: l'unico modo di arrivarci con un
// codice valido è essere stati mandati da Zalo dopo aver concesso i permessi
// sulla NOSTRA app. Un codice inventato fallisce lo scambio e non tocca nulla.
// La pagina non mostra mai i token: solo l'esito e la scadenza.
// Chiusa finché non serve: un'autorizzazione di UN'ALTRA OA sostituirebbe la
// nostra. Per ricollegare: ZALO_OA_SETUP=1 su Render, poi toglierla.
app.get("/zalo/oa-callback", async (req, res) => {
  if (process.env.ZALO_OA_SETUP !== "1") return res.status(404).type("html").send("<h3>404</h3>");
  const code = req.query.oa_code || req.query.code || null;
  if (!code) {
    return res.status(400).type("html").send(
      "<h3>Thiếu oa_code</h3><p>Mở lại đường dẫn cấp quyền từ developers.zalo.me.</p>");
  }
  try {
    const t = await exchangeOaCode(code, req.query.code_verifier || null);
    const mins = Math.round((t.expiresAt - Date.now()) / 60000);
    console.log(`zalo: catena token creata da oa_code — scade tra ${mins} min, refresh=${!!t.refreshToken}`);
    res.type("html").send(
      `<h3>✅ Đã kết nối Official Account</h3>
       <p>Access token hết hạn sau <b>${mins} phút</b>, tự động gia hạn${t.refreshToken ? "" : " — ⚠️ KHÔNG có refresh token"}.</p>
       <p>Kiểm tra: <a href="/healthz">/healthz</a></p>`);
  } catch (e) {
    console.error("zalo oa-callback:", e.message);
    res.status(400).type("html").send(
      `<h3>❌ Không đổi được oa_code</h3><pre>${String(e.message).slice(0, 300)}</pre>
       <p>Mã chỉ dùng được một lần và hết hạn rất nhanh — hãy bấm lại đường dẫn cấp quyền.</p>`);
  }
});

app.use(express.static(join(__dirname, "public")));

// ---- Config --------------------------------------------------------------------
app.get("/api/config", (_req, res) =>
  res.json({
    extraction: extractionMode(),
    zalo: zaloEnabled(),
    store: storeMode(),
    billing: payosEnabled() ? "payos" : "pilot",
    plans: PLANS,
    thresholds: THRESHOLDS,
    terms: { version: TERMS_VERSION },
    zaloUrl: "https://zalo.me/" + OA_ID,
    categories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, c]) => [k, { vi: c.vi, en: c.en, vat: c.vat, pit: c.pit, examples_vi: c.examples_vi, examples_en: c.examples_en }])),
  })
);

// ---- Auth ----------------------------------------------------------------------
// Le voci provate da anonimo sullo stesso browser seguono la persona nel suo
// account; il libro di esempio no.
const anonEntries = (anonUid) => {
  const uid = String(anonUid || "");
  return SANDBOX_UID.test(uid) && uid !== "demo" ? (books[uid]?.entries || []).filter((e) => !e.sample).length : 0;
};
async function adoptAnon(anonUid, phone) {
  if (!anonEntries(anonUid)) return 0;
  const uid = String(anonUid);
  const out = await mergeBooksDurable(uid, "u:" + phone, (src, dst) => {
    const list = (src?.entries || []).filter((e) => !e.sample);
    if (!dst.entries.length && src?.profile?.category) dst.profile.category = src.profile.category;
    dst.entries.push(...list);
    return list.length;
  });
  if (out.ok) sheetsQueue.touch("u:" + phone);
  return out.ok ? out.result : 0;
}

app.post("/api/auth/register", rateLimit({ windowMs: 15 * 60_000, max: 30, name: "register" }), async (req, res) => {
  if (req.body?.acceptTerms !== true)
    return res.status(403).json({ code: "terms_required", error: "Bạn cần đồng ý điều khoản dùng thử để tạo tài khoản." });
  const out = register(req.body || {});
  if (out.error) return res.status(400).json({ error: out.error });
  const phone = out.account.phone;
  // L'account esiste solo se è durevole: un token consegnato per un account
  // solo in RAM funzionerebbe fino al primo riavvio, poi "account sparito".
  const saved = await persistAccountDurable(phone);
  if (!saved.ok) { delete accounts[phone]; return res.status(503).json({ error: SAVE_FAIL_VI }); }
  const book = await mutateBookDurable("u:" + phone, (b) => {
    if (!b.profile.name && out.account.name) b.profile.name = out.account.name;
    b.profile.terms = termsRecord("web");
  });
  if (!book.ok) { delete accounts[phone]; await removeAccount(phone).catch(() => {}); return res.status(503).json({ error: SAVE_FAIL_VI }); }
  const moved = await adoptAnon(req.body?.anonUid, phone);
  res.json({ ok: true, token: out.token, account: publicAccount(out.account), moved });
});

const loginIpLimit = rateLimit({ windowMs: 15 * 60_000, max: 30, name: "login-ip" });
const loginPhoneLimit = rateLimit({ windowMs: 15 * 60_000, max: 10, name: "login-phone",
  keyFor: (req) => normalizePhone(req.body?.phone) || (req.ip || "?") });

app.post("/api/auth/login", loginIpLimit, loginPhoneLimit, async (req, res) => {
  const out = login(req.body || {});
  if (out.error) return res.status(400).json({ error: out.error });
  // In un account che esiste già le voci di prova entrano solo se la persona lo
  // chiede (POST /api/auth/adopt): il suo libro vero non si sporca da solo.
  res.json({ ok: true, token: out.token, account: publicAccount(out.account), moved: 0, anonEntries: anonEntries(req.body?.anonUid) });
});
app.post("/api/auth/adopt", requireAuth, async (req, res) =>
  res.json({ ok: true, moved: await adoptAnon(req.body?.anonUid, req.phone) }));

app.get("/api/auth/me", (req, res) =>
  res.json({ ok: true, account: publicAccount(req.account), subActive: subActive(req.account) }));

// Utente web → genera un codice da inviare all'OA Sổ Sạch su Zalo per collegare
// il proprio zaloId all'account (poi il sổ Zalo si fonde qui).
app.post("/api/link/zalo-code", requireAuth, (req, res) =>
  res.json({ ok: true, code: createLinkCode(req.phone), expiresInMinutes: 15 }));

app.delete("/api/link/zalo", requireAuth, async (req, res) => {
  const prev = req.account.zaloId;
  delete req.account.zaloId;
  const saved = await persistAccountDurable(req.phone);
  if (!saved.ok) { req.account.zaloId = prev; return res.status(503).json({ error: SAVE_FAIL_VI }); }
  res.json({ ok: true });
});

// hộ → collega il proprio đại lý thuế con il codice invito. In due passi: prima
// il NOME, poi la conferma — un codice sbagliato apriva il libro a un estraneo.
app.post("/api/link-agent", requireAuth, rateLimit({ windowMs: 15 * 60_000, max: 10, name: "link-agent" }), async (req, res) => {
  const agent = findAgentByCode(req.body?.code);
  if (!agent) return res.status(404).json({ error: "Không tìm thấy mã đại lý." });
  if (req.body?.confirm !== true) return res.json({ ok: true, pending: true, agent: { name: agent.name } });
  const prev = req.account.agentPhone;
  req.account.agentPhone = agent.phone;
  const saved = await persistAccountDurable(req.phone);
  if (!saved.ok) {
    if (prev) req.account.agentPhone = prev; else delete req.account.agentPhone;
    return res.status(503).json({ error: SAVE_FAIL_VI });
  }
  res.json({ ok: true, agent: { name: agent.name, phone: agent.phone } });
});

app.delete("/api/link-agent", requireAuth, async (req, res) => {
  const prev = req.account.agentPhone;
  delete req.account.agentPhone;
  const saved = await persistAccountDurable(req.phone);
  if (!saved.ok) { req.account.agentPhone = prev; return res.status(503).json({ error: SAVE_FAIL_VI }); }
  res.json({ ok: true });
});

// Cancellazione vera: account, libro e lead. Non resta una copia da recuperare.
app.post("/api/account/delete", requireAuth, loginPhoneLimit, async (req, res) => {
  const { phone, account } = req;
  if (!checkPin(account, req.body?.pin)) return res.status(400).json({ error: "Mã PIN không đúng." });
  for (const a of Object.values(accounts)) if (a.agentPhone === phone) { delete a.agentPhone; await persistAccountDurable(a.phone); }
  if (account.zaloId) await removeBook("zalo:" + account.zaloId);
  await removeBook("u:" + phone);
  await removeAccount(phone);
  res.json({ ok: true });
});

// ---- Claim-link: rotte (pagina + API) ---------------------------------------------
// La pagina si serve SEMPRE, token valido o no: la validazione avviene sulla
// API chiamata dalla pagina — così il token non finisce nei log del server e
// lo status HTTP della pagina non fa da oracolo sulla validità del link.
app.get("/claim/:token", rateLimit({ windowMs: 15 * 60_000, max: 30, name: "claim" }), (_req, res) =>
  res.sendFile(join(__dirname, "public", "claim.html")));

// Anteprima: SOLO il conteggio, MAI le voci — il token viaggia in un URL e un
// link inoltrato per sbaglio non deve mostrare il libro a nessuno.
app.get("/api/claim/preview/:token", rateLimit({ windowMs: 15 * 60_000, max: 30, name: "claim" }), (req, res) => {
  const v = verifyClaimToken(req.params.token, { secret: CLAIM_SECRET, registry: claimRegistry });
  if (v.error) return res.status(CLAIM_ERROR_STATUS[v.error]).json({ error: CLAIM_ERROR_VI[v.error], code: v.error });
  res.json({ ok: true, entries: books["zalo:" + v.zaloId]?.entries?.length || 0 });
});

// Il claim vero: token valido + SĐT/PIN → account (login se esiste, il PIN si
// valida e mai si sovrascrive; registrazione hộ altrimenti) → zaloId collegato
// → mergeZaloBook (la macchina esistente: migra anche la config Sheets e
// tocca la coda di push) → il token si consuma. Stesso secchio rate "claim".
app.post("/api/claim", rateLimit({ windowMs: 15 * 60_000, max: 30, name: "claim" }), loginIpLimit, loginPhoneLimit, async (req, res) => {
  const { token: claimToken, phone: rawPhone, pin, name } = req.body || {};
  if (req.body?.acceptTerms !== true)
    return res.status(403).json({ code: "terms_required", error: "Bạn cần đồng ý điều khoản dùng thử để kết nối." });
  const v = verifyClaimToken(claimToken, { secret: CLAIM_SECRET, registry: claimRegistry });
  if (v.error) return res.status(CLAIM_ERROR_STATUS[v.error]).json({ error: CLAIM_ERROR_VI[v.error], code: v.error });
  const phone = normalizePhone(rawPhone);
  if (!phone) return res.status(400).json({ error: "Số điện thoại không hợp lệ (VD: 0901234567)." });
  const isNew = !accounts[phone];
  const out = isNew ? register({ phone, pin, name, role: "ho" }) : login({ phone, pin });
  if (out.error) return res.status(400).json({ error: out.error });
  const acct = out.account;
  // ORDINE DUREVOLE, dal meno al più impegnativo: (1) account base su disco,
  // (2) merge del libro (sotto entrambe le code), (3) collegamento zaloId,
  // (4) marcatore monouso. Ogni fallimento lascia uno stato da cui il RETRY
  // dello STESSO link riconverge: finché nessun account porta lo zaloId il
  // token resta valido (isUsed guarda findAccountByZaloId), e un merge già
  // fatto al retry è un no-op (moved 0).
  const acctSaved0 = await persistAccountDurable(phone);
  if (!acctSaved0.ok) {
    if (isNew) delete accounts[phone];
    return res.status(503).json({ error: SAVE_FAIL_VI });
  }
  const book = await mutateBookDurable("u:" + phone, (b) => {
    if (acct.name && !b.profile.name) b.profile.name = acct.name;
    b.profile.terms = termsRecord("web");
  });
  if (!book.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  const merged = await mergeZaloBook(v.zaloId, phone);
  if (!merged.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  // Doppio submit concorrente: entrambi passavano la verifica del token prima
  // che uno dei due collegasse. Il ricontrollo qui, DOPO il merge (che sotto
  // le due code è comunque idempotente sul secondo giro: sorgente già rimossa,
  // moved 0), chiude la finestra con un "used" onesto invece di due account
  // collegati allo stesso zaloId.
  if (claimRegistry.isUsed(v.zaloId)) {
    return res.status(CLAIM_ERROR_STATUS.used).json({ error: CLAIM_ERROR_VI.used, code: "used" });
  }
  const prevZalo = acct.zaloId;
  acct.zaloId = v.zaloId;
  const acctSaved = await persistAccountDurable(phone);
  if (!acctSaved.ok) {
    // il libro è già fuso (durevole), il collegamento no: scollegata la
    // memoria, il token resta valido e il retry fa solo merge(0) + link.
    if (prevZalo) acct.zaloId = prevZalo; else delete acct.zaloId;
    return res.status(503).json({ error: SAVE_FAIL_VI });
  }
  // Backstop già attivo (account collegato durevole); il marcatore sul libro
  // ormai rimosso resta best-effort per il caso "libro senza voci".
  claimRegistry.markUsed(v.zaloId);
  const adopted = await adoptAnon(req.body?.anonUid, phone);
  res.json({ ok: true, token: out.token, account: publicAccount(acct), moved: merged.moved + adopted });
});

// Gancio SOLO test (NODE_ENV=test): l'e2e non può leggere il messaggio Zalo
// col link vero (sendText è spenta senza token OA), quindi conia da qui —
// stessa via del webhook, stesso registro (il re-mint invalida il precedente
// anche quando a coniare è il test). In produzione la rotta non esiste.
if (process.env.NODE_ENV === "test") {
  app.get("/api/claim/test-mint/:zaloId", (req, res) =>
    res.json({ ok: true, token: mintClaimToken(req.params.zaloId, { secret: CLAIM_SECRET, registry: claimRegistry }) }));
  // Iniezione di guasti di persistenza: i prossimi N persist falliscono.
  // Serve all'e2e per provare che un persist fallito = 503 + rollback, mai
  // una conferma. In produzione la rotta non esiste.
  app.post("/api/test/fail-persist", (req, res) => {
    _durability.failNext = Math.max(0, Number(req.body?.n ?? 1));
    res.json({ ok: true, failNext: _durability.failNext });
  });
}

// ---- Billing -------------------------------------------------------------------
app.post("/api/billing/subscribe", requireAuth, async (req, res) => {
  const planKey = String(req.body?.plan || "co_ban");
  if (!PLANS[planKey]) return res.status(400).json({ error: "unknown plan" });
  if (payosEnabled()) {
    const baseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get("host")}`;
    const out = await createPaymentLink({ planKey, phone: req.phone, baseUrl });
    if (out.error) return res.status(502).json({ error: out.error });
    // pendingOrder DEVE essere durevole prima del redirect: se sopravvive solo
    // in RAM e il server riavvia, l'utente PAGA e il webhook payOS non trova
    // più l'ordine — soldi presi, gói mai attivato.
    req.account.pendingOrder = { orderCode: out.orderCode, plan: planKey };
    const saved = await persistAccountDurable(req.phone);
    if (!saved.ok) { delete req.account.pendingOrder; return res.status(503).json({ error: SAVE_FAIL_VI }); }
    return res.json({ ok: true, mode: "payos", checkoutUrl: out.checkoutUrl });
  }
  // Pilot mode: attivazione founder gratuita (30 giorni), nessun pagamento.
  const prevSub = { ...req.account.sub };
  const sub = activateSub(req.account, planKey, { pilot: true });
  const saved = await persistAccountDurable(req.phone);
  if (!saved.ok) { req.account.sub = prevSub; return res.status(503).json({ error: SAVE_FAIL_VI }); }
  res.json({ ok: true, mode: "pilot", sub });
});

app.post("/webhooks/payos", async (req, res) => {
  if (!verifyPayosWebhook(req.body)) return res.status(401).json({ error: "bad signature" });
  const data = req.body?.data || {};
  const acct = Object.values(accounts).find((a) => a.pendingOrder?.orderCode === data.orderCode);
  if (acct && (data.code === "00" || req.body.success === true)) {
    const order = acct.pendingOrder;
    const prevSub = { ...acct.sub };
    activateSub(acct, order.plan, { pilot: false });
    delete acct.pendingOrder;
    // Un'attivazione PAGATA che vive solo in RAM è un cliente derubato al
    // prossimo deploy: se il persist fallisce, pendingOrder torna al suo posto
    // (il retry di payOS deve poter RITROVARE l'ordine) e ANCHE sub torna
    // indietro — activateSub estende da activeUntil, e senza questo rollback
    // ogni retry di payOS regalerebbe +30 giorni. Poi 500: payOS ritenta e il
    // giro riconverge sul persist.
    const saved = await persistAccountDurable(acct.phone);
    if (!saved.ok) {
      acct.pendingOrder = order;
      acct.sub = prevSub;
      return res.status(500).json({ error: "persist failed — retry" });
    }
  }
  res.json({ ok: true });
});

// ---- Estrazione da foto ----------------------------------------------------------
app.post("/api/extract", needTerms, rateLimit({ windowMs: 15 * 60_000, max: 15, globalMax: 400, name: "extract" }), async (req, res) => {
  const { image, mediaType } = req.body || {};
  if (!image) return res.status(400).json({ error: "Chưa có ảnh." });
  try {
    const extracted = await extractReceipt(image, mediaType || "image/jpeg");
    health.extract = null;
    res.json({ ok: true, extracted });
  } catch (e) {
    console.error("extract:", e.message);
    const ours = !/^(bad |no JSON)/.test(e.message);
    if (ours) health.extract = { at: new Date().toISOString(), error: e.message.slice(0, 120) };
    res.status(ours ? 502 : 422).json({ error: ours
      ? "Máy đọc ảnh đang trục trặc, không phải do ảnh của bạn. Bạn nhập tay bên dưới giúp mình nhé."
      : "Mình chưa đọc được ảnh này. Bạn chụp lại rõ số tiền, hoặc nhập tay bên dưới." });
  }
});

// ---- Libro ----------------------------------------------------------------------
// Vista pubblica del profilo: sheets.secret è WRITE-ONLY, come pinHash/salt in
// publicAccount (src/auth.js). ledgerPayload serve quattro rotte — /api/ledger,
// /api/opening, l'eco di /api/profile e la vista dell'đại lý thuế — e con il
// profilo intero il segreto del foglio trapelerebbe in ognuna.
function publicProfile(profile) {
  if (!profile) return profile;
  const pub = { ...profile };
  if (pub.sheets) {
    const { secret, ...rest } = pub.sheets;
    pub.sheets = { ...rest, connected: !!secret };
  }
  return pub;
}

// books[] diretto: una visita in lettura non deve far nascere un libro.
const EMPTY_BOOK = () => ({ profile: { name: "", category: "services_goods", revenueEstimate: 0, lang: "vi" }, entries: [] });
const readBook = (uid) => books[uid] || EMPTY_BOOK();

function ledgerPayload(uid) {
  const b = readBook(uid);
  const now = new Date();
  // A gennaio si guarda ancora l'anno da chiudere, se il libro ne ha.
  const { q, year } = viewPeriod(b.entries, now);
  const pic = yearPicture(b.entries, { year, now });
  const d = buildDeclaration(b, { year, q, now, web: true });
  const monthly = Array.from({ length: 12 }, () => ({ thu: 0, chi: 0 }));
  for (const e of b.entries) {
    // Una data è un giorno di calendario, non un istante: si legge la stringa.
    const p = partsOf(e.date);
    if (p && p.year === year) monthly[p.month - 1][e.type === "thu" ? "thu" : "chi"] += e.amount;
  }
  return {
    profile: publicProfile(b.profile),
    terms: { accepted: termsAccepted(b), version: TERMS_VERSION },
    entries: [...b.entries].sort((a, z) => z.date.localeCompare(a.date)).slice(0, 500),
    year: { revenue: pic.revenue, expenses: pic.expenses, net: pic.net, label: String(year) },
    quarter: { revenue: d.revenue, expenses: d.expenses, net: d.net, label: `Q${q}/${year}` },
    monthly,
    thresholds: { ...thresholdStatus(pic.projection), status: pic.status },
    taxStatus: taxStatus(pic, { web: true }),
    filing: { kind: d.kind, deadline: d.deadline },
    tax: { vat: d.vat, pit: d.pit, total: d.total, exempt: d.exempt, rates: d.rates, known: d.taxKnown },
    deadline: { quarter: d.kind === "notice" ? String(year) : `Q${q}/${year}`, deadline: d.deadline },
    score: sosachScore(b, now),
  };
}

app.get("/api/ledger", (req, res) => res.json(ledgerPayload(uidFor(req))));

// Provenienze ammesse dal client web (stesso vocabolario delle voci Zalo:
// manual | photo | bank | pos | einvoice). Tutto il resto — compreso il campo
// assente — ricade su "manual": la colonna "Gốc" di CSV e Sheets non deve
// più uscire vuota per una voce scritta a mano sul sito. MAI "declared" da
// qui: quella provenienza è riservata alle aperture (src/opening.js) e il
// punteggio la esclude — accettarla dal client falserebbe il Điểm Sổ Sạch.
const WEB_PROVENANCES = new Set(["manual", "photo", "bank", "pos", "einvoice"]);

app.post("/api/ledger", anonLimit, needTerms, async (req, res) => {
  const uid = uidFor(req);
  const { type, amount, amountText, date, counterparty, description, provenance } = req.body || {};
  // amountText è ciò che la persona ha scritto ("2tr4"): lo legge il parser del
  // bot. Prima il modulo web toglieva le lettere e "2tr4" diventava 24đ.
  const amountVnd = amountText !== undefined ? parseAmount(String(amountText).slice(0, 60))
    : (typeof amount === "number" || (typeof amount === "string" && /^\d+$/.test(amount))) ? Number(amount) : NaN;
  if (!["thu", "chi"].includes(type) || !Number.isSafeInteger(amountVnd) || amountVnd <= 0)
    return res.status(400).json({ error: "Mình chưa đọc được số tiền. Ví dụ: 500k, 2tr4, 2.400.000." });
  const entryDate = date === undefined || date === "" ? todayVN() : date;
  if (typeof entryDate !== "string" || !realDate(entryDate))
    return res.status(400).json({ error: "Ngày không hợp lệ (YYYY-MM-DD)." });
  const entry = {
    id: "e" + Date.now() + Math.random().toString(36).slice(2, 6),
    type, amount: amountVnd,
    date: entryDate,
    counterparty: String(counterparty || "").slice(0, 120),
    description: String(description || "").slice(0, 200),
    source: "web",
    provenance: WEB_PROVENANCES.has(provenance) ? provenance : "manual",
    createdAt: new Date().toISOString(),
  };
  // Durevole prima del 200: il client mostra "✅ Đã lưu" sulla risposta.
  const saved = await mutateBookDurable(uid, (b) => { b.entries.push(entry); });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  sheetsQueue.touch(uid);   // vista Sheets: push dopo la quiete
  res.json({ ok: true, entry });
});

app.delete("/api/ledger/:id", async (req, res) => {
  const uid = uidFor(req);
  const saved = await mutateBookDurable(uid, (b) => {
    const before = b.entries.length;
    b.entries = b.entries.filter((e) => e.id !== req.params.id);
    return before - b.entries.length;
  });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  sheetsQueue.touch(uid);   // vista Sheets: push dopo la quiete
  res.json({ ok: true, removed: saved.result });
});

app.post("/api/profile", anonLimit, async (req, res) => {
  const uid = uidFor(req);
  const { name, category, revenueEstimate, lang } = req.body || {};
  const saved = await mutateBookDurable(uid, (b) => {
    if (name !== undefined) b.profile.name = String(name).slice(0, 120);
    if (typeof category === "string" && Object.hasOwn(CATEGORIES, category)) b.profile.category = category;
    if (revenueEstimate !== undefined) b.profile.revenueEstimate = Math.max(0, Number(revenueEstimate) || 0);
    // lingua del bot/web: whitelist esplicita, come category — un valore fuori
    // da "vi"|"en" si ignora in silenzio, mai un 400 per un campo opzionale
    if (lang !== undefined && ["vi", "en"].includes(lang)) b.profile.lang = lang;
  });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  res.json({ ok: true, profile: publicProfile(getBook(uid).profile) });
});

// ---- Google Sheets: config + push manuale -----------------------------------------
// requireAuth su TUTTE e tre: il libro "demo" è condiviso fra tutti gli anonimi
// (il foglio di uno riceverebbe i libri di tutti) e le sandbox anonime non
// hanno un'identità a cui legare un segreto. uid derivato dal token, mai da ?uid=.
app.post("/api/sheets/config", requireAuth, async (req, res) => {
  const { url, secret } = req.body || {};
  const v = validateSheetsUrl(url);
  if (!v.ok) return res.status(400).json({ error: v.error });
  if (!String(secret || "").trim())
    return res.status(400).json({ error: "Thiếu mã bí mật — đặt SECRET trong Apps Script rồi dán vào đây." });
  const uid = "u:" + req.phone;
  // Durevole: un secret solo in RAM sparisce al riavvio e la sync muore muta.
  const saved = await mutateBookDurable(uid, (b) => {
    b.profile.sheets = { url: v.url, secret: String(secret).trim(), lastPushAt: null, lastPushOk: null };
  });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  // Push di prova IMMEDIATO: URL o secret sbagliati si scoprono ora, non alla
  // prossima ricevuta. 0 retry: l'errore del foglio arriva in chiaro all'utente.
  const push = await sheetsPushNow(uid);
  // Mai il secret nella risposta: publicProfile lo redige.
  res.json({ ok: true, sheets: publicProfile(getBook(uid).profile).sheets, push });
});

app.delete("/api/sheets/config", requireAuth, async (req, res) => {
  const uid = "u:" + req.phone;
  // Durevole: un "disconnesso" solo in RAM risorge al riavvio — l'utente
  // crede di aver revocato la sync e il server continua a spingere.
  const saved = await mutateBookDurable(uid, (b) => { delete b.profile.sheets; });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  res.json({ ok: true });
});

// Push manuali IN VOLO, per uid. Il throttle sui 10 s legge lastPushAt, che
// sheetsPushNow aggiorna solo A PUSH FINITO: due richieste PARALLELE leggevano
// entrambe il timestamp vecchio e passavano entrambe — il throttle esisteva
// solo in serie (confermato con 3 push simultanei, 3 arrivi al foglio). Il Set
// si riempie nel tratto SINCRONO della rotta, quindi la seconda richiesta lo
// vede sempre; si svuota nel finally, mai lasciato sporco da un errore.
const manualPushInFlight = new Set();

app.post("/api/sheets/push", requireAuth, async (req, res) => {
  // Throttle per-uid sul timestamp del profilo — NIENTE middleware rateLimit:
  // il suo globalMax è un singleton condiviso col contatore Anthropic di
  // /api/extract, e i push brucerebbero il budget giornaliero dell'estrazione.
  const uid = "u:" + req.phone;
  const cfg = books[uid]?.profile?.sheets;
  if (!cfg?.url) return res.status(400).json({ error: "Chưa kết nối Google Sheets." });
  if (manualPushInFlight.has(uid)) {
    res.setHeader("Retry-After", 3);
    return res.status(429).json({ error: "Vừa đẩy xong — chờ vài giây rồi thử lại nhé." });
  }
  const last = cfg.lastPushAt ? Date.parse(cfg.lastPushAt) : 0;
  const since = Date.now() - (Number.isFinite(last) ? last : 0);
  if (since < 10_000) {
    res.setHeader("Retry-After", Math.ceil((10_000 - since) / 1000));
    return res.status(429).json({ error: "Vừa đẩy xong — chờ vài giây rồi thử lại nhé." });
  }
  manualPushInFlight.add(uid);
  try {
    const out = await sheetsPushNow(uid);   // 0 retry sul manuale: l'errore si vede
    res.json(out.ok ? { ok: true, at: cfg.lastPushAt } : { ok: false, error: out.error, at: cfg.lastPushAt });
  } finally {
    manualPushInFlight.delete(uid);
  }
});

// ---- Bảng đại lý thuế (bản trình diễn) + hồ sơ tín dụng danh mục -----------------
// Pubblico e senza login: è la storia di distribuzione (un agente → decine di hộ)
// e il dato aggregato che un istituto di credito comprerebbe. Prima erano
// visibili solo a un agente con clienti reali, cioè mai in una demo.
app.get("/api/agent/demo", rateLimit({ windowMs: 60_000, max: 30, name: "agentdemo" }),
  (_req, res) => res.json({ ok: true, ...demoAgency() }));

// ---- Danh sách chờ pilot (thay cho mailto) ---------------------------------------
// Il CTA era un mailto:, che su mobile perde il lead. Qui il contatto entra in
// Postgres e sopravvive ai redeploy: è la pipeline delle prime 100 hộ.
app.post("/api/waitlist", rateLimit({ windowMs: 60 * 60_000, max: 8, name: "waitlist" }), async (req, res) => {
  const { name, phone, city, role } = req.body || {};
  const p = normalizePhone(phone);
  if (!p) return res.status(400).json({ error: "Số điện thoại không hợp lệ." });
  const existing = leads[p];
  // Un reinvio non deve MAI impoverire un lead già raccolto: si aggiornano solo
  // i campi valorizzati (un secondo invio col nome vuoto cancellava il nome).
  const keep = (fresh, old, len) => {
    const v = String(fresh ?? "").trim().slice(0, len);
    return v || old || "";
  };
  leads[p] = {
    phone: p,
    name: keep(name, existing?.name, 120),
    city: keep(city, existing?.city, 80),
    role: role === "agent" || role === "ho" ? role : (existing?.role || "ho"),
    createdAt: existing?.createdAt || new Date().toISOString(),
  };
  // Durevole: i lead sono la pipeline del pilota, non cache.
  const saved = await persistLeadDurable(p);
  if (!saved.ok) {
    if (existing) leads[p] = existing; else delete leads[p];
    return res.status(503).json({ error: SAVE_FAIL_VI });
  }
  // la posizione è prova sociale onesta: numero reale, nessun gonfiaggio
  res.json({ ok: true, position: Object.keys(leads).length, already: !!existing });
});

// Conteggio pubblico (solo numero, mai i contatti).
app.get("/api/waitlist/count", (_req, res) => res.json({ ok: true, count: Object.keys(leads).length }));

// Export per Yuri — protetto da ADMIN_TOKEN; senza token la rotta non esiste.
app.get("/api/waitlist", (req, res) => {
  const tok = process.env.ADMIN_TOKEN;
  if (!tok || req.get("X-Admin-Token") !== tok) return res.status(404).json({ error: "not found" });
  res.json({ ok: true, count: Object.keys(leads).length, leads: Object.values(leads) });
});

// ---- Sổ mẫu (demo per utenti/investitori — solo sandbox anonime) ------------------
app.post("/api/demo-seed", anonLimit, async (req, res) => {
  if (req.phone) return res.status(403).json({ error: "Sổ mẫu chỉ dành cho bản dùng thử (chưa đăng nhập)." });
  const saved = await mutateBookDurable(uidFor(req), (b) => {
    b.entries = b.entries.filter((e) => !e.sample); // niente doppioni se ritappato
    b.entries.push(...sampleEntries());
    if (!b.profile.name) Object.assign(b.profile, SAMPLE_PROFILE);
    return b.entries.filter((e) => e.sample).length;
  });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  res.json({ ok: true, added: saved.result });
});

app.delete("/api/demo-seed", async (req, res) => {
  const saved = await mutateBookDurable(uidFor(req), (b) => {
    const before = b.entries.length;
    b.entries = b.entries.filter((e) => !e.sample);
    if (b.profile.name === SAMPLE_PROFILE.name) b.profile.name = "";
    return before - b.entries.length;
  });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  res.json({ ok: true, removed: saved.result });
});

// ---- Export CSV (BOM per Excel, apre pulito con dấu tiếng Việt) -------------------
// 7 colonne, IDENTICHE al payload Sheets ("Gốc" = provenance): i due export
// devono raccontare lo stesso libro, colonna per colonna. Condiviso fra
// l'export dell'hộ e quello per-cliente dell'đại lý thuế.
function csvOfBook(b) {
  // I campi liberi arrivano dal CLIENTE (testo Zalo, form web): una cella che
  // inizia con = + - @ è una FORMULA per Excel, e con l'export per-cliente
  // dell'đại lý il CSV attraversa un confine di fiducia — un hộ ostile non
  // deve poter eseguire nulla nel foglio dello studio. L'apostrofo iniziale è
  // la neutralizzazione standard: Excel lo tratta come marcatore di testo.
  const safeCell = (v) => (/^[=+\-@\t\r]/.test(String(v)) ? "'" + v : v);
  const rows = [["Ngày", "Loại", "Số tiền (VND)", "Đối tác", "Mô tả", "Nguồn", "Gốc"]];
  for (const e of [...b.entries].sort((a, z) => a.date.localeCompare(z.date))) {
    rows.push([e.date, e.type === "thu" ? "Thu" : "Chi", e.amount, safeCell(e.counterparty || ""), safeCell(e.description || ""), e.source || "", e.provenance || ""]);
  }
  return "﻿" + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
}
function sendCsv(res, csv, filename) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(csv);
}

app.get("/api/export.csv", (req, res) =>
  sendCsv(res, csvOfBook(readBook(uidFor(req))), `so-sach-${todayVN()}.csv`));

// ---- Tờ khai 01/CNKD --------------------------------------------------------------
app.get("/api/declaration", (req, res) => {
  const b = readBook(uidFor(req));
  const d = buildDeclaration(b, { year: req.query.year, q: req.query.q, web: true });
  const agent = req.account?.agentPhone ? accounts[req.account.agentPhone] : null;
  res.json({ ...d, agent: agent ? { name: agent.name, phone: agent.phone } : null });
});

// ---- Số dư đầu kỳ (chi arriva a metà anno) ---------------------------------
// Senza queste cifre `projectAnnual()` legge i mesi in bianco come mesi senza
// incassi e dice "miễn thuế" a chi ha già superato il miliardo — vedi
// src/opening.js per il conto completo.
app.get("/api/opening", (req, res) => {
  const year = Number(req.query.year) || Number(todayVN().slice(0, 4));
  res.json({ ok: true, year, quarters: openingOf(readBook(uidFor(req)), year) });
});

app.post("/api/opening", anonLimit, needTerms, async (req, res) => {
  const uid = uidFor(req);
  // applyOpening dentro la mutazione durevole. Un error (anno invalido) esce
  // PRIMA di toccare il libro, quindi il persist in quel caso è un no-op
  // innocuo; gli skipped parziali restano la semantica del form web (applica
  // i trimestri validi, riferisce quelli rifiutati).
  const saved = await mutateBookDurable(uid, (b) => applyOpening(b, req.body || {}, todayVN()));
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  const out = saved.result;
  if (out.error) return res.status(400).json({ error: out.error });
  sheetsQueue.touch(uid);   // vista Sheets: push dopo la quiete
  res.json({ ok: true, ...out, ledger: ledgerPayload(uid) });
});

// ---- Đại lý thuế (agent) dashboard -------------------------------------------------
// Guardia unica: ruolo agent + (per le rotte per-cliente) cliente DEL SUO
// roster. Il telefono arriva dall'URL, quindi la proprietà si verifica sempre
// contro agentPhone — mai fidarsi del parametro da solo.
function agentClientOr404(req, res) {
  if (req.account.role !== "agent") { res.status(403).json({ error: "Chỉ dành cho đại lý thuế." }); return null; }
  const phone = normalizePhone(req.params.phone);
  const client = phone && accounts[phone];
  if (!client || client.agentPhone !== req.phone) { res.status(404).json({ error: "Không phải khách của bạn." }); return null; }
  return { phone, client };
}

app.get("/api/agent/clients", requireAuth, (req, res) => {
  if (req.account.role !== "agent") return res.status(403).json({ error: "Chỉ dành cho đại lý thuế." });
  const now = new Date();
  const { q, year } = duePeriod(now);   // il trimestre in scadenza, VIETNAMITA
  const clients = Object.values(accounts)
    .filter((a) => a.role === "ho" && a.agentPhone === req.phone)
    .map((a) => {
      const b = getBook("u:" + a.phone);
      const tQ = totals(b.entries, { year, q });
      const tax = quarterlyTax(b.entries, b.profile.category, { year, q, now });
      const sh = b.profile.sheets;
      return {
        phone: a.phone, name: b.profile.name || a.name || a.phone,
        category: b.profile.category,
        entries: b.entries.length,
        // L'ultima data di voce dice a colpo d'occhio chi ha smesso di
        // registrare — il cliente che l'đại lý deve chiamare PRIMA della
        // scadenza, non il giorno della scadenza.
        lastEntryAt: b.entries.reduce((m, e) => (String(e.date || "") > m ? e.date : m), "") || null,
        quarterRevenue: tQ.revenue, quarterTax: tax.total, exempt: tax.exempt, taxKnown: tax.known, yearStatus: tax.pic.status,
        subActive: subActive(a),
        zaloLinked: !!a.zaloId,
        // Diagnostica Sheets SENZA url né secret: all'đại lý serve solo
        // "collegato e funziona / collegato e rotto / non collegato".
        sheets: sh ? { connected: !!sh.secret, lastPushOk: sh.lastPushOk ?? null, lastPushAt: sh.lastPushAt || null } : null,
        score: sosachScore(b, now).grade,
      };
    });
  res.json({ ok: true, agentCode: req.account.agentCode, quarter: `Q${q}/${year}`, clients });
});

app.get("/api/agent/client/:phone", requireAuth, (req, res) => {
  const hit = agentClientOr404(req, res);
  if (!hit) return;
  const payload = ledgerPayload("u:" + hit.phone);
  // publicProfile redige solo il secret; l'URL del foglio resta — e va bene
  // per il PROPRIETARIO (il form di config lo rimostra), non per l'đại lý:
  // qui si riduce alla sola diagnostica, come nel roster.
  if (payload.profile?.sheets) {
    const { connected, lastPushOk = null, lastPushAt = null } = payload.profile.sheets;
    payload.profile = { ...payload.profile, sheets: { connected, lastPushOk, lastPushAt } };
  }
  res.json({ ok: true, client: { phone: hit.phone, name: hit.client.name, zaloLinked: !!hit.client.zaloId }, ...payload });
});

// La 01/CNKD di UN cliente, per il trimestre scelto: è il pezzo che rende il
// roster un piano di lavoro — l'đại lý produce la bozza di tờ khai da qui,
// senza chiedere al cliente di aprire nulla. Stesso buildDeclaration del
// libro proprio: mai due implementazioni della stessa dichiarazione.
app.get("/api/agent/client/:phone/declaration", requireAuth, (req, res) => {
  const hit = agentClientOr404(req, res);
  if (!hit) return;
  const b = getBook("u:" + hit.phone);
  const d = buildDeclaration(b, { year: req.query.year, q: req.query.q, web: true });
  res.json({
    ok: true,
    client: { phone: hit.phone, name: b.profile.name || hit.client.name || hit.phone },
    // il preparatore è l'đại lý stesso: sulla bozza stampata deve esserci
    agent: { name: req.account.name || req.phone, phone: req.phone },
    ...d,
  });
});

// CSV del libro di UN cliente: per il software di studio dell'đại lý.
app.get("/api/agent/client/:phone/export.csv", requireAuth, (req, res) => {
  const hit = agentClientOr404(req, res);
  if (!hit) return;
  sendCsv(res, csvOfBook(getBook("u:" + hit.phone)), `so-sach-${hit.phone}-${todayVN()}.csv`);
});

// 200 finché il processo vive (Render lo usa per i deploy); `problems` dice se
// il bot sta davvero rispondendo. Un controllo esterno guarda quello.
const botProblems = () => {
  const zalo = tokenStatus();
  return [
    ...(refreshHealth.lastError || (zalo.configured && zalo.expired && !zalo.hasRefresh) ? ["zalo_token"] : []),
    ...(sendHealth.lastError ? ["zalo_send"] : []),
    ...(health.extract ? ["photo_reader"] : []),
  ];
};
// 503 quando il bot non sta rispondendo: per un controllo che avvisa Yuri. MAI
// da usare come health check di Render, che riavvierebbe il server in tondo.
app.get("/healthz/bot", (_req, res) => {
  const problems = botProblems();
  res.status(problems.length ? 503 : 200).json({ ok: !problems.length, problems });
});
app.get("/healthz", (_req, res) => {
  const zalo = tokenStatus(), problems = botProblems();
  res.json({ ok: true, problems, revision: process.env.RENDER_GIT_COMMIT || null, store: storeMode(),
    billing: payosEnabled() ? "payos" : "pilot", assistant: assistantEnabled(), zalo, lastSendError: sendHealth.lastError, lastPhotoError: health.extract });
});

// Ultima rete: JSON malformato, corpo troppo grande, errore imprevisto. Mai una
// traccia tecnica all'utente.
app.use((err, _req, res, _next) => {
  const code = err.type === "entity.too.large" ? 413 : err.type?.startsWith("entity.") ? 400 : 500;
  if (code === 500) console.error("route:", err.message);
  res.status(code).json({ error: code === 413 ? "Ảnh quá lớn. Bạn chụp lại hoặc chọn ảnh nhỏ hơn nhé."
    : code === 400 ? "Yêu cầu không hợp lệ." : "Có lỗi phía Sổ Sạch. Bạn thử lại sau một phút nhé." });
});

// ---- Boot -------------------------------------------------------------------------
const mode = await initStore(DATA_DIR);
// I token Zalo vivono nello store (il refresh_token ruota): le env sono solo
// il seme del primo avvio. Va dopo initStore, che popola `settings`.
await bootstrapFromEnv();
keepTokenFresh();
app.listen(PORT, () =>
  console.log(`📒 Sổ Sạch http://localhost:${PORT} (extraction: ${extractionMode()}, zalo: ${zaloEnabled()}, store: ${mode}, billing: ${payosEnabled() ? "payos" : "pilot"})`));

// Prova dell'assistente con domande finte, dove la chiave API esiste davvero
// (ASSISTANT_SELFTEST=1): le risposte finiscono nei log, mai su Zalo.
if (process.env.ASSISTANT_SELFTEST === "1") {
  import("./src/assistant_selftest.js").then((m) => m.runSelfTest()).catch((e) => console.error("selftest:", e?.name));
}

// Refresh expired OA credentials at startup without sending any user message.
void getAccessToken().catch(() => console.error("Zalo startup token check failed"));
