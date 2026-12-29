// ============================================================================
//  Sổ Sạch — termini d'uso della versione sperimentale.
//  Nessuna scrittura nel libro prima dell'accettazione: chi usa Sổ Sạch
//  conferma di sapere che è un aiuto sperimentale e che la dichiarazione la
//  controlla e la firma lui. Si registra versione, momento e canale.
//  Cambia il testo in public/dieu-khoan.html? Si cambia anche la VERSIONE:
//  tutti dovranno accettare di nuovo.
// ============================================================================
import { normalize } from "./commands.js";

export const TERMS_VERSION = "2026-12-29";
export const TERMS_URL = "https://sosach.com.vn/dieu-khoan.html";

export const termsAccepted = (book) => book?.profile?.terms?.version === TERMS_VERSION;
export const termsRecord = (via, now = new Date()) => ({ version: TERMS_VERSION, at: now.toISOString(), via });

const YES = new Set(["dong y", "toi dong y", "minh dong y", "em dong y", "dong y a", "dong y nhe", "agree", "i agree"]);
export const isAgreement = (raw) => YES.has(normalize(raw));

// `what`: riassunto di ciò che si registrerà dopo il sì (può mancare).
export function termsText(lang = "vi", what = "") {
  if (lang === "en") return (
    "📄 Before the first entry, please read this:\n\n" +
    "Sổ Sạch is an EXPERIMENTAL, free tool. It only helps you keep records and prepare drafts.\n" +
    "• It can misread photos and messages: check every entry.\n" +
    "• You are responsible for the figures and for any return you file with the tax office. Sổ Sạch does not file for you and does not give tax advice.\n" +
    "• Your messages, photos and figures are stored and processed on servers in the US, with an AI service. You can ask for deletion at any time.\n\n" +
    `Full terms: ${TERMS_URL}\n\n` +
    `Reply AGREE to accept${what ? ` and record:\n${what}` : "."}`);
  return (
    "📄 Trước khi ghi khoản đầu tiên, bạn đọc giúp mình nhé:\n\n" +
    "Sổ Sạch là công cụ THỬ NGHIỆM, miễn phí, chỉ giúp ghi chép và soạn bản nháp.\n" +
    "• Có thể đọc sai ảnh và tin nhắn: bạn kiểm tra lại từng khoản.\n" +
    "• Bạn chịu trách nhiệm về số liệu và về tờ khai bạn nộp cho cơ quan thuế. Sổ Sạch không nộp thay và không tư vấn thuế.\n" +
    "• Tin nhắn, ảnh và số liệu được lưu và xử lý trên máy chủ ở Mỹ, có dùng dịch vụ AI. Bạn yêu cầu xoá lúc nào cũng được.\n\n" +
    `Điều khoản đầy đủ: ${TERMS_URL}\n\n` +
    `Trả lời ĐỒNG Ý để chấp nhận${what ? ` và ghi:\n${what}` : "."}`);
}
