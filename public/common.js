// ============================================================================
//  Sổ Sạch — ciò che home, pagina claim e pagina đại lý hanno in comune.
//  Script classico: queste costanti sono visibili agli script caricati dopo.
// ============================================================================

// UNICA funzione di escape del sito: ogni testo che arriva da un utente, da una
// foto letta dall'AI o dal server passa di qui prima di entrare in innerHTML.
// Virgolette comprese, perché molti valori finiscono dentro un attributo.
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

const vnd = (n) => (Number(n) || 0).toLocaleString("vi-VN") + "đ";
// Formato compatto per numeri grandi (barre/etichette): 1,2 tỷ · 850 triệu.
const vndShort = (n) => {
  n = Number(n) || 0;
  if (n >= 1e9) return (n / 1e9).toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + " tỷ";
  if (n >= 1e6) return Math.round(n / 1e6).toLocaleString("vi-VN") + " triệu";
  return vnd(n);
};
// 2026-10-31 → 31/10/2026, il formato che l'hộ legge davvero.
const dmy = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso ?? "");
};

// Se cambia l'OA va rigenerato anche /zalo-qr.svg, che contiene questo indirizzo.
const ZALO_URL = "https://zalo.me/764694199561771441";
const TERMS_URL = "/dieu-khoan.html";

const COMMON = {
  zalo_open: { vi: "Mở Zalo Sổ Sạch", en: "Open Sổ Sạch on Zalo" },
  zalo_scan: { vi: "Đang dùng máy tính? Quét mã này bằng điện thoại để mở Zalo Sổ Sạch.", en: "On a computer? Scan this with your phone to open Sổ Sạch on Zalo." },
  terms_sum: {
    vi: "Sổ Sạch là công cụ thử nghiệm, miễn phí, chỉ giúp ghi chép và soạn bản nháp. AI có thể đọc sai. Bạn chịu trách nhiệm kiểm tra số liệu và tờ khai trước khi nộp cho cơ quan thuế. Sổ Sạch không nộp thay và không tư vấn thuế. Ảnh và số liệu được lưu và xử lý trên máy chủ ở Mỹ, có dùng dịch vụ AI; bạn yêu cầu xoá lúc nào cũng được.",
    en: "Sổ Sạch is an experimental, free tool. It only helps you keep records and prepare drafts. The AI can misread. You are responsible for checking the figures and any return before filing it with the tax office. Sổ Sạch does not file for you and does not give tax advice. Photos and figures are stored and processed on servers in the US, with an AI service; you can ask for deletion at any time.",
  },
  terms_agree: { vi: "Mình đã đọc và đồng ý", en: "I have read this and I agree" },
  terms_link: { vi: "Điều khoản & quyền riêng tư", en: "Terms & privacy" },
};

// Riassunto + casella (mai già spuntata): lo stesso blocco nel dialogo dei
// termini, nella registrazione e nella pagina claim.
const termsBlock = (lang, id) => `
  <div class="conf-note terms-sum">${COMMON.terms_sum[lang]}
    <a href="${TERMS_URL}" target="_blank" rel="noopener">${COMMON.terms_link[lang]}</a></div>
  <label class="check" for="${id}"><input type="checkbox" id="${id}" /> <span>${COMMON.terms_agree[lang]}</span></label>`;

const zaloQr = (lang) => `
  <div class="zalo-qr"><img src="/zalo-qr.svg" width="112" height="112" alt="${COMMON.zalo_open[lang]}" /><span>${COMMON.zalo_scan[lang]}</span></div>`;

const zaloButton = (lang, cls = "btn solid block") =>
  `<a class="${cls}" href="${ZALO_URL}" target="_blank" rel="noopener">${COMMON.zalo_open[lang]}</a>`;
