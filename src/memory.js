// ============================================================================
//  Sổ Sạch — memoria breve delle conversazioni con l'assistente.
//
//  IL PROBLEMA. Una persona ha mandato quattro volte la stessa frase, a ore di
//  distanza: l'assistente ricordava un'ora, non vedeva ciò che Yuri scriveva a
//  mano, e avrebbe dato ogni volta la stessa risposta.
//
//  Qui stanno SOLO le domande libere, le risposte dell'assistente e i messaggi
//  scritti da Yuri: le voci e i comandi no, quelli sono già nel libro. Dopo
//  MEMORY_DAYS si cancellano (lo promette dieu-khoan.html: se cambia qui, si
//  cambia lì), e "xoá dữ liệu" li cancella subito.
//    chats[uid] = { turns: [{ by: "user"|"bot"|"yuri", text, at, skip? }], waiting?, told? }
//    skip:    l'assistente non ha saputo rispondere: non gli si ripropone.
//    waiting: ha scritto mentre rispondeva Yuri, e nessuno le ha ancora risposto.
//    told:    alla terza frase uguale l'avviso a Yuri è partito davvero.
// ============================================================================
import { chats, persistChat, removeChat } from "./store.js";
import { foldVietnamese } from "./text.js";

export const MEMORY_DAYS = 3;
const MEMORY_MS = MEMORY_DAYS * 24 * 60 * 60_000;
const MAX_TURNS = 16;
const MAX_TEXT = 1500;

const recent = (turns, now) => turns.filter((t) => now - t.at < MEMORY_MS);

export function remember(uid, by, text, { waiting = false } = {}) {
  const now = Date.now(), c = (chats[uid] ||= { turns: [] });
  const turn = { by, text: String(text).slice(0, MAX_TEXT).toWellFormed(), at: now }, turns = recent(c.turns, now);
  // La stessa frase rimasta senza risposta si tiene una volta sola: chi insiste
  // non spinge fuori dalla memoria il resto della conversazione.
  if (by === "user" && turns.at(-1)?.by === "user" && turns.at(-1).text === turn.text) turns.pop();
  c.turns = [...turns, turn].slice(-MAX_TURNS);
  if (waiting) c.waiting = true; else delete c.waiting;
  persistChat(uid);
  return c;
}

// La scadenza promessa vale anche per chi non scrive più.
export async function expireChats(now = Date.now()) {
  for (const [uid, c] of Object.entries(chats)) {
    const left = recent(c.turns, now);
    if (!left.length) await removeChat(uid).catch((e) => console.error("memoria:", e.message));
    else if (left.length < c.turns.length) { c.turns = left; persistChat(uid); }
  }
}

// "Tỉ lệ tiền Sài sô" e "ti le tien sai so." sono la stessa frase.
const plain = (text) => foldVietnamese(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const samePhrase = (a, b) => plain(a) === plain(b);

// Saluti, ringraziamenti e conferme: si ripetono senza voler dire "non ho
// capito". "không được", "chưa hiểu" e "được không" invece chiedono qualcosa, e
// "bán" con l'accento è vendere, non "bạn". "cô", "chú" e "bác" valgono solo in
// coda: davanti, senza accenti, "co khong" è "có không".
const WHO = "ban|shop|em|anh|chi|ad|admin|minh|yuri|ca nha";
const YEAH = "a|da|vang|ok+|oke|okay|okie|oki|u|uh|um";
const COURTESY = `${YEAH}|uhm|yes|yep|no|duoc|dung|phai|co|khong|ko|chua|roi|(hieu|biet)( roi| r)?|hi|hey|hello|alo|(xin )?chao|(xin )?cam on|thanks?|thank you|tks|tuyet voi|hay qua|hihi|haha|hehe|de (minh |em |anh |chi )?(thu|xem)( thu| xem)?`;
const TAIL = `${WHO}|co|chu|bac|a|nhe|nha|nhen|ne|roi|r|rat|nhieu|lam|luon|you|very|much|da giup|oi|buoi|sang|trua|chieu|toi`;
const CHATTER = new RegExp(`^((${YEAH})( a| (${WHO}))? )*(((${WHO}) )?(${COURTESY})( (${TAIL}))*|(${WHO}|co|chu|bac) oi)$`);
const isChatter = (text) => !/bán/i.test(String(text).normalize("NFC")) && CHATTER.test(plain(text));

// Chi ringrazia Yuri non aspetta niente; "được à?", "ok chưa" e "alo?" sì.
const ASKS = /\?|(^|\s)à[\s.!]*$/i, OK_OR_NOT = /^((da|vang) )?(ok+|oke|okay|okie|oki) (chua|khong|ko)( |$)/;
export const needsAnswer = (text) => ASKS.test(String(text).normalize("NFC")) || OK_OR_NOT.test(plain(text)) || (!!plain(text) && !isChatter(text));

// "2", "số 2", "2 nhé" scelgono un'opzione: ripeterli è normale.
const CHOICE = /^((so|cai|chon|y|cau|muc|dap an) )?\d+( (nhe|nha|a|ban|di|shop))*$/;
const gist = (text) => (plain(text).length < 3 || CHOICE.test(plain(text)) || isChatter(text) ? null : plain(text));

// Quante volte di fila la persona ha mandato la frase con cui finisce `turns`.
// I messaggi mandati prima di ricevere una risposta contano una volta sola:
// chi insiste perché nessuno risponde non è chi non ha capito. Quando scrive
// Yuri si ricomincia a contare: magari è stato Yuri a chiedere di riscrivere.
export function timesSaid(turns) {
  const said = gist(turns.at(-1)?.text ?? "");
  if (!said) return 1;
  const asked = [[]];
  for (const t of turns.slice(turns.findLastIndex((t) => t.by === "yuri") + 1)) {
    if (t.by === "user") asked.at(-1).push(gist(t.text));
    else if (asked.at(-1).length) asked.push([]);
  }
  const other = asked.reverse().findIndex((g) => !g.includes(said));
  return other < 0 ? asked.length : other;
}
