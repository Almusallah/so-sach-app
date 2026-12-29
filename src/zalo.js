// ============================================================================
//  Sổ Sạch — integrazione Zalo Official Account (env-driven).
//  Il bot vive dove vivono gli hộ kinh doanh: dentro Zalo.
//  Senza credenziali il modulo resta inerte e il prodotto gira via web.
//
//  Env richieste per attivarlo (vedi docs/DEPLOY.md):
//    ZALO_OA_ACCESS_TOKEN   — token OA (rinnovabile via refresh flow)
//    ZALO_OA_REFRESH_TOKEN  — catena di rinnovo (ruota a ogni refresh)
//    ZALO_OA_SECRET_KEY     — firma i webhook. È l'"OA Secret Key" della pagina
//                             Webhook, NON la "Khóa bí mật" dell'app: sono due
//                             chiavi diverse e incollare quella sbagliata faceva
//                             fallire la firma senza un solo messaggio d'errore.
//    ZALO_APP_ID
// ============================================================================
import { createHash } from "node:crypto";
import { getAccessToken, tokenStatus } from "./zalo_token.js";
import { thresholdStatus, CATEGORIES } from "./tax.js";
import { vnDate } from "./vndate.js";
import { taxStatus } from "./declaration.js";

// Accetta il nome nuovo e, per compatibilità, quello vecchio.
const OA_SECRET = process.env.ZALO_OA_SECRET_KEY || process.env.ZALO_APP_SECRET || null;
const SECRET_SOURCE = process.env.ZALO_OA_SECRET_KEY ? "ZALO_OA_SECRET_KEY"
  : process.env.ZALO_APP_SECRET ? "ZALO_APP_SECRET (legacy name)" : "unset";

// Il fallback nacque quando le due chiavi erano lo stesso valore. Da quando
// esiste il flusso OAuth non lo sono più: ZALO_APP_SECRET è la "Khóa bí mật"
// dell'app e serve a zalo_token.js per scambiare oa_code e refresh. Usarla per
// firmare i webhook produce un mismatch a ogni messaggio — visibile solo nei
// log, col bot che tace. Meglio dirlo all'avvio che scoprirlo dal pilota.
if (!process.env.ZALO_OA_SECRET_KEY && process.env.ZALO_APP_SECRET) {
  console.warn(
    "⚠️ zalo: ZALO_OA_SECRET_KEY non impostata, uso ZALO_APP_SECRET per la firma webhook. " +
    "Sono chiavi DIVERSE: ZALO_APP_SECRET è la Khóa bí mật dell'app (OAuth), " +
    "la firma vuole l'OA Secret Key della pagina Webhook. Se i webhook falliscono, è questo."
  );
}
const APP_ID = process.env.ZALO_APP_ID || null;
const API = "https://openapi.zalo.me/v3.0/oa";

// Abilitato se esiste una catena di token (env al primo avvio, poi lo store).
export const zaloEnabled = () => tokenStatus().configured;
export { tokenStatus };

export const webhookSecretStatus = () => ({
  configured: !!(OA_SECRET && APP_ID), source: SECRET_SOURCE, appId: !!APP_ID,
});

// Verifica firma webhook Zalo: mac = sha256(appId + rawBody + timestamp + OASecretKey).
export function verifyWebhook(rawBody, timestamp, mac) {
  if (!OA_SECRET || !APP_ID) return { ok: false, reason: "zalo not configured" };
  const expected = createHash("sha256")
    .update(APP_ID + rawBody + String(timestamp) + OA_SECRET)
    .digest("hex");
  const got = String(mac || "").replace(/^mac=/, "");
  const ok = expected === got;
  if (!ok) {
    // RUMOROSO di proposito: una firma che non torna è quasi sempre la chiave
    // sbagliata, e in silenzio sembra "il bot non risponde e non so perché".
    console.error(
      `zalo webhook SIGNATURE MISMATCH — key in use: ${SECRET_SOURCE}. ` +
      `Expected ${expected.slice(0, 12)}… got ${got.slice(0, 12) || "(none)"}…  ` +
      `Check ZALO_OA_SECRET_KEY holds the OA Secret Key from the Webhook page ` +
      `(NOT the app's "Khóa bí mật").`
    );
  }
  return { ok, reason: "signature" };
}

// Invio messaggio testo a un utente OA. Il token viene risolto a ogni invio
// (rinnovato se vicino alla scadenza) e, se Zalo lo rifiuta comunque come
// scaduto (-216), si riprova UNA volta con un token forzatamente rinnovato:
// senza questo un token invalidato lato Zalo prima della scadenza attesa
// farebbe fallire il messaggio in silenzio.
async function post(path, payload, token) {
  // Un singhiozzo di rete dopo una scrittura lasciava la persona senza
  // conferma, e la voce veniva registrata due volte: si riprova.
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(`${API}${path}`, {
        method: "POST",
        headers: { access_token: token, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status < 500 || i >= 2) return { httpOk: res.ok, data: await res.json().catch(() => ({})) };
    } catch (e) {
      if (i >= 2) return { httpOk: false, data: { error: "network", message: e.name } };
    }
    await new Promise((r) => setTimeout(r, 700 * (i + 1)));
  }
}
export const sendHealth = { lastError: null };

// Zalo notifica anche i messaggi che partono dall'OA (evento oa_send_text):
// sia i nostri, sia quelli che Yuri scrive a mano dalla chat. Per distinguere
// i secondi si tiene traccia dei primi.
const OWN_TTL_MS = 10 * 60_000;
const ownSends = new Map();   // userId → [{ text, id, at }]
function noteOwnSend(userId, rec) {
  const t = Date.now();
  const list = (ownSends.get(userId) || []).filter((r) => t - r.at < OWN_TTL_MS);
  ownSends.set(userId, [...list, rec].slice(-20));
  if (ownSends.size > 500) for (const [k, l] of ownSends) if (t - l.at(-1).at > OWN_TTL_MS) ownSends.delete(k);
}
const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();
export function sentByBot(userId, { text, msg_id } = {}) {
  return (ownSends.get(userId) || []).some((r) => (msg_id && r.id === msg_id) || squash(r.text) === squash(text));
}

// track: false = un invio che può fallire senza che il bot sia guasto.
export async function sendText(userId, text, { track = true } = {}) {
  const rec = { text, id: null, at: Date.now() };
  noteOwnSend(userId, rec);   // PRIMA dell'invio: l'evento può arrivare prima della risposta
  let token = await getAccessToken();
  if (!token) return { ok: false, skipped: true };
  const payload = { recipient: { user_id: userId }, message: { text } };

  let { httpOk, data } = await post("/message/cs", payload, token);
  if (data?.error === -216 || data?.error === -201) {          // token scaduto/non valido
    token = await getAccessToken({ force: true });
    if (!token) return { ok: false, data };
    ({ httpOk, data } = await post("/message/cs", payload, token));
  }
  const ok = httpOk && data.error === 0;
  rec.id = data?.data?.message_id || null;
  // Un fallimento d'invio non deve restare invisibile: è il modo in cui il
  // pilota muore senza che nessuno se ne accorga.
  if (!ok) console.error("zalo sendText failed:", JSON.stringify(data).slice(0, 200));
  if (track) sendHealth.lastError = ok ? null : { at: new Date().toISOString(), error: String(data?.error ?? "?") };
  return { ok, data };
}

// Scarica un'immagine allegata a un messaggio Zalo (via URL fornito nell'evento).
// Claude accetta SOLO image/jpeg|png|gif|webp. Il content-type di Zalo non è
// in quella lista (primo scontrino vero, 12/08/2026: l'API ha risposto
// "media_type: Input should be 'image/jpeg', 'image/png', 'image/gif' or
// 'image/webp'" e l'estrazione è caduta in demo). L'header è ciò che Zalo
// DICHIARA; i byte sono ciò che Claude verifica — quindi si guardano i byte.
function sniffMediaType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 6 && buf.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF"
      && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

export async function fetchImageBase64(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`zalo image ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const declared = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const sniffed = sniffMediaType(buf);
  // jpg→jpeg è l'alias che rompe più spesso; il resto passa solo se già valido.
  const normalised = declared === "image/jpg" ? "image/jpeg" : declared;
  const allowed = ["image/jpeg", "image/png", "image/gif", "image/webp"];
  const mediaType = sniffed || (allowed.includes(normalised) ? normalised : "image/jpeg");
  if (sniffed && normalised && sniffed !== normalised) {
    console.log(`zalo image: content-type dichiarato "${declared}" ≠ byte reali ${sniffed} — uso i byte`);
  }
  return { base64: buf.toString("base64"), mediaType };
}

// Formatta la conferma voce per il messaggio di risposta del bot.
// Data vietnamita: 31/10/2026, non 2026-10-31. In una chat con una signora
// del mercato la forma ISO è rumore.
export { vnDate };

const vnd = (n) => Number(n || 0).toLocaleString("vi-VN") + "đ";

// Nudge CTV meinvoice — UNA riga in coda a "quý" e "sổ", e SOLO quando:
//  1. la proiezione annua ha superato la soglia e-invoice (thresholdStatus);
//  2. il codice referral esiste (env MEINVOICE_REF_CODE) — è il default di
//     produzione che manca finché Yuri non si registra come CTV: senza codice
//     l'output resta IDENTICO a prima, byte per byte.
// Citazione fiscale: il Decreto 70/2025 (che introdusse l'obbligo) è ABROGATO —
// la norma vigente è il Nghị định 254/2026/NĐ-CP, in vigore dal 01/07/2026,
// ed è quella che il messaggio cita.
export function einvoiceNudge(projection, lang = "vi", code = "") {
  if (!code) return "";
  if (!thresholdStatus(Number(projection) || 0).eInvoice.crossed) return "";
  if (lang === "en") {
    return `🧾 From 1 tỷ revenue you must issue e-invoices from a cash register (NĐ 254/2026). Sổ Sạch partner: meinvoice.vn — referral code ${code}.`;
  }
  return `🧾 Từ 1 tỷ doanh thu phải xuất hoá đơn điện tử từ máy tính tiền (NĐ 254/2026). Đối tác của Sổ Sạch: meinvoice.vn — mã giới thiệu ${code}.`;
}

// Cablaggio nei builder: legge l'env a ogni chiamata (non a import time, così
// i test possono impostarla/rimuoverla) e, se la riga c'è, la separa con una
// riga vuota. Se non c'è: stringa vuota, output invariato.
const nudgeSuffix = (projection, lang) => {
  const line = einvoiceNudge(projection, lang, process.env.MEINVOICE_REF_CODE || "");
  return line ? `\n\n${line}` : "";
};

// Il mestiere decide le aliquote. L'ordine è quello di CATEGORIES (1, 2, 3).
export function tradeQuestion(lang = "vi") {
  const list = Object.values(CATEGORIES).map((c, i) => (lang === "en" ? `${i + 1}. ${c.en} (${c.examples_en})` : `${i + 1}. ${c.vi} (${c.examples_vi})`)).join("\n");
  return lang === "en" ? `🏷️ What is your trade? The tax rate depends on it.\n${list}\nReply 1, 2 or 3.`
    : `🏷️ Bạn kinh doanh gì? Tỉ lệ thuế tính theo ngành.\n${list}\nTrả lời 1, 2 hoặc 3.`;
}

// "quý": i conti del trimestre e COSA FARE. Le frasi sul fisco arrivano da
// declaration.js, le stesse del sito: qui si impagina soltanto. I termini
// fiscali restano vietnamiti anche in inglese, perché sono quelli dell'ufficio.
export function formatQuarterMessage(d, lang = "vi") {
  const en = lang === "en";
  const L = [
    en ? `📊 Quý ${d.quarter}/${d.year} (quarter), as of ${vnDate(d.generatedAt)}` : `📊 Quý ${d.quarter}/${d.year}, tính đến ${vnDate(d.generatedAt)}`,
    "",
    `${en ? "In (thu)" : "Thu"}: ${vnd(d.revenue)}`,
    `${en ? "Out (chi)" : "Chi"}: ${vnd(d.expenses)}`,
    `${en ? "Left (thu − chi)" : "Còn lại (thu − chi)"}: ${vnd(d.net)}`,
  ];
  if (d.kind === "notice") L.push(`${en ? `Year ${d.year}, in` : `Cả năm ${d.year}, thu`}: ${vnd(d.yearRevenue)}`);
  const declared = d.kind === "notice" ? d.yearDeclaredRevenue : d.declaredRevenue;
  if (declared) L.push(en
    ? `(${vnd(declared)} of it is tự khai: self-declared, no receipts)`
    : `(trong đó ${vnd(declared)} là tự khai, chưa có chứng từ)`);
  const taxed = d.kind === "quarterly" && d.taxKnown;
  // L'aliquota dipende dal mestiere (3 volte tanto tra negozio e ristorante):
  // finché la persona non l'ha detto non si mostra nessuna imposta.
  if (taxed && d.categoryChosen) {
    // In Việt Nam il separatore decimale è la VIRGOLA: "1,5%", non "1.5%".
    const pct = (r) => { const s = (r * 100).toFixed(1).replace(".0", ""); return en ? s : s.replace(".", ","); };
    L.push("", `${en ? "Provisional tax" : "Thuế tạm tính"}: ${vnd(d.total)}`,
      `  • GTGT ${pct(d.rates.vat)}%: ${vnd(d.vat)}`,
      `  • TNCN ${pct(d.rates.pit)}%: ${vnd(d.pit)}`,
      en ? `  Trade: ${d.category.en} (change: type "ngành")` : `  Ngành: ${d.category.vi} (đổi: gõ "ngành")`);
  }
  L.push("", ...d.notes.map((n) => "• " + (en ? n.en : n.vi)));
  if (d.kind === "quarterly" && d.due) L.push("", `🗓️ ${en ? "Hạn nộp tờ khai (filing deadline)" : "Hạn nộp tờ khai"}: ${vnDate(d.deadline)}`);
  if (taxed && !d.categoryChosen) L.push("", tradeQuestion(lang));
  L.push("", en
    ? "Draft from your own entries: you check it before filing."
    : "Bản nháp từ số bạn ghi: bạn kiểm tra lại trước khi nộp nhé.");
  const nudge = d.yearStatus === "crossed" ? einvoiceNudge(d.yearRevenue, lang, process.env.MEINVOICE_REF_CODE || "") : "";
  if (nudge) L.push("", nudge);
  return L.join("\n");
}

// "sổ": l'anno. `pic` è yearPicture() di tax.js; `next` (facoltativo) i primi
// conti dell'anno nuovo, quando a gennaio si guarda ancora quello chiuso.
export function formatYearMessage(pic, lang = "vi", next = null) {
  const en = lang === "en";
  const st = taxStatus(pic);
  return [
    en ? `📒 Book ${pic.year}` : `📒 Sổ năm ${pic.year}`,
    "",
    `${en ? "In (thu)" : "Thu"}: ${vnd(pic.revenue)}`,
    `${en ? "Out (chi)" : "Chi"}: ${vnd(pic.expenses)}`,
    `${en ? "Left (thu − chi)" : "Còn lại (thu − chi)"}: ${vnd(pic.net)}`,
    "",
    (st.tone === "warn" ? "⚠️ " : st.tone === "ok" ? "✅ " : "ℹ️ ") + (en ? st.en : st.vi),
    ...(next ? ["", en
      ? `${next.year} so far: in ${vnd(next.revenue)}, out ${vnd(next.expenses)} (type "year ${next.year}").`
      : `Năm ${next.year} đến nay: thu ${vnd(next.revenue)}, chi ${vnd(next.expenses)} (gõ "sổ ${next.year}").`] : []),
    "",
    en ? 'Type "quarter" for the quarter.' : 'Gõ "quý" để xem theo quý.',
    ...(pic.status === "crossed" ? [nudgeSuffix(pic.revenue, lang)].filter(Boolean) : []),
  ].join("\n").trimEnd();
}

// Quando la data è stata corretta o indovinata l'utente DEVE saperlo: è
// l'unico che ha lo scontrino in mano, e una data sbagliata sposta la voce
// nel trimestre sbagliato della 01/CNKD.
const DATE_NOTE_VI = {
  swapped: "⚠️ Hoá đơn ghi ngày/tháng — mình hiểu là ngày trên. Sai thì trả lời \"sửa\".",
  guessed: "⚠️ Mình không đọc rõ ngày nên tạm lấy hôm nay. Sai thì trả lời \"sửa\".",
};
const DATE_NOTE_EN = {
  swapped: "⚠️ The date looked day/month swapped — I used the date above. Reply \"undo\" if wrong.",
  guessed: "⚠️ I couldn't read the date, so I used today. Reply \"undo\" if wrong.",
};

// "Khách lẻ" è il segnaposto del cliente occasionale: nella conferma è rumore.
const who = (e) => [e.counterparty === "Khách lẻ" ? "" : e.counterparty, e.description].filter(Boolean).join(", ");
const entryLine = (e, en) => `${e.type === "thu" ? (en ? "📈 IN" : "📈 THU") : (en ? "📉 OUT" : "📉 CHI")} ${vnd(e.amount)}` +
  (who(e) ? ` · ${who(e)}` : "") +
  ` · ${vnDate(e.date)}`;
export const entriesPreview = (entries, lang = "vi") => entries.map((e) => entryLine(e, lang === "en")).join("\n");

export function formatEntryMessage(entry, lang = "vi") {
  const en = lang === "en";
  const list = Array.isArray(entry) ? entry : [entry];
  const notes = [...new Set(list.map((e) => (en ? DATE_NOTE_EN : DATE_NOTE_VI)[e.dateNote]).filter(Boolean))];
  return [
    en ? "✅ Recorded in Sổ Sạch:" : "✅ Đã ghi vào Sổ Sạch:",
    ...list.map((e) => entryLine(e, en)),
    ...notes, "",
    en ? 'Wrong? Reply "undo". · "quarter" · "year" · "menu"' : 'Sai thì trả lời "sửa" · "quý" xem quý · "sổ" xem năm · "menu"',
  ].join("\n");
}

// La proposta a bassa confidenza: la voce NON è nel libro — il bot mostra ciò
// che ha capito e chiede. Le opzioni sono NUMERI perché digitare "1" è l'unica
// cosa che riesce a chiunque su qualunque tastiera; solo "1" salva, tutto il
// resto scarta in silenzio (vedi src/pending.js).
export function formatLowConfidenceMessage(entry, lang = "vi") {
  const vnd = (n) => Number(n || 0).toLocaleString("vi-VN") + "đ";
  const line = `${entry.type === "thu" ? "📈 THU" : "📉 CHI"} ${vnd(entry.amount)}` +
    `\n${entry.counterparty || ""}${entry.description ? " — " + entry.description : ""}`;
  if (lang === "en") {
    return (
      `🤔 I read the photo but I'm not sure. My best guess:\n` +
      line + `\nDate: ${vnDate(entry.date)}\n\n` +
      `What would you like to do?\n` +
      `1️⃣ Reply "1" — save exactly as above\n` +
      `2️⃣ Retake the photo (good light, amount clearly visible) and send it again\n` +
      `3️⃣ Type it yourself: "thu 2tr4" or "chi 500k"\n\n` +
      `(If you don't reply, I'll drop this photo after 10 minutes.)`
    );
  }
  return (
    `🤔 Mình đọc được ảnh nhưng chưa chắc lắm. Mình tạm hiểu là:\n` +
    line + `\nNgày: ${vnDate(entry.date)}\n\n` +
    `Bạn chọn giúp mình nhé:\n` +
    `1️⃣ Trả lời "1" — lưu đúng như trên\n` +
    `2️⃣ Chụp lại rõ hơn (đủ sáng, thấy rõ số tiền) rồi gửi lại\n` +
    `3️⃣ Gõ tay: "thu 2tr4" hoặc "chi 500k"\n\n` +
    `(Không trả lời thì mình bỏ qua ảnh này sau 10 phút.)`
  );
}
