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
  THRESHOLDS, CATEGORIES, FIRST_TAX_YEAR, totals, quarterlyTax, yearPicture, duePeriod, viewPeriod,
  thresholdStatus, quarterOf, nextDeadline, partsOf,
} from "./src/tax.js";
import { extractReceipt, extractionMode, keyProblem } from "./src/extract.js";
import { zaloEnabled, verifyWebhook, webhookSecretStatus, sendText, sentByBot, fetchImageBase64, formatEntryMessage, entriesPreview, formatQuarterMessage, formatYearMessage, formatLowConfidenceMessage, tradeQuestion, tokenStatus, sendHealth } from "./src/zalo.js";
import { matchCommand, matchCommandFuzzy, matchLangCommand, normalize, menuText, firstStepText, parseKhaiList, parseQuarterTotal, totalOf, parseCorrection, moneyLead, parsePeriod, suggestCommands, suggestionText, wantsJoin } from "./src/commands.js";
import { makePendingStore } from "./src/pending.js";
import { buildDeclaration, taxStatus, tradeChosen, unsure } from "./src/declaration.js";
import { TERMS_VERSION, TERMS_URL, termsAccepted, termsRecord, termsText, isAgreement } from "./src/terms.js";
import { bootstrapFromEnv, exchangeOaCode, getAccessToken, keepTokenFresh, refreshHealth } from "./src/zalo_token.js";
import {
  initStore, storeMode, books, accounts, leads, settings, chats, getBook,
  persistBook, persistAccount, persistSetting, persistChat, removeBook, removeAccount, removeChat, enqueue,
  mutateBookDurable, mergeBooksDurable, persistAccountDurable, persistLeadDurable, _durability,
} from "./src/store.js";
import { register, login, checkPin, publicAccount, findAgentByCode, findAccountByZaloId, createLinkCode, consumeLinkCode, authOptional, requireAuth, normalizePhone } from "./src/auth.js";
import { PLANS, payosEnabled, createPaymentLink, verifyPayosWebhook, activateSub, subActive } from "./src/billing.js";
import { sosachScore } from "./src/score.js";
import { parseMoneyCommand, parseAmount, completeMoney, saidYes, saidNo } from "./src/amount.js";
import { todayVN, realDate } from "./src/vndate.js";
import { foldVietnamese } from "./src/text.js";
import { applyOpening, openingOf, openingId, declaredRevenue, latestCorrectable } from "./src/opening.js";
import { sampleEntries, SAMPLE_PROFILE } from "./src/sample.js";
import { demoAgency } from "./src/demo_agency.js";
import { validateSheetsUrl, buildSheetsPayload, makePushQueue, pushToSheet } from "./src/sheets.js";
import { assistantEnabled, looksLikeQuestion, asksSomething, makeAssistant, decorate } from "./src/assistant.js";
import { remember, timesSaid, samePhrase, needsAnswer, expireChats } from "./src/memory.js";
import { mintClaimToken, verifyClaimToken, hashClaimToken, claimPromptFor, claimReminderLine, makeClaimLinkSource } from "./src/claim.js";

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
const health = { extract: null, key: null };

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
// Torna { ok:true, moved, kept } oppure { ok:false, error } (niente merge avvenuto).
// I saldi "khai" hanno un id per trimestre: se tutti e due i libri dichiarano lo
// stesso trimestre resta quello della destinazione (sommarli raddoppiava l'anno
// e faceva superare la soglia a chi stava sotto). `kept`: i trimestri diversi.
function addMissing(dst, list) {
  const have = new Map(dst.entries.map((e) => [e.id, e]));
  const fresh = list.filter((e) => !have.has(e.id));
  const kept = [...new Set(list.filter((e) => have.has(e.id) && have.get(e.id).amount !== e.amount)
    .map((e) => /^open:(\d{4})Q(\d)/.exec(e.id)).filter(Boolean).map((m) => `quý ${m[2]}/${m[1]}`))];
  const qOf = (e) => `quý ${quarterOf(e.date).q}/${quarterOf(e.date).year}`;
  const said = (l) => new Set(l.filter((e) => e.type === "thu" && e.amount && e.provenance === "declared").map(qOf));
  const real = (l) => new Set(l.filter((e) => e.type === "thu" && !e.sample && e.provenance !== "declared").map(qOf));
  const cross = (a, b) => [...said(a)].filter((q) => real(b).has(q));
  const both = [...new Set([...cross(dst.entries, fresh), ...cross(fresh, dst.entries)])];
  dst.entries.push(...fresh);
  return { moved: fresh.length, kept, both };
}
function adoptTrade(src, dst) {
  if (!src?.categoryAt || dst.categoryAt) return;
  dst.category = src.category; dst.categoryAt = src.categoryAt;
}
async function mergeZaloBook(zaloId, phone) {
  const srcUid = "zalo:" + zaloId, dstUid = "u:" + phone;
  if (!books[srcUid]) return { ok: true, moved: 0, kept: [], both: [] };
  const out = await mergeBooksDurable(srcUid, dstUid, (src, dst) => {
    if (!src) return { moved: 0, kept: [], both: [] };
    if (src.profile?.terms && !dst.profile.terms) dst.profile.terms = src.profile.terms;
    adoptTrade(src.profile, dst.profile);
    const added = addMissing(dst, src.entries);
    // L'eventuale config Google Sheets migra sul libro di destinazione PRIMA
    // della rimozione: un timer di push pendente sul libro cancellato non deve
    // poterlo ricreare vuoto (Code.gs fa clearContents — spazzerebbe il foglio).
    if (src.profile?.sheets && !dst.profile.sheets) dst.profile.sheets = src.profile.sheets;
    return added;
  });
  if (!out.ok) return { ok: false, error: out.error };
  // Il libro fuso è appena cambiato (voci nuove e/o config Sheets migrata):
  // senza questo touch il foglio dell'account resta indietro fino alla
  // PROSSIMA mutazione — che può arrivare fra giorni.
  sheetsQueue.touch(dstUid);
  return { ok: true, ...out.result };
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
  // I link consumati si ricordano fino alla scadenza (72 ore): scollegando Zalo
  // il libro zalo non c'è più, e lo stesso link tornava buono.
  isUsed: (zaloId, hash) => !!findAccountByZaloId(zaloId) || !!books["zalo:" + zaloId]?.claimTokenUsedAt
    || (settings.claim_used?.[hash] || 0) > Date.now(),
  markUsed: (zaloId, hash) => {
    const now = Date.now();
    settings.claim_used = { ...Object.fromEntries(Object.entries(settings.claim_used || {}).filter(([, exp]) => exp > now)), [hash]: now + 72 * 3600_000 };
    persistSetting("claim_used").catch((e) => console.error("claim used:", e.message));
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
  used: "Đường dẫn này đã được dùng rồi. Bạn đăng nhập trên web là thấy sổ. Nếu đã xoá tài khoản, bạn ghi một khoản trên Zalo để nhận đường dẫn mới nhé.",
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

// Le domande aperte del bot. Una sola alla volta (vedi ask): un "1" non deve
// mai poter confermare la cosa sbagliata.
//   pendingPhotos   foto poco leggibili, in fila: si chiede della prima
//   pendingDeletes  "sửa": { entryId, edit?, fresh? }, niente cambia senza un sì
//   pendingMoney    importo, direzione o data che mancano; { list } = più voci
//   pendingKhai     "quý 1 thu 360tr": è un saldo di trimestre?
//   pendingTrade    il mestiere, da cui dipende l'aliquota
//   termsAsked      l'ultima cosa chiesta è se accetta i termini
const pendingPhotos = makePendingStore();
const pendingDeletes = makePendingStore();
const pendingMoney = makePendingStore();
const pendingKhai = makePendingStore();
const pendingTrade = makePendingStore({ ttlMs: 60 * 60_000 });
const pendingWipe = makePendingStore();
const termsAsked = makePendingStore({ ttlMs: 24 * 60 * 60_000 });
const QUESTIONS = [pendingPhotos, pendingDeletes, pendingMoney, pendingKhai, pendingTrade, pendingWipe, termsAsked];
// Non sono domande: le foto che aspettano di essere richieste, e chi ha già
// avuto sotto gli occhi il testo dei termini.
const photosLeft = makePendingStore();
const termsShown = makePendingStore({ ttlMs: 30 * 24 * 60 * 60_000 });
function ask(uid, store, value) {
  for (const q of QUESTIONS) if (q !== store) q.take(uid);
  store.put(uid, value);
}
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
const PAUSE_KEY = "assistant_pause", PAUSE_MS = 60 * 60_000;
const assistantPaused = (uid) => (settings[PAUSE_KEY]?.[uid] || 0) > Date.now();
async function pauseAssistant(uid) {
  const now = Date.now();
  settings[PAUSE_KEY] = { ...Object.fromEntries(
    Object.entries(settings[PAUSE_KEY] || {}).filter(([, until]) => until > now)), [uid]: now + PAUSE_MS };
  await persistSetting(PAUSE_KEY).catch((e) => console.error("assistant pause:", e.message));
}
const lastHandoff = new Map();   // uid → ts: un avviso a Yuri all'ora per persona

// Zalo non lascia scrivere a chi tace da giorni, Yuri compreso: se l'avviso non
// parte il bot sta bene lo stesso, quindi non deve risultare guasto.
async function tellOwner(text) {
  if (!OWNER_ZALO_ID) return false;
  return !!(await sendText(OWNER_ZALO_ID, text, { track: false }).catch(() => null))?.ok;
}
// Le iscrizioni di cui Yuri non sa ancora: si riprova alla prossima iscrizione
// e appena Yuri scrive al bot, cioè quando Zalo lascia di nuovo rispondere.
let tellingLeads = false;
async function tellNewLeads() {
  if (tellingLeads) return;
  tellingLeads = true;
  try {
    for (let fresh; (fresh = Object.values(leads).filter((l) => !l.toldAt).slice(0, 15)).length;) {
      if (!await tellOwner("📝 Sổ Sạch: nuove iscrizioni alla lista d'attesa.\n\n" +
        fresh.map((l) => `${l.name || "(senza nome)"}, ${l.phone}${l.trade ? `, vende: ${l.trade}` : ""}`).join("\n"))) return;
      for (const l of fresh) {
        l.toldAt = new Date().toISOString();
        if (leads[l.phone] === l) await persistLeadDurable(l.phone);
      }
    }
  } finally { tellingLeads = false; }
}

// Chiama Yuri. true = lo sa: l'avviso è partito adesso, o meno di un'ora fa.
async function alertOwner(uid, text, { force = false } = {}) {
  if (!force && Date.now() - (lastHandoff.get(uid) || 0) < 60 * 60_000) return true;
  if (uid === OWNER_ZALO_ID) return false;
  const told = await tellOwner(`👤 Sổ Sạch: una persona ha bisogno di te.\n\n«${text.slice(0, 300).toWellFormed()}»\n\n` +
    `Rispondi da qui: https://oa.zalo.me/chat?uid=${uid}&oaid=${OA_ID}`);
  if (told) lastHandoff.set(uid, Date.now());
  return told;
}
// La frase VERA da dire all'utente: "l'ho avvisato" solo se è successo.
const handoffLine = async (uid, text, lang) => handoffText(await alertOwner(uid, text), lang);
function handoffText(told, lang) {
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
  const arrived = Date.now();
  // Uno alla volta per persona: due messaggi di fila, due risposte in ordine.
  return enqueue("talk:" + uid, () => {
    const turns = chats[uid]?.turns || [], last = turns.at(-1), paused = assistantPaused(uid);
    // La stessa frase mandata mentre la risposta era in arrivo: l'ha già avuta.
    if (last?.by === "bot" && last.at > arrived && samePhrase(turns.at(-2)?.text, text)) return true;
    // Un "dạ" dopo una domanda in sospeso non prende il posto della domanda.
    if (paused && chats[uid]?.waiting && !needsAnswer(text)) return true;
    // Aspetta una risposta chi ha chiesto qualcosa, non chi ringrazia Yuri, e
    // non se Yuri ha scritto dopo che il messaggio era arrivato.
    const open = needsAnswer(text) && !turns.some((t) => t.by === "yuri" && t.at >= arrived);
    remember(uid, "user", text, { waiting: paused && (open || !!chats[uid]?.waiting) });
    if (paused) { console.log("assistant: in pausa, risponde una persona"); return true; }
    return answerLast(uid, lang);
  });
}

// Risponde all'ultimo messaggio in memoria. La stessa frase per la seconda
// volta riceve una domanda a scelta; alla terza si chiama Yuri; poi silenzio,
// perché una quarta risposta uguale non aiuta nessuno.
const ENGLISH = /\b(how|what|why|where|when|which|does|is|this|much|please)\b/i;
async function answerLast(uid, lang, { lateMinutes = 0 } = {}) {
  const chat = chats[uid], turn = chat.turns.at(-1), text = turn.text, book = books[zaloBookUid(uid)];
  const past = chat.turns.slice(0, -1).filter((t) => !t.skip);
  // Chi scrive in inglese legge in inglese anche le frasi fisse.
  if (ENGLISH.test(text) && foldVietnamese(text) === text.toLowerCase()) lang = "en";
  // Registrata una voce, la stessa domanda ha una risposta nuova: si riparte da uno.
  const lastEntry = Math.max(0, ...(book?.entries || []).map((e) => Date.parse(e.createdAt) || 0));
  const times = timesSaid(chat.turns.filter((t) => t.at > lastEntry));
  if (times > 3) {
    console.log("assistant: frase ripetuta, tocca a Yuri");
    if (!chat.told && (chat.told = await alertOwner(uid, text, { force: true }))) persistChat(uid);
    return true;
  }
  // Si ricorda solo ciò che è partito, e niente se intanto ha cancellato tutto.
  const say = async (reply, message = reply) => {
    termsAsked.take(uid);                            // un "ok" a questo messaggio non accetta i termini chiesti prima
    if ((await sendText(uid, message))?.ok && chats[uid] === chat) remember(uid, "bot", reply);
    return true;
  };
  if (times === 3) {
    chat.told = await alertOwner(uid, text, { force: true });
    return say(L(lang, "Xin lỗi bạn, mình vẫn chưa hiểu đúng ý câu này.\n\n", "Sorry, I still don't understand this one.\n\n") + handoffText(chat.told, lang));
  }
  const cur = quarterOf(new Date()).year, year = book ? viewPeriod(book.entries).year : cur;
  const t = book ? totals(book.entries, { year }) : null;
  const next = book && year < cur ? { year: cur, ...totals(book.entries, { year: cur }) } : null;
  const asking = () => YES_PENDING(uid) || photosLeft.has(uid), openQuestion = asking();   // "1" e "2" sono già presi
  const out = await assistant.answer(uid, text, {
    today: todayVN(), lang, linked: !!findAccountByZaloId(uid), repeated: times === 2, lateMinutes, openQuestion,
    snapshot: t && { entries: book.entries.length, year, revenue: t.revenue, expenses: t.expenses, next },
  }, past);
  if (!out) { turn.skip = true; persistChat(uid); }
  if (out?.silent || assistantPaused(uid)) return true;      // Yuri ha risposto mentre l'assistente pensava
  if (!out) return false;
  // Nel frattempo il libro ha fatto una domanda 1/2: la scelta numerata si
  // confonderebbe con quella. Ci pensa answerWaiting quando è chiusa.
  if (times === 2 && !openQuestion && asking()) { chat.waiting = true; persistChat(uid); return true; }
  const handoff = out.needsHuman ? await handoffLine(uid, text, lang) : "";
  return say(out.reply, decorate(out, { lang, handoff }));
}

// Finita la pausa, chi ha scritto e non ha avuto risposta da Yuri la riceve
// dall'assistente. Dopo mezza giornata no: sarebbe una risposta fuori tempo.
async function answerWaiting() {
  if (!assistantEnabled()) return;
  for (const uid of Object.keys(chats)) {
    // Con una domanda 1/2 del libro aperta si aspetta: le due risposte si confonderebbero.
    if (!chats[uid]?.waiting || assistantPaused(uid) || YES_PENDING(uid)) continue;
    await enqueue("talk:" + uid, async () => {
      const chat = chats[uid], since = Date.now() - (chat?.turns.at(-1)?.at || 0);
      if (!chat?.waiting || assistantPaused(uid)) return;
      delete chat.waiting;
      try {
        if (since > 12 * 60 * 60_000 || chat.turns.at(-1)?.by !== "user") return;
        const lang = books[zaloBookUid(uid)]?.profile?.lang || "vi";
        if (await answerLast(uid, lang, { lateMinutes: Math.max(1, Math.round(since / 60_000)) })) return;
        termsAsked.take(uid);
        await sendText(uid, await handoffLine(uid, chat.turns.at(-1).text, lang));
      } finally { persistChat(uid); }                // dopo, non prima: un riavvio qui non perde la domanda
    }).catch((e) => console.error("assistant waiting:", e.message));
  }
}

// ---- Conversazione su Zalo ---------------------------------------------------
// "xoá dữ liệu", "tôi muốn xoá hết", "xoá sổ": tutta la richiesta, non una voce.
const wantsWipe = (n) => /(^| )(xoa|delete)( |$)/.test(n) && !/\d|khoan/.test(n) && n.split(" ").length <= 8
  && (/ (du lieu|tai khoan|data|account)( |$)/.test(n) || /(^| )xoa (het|toan bo|tat ca|sach)( |$)/.test(n) || /(^| )xoa so( cua (toi|minh|em))?$/.test(n));

// In attesa dei termini: ciò che la persona voleva registrare, in ordine. Un
// giorno intero, perché "đồng ý" può arrivare la sera dopo la chiusura.
//   { items: [{ entry } | { photo } | { khai, ks }], left: quanti non ci stavano }
const pendingTerms = makePendingStore({ ttlMs: 24 * 60 * 60_000 });
const HELD_MAX = 20;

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

const heldText = (held, lang) => {
  const photos = held.items.filter((i) => i.photo).length;
  return [
    entriesPreview(held.items.filter((i) => i.entry).map((i) => i.entry), lang),
    ...held.items.filter((i) => i.khai).map((i) => `📥 ${i.khai.slice(0, 80)}`),
    photos ? L(lang, `📷 ${photos} ảnh hoá đơn`, `📷 ${photos} receipt photo${photos > 1 ? "s" : ""}`) : "",
    held.left ? L(lang, `(Mình chỉ giữ được ${HELD_MAX} khoản, còn ${held.left} khoản bạn gửi lại sau nhé.)`, `(I can hold ${HELD_MAX} items; please resend the other ${held.left} afterwards.)`) : "",
  ].filter(Boolean).join("\n");
};
const waitingText = (held, lang) => L(lang, "⏳ Còn chờ bạn trả lời ĐỒNG Ý để ghi:\n", "⏳ Waiting for your AGREE to record:\n") + heldText(held, lang) +
  L(lang, `\n\nĐiều khoản: ${TERMS_URL}\nKhông muốn ghi nữa thì trả lời KHÔNG.`, `\n\nTerms: ${TERMS_URL}\nReply NO to drop this.`);

// Mette da parte finché non accetta. I termini interi una volta sola; poi basta
// l'elenco di ciò che aspetta.
async function holdForTerms(uid, lang, items) {
  const before = pendingTerms.take(uid), held = before || { items: [], left: 0 };
  const room = HELD_MAX - held.items.length;
  held.items.push(...items.slice(0, room));
  held.left += Math.max(0, items.length - room);
  pendingTerms.put(uid, held);
  ask(uid, termsAsked, true);
  if (before) await sendText(uid, waitingText(held, lang));
  else await showTerms(uid, lang, heldText(held, lang));
}
async function showTerms(uid, lang, what) {
  ask(uid, termsAsked, true);
  termsShown.put(uid, true);
  await sendText(uid, termsText(lang, what));
}

// Termini accettati (qui o sul sito): si fa tutto ciò che aspettava.
async function flushHeld(uid, lang) {
  const held = pendingTerms.take(uid);
  if (!held) return false;
  // In ordine: il totale di un trimestre comprende le voci scritte prima, non
  // quelle dopo. Le voci di fila vanno insieme.
  while (held.items.length) {
    const other = held.items.findIndex((i) => !i.entry), run = other < 0 ? held.items.length : other;
    if (run && !(await recordZalo(uid, lang, held.items.slice(0, run).map((i) => i.entry)))) { pendingTerms.put(uid, held); return true; }
    const [i] = held.items.splice(0, run || 1);
    if (i.khai) await onKhai(uid, i.khai, i.ks, lang);
    if (i.photo) await onPhoto(uid, i.photo, lang);
  }
  return true;
}

// Registra una o più voci, o le mette in attesa dei termini. È l'unica strada
// da Zalo al libro: nessun ramo può saltare l'accettazione.
async function recordZalo(uid, lang, entries) {
  if (!termsAccepted(books[zaloBookUid(uid)])) { await holdForTerms(uid, lang, entries.map((entry) => ({ entry }))); return true; }
  // Durevole PRIMA della conferma: "✅ Đã ghi" si dice solo a voce su disco.
  const saved = await writeZaloEntries(uid, entries);
  if (!saved.ok) { await sendText(uid, saveFailText(lang)); return false; }
  sheetsQueue.touch(saved.uid);   // vista Sheets: push dopo la quiete
  // Prima voce di un uid non collegato → CTA claim UNA volta (spec).
  await sendText(uid, formatEntryMessage(entries, lang) + claimCtaFor(uid, saved.uid, lang));
  return true;
}

async function acceptTermsZalo(uid, lang) {
  const saved = await mutateBookDurable(zaloBookUid(uid), (b) => { b.profile.terms = termsRecord("zalo"); });
  if (!saved.ok) { termsAsked.put(uid, true); await sendText(uid, saveFailText(lang)); return; }
  if (await flushHeld(uid, lang)) return;
  // Dopo un riavvio ciò che aspettava non c'è più: "đã ghi nhận" da solo
  // sembrava dire che la voce era nel libro.
  await sendText(uid, L(lang, "✅ Cảm ơn bạn đã đồng ý. Khoản nào chưa thấy mình báo \"Đã ghi\" thì bạn gửi lại giúp mình nhé.\n\n",
    "✅ Thank you for agreeing. If you sent an entry and I haven't said \"Recorded\", please send it again.\n\n") + firstStepText(lang, { ask: assistantEnabled() }));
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

// La foto non si legge (colpa della foto), o il lettore non risponde (colpa
// nostra)? Non ogni 400 è una foto rotta: anche il credito finito lo è.
const badPhoto = (e) => /^(bad |no JSON)/.test(e.message)
  || /^anthropic 4\d\d: .*(could not process image|image (exceeds|dimensions|does not match)|invalid base64)/is.test(e.message);

async function onPhoto(uid, url, lang) {
  // Una nuova foto chiude le altre domande; le foto poco leggibili invece
  // restano in fila, e un "1" vale per quella di cui si è chiesto.
  const open = pendingMoney.take(uid) || pendingDeletes.take(uid)?.fresh, quarter = pendingKhai.take(uid);
  for (const q of [pendingDeletes, pendingTrade, pendingWipe]) q.take(uid);
  if (open?.amount || open?.list) await sendText(uid, notSaved(lang, open));      // "chi" e poi lo scontrino: è la risposta
  if (quarter) await sendText(uid, khaiNotSaved(lang, quarter));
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
  if (!termsAccepted(books[zaloBookUid(uid)])) return holdForTerms(uid, lang, [{ photo: url }]);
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
    const ours = !badPhoto(e);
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
    const left = photosLeft.take(uid), list = left || pendingPhotos.take(uid) || [];
    ask(uid, pendingPhotos, [...list, entry].slice(0, 10));
    await sendText(uid, left ? formatLowConfidenceMessage(left[0], lang) : list.length
      ? L(lang, "📷 Ảnh này mình cũng đọc chưa rõ. Bạn trả lời ảnh trước đã, rồi mình hỏi tiếp ảnh này nhé.", "📷 I'm not sure about this photo either. Answer the previous one first and I'll ask about this one next.")
      : formatLowConfidenceMessage(entry, lang));
    return;
  }
  await recordZalo(uid, lang, [entry]);
}

// Una domanda sola per volta, e la risposta la completa (completeMoney).
async function onMoney(uid, lang, money) {
  if (money.suggestions) {
    // Proposte che sono già voci complete: basta un sì, senza riscriverle.
    const list = money.suggestions.map((t) => parseMoneyCommand(t, { today: todayVN() }));
    const alternatives = new Set(list.map((m) => m?.amount)).size === 1 && list.length > 1;      // "thu 500k" o "chi 500k"?
    if (alternatives || !list.every((m) => m?.type && m.amount && !Object.keys(m).some((k) => k.startsWith("needs"))))
      return sendText(uid, suggestionText(money.suggestions, lang));
    ask(uid, pendingMoney, { list });
    return sendText(uid, L(lang, `Mình hiểu là:\n${entriesPreview(list.map((m) => makeEntry(m)), lang)}\n\nĐúng thì trả lời 1. Chưa đúng thì gõ lại giúp mình.`,
      `I understood:\n${entriesPreview(list.map((m) => makeEntry(m)), lang)}\n\nReply 1 if it's right, or type it again.`));
  }
  if (money.entries) return recordZalo(uid, lang, money.entries.map((m) => makeEntry(m)));
  if (!money.needsConfirm && !money.needsType && !money.needsAmount && !money.needsUnit && !money.needsDate)
    return recordZalo(uid, lang, [makeEntry(money)]);

  ask(uid, pendingMoney, money);
  const reply = (text) => sendText(uid, (money.again ? L(lang, "Mình chưa ghi gì nhé. ", "Nothing recorded yet. ") : "") + text);
  if (money.needsConfirm) return reply(L(lang,
    `Mình hiểu là:\n${entriesPreview([makeEntry(money)], lang)}\n\nĐúng thì trả lời 1. Chưa đúng thì gõ lại, ví dụ "chi 200k rau".`,
    `I understood:\n${entriesPreview([makeEntry(money)], lang)}\n\nReply 1 if it's right, or type it again, e.g. "chi 200k rau".`));
  if (money.needsType) return reply(L(lang,
    `${vndText(money.amount)} là tiền bán hay tiền mua?\n1. Thu (tiền bán)\n2. Chi (tiền mua)\nTrả lời 1 hoặc 2.`,
    `Is ${vndText(money.amount)} money in or out?\n1. Thu (in)\n2. Chi (out)\nReply 1 or 2.`));
  if (money.needsUnit) return reply(L(lang,
    `Bạn muốn ghi số nào?\n${money.options.map((o, i) => `${i + 1}. ${vndText(o)}`).join("\n")}\nTrả lời 1 hoặc 2.`,
    `Which amount?\n${money.options.map((o, i) => `${i + 1}. ${vndText(o)}`).join("\n")}\nReply 1 or 2.`));
  if (money.needsDate) return reply(L(lang,
    `Khoản ${vndText(money.amount)} là ngày nào? Trả lời ví dụ "22/12" hoặc "hôm qua".`,
    `What date was the ${vndText(money.amount)}? Reply e.g. "22/12" or "hôm qua".`));
  // "xị": ambiguo per regione (vedi src/amount.js) → si chiede il numero.
  if (money.ambiguousUnit) return reply(L(lang,
    `Mỗi vùng hiểu "xị" khác nhau (10 nghìn hay 100 nghìn). Bạn gõ số cụ thể nhé, ví dụ 20k hoặc 200k.`,
    `"xị" means 10 nghìn or 100 nghìn depending on the region. Please type the number, e.g. 20k or 200k.`));
  return reply(L(lang,
    `Bạn ${money.type === "thu" ? "bán được" : "chi"} bao nhiêu? Gõ số tiền, ví dụ 500k hoặc 2tr4.`,
    `How much ${money.type === "thu" ? "came in" : "went out"}? Type the amount, e.g. 500k or 2tr4.`));
}

// Dopo ogni risposta: se restano foto da chiarire e nessuna altra domanda è
// aperta, si richiede della prima. Dopo due volte senza risposta si lascia.
// photoRetype: prima di questa se n'è scartata una, che si riscrive a mano.
const photoAsks = new WeakMap(), photoRetype = new WeakSet();
async function onText(uid, rawText) {
  await answerText(uid, rawText);
  const photos = photosLeft.take(uid);
  if (!photos) return;
  if (YES_PENDING(uid)) { photosLeft.put(uid, photos); return; }
  const lang = books[zaloBookUid(uid)]?.profile?.lang || "vi", times = (photoAsks.get(photos[0]) || 0) + 1;
  if (times > 2) {
    const list = photos.map((p) => vndText(p.amount)).join(", ");
    await sendText(uid, L(lang, `📷 Ảnh lúc nãy mình chưa ghi: ${list}. Khi nào cần, bạn gửi lại nhé.`, `📷 Not recorded from your earlier photos: ${list}. Send them again whenever you like.`));
    return;
  }
  photoAsks.set(photos[0], times);
  ask(uid, pendingPhotos, photos);
  await sendText(uid, formatLowConfidenceMessage(photos[0], lang));
}

async function answerText(uid, rawText) {
  const bookUid = zaloBookUid(uid);          // account collegato o libro Zalo
  const lang = books[bookUid]?.profile?.lang || "vi";
  const n = normalize(rawText);
  const now = new Date();

  const openQ = YES_PENDING(uid), agrees = isAgreement(rawText);
  const yes = saidYes(rawText) || (openQ && agrees), no = saidNo(rawText);
  const askedTerms = termsAsked.take(uid);

  // -3) "xoá dữ liệu": un diritto di chi ci dà i suoi dati, con doppio sì.
  if (pendingWipe.take(uid)) {
    if (/^xoa het( (di|nhe|nha|a|luon|giup|minh|em))*$/.test(n)) return wipeZalo(uid, lang);
    if (no) { await sendText(uid, L(lang, "Ok, mình giữ nguyên sổ của bạn.", "OK, your book stays as it is.")); return; }
    if (yes) {
      ask(uid, pendingWipe, true);
      await sendText(uid, L(lang, "Để xoá thật, bạn trả lời đúng hai chữ: XOÁ HẾT", "To really delete it, reply with exactly: XOÁ HẾT"));
      return;
    }
  }
  if (wantsWipe(n)) {
    if (findAccountByZaloId(uid)) {
      await sendText(uid, L(lang, "Sổ của bạn đã gắn với tài khoản web. Bạn vào sosach.com.vn → Tài khoản → \"Xoá tài khoản và dữ liệu\" nhé.",
        "Your book is tied to a web account. Go to sosach.com.vn → Account → \"Delete account and data\"."));
      return;
    }
    ask(uid, pendingWipe, true);
    await sendText(uid, L(lang, "Bạn muốn xoá TOÀN BỘ sổ trên Sổ Sạch? Xoá rồi không lấy lại được. Trả lời XOÁ HẾT để xoá, hoặc bỏ qua tin này.",
      "Delete your ENTIRE book from Sổ Sạch? This cannot be undone. Reply XOÁ HẾT to delete, or ignore this message."));
    return;
  }

  // -2) Termini. Un sì generico vale solo se l'ultima domanda era quella.
  const accepted = termsAccepted(books[bookUid]), total = parseQuarterTotal(rawText, quarterOf(now)), fix = total ? null : parseCorrection(rawText);
  // una correzione senza importo vecchio riguarda la domanda aperta, non il libro
  const wrong = fix && !fix.old && !fix.unclear;
  if (pendingTerms.has(uid)) {
    const refuses = /(^| )(khong|ko|k|chua) dong y|disagree|not agree/.test(n), open = YES_PENDING(uid);
    if (refuses || (no && !open)) {
      pendingTerms.take(uid);
      await sendText(uid, L(lang, "Ok, mình không ghi gì cả. Khi nào muốn ghi, bạn gõ lại nhé.", "OK, nothing was recorded. Type it again whenever you like."));
      return;
    }
    if (!open && !accepted && (fix || matchCommand(rawText) === "fix")) return fixHeld(uid, lang, fix);
  }
  if (!accepted) {
    // Il sì conta solo dopo il testo: scritto a freddo, prima si mostra.
    if ((agrees && !openQ) || (askedTerms && yes)) return termsShown.has(uid) ? acceptTermsZalo(uid, lang) : showTerms(uid, lang);
  } else {
    const did = await flushHeld(uid, lang);        // accettati sul sito nel frattempo
    if (did && (yes || isAgreement(rawText))) return;
    if (isAgreement(rawText) && !YES_PENDING(uid)) {
      await sendText(uid, L(lang, "✅ Bạn đã đồng ý rồi, cứ ghi tiếp nhé. Ví dụ: \"thu 500k\".", "✅ You have already agreed. Go ahead, e.g. \"thu 500k\"."));
      return;
    }
  }

  // -1) "sửa" ha chiesto conferma: solo un sì entro 10 minuti cambia il libro.
  const change = pendingDeletes.take(uid);
  if (change) {
    if (yes || (n === "xoa" && !change.edit)) return applyFix(uid, lang, change);
    if (no) { await sendText(uid, L(lang, "Ok, mình giữ nguyên, chưa xoá gì.", "OK, nothing was changed or deleted.")); return; }
    if (change.fresh && /^(2|(khoan )?moi)$/.test(n)) return onMoney(uid, lang, change.fresh);
    if (change.fresh) await sendText(uid, notSaved(lang, change.fresh));
    if (!change.edit) {
      // "sửa" e poi il numero giusto: sostituisce, o è una voce in più? Si chiede.
      const m = parseMoneyCommand(rawText, { today: todayVN() });
      if (m?.amount && !m.entries && !m.needsUnit && !m.needsConfirm && !m.needsDate)
        return askFix(uid, lang, { id: change.entryId, amount: m.amount, type: m.type, fresh: m.type ? m : null });
    }
  }

  // 0) Foto poco leggibili: si risponde alla prima, poi si chiede della seguente.
  const photos = pendingPhotos.take(uid);
  if (photos?.length) {
    const [first, ...rest] = photos;
    if (wrong && fix.amount) {                     // "sửa thành 300k": la foto, con l'importo giusto
      if (rest.length) photosLeft.put(uid, rest);
      return onMoney(uid, lang, { type: fix.type || first.type, amount: fix.amount, date: first.date, description: first.description, needsConfirm: true });
    }
    const keep = yes || /^(ok |da |u )?(luu|dung rui)( (di|nhe|nha|a|lai|giup|ban|minh|em))*$/.test(n);
    if (keep || n === "2" || n === "3" || no || wrong) {
      if (rest.length) photosLeft.put(uid, rest);
      if (rest.length && !keep) photoRetype.add(rest[0]);
      if (keep) await recordZalo(uid, lang, [first]);
      else await sendText(uid, n === "2"
        ? L(lang, "👍 Bạn chụp lại rõ hơn rồi gửi vào đây nhé.", "👍 Take a clearer photo and send it here.")
        : L(lang, "Mình bỏ ảnh đó. Bạn gõ giúp mình: \"thu 2tr4\" nếu là tiền bán, \"chi 500k\" nếu là tiền mua.",
          "I dropped that photo. Type it instead: \"thu 2tr4\" for money in, \"chi 500k\" for money out."));
      return;
    }
    // Altro messaggio: si esegue, poi la fila riprende (onText). Una voce chiara
    // dello stesso tipo, o dello stesso importo, è la terza opzione: sostituisce
    // la prima foto. Non se riscrive a mano quella appena scartata.
    const m = parseMoneyCommand(rawText, { today: todayVN() });
    const typed = m?.type && m.amount && !Object.keys(m).some((k) => k.startsWith("needs")) && !asksSomething(rawText, m);
    const closes = typed && (m.amount === first.amount || (m.type === first.type && !photoRetype.has(first)));
    if (typed) photoRetype.delete(first);
    const left = closes ? rest : photos;
    if (left.length) photosLeft.put(uid, left);
    if (closes && m.amount !== first.amount) await sendText(uid, L(lang, `📷 Mình bỏ ảnh ${vndText(first.amount)} vì bạn đã gõ số khác. Nếu là khoản riêng thì gõ "${first.type} ${shortAmount(first.amount)}".`,
      `📷 I dropped the ${vndText(first.amount)} photo because you typed another amount. If it is a separate entry, type "${first.type} ${shortAmount(first.amount)}".`));
  }

  // 0b) Un trimestre scritto senza "khai", e il mestiere.
  const quarterTotal = pendingKhai.take(uid);
  if (quarterTotal) {
    const t = quarterTotal.total;
    if (yes) return onKhai(uid, quarterTotal.text, [t], lang);
    if (no || (wrong && !fix.amount)) { await sendText(uid, L(lang, "Ok, mình không ghi.", "OK, nothing recorded.")); return; }
    if (wrong) {
      const side = fix.type || fix.side || (t.revenue === null ? "chi" : "thu"), both = t.revenue !== null && t.hasChi;
      // un lato solo, e la correzione nomina l'altro: lo sostituisce
      return askQuarter(uid, lang, side === "chi" ? { ...t, revenue: both ? t.revenue : null, expenses: fix.amount, hasChi: true }
        : { ...t, revenue: fix.amount, expenses: both ? t.expenses : 0, hasChi: both });
    }
    const next = total ? [total] : parseKhaiList(rawText);        // lo stesso trimestre riscritto non è un'altra cosa
    if (!next?.some?.((k) => k.q === t.q && khaiYear(k, now) === t.year)) await sendText(uid, khaiNotSaved(lang, quarterTotal));
  }
  const trade = pendingTrade.take(uid), named = /^(?:doi )?nganh(?: nghe)?(?: ([1-3]))?$/.exec(n);
  const left = named && pendingMoney.take(uid);
  if (left) await sendText(uid, notSaved(lang, left));
  if (named && !named[1]) { ask(uid, pendingTrade, {}); await sendText(uid, tradeQuestion(lang)); return; }
  if (named || (trade && /^[1-3]$/.test(n))) return setTrade(uid, lang, Number(named?.[1] || n), trade?.period);

  // 0c) Il bot aveva chiesto thu/chi, l'importo o la data: questa è la risposta?
  const partial = pendingMoney.take(uid);
  if (partial) {
    if (no || (wrong && (!fix.amount || partial.list))) { await sendText(uid, L(lang, "Ok, mình không ghi.", "OK, nothing recorded.") + (wrong ? L(lang, " Bạn gõ lại giúp mình nhé.", " Please type it again.") : "")); return; }
    if (wrong) {
      const { again, options, needsUnit, needsAmount, needsType, needsConfirm, ...rest } = partial, type = fix.type || partial.type;
      return onMoney(uid, lang, { ...rest, amount: fix.amount, ...(type ? { type, ...(rest.needsDate ? {} : { needsConfirm: true }) } : { needsType: true }) });
    }
    if (partial.list) { if (yes) return recordZalo(uid, lang, partial.list.map((m) => makeEntry(m))); }
    else {
      const { again, ...open } = partial, today = todayVN();
      const other = /^(?:không|khong|ko|sai)(?: phải| phai| rồi| roi)?[\s,.:]+(.+)$/i.exec(rawText);     // "không phải, 2 triệu"
      const amount = other && open.needsConfirm && parseAmount(other[1].replace(/^(mà )?là\s+/i, ""));
      const side = open.needsType && (n === "1" || (lang === "en" && /^(money )?in$|^income$/.test(n)) ? "thu" : n === "2" || (lang === "en" && /^(money )?out$|^expense$/.test(n)) ? "chi" : null);
      const said = side || (open.needsConfirm && yes ? "1" : rawText);
      const done = amount ? { ...open, amount } : completeMoney(open, said, { today })
        // "tiền điện": è ciò che si è pagato; "tiền bán cà phê": un incasso
        || (open.needsType && moneyLead(rawText) ? completeMoney(open, `${moneyLead(rawText)} ${rawText}`, { today }) : null);
      if (done) return onMoney(uid, lang, done);
    }
    // Il messaggio è un'altra cosa: ciò che si chiedeva non è nel libro, e si dice.
    // Riscrivere per intero ciò che si chiedeva ("thu", poi "thu 500k") invece no.
    const m = parseMoneyCommand(rawText, { today: todayVN() }), said = m && (m.entries || [m]).map((x) => x.amount);
    const dropped = said && (partial.list ? partial.list.some((x) => !said.includes(x.amount))
      : partial.ambiguousUnit ? !(m.entries || [m]).some((x) => x.type === partial.type)   // "5 xị": l'importo c'era, ma non un numero
      : partial.amount && ![partial.amount, ...(partial.options || [])].some((x) => said.includes(x)));
    if (matchCommand(rawText) || parsePeriod(rawText, quarterOf(now)) || parseKhaiList(rawText) || wantsJoin(rawText) || dropped) await sendText(uid, notSaved(lang, partial));
  }

  // 1) Codice di collegamento valido? PRIMA di tutto il resto, fuzzy compreso.
  //    "5E8 B34" e "mã 5E8B34" sono lo stesso codice.
  const code = rawText.normalize("NFC").toUpperCase().replace(/^(MÃ|MA|CODE)[\s:]+/, "").replace(/[\s-]/g, "");
  const linkRes = /^[A-Z0-9]{6}$/.test(code) ? consumeLinkCode(code, uid) : null;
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
  const khai = parseKhaiList(rawText);
  const period = khai ? null : parsePeriod(rawText, cur);
  const money = khai || period || fix ? null : parseMoneyCommand(rawText, { today: todayVN() });
  const cmd = period?.cmd || matchCommand(rawText) || (khai || money || fix ? null : matchCommandFuzzy(rawText));
  const entries = books[bookUid]?.entries || [];

  if (cmd === "fix" || fix) return askFix(uid, lang, fix || {});

  if (khai || cmd === "khai") return onKhai(uid, rawText, khai || { help: true }, lang);

  // "quý 1 thu 360tr" è il totale di un trimestre, "tháng 8 bán được 45tr" di un
  // mese: registrati con la data di oggi finivano nel trimestre sbagliato.
  if (total) return askQuarter(uid, lang, { ...total, year: khaiYear(total, now) });
  const span = money?.type === "thu" || money?.needsType || money?.suggestions?.some((x) => x.startsWith("thu ")) ? totalOf(rawText) : null;
  if (span && span !== Number(todayVN(now).slice(5, 7))) {
    const q = span === "year" ? 1 : Math.ceil(span / 3), y = khaiYear({ q }, now);
    await sendText(uid, L(lang, `Mình chưa ghi. Số của cả tháng hay cả năm thì khai theo quý nhé, ví dụ:\nkhai quý ${q}/${y} thu 360tr`,
      `Nothing recorded. Totals for a month or a year are declared by quarter, e.g.:\nkhai quý ${q}/${y} thu 360tr`));
    return;
  }

  if (!money && !cmd && wantsJoin(rawText)) {
    await sendText(uid, L(lang, "Bạn đăng ký danh sách chờ ở đây nhé:\nhttps://sosach.com.vn/dang-ky.html\n\nTrong lúc chờ, bạn dùng thử luôn được: bán được thì nhắn ví dụ \"thu 500k\".",
      "Join the waiting list here:\nhttps://sosach.com.vn/dang-ky.html\n\nMeanwhile you can already try it: after a sale, send for example \"thu 500k\"."));
    return;
  }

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
    const d = buildDeclaration(books[bookUid], { ...p, now });
    if (d.kind === "quarterly" && d.taxKnown && !d.categoryChosen) ask(uid, pendingTrade, { period: p });
    await sendText(uid, formatQuarterMessage(d, lang) +
      (past ? L(lang, `\nQuý mới: gõ "quý ${cur.q}/${cur.year}".`, `\nNew quarter: type "quarter ${cur.q} ${cur.year}".`) : "") +
      claimReminderFor(uid, lang));
    return;
  }

  if (cmd === "menu") {
    await sendText(uid, menuText({ linked: !!findAccountByZaloId(uid), lang }) + (entries.length ? claimReminderFor(uid, lang) : ""));
    return;
  }

  if (money) {
    // "mình bán quần áo" mentre risponde Yuri: è la risposta a Yuri, non una
    // vendita di cui chiedere l'importo.
    if (money.needsAmount && !money.ambiguousUnit && !partial && !/^(ghi |hom nay |hom qua )?(thu|chi)( |$)/.test(n) && assistantPaused(uid) && await assistantReplied(uid, rawText, lang)) return;
    // Una DOMANDA non diventa mai una voce ("bán 500k có phải đóng thuế
    // không?"): risponde l'assistente, o si ripropone il comando.
    if (!asksSomething(rawText, money)) return onMoney(uid, lang, money);
    if (await assistantReplied(uid, rawText, lang)) return;
    if (money.amount && money.type) { await sendText(uid, suggestionText([`${money.type} ${money.amount}`], lang)); return; }
  } else {
    if (partial && !partial.again && !partial.list && n.split(" ").length <= 6 && !looksLikeQuestion(rawText))
      return onMoney(uid, lang, { ...partial, again: true });      // la risposta non si capisce: si richiede una volta
    if (/^(?=.*\d)(?=.*[A-Z])[A-HJ-NP-Z2-9]{6}$/.test(code)) {
      await sendText(uid, L(lang, "Mã này không đúng hoặc đã hết hạn (15 phút). Bạn vào Tài khoản trên sosach.com.vn lấy mã mới rồi gửi lại nhé.",
        "This code is wrong or has expired (15 minutes). Get a new one under Account on sosach.com.vn and send it here."));
      return;
    }
    const suggestions = suggestCommands(rawText, lang);
    if (suggestions.length) { await sendText(uid, suggestionText(suggestions, lang)); return; }
    if (await assistantReplied(uid, rawText, lang)) return;
  }
  // Niente di riconosciuto e niente assistente: a libro vuoto un esempio da
  // copiare, altrimenti il menu. La seconda volta di fila non si ripete il muro.
  const again = Date.now() - (lastFallback.get(uid) || 0) < 10 * 60_000;
  if (lastFallback.size > 5000) lastFallback.clear();
  lastFallback.set(uid, Date.now());
  if (again) {
    await sendText(uid, L(lang, "Mình chưa hiểu tin này. Bạn gõ \"menu\" để xem các lệnh.\n", "I didn't understand that. Type \"menu\" for the commands.\n") + await handoffLine(uid, rawText, lang));
    return;
  }
  await sendText(uid, entries.length ? menuText({ linked: !!findAccountByZaloId(uid), lang }) : emptyBookText(uid, lang));
}
// Un importo chiesto e mai confermato non sparisce in silenzio. "thu 2" non ha
// ancora un importo: "2đ" non l'ha scritto nessuno.
const shortAmount = (n) => (n % 1000 ? n : n / 1000 + "k");
function notSaved(lang, m) {
  if (!m.amount || m.needsUnit) return L(lang, "Khoản lúc nãy mình chưa ghi. Muốn ghi thì bạn gõ lại nhé.", "The earlier entry is not recorded. Type it again to record it.");
  const how = (m.type ? [m.type] : ["thu", "chi"]).map((t) => `"${t} ${shortAmount(m.amount)}"`);
  return L(lang, `Khoản ${vndText(m.amount)} lúc nãy mình chưa ghi. Muốn ghi thì gõ ${how.join(" hoặc ")}.`, `The ${vndText(m.amount)} from before is not recorded. To record it, type ${how.join(" or ")}.`);
}

// Si propone di riscriverlo come totale: "khai" si sommerebbe al libro.
const khaiNotSaved = (lang, { total: t, text }) => L(lang, `Số của cả quý ${t.q}/${t.year} lúc nãy mình chưa ghi. Muốn ghi thì gõ "${text}".`,
  `The Q${t.q}/${t.year} total from before is not recorded. To record it, type "${text}".`);

// "quý 4 thu 240tr" è il TOTALE del trimestre: ciò che il libro ha già si
// toglie, sommarlo raddoppiava i ricavi. Si propone solo la differenza, e la si
// ricalcola quando si scrive (onKhai): nel frattempo il libro può cambiare.
function quarterSides(uid, lang, k) {
  const book = books[zaloBookUid(uid)] || { entries: [] }, was = openingOf(book, k.year)[k.q];
  const live = totals(book.entries.filter((e) => e.provenance !== "declared"), { year: k.year, q: k.q });
  const name = L(lang, `quý ${k.q}/${k.year}`, `Q${k.q}/${k.year}`);
  const sides = [["revenue", "thu", "in", k.revenue !== null], ["expenses", "chi", "out", k.hasChi]].filter((x) => x[3])
    .map(([key, vi, en]) => ({ key, cmd: vi, word: L(lang, vi, en), said: k[key], live: live[key], add: k[key] - live[key], now: live[key] + (was?.[key] || 0) }));
  const line = (key, list = sides) => list.map((x) => `${x.word} ${vndText(x[key])}`).join(", ");
  return { name, sides, line, todo: sides.filter((x) => x.add >= 0 && x.said !== x.now),
    full: L(lang, `Mình chưa ghi gì thêm: sổ ${name} đã có ${line("now")}.`, `Nothing added: the ${name} book already has ${line("now")}.`) };
}
async function askQuarter(uid, lang, k) {
  const { name, sides, line, todo, full } = quarterSides(uid, lang, k), some = sides.some((x) => x.live);
  if (!todo.length) { await sendText(uid, full); return; }
  ask(uid, pendingKhai, { total: { ...k, whole: true }, text: `quý ${k.q}/${k.year} ${sides.map((x) => `${x.cmd} ${vndText(x.said)}`).join(" ")}` });
  await sendText(uid, L(lang, `Đây là tổng cả ${name}: ${line("said")}?\n`, `Is this the total for ${name}: ${line("said")}?\n`) + (some
    ? L(lang, `Trong sổ đã có ${line("live")}. Đúng thì trả lời 1, mình ghi thêm ${line("add", todo)} là số tự khai.`, `The book already has ${line("live")}. Reply 1 and I'll add ${line("add", todo)} as self-declared.`)
    : L(lang, "Đúng thì trả lời 1, mình ghi là số tự khai của quý đó.", "Reply 1 and I'll record it as that quarter's self-declared figure.")));
}
const lastFallback = new Map();
// Libro vuoto: o c'è una voce che aspetta "đồng ý", o serve un primo esempio.
function emptyBookText(uid, lang) {
  const held = pendingTerms.take(uid);
  if (!held) return firstStepText(lang, { ask: assistantEnabled() });
  pendingTerms.put(uid, held);
  ask(uid, termsAsked, true);
  return waitingText(held, lang);
}
const YES_PENDING = (uid) => QUESTIONS.some((q) => q !== termsAsked && q.has(uid));

async function wipeZalo(uid, lang) {
  if (findAccountByZaloId(uid)) return;             // collegato nel frattempo: si cancella dal sito
  // Nella coda della persona: una risposta in arrivo non riscrive ciò che si cancella.
  try { await enqueue("talk:" + uid, () => removeChat(uid)); await removeBook("zalo:" + uid); }
  catch (e) {
    console.error("wipe:", e.message);
    await sendText(uid, L(lang, "⚠️ Mình chưa xoá được, sổ của bạn vẫn còn nguyên. Bạn thử lại sau một phút nhé.", "⚠️ I couldn't delete it; your book is still there. Please try again in a minute."));
    return;
  }
  [pendingTerms, photosLeft, ...QUESTIONS].forEach((q) => q.take(uid));
  await sendText(uid, L(lang, "✅ Mình đã xoá toàn bộ sổ của bạn trên Sổ Sạch. Tin nhắn trong khung chat này do Zalo lưu, bạn tự xoá trên máy nhé.",
    "✅ I've deleted your whole book from Sổ Sạch. The messages in this chat are kept by Zalo; delete them on your phone."));
}

// ---- Correggere una voce ----------------------------------------------------
// Il tipo cambia: anche le parole di ripiego ("Khách lẻ", "Bán hàng") cambiano.
function edited(e, { amount, type }) {
  const base = makeEntry({ type: type || e.type, amount });
  return type && type !== e.type
    ? { ...e, type, amount, counterparty: e.counterparty === "Khách lẻ" ? base.counterparty : e.counterparty, description: ["Bán hàng", "Mua hàng, chi phí"].includes(e.description) ? base.description : e.description }
    : { ...e, amount };
}

// Voce ancora in attesa dei termini: si corregge o si toglie lì.
async function fixHeld(uid, lang, fix) {
  const held = pendingTerms.take(uid);
  const i = fix?.old ? held.items.findLastIndex((x) => x.entry?.amount === fix.old)
    : fix?.amount ? held.items.findLastIndex((x) => !x.photo) : held.items.length - 1;
  const item = held.items[i];
  if (!item || fix?.unclear || (fix?.amount && !item.entry)) {
    pendingTerms.put(uid, held);
    ask(uid, termsAsked, true);
    await sendText(uid, L(lang, "Mình chưa đổi gì.\n", "Nothing changed.\n") + waitingText(held, lang));
    return;
  }
  if (fix?.amount) held.items[i] = { entry: edited(item.entry, fix) };
  else held.items.splice(i, 1);
  if (!held.items.length) {
    await sendText(uid, L(lang, "Ok, mình bỏ khoản đó, chưa ghi gì. Bạn gõ lại số đúng nhé.", "OK, dropped; nothing was recorded. Type the right amount."));
    return;
  }
  pendingTerms.put(uid, held);
  ask(uid, termsAsked, true);
  await sendText(uid, (fix?.amount ? "" : L(lang, "Mình bỏ: ", "Dropped: ") + heldText({ items: [item], left: 0 }, lang) + "\n\n") + waitingText(held, lang));
}

// "sửa": mostra la voce e chiede. NIENTE cambia senza un sì.
async function askFix(uid, lang, { id, old, amount, type, unclear, fresh } = {}) {
  const entries = books[zaloBookUid(uid)]?.entries || [];
  const i = id ? entries.findIndex((e) => e.id === id)
    : old ? entries.findLastIndex((e) => e.amount === old && e.provenance !== "declared") : latestCorrectable(entries);
  if (i === -1) {
    await sendText(uid, old && entries.length ? L(lang, `Mình không thấy khoản ${vndText(old)} nào trong sổ. Gõ "sửa" để xem khoản vừa ghi.`, `I can't find an entry of ${vndText(old)}. Type "undo" to see the latest one.`)
      : entries.length ? L(lang, `Sổ chỉ có số tự khai. Muốn chỉnh, gõ "khai" để xem cách khai lại.`, `The book only holds self-declared figures. Type "khai" to see how to redeclare.`)
        : emptyBookText(uid, lang));
    return;
  }
  const e = entries[i];
  if (unclear) {
    await sendText(uid, L(lang, `Khoản vừa ghi là:\n${entriesPreview([e], lang)}\n\nGõ "sửa thành 500k" để sửa số tiền, hoặc "xoá" để bỏ khoản này.`,
      `The latest entry is:\n${entriesPreview([e], lang)}\n\nType "sửa thành 500k" to change the amount, or "undo" to delete it.`));
    return;
  }
  if (!amount) {
    ask(uid, pendingDeletes, { entryId: e.id });
    await sendText(uid, L(lang, old ? "Xoá khoản này?\n" : "Xoá khoản vừa ghi này?\n", "Delete this entry?\n") + entriesPreview([e], lang) +
      L(lang, `\n\nTrả lời "1" để xoá, hoặc gõ số đúng để sửa. Bỏ qua thì giữ nguyên.`, `\n\nReply "1" to delete, or type the right amount to change it. Ignore this to keep it.`));
    return;
  }
  const next = edited(e, { amount, type });
  ask(uid, pendingDeletes, { entryId: e.id, edit: { amount: next.amount, type: next.type, counterparty: next.counterparty, description: next.description }, fresh });
  await sendText(uid, L(lang, "Sửa khoản này?\n", "Change this entry?\n") + entriesPreview([e], lang) + "\n→ " + entriesPreview([next], lang) +
    L(lang, "\n\nTrả lời 1 để sửa." + (fresh ? " Trả lời 2 nếu đây là một khoản mới." : " Bỏ qua thì giữ nguyên."),
      "\n\nReply 1 to change it." + (fresh ? " Reply 2 if this is a new entry." : " Ignore this to keep it.")));
}

async function applyFix(uid, lang, { entryId, edit }) {
  const bookUid = zaloBookUid(uid);
  // Ricerca e modifica DENTRO la mutazione: atomiche rispetto alla coda.
  const saved = await mutateBookDurable(bookUid, (b) => {
    const idx = b.entries.findIndex((e) => e.id === entryId);
    if (idx === -1) return null;
    // l'importo ora viene da chi scrive, non più dalla foto
    return edit ? Object.assign(b.entries[idx], edit, { provenance: "manual" }) : b.entries.splice(idx, 1)[0];
  });
  if (!saved.ok) { await sendText(uid, saveFailText(lang)); return; }
  if (!saved.result) {
    await sendText(uid, L(lang, "Khoản đó không còn trong sổ nữa.", "That entry is no longer in the book."));
    return;
  }
  sheetsQueue.touch(bookUid);
  await sendText(uid, edit
    ? L(lang, "✏️ Đã sửa:\n", "✏️ Changed:\n") + entriesPreview([saved.result], lang)
    : L(lang, "🗑️ Đã xoá:\n", "🗑️ Deleted:\n") + entriesPreview([saved.result], lang) + L(lang, "\n\nBạn gửi lại ảnh hoặc gõ lại số đúng nhé.", "\n\nSend the photo again or type the right amount."));
}

// Il mestiere scelto su Zalo: l'aliquota dipende da questo.
async function setTrade(uid, lang, k, period) {
  const bookUid = zaloBookUid(uid), key = Object.keys(CATEGORIES)[k - 1], c = CATEGORIES[key];
  const saved = await mutateBookDurable(bookUid, (b) => { b.profile.category = key; b.profile.categoryAt = new Date().toISOString(); });
  if (!saved.ok) { await sendText(uid, saveFailText(lang)); return; }
  sheetsQueue.touch(bookUid);
  await sendText(uid, L(lang, `✅ Ngành: ${c.vi}. Muốn đổi thì gõ "ngành".`, `✅ Trade: ${c.en}. To change it, type "ngành".`) +
    (period ? "\n\n" + formatQuarterMessage(buildDeclaration(books[bookUid], { ...period, now: new Date() }), lang) : ""));
}

// "khai": saldi dei trimestri prima di usare Sổ Sạch. Resta in vietnamita
// anche col profilo inglese: è sintassi fiscale vietnamita per scelta.
// Da gennaio a marzo "khai quý 4" vuol dire quello appena finito; a gennaio
// anche "khai quý 1": si sta chiudendo l'anno prima, il nuovo è appena nato.
function khaiYear(k, now = new Date()) {
  if (k.year) return k.year;
  const cur = quarterOf(now), january = todayVN(now).slice(5, 7) === "01";
  return cur.q === 1 && (k.q > 1 || january) ? cur.year - 1 : cur.year;
}
async function onKhai(uid, rawText, ks, lang) {
  const now = new Date(), cur = quarterOf(now);
  if (ks.help) {
    const Y = duePeriod(now).year;
    await sendText(uid, (ks.unit
      ? `🤔 ${ks.unit} triệu hay ${ks.unit} nghìn? Mình chưa ghi gì. Bạn gõ lại kèm đơn vị nhé, ví dụ "thu ${ks.unit}tr".\n\n` : "") +
      `📥 Khai thu chi các quý trước\n\nBạn đã bán hàng từ trước khi dùng Sổ Sạch? Thêm số các quý trước thì tổng cả năm mới đúng.\n\n` +
      `Cách gõ (mỗi quý một dòng):\n• khai quý 1/${Y} thu 360tr\n• khai quý ${cur.q === 1 && Y === cur.year ? `4/${Y - 1}` : `2/${Y}`} thu 360tr chi 90tr\n• khai quý 1/${Y} thu 0: quý đó chưa bán hàng\n\n` +
      `Gõ lại cùng một quý thì số mới thay số cũ. Quý đang có khoản trong sổ thì chỉ khai phần chưa ghi. Số tự khai được ghi riêng (chưa có chứng từ).`);
    return;
  }
  if (!termsAccepted(books[zaloBookUid(uid)])) return holdForTerms(uid, lang, [{ khai: rawText, ks }]);
  let kept = "";
  if (ks[0].whole) {                              // totale del trimestre: si scrive solo ciò che manca al libro
    const { q, year } = ks[0], { sides, line, todo, full } = quarterSides(uid, lang, ks[0]), more = sides.filter((x) => x.add < 0);
    if (!todo.length) { await sendText(uid, full); return; }
    const by = Object.fromEntries(todo.map((x) => [x.key, x.add]));
    ks = [{ q, year, revenue: by.revenue ?? null, expenses: by.expenses || 0, hasChi: by.expenses !== undefined }];
    if (more.length) kept = L(lang, `\nTrong sổ đã có ${line("live", more)}, nhiều hơn số bạn gõ: mình giữ nguyên.`, `\nThe book already has ${line("live", more)}, more than you typed: I left it as it is.`);
  }
  const list = ks.map((k) => ({ ...k, year: khaiYear(k, now) }));
  const wrong = list.find((k) => ![1, 2, 3, 4].includes(k.q) || k.year < FIRST_TAX_YEAR || k.year > cur.year || (k.year === cur.year && k.q > cur.q));
  if (wrong) {
    await sendText(uid, `⛔ Chưa ghi được số tự khai.\n` + (![1, 2, 3, 4].includes(wrong.q) ? `Quý phải từ 1 đến 4 (bạn gõ quý ${wrong.q}).`
      : wrong.year < FIRST_TAX_YEAR ? `Năm ${wrong.year} áp dụng quy định cũ, Sổ Sạch chỉ tính từ năm ${FIRST_TAX_YEAR}.`
        : `Quý ${wrong.q}/${wrong.year} chưa tới: chỉ khai được các quý đã qua hoặc quý hiện tại.`));
    return;
  }
  const bookUid = zaloBookUid(uid);
  let saved;
  try {
    // Un rifiuto lancia RefuseMutation → rollback: la memoria dice lo stesso
    // che dice il messaggio.
    saved = await mutateBookDurable(bookUid, (b) => list.map((k) => {
      const was = openingOf(b, k.year)[k.q];
      const zero = k.revenue === null && b.entries.find((e) => e.id === openingId(k.year, k.q, "thu") && !e.amount);
      // Ciò che non si nomina resta com'era: correggere il thu non cancella il chi.
      const revenue = k.revenue ?? (was && (was.revenue || was.noSales) ? was.revenue : "");
      const expenses = k.hasChi ? k.expenses : was?.expenses || 0;
      const r = applyOpening(b, { year: k.year, quarters: { [k.q]: { revenue, expenses } } }, todayVN(now));
      if (r.error || r.skipped?.length) throw new RefuseMutation(r);
      if (zero) b.entries.find((e) => e.id === zero.id).date = zero.date;   // non l'ha ridetto: vale fino al giorno di prima
      const said = openingOf(b, k.year)[k.q];
      const sum = totals(b.entries, { year: k.year, q: k.q });
      const part = (word, key) => `${word} ${vndText(said[key])}` + (said[key] && sum[key] !== said[key] ? ` (cộng với ${vndText(sum[key] - said[key])} đã ghi trong sổ, cả quý là ${vndText(sum[key])})` : "");
      return `Quý ${k.q}/${k.year}: ` + (said ? [revenue !== "" ? part("thu", "revenue") : "", said.expenses ? part("chi", "expenses") : ""].filter(Boolean).join(", ") : "đã xoá số tự khai");
    }));
  } catch (e) {
    if (!(e instanceof RefuseMutation)) throw e;
    await sendText(uid, `⛔ Chưa ghi được số tự khai. Bạn kiểm tra lại cách gõ giúp mình: "khai quý 1/${list[0].year} thu 360tr".`);
    return;
  }
  if (!saved.ok) { await sendText(uid, saveFailText(lang)); return; }
  sheetsQueue.touch(bookUid);
  const st = taxStatus(yearPicture(getBook(bookUid).entries, { year: list.at(-1).year, now }));
  await sendText(uid, `✅ Đã ghi số tự khai\n${saved.result.map((t) => "📥 " + t).join("\n")}${kept}\n\n${L(lang, st.vi, st.en)}`);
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
  // Un numero Zalo sta su UN account: rimasto anche sul vecchio, le voci
  // continuavano ad arrivare lì mentre il bot diceva il contrario.
  const others = Object.values(accounts).filter((a) => a.zaloId === uid && a.phone !== phone);
  for (const a of others) {
    delete a.zaloId;
    if ((await persistAccountDurable(a.phone)).ok) continue;
    for (const o of others) { o.zaloId = uid; persistAccount(o.phone); }
    unlink(); persistAccount(phone);
    await sendText(uid, L(lang, "⚠️ Mình chưa chuyển được kết nối, Zalo này vẫn nối với tài khoản cũ. Bạn lấy mã mới trên web rồi gửi lại nhé.",
      "⚠️ I couldn't move the link; this Zalo is still tied to the old account. Get a fresh code on the website and try again."));
    return;
  }
  // Lo Zalo di prima non è più di nessun account: la sua conversazione se ne va adesso.
  const old = linkRes.prevZaloId;
  if (old && old !== uid) await enqueue("talk:" + old, () => removeChat(old)).catch((e) => console.error("memoria:", e.message));
  // Dopo il merge il libro è quello dell'ACCOUNT: la lingua giusta è la sua.
  const l2 = books["u:" + phone]?.profile?.lang || "vi";
  await sendText(uid, L(l2,
    `✅ Đã kết nối với tài khoản ${acct?.name || phone}.\n` + (merged.moved ? `Đã chuyển ${merged.moved} khoản từ Zalo vào sổ của bạn.\n` : "") + (merged.kept.length ? `Số tự khai ${merged.kept.join(", ")} giữ theo sổ trên web.\n` : "") +
      (merged.both.length ? `⚠️ ${merged.both.join(", ")} vừa có số tự khai vừa có khoản đã ghi, đang cộng cả hai. Nếu số tự khai đã gồm các khoản đó, bạn khai lại quý đó (gõ "khai").\n` : "") +
      (others.length ? `Zalo này không còn nối với tài khoản ${others[0].name || others[0].phone} nữa; các khoản cũ vẫn ở đó.\n` : "") + "Từ giờ sổ trên Zalo và trên web là một.",
    `✅ Linked to the account ${acct?.name || phone}.\n` + (merged.moved ? `Moved ${merged.moved} entries from Zalo into your book.\n` : "") + (merged.kept.length ? `Self-declared ${merged.kept.join(", ")}: kept the web figures.\n` : "") +
      (merged.both.length ? `⚠️ ${merged.both.join(", ")} has both a declared total and recorded entries, added together. If the declared total already includes them, declare that quarter again (type "khai").\n` : "") +
      (others.length ? `This Zalo is no longer linked to ${others[0].name || others[0].phone}; its entries stay there.\n` : "") + "From now on the Zalo and web books are one."));
  if (termsAccepted(books["u:" + phone])) await flushHeld(uid, l2);
}

async function handleZaloEvent(event) {
  const name = String(event?.event_name || "");
  // Yuri ha scritto a mano dalla chat OA: per un'ora l'assistente non si mette
  // in mezzo (i comandi continuano a funzionare), poi riprende sapendo cosa ha
  // detto. La scheda di benvenuto la manda Zalo da sola e non conta come una
  // persona: si riconosce dal titolo o dal testo.
  if (name === "oa_send_text") {
    const to = event?.recipient?.id, text = event?.message?.text || "";
    if (!to || sentByBot(to, event.message) || /^(Sổ Sạch — trợ lý ghi sổ|Chào .{1,80}! Bán được thì nhắn)/.test(text)) return;
    console.log("assistant: ha scritto Yuri, pausa di un'ora");
    if (assistantEnabled()) remember(to, "yuri", text || "(đã gửi một ảnh hoặc tệp)");
    await pauseAssistant(to);
    return;
  }
  // Una foto conta solo se Yuri è già nella conversazione: da sola può essere
  // un messaggio automatico di Zalo.
  if (/^oa_send_(image|gif|sticker|file)$/.test(name)) {
    const to = event?.recipient?.id;
    if (!to || !assistantPaused(to)) return;
    if (assistantEnabled()) remember(to, "yuri", event?.message?.text || "(đã gửi một ảnh hoặc tệp)");
    await pauseAssistant(to);
    return;
  }
  const uid = event?.sender?.id;
  // Ricevute, seen, follow e altri eventi di piattaforma: MAI una risposta. Il
  // benvenuto lo manda Zalo (OA Manager → Tin nhắn chào mừng).
  if (!uid || !name.startsWith("user_send")) { console.debug(`zalo: evento ignorato ${name || "(no event_name)"}`); return; }
  if (uid === OWNER_ZALO_ID) tellNewLeads().catch((e) => console.error("leads:", e.message));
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
  if (!anonEntries(anonUid)) return { ok: true, moved: 0, kept: [], both: [] };
  const uid = String(anonUid);
  const out = await mergeBooksDurable(uid, "u:" + phone, (src, dst) => {
    const list = (src?.entries || []).filter((e) => !e.sample);
    adoptTrade(src?.profile, dst.profile);
    if (!dst.profile.name && src?.profile?.name !== SAMPLE_PROFILE.name) dst.profile.name = src?.profile?.name || "";
    return addMissing(dst, list);
  });
  if (out.ok) sheetsQueue.touch("u:" + phone);
  return out.ok ? { ok: true, ...out.result } : { ok: false, moved: 0, kept: [], both: [] };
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
  const { moved } = await adoptAnon(req.body?.anonUid, phone);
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
app.post("/api/auth/adopt", requireAuth, async (req, res) => {
  const { ok, moved, kept, both } = await adoptAnon(req.body?.anonUid, req.phone);
  if (!ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  res.json({ ok: true, moved, kept, both });
});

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
  // Scollegato, il sito non saprebbe più quale conversazione cancellare con l'account.
  if (prev) await enqueue("talk:" + prev, () => removeChat(prev)).catch((e) => console.error("memoria:", e.message));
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
// Il limite va sulla sessione: legato al telefono nel corpo si aggirava.
app.post("/api/account/delete", requireAuth, rateLimit({ windowMs: 15 * 60_000, max: 10, name: "delete-pin", keyFor: (req) => req.phone }), async (req, res) => {
  const { phone, account } = req;
  if (!checkPin(account, req.body?.pin)) return res.status(400).json({ error: "Mã PIN không đúng." });
  for (const a of Object.values(accounts)) if (a.agentPhone === phone) { delete a.agentPhone; await persistAccountDurable(a.phone); }
  if (account.zaloId) { await enqueue("talk:" + account.zaloId, () => removeChat(account.zaloId)); await removeBook("zalo:" + account.zaloId); }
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
  if (!isNew && acct.zaloId && acct.zaloId !== v.zaloId)
    return res.status(409).json({ code: "other_zalo", error: "Tài khoản này đang nối với một Zalo khác. Muốn đổi sang Zalo này: đăng nhập trên web → Tài khoản → Ngắt kết nối Zalo, rồi mở lại đường dẫn này." });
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
    if (isNew) b.profile.lang = books["zalo:" + v.zaloId]?.profile?.lang || b.profile.lang;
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
  claimRegistry.markUsed(v.zaloId, hashClaimToken(claimToken));
  // Le prove fatte da anonimo entrano da sole solo in un account nuovo: in uno
  // che esiste già il login normale le propone (POST /api/auth/adopt).
  const tried = isNew ? await adoptAnon(req.body?.anonUid, phone) : { moved: 0, kept: [], both: [] };
  const all = (k) => [...new Set([...merged[k], ...tried[k]])];
  res.json({ ok: true, token: out.token, account: publicAccount(acct), moved: merged.moved + tried.moved, kept: all("kept"), both: all("both"), anonEntries: anonEntries(req.body?.anonUid) });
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
  if (typeof image !== "string" || !image) return res.status(400).json({ error: "Chưa có ảnh." });
  try {
    const extracted = await extractReceipt(image, mediaType || "image/jpeg");
    health.extract = null;
    res.json({ ok: true, extracted });
  } catch (e) {
    console.error("extract:", e.message);
    const ours = !badPhoto(e);
    if (ours) health.extract = { at: new Date().toISOString(), error: e.message.slice(0, 120) };
    res.status(ours ? 502 : 422).json({ code: ours ? "reader_down" : "unreadable", error: ours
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

function ledgerPayload(uid, via = "web") {
  const b = readBook(uid);
  const now = new Date();
  // A gennaio si guarda ancora l'anno da chiudere, se il libro ne ha.
  const { q, year } = viewPeriod(b.entries, now);
  const pic = yearPicture(b.entries, { year, now });
  const d = buildDeclaration(b, { year, q, now, via });
  const cur = quarterOf(now).year, next = year < cur ? totals(b.entries, { year: cur }) : null;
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
    // projection null = troppo poco per stimare: la barra mostra il registrato
    thresholds: { ...thresholdStatus(pic.projection ?? pic.revenue), projection: pic.projection, recorded: pic.revenue, status: pic.status },
    // a gennaio si guarda l'anno chiuso: le voci nuove si vedono qui
    next: next && (next.revenue || next.expenses) ? { year: cur, revenue: next.revenue, expenses: next.expenses } : null,
    taxStatus: taxStatus(pic, { via }),
    filing: { kind: d.kind, quarter: d.firstDue?.q ?? q, deadline: d.firstDue?.deadline ?? d.deadline },
    tax: { vat: d.vat, pit: d.pit, total: d.total, exempt: d.exempt, rates: d.rates, known: d.taxKnown && d.categoryChosen },
    categoryChosen: d.categoryChosen,
    deadline: { quarter: d.kind === "notice" ? String(year) : `Q${d.firstDue?.q ?? q}/${year}`, deadline: d.firstDue?.deadline ?? d.deadline },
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
  // "29 12 26" nel campo data diventa l'anno 0026: la voce spariva dai conti.
  if (entryDate < "2000-01-01" || entryDate > todayVN())
    return res.status(400).json({ code: "bad_date", error: "Ngày chưa đúng: bạn ghi đủ 4 số của năm, và không chọn ngày sau hôm nay." });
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

app.delete("/api/ledger/:id", anonLimit, async (req, res) => {
  const uid = uidFor(req);
  if (!books[uid]) return res.json({ ok: true, removed: 0 });      // cancellare non fa nascere un libro
  const saved = await mutateBookDurable(uid, (b) => {
    const before = b.entries.length;
    b.entries = b.entries.filter((e) => e.id !== req.params.id);
    return before - b.entries.length;
  });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  sheetsQueue.touch(uid);   // vista Sheets: push dopo la quiete
  res.json({ ok: true, removed: saved.result });
});

// Il nome dell'attività è un dato personale: prima i termini.
app.post("/api/profile", anonLimit, (req, res, next) => (String(req.body?.name || "").trim() ? needTerms(req, res, next) : next()), async (req, res) => {
  const uid = uidFor(req);
  const { name, category, revenueEstimate, lang } = req.body || {};
  const saved = await mutateBookDurable(uid, (b) => {
    if (name !== undefined) b.profile.name = String(name).slice(0, 120);
    if (typeof category === "string" && Object.hasOwn(CATEGORIES, category)) { b.profile.category = category; b.profile.categoryAt = new Date().toISOString(); }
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
app.post("/api/waitlist", rateLimit({ windowMs: 15 * 60_000, max: 30, name: "waitlist" }), async (req, res) => {
  const { name, phone, city, role, trade, agree } = req.body || {};
  const p = normalizePhone(phone);
  if (!p) return res.status(400).json({ error: "Số điện thoại không hợp lệ." });
  if (agree !== true) return res.status(400).json({ error: "Bạn cần đồng ý để Sổ Sạch lưu thông tin này." });
  const existing = leads[p];
  // Un reinvio completa i campi vuoti e basta: chi conosce un numero non deve
  // poter riscrivere il nome di un altro. Una riga sola, perché finisce nel
  // messaggio a Yuri.
  const keep = (fresh, old, len) => old || String(fresh ?? "").replace(/\s+/g, " ").trim().slice(0, len);
  leads[p] = {
    phone: p,
    name: keep(name, existing?.name, 120),
    city: keep(city, existing?.city, 80),
    trade: keep(trade, existing?.trade, 120),
    role: existing?.role || (role === "agent" ? "agent" : "ho"),
    createdAt: existing?.createdAt || new Date().toISOString(),
    agreedAt: existing?.agreedAt || new Date().toISOString(),
    ...(existing?.toldAt ? { toldAt: existing.toldAt } : {}),
  };
  // Durevole: i lead sono la pipeline del pilota, non cache.
  const saved = await persistLeadDurable(p);
  if (!saved.ok) {
    if (existing) leads[p] = existing; else delete leads[p];
    return res.status(503).json({ error: SAVE_FAIL_VI });
  }
  // Niente "eri già iscritto": direbbe a chiunque se un numero è in lista.
  res.json({ ok: true });
  tellNewLeads().catch((e) => console.error("leads:", e.message));
});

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
    if (!b.profile.name) Object.assign(b.profile, SAMPLE_PROFILE, b.profile.categoryAt ? { category: b.profile.category } : {});
    return b.entries.filter((e) => e.sample).length;
  });
  if (!saved.ok) return res.status(503).json({ error: SAVE_FAIL_VI });
  res.json({ ok: true, added: saved.result });
});

app.delete("/api/demo-seed", anonLimit, async (req, res) => {
  if (!books[uidFor(req)]) return res.json({ ok: true, removed: 0 });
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
  const d = buildDeclaration(b, { year: req.query.year, q: req.query.q, via: "web" });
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
      // Oltre 1 tỷ con dei buchi: forse il trimestre di partenza era già questo.
      const open = tax.exempt && tax.pic.status === "crossed" && unsure(tax.pic);
      return {
        phone: a.phone, name: b.profile.name || a.name || a.phone,
        category: b.profile.category,
        entries: b.entries.length,
        // L'ultima data di voce dice a colpo d'occhio chi ha smesso di
        // registrare — il cliente che l'đại lý deve chiamare PRIMA della
        // scadenza, non il giorno della scadenza.
        lastEntryAt: b.entries.reduce((m, e) => (String(e.date || "") > m ? e.date : m), "") || null,
        quarterRevenue: tQ.revenue, quarterTax: tax.total, exempt: tax.exempt && !open, taxKnown: tax.known && tradeChosen(b.profile) && !open, yearStatus: tax.pic.status,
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
  const payload = ledgerPayload("u:" + hit.phone, "agent");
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
  const d = buildDeclaration(b, { year: req.query.year, q: req.query.q, via: "agent" });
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
    ...(health.key ? ["ai_key"] : []),
    // un guasto isolato non resta acceso per giorni in attesa di una foto buona
    ...(health.extract && Date.now() - Date.parse(health.extract.at) < 2 * 3600_000 ? ["photo_reader"] : []),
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
    billing: payosEnabled() ? "payos" : "pilot", assistant: assistantEnabled(), zalo, lastSendError: sendHealth.lastError, lastPhotoError: health.extract, aiKey: health.key });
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
async function checkKey() {
  health.key = await keyProblem();
  if (health.key) console.error(`AI KEY: ${health.key}. Foto e assistente non funzionano finché non si cambia ANTHROPIC_API_KEY.`);
}
checkKey();
setInterval(checkKey, 6 * 3600_000).unref();
// Le pause salvate dalla versione prima duravano 12 ore: diventano di una, da
// quando Yuri ha scritto.
for (const [uid, until] of Object.entries(settings[PAUSE_KEY] || {})) if (until > Date.now() + PAUSE_MS) {
  settings[PAUSE_KEY][uid] = until - 11 * 3600_000;
  persistSetting(PAUSE_KEY).catch((e) => console.error("assistant pause:", e.message));
}
// Memoria breve: scade da sola, e chi ha scritto durante la pausa ha risposta.
expireChats();
setInterval(expireChats, 3600_000).unref();
setInterval(answerWaiting, process.env.NODE_ENV === "test" ? 150 : 60_000).unref();
app.listen(PORT, () =>
  console.log(`📒 Sổ Sạch http://localhost:${PORT} (extraction: ${extractionMode()}, zalo: ${zaloEnabled()}, store: ${mode}, billing: ${payosEnabled() ? "payos" : "pilot"})`));

// Prova dell'assistente con domande finte, dove la chiave API esiste davvero
// (ASSISTANT_SELFTEST=1, o "photo" per la sola lettura dello scontrino finto):
// le risposte finiscono nei log, mai su Zalo.
if (/^(1|photo)$/.test(process.env.ASSISTANT_SELFTEST || "")) {
  import("./src/assistant_selftest.js").then((m) => m.runSelfTest()).catch((e) => console.error("selftest:", e?.name));
}

// Refresh expired OA credentials at startup without sending any user message.
void getAccessToken().catch(() => console.error("Zalo startup token check failed"));
