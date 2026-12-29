// ============================================================================
//  Sổ Sạch — lista d'attesa. Ci arriva chi preme "Đăng ký" sulla scheda di
//  benvenuto di Zalo, quindi quasi sempre dal telefono.
// ============================================================================
const $ = (s) => document.querySelector(s);
let LANG = "vi";
try { LANG = localStorage.getItem("ss_lang") || "vi"; } catch {}

const I18N = {
  ...COMMON,
  h1: { vi: "Đăng ký danh sách chờ", en: "Join the waiting list" },
  trial_note: { vi: "<b>Bản thử nghiệm, miễn phí.</b> Trong lúc chờ, bạn vẫn dùng thử được trên Zalo.", en: "<b>An experiment, free of charge.</b> While you wait, you can already try it on Zalo." },
  intro: { vi: "Sổ Sạch giúp hộ kinh doanh ghi sổ thu chi ngay trong Zalo. Bạn để lại tên và số điện thoại, Sổ Sạch sẽ báo bạn khi có bản chính thức.", en: "Sổ Sạch helps household businesses keep their books inside Zalo. Leave your name and phone number and we will tell you when the full version opens." },
  name: { vi: "Tên của bạn", en: "Your name" },
  phone: { vi: "Số điện thoại dùng Zalo", en: "Phone number you use on Zalo" },
  trade: { vi: "Bạn bán gì? (không bắt buộc)", en: "What do you sell? (optional)" },
  agree: { vi: "Mình đồng ý để Sổ Sạch lưu thông tin này và liên hệ với mình qua Zalo hoặc điện thoại.", en: "I agree that Sổ Sạch keeps these details and contacts me on Zalo or by phone." },
  privacy: { vi: "Thông tin được lưu trên máy chủ ở Mỹ, chỉ dùng để liên hệ với bạn. Muốn xoá thì viết cho yuri@officinegap.com. <a href=\"/dieu-khoan.html\">Điều khoản &amp; quyền riêng tư</a>", en: "Your details are stored on a server in the US and used only to contact you. To have them deleted, write to yuri@officinegap.com. <a href=\"/dieu-khoan.html#en\">Terms &amp; privacy</a>" },
  go: { vi: "Đăng ký", en: "Join" },
  sending: { vi: "Đang gửi…", en: "Sending…" },
  how_h: { vi: "Sổ Sạch hoạt động thế nào", en: "How Sổ Sạch works" },
  s1: { vi: "Bán hay mua gì, bạn <b>chụp hoá đơn</b> hoặc <b>nhắn số tiền</b> vào Zalo Sổ Sạch: \"thu 500k\" khi bán, \"chi 200k rau\" khi mua.", en: "When you sell or buy, <b>photograph the receipt</b> or <b>text the amount</b> to Sổ Sạch on Zalo: \"thu 500k\" for a sale, \"chi 200k rau\" for a purchase." },
  s2: { vi: "Sổ Sạch <b>ghi vào sổ thu chi</b>. AI có thể đọc sai, bạn xem lại; sai thì trả lời \"sửa\".", en: "Sổ Sạch <b>writes it in your book</b>. The AI can misread, so check it; if it is wrong, reply \"sửa\"." },
  s3: { vi: "Gõ \"quý\" để <b>xem thu chi quý này</b>, gõ \"sổ\" để xem cả năm. Khi cần khai thuế, bạn có sẵn bản nháp giấy tờ thuế để kiểm tra rồi tự nộp.", en: "Type \"quý\" to <b>see this quarter</b>, or \"sổ\" for the whole year. When you need to file, a draft of the tax papers is there for you to check and file yourself." },
  done_t: { vi: "Đã đăng ký. Cảm ơn {n}!", en: "You're on the list. Thank you, {n}!" },
  done_p: { vi: "Sổ Sạch sẽ báo bạn khi có bản chính thức. Trong lúc chờ, bạn dùng thử luôn nhé: mở Zalo rồi nhắn khoản vừa bán, ví dụ \"thu 500k\".", en: "We will tell you when the full version opens. Meanwhile, try it: open Zalo and send your latest sale, for example \"thu 500k\"." },
  e_name: { vi: "Bạn cho mình biết tên nhé.", en: "Please tell us your name." },
  e_phone: { vi: "Số điện thoại chưa đúng. Ví dụ: 0901234567.", en: "That phone number doesn't look right. Example: 0901234567." },
  e_ok: { vi: "Bạn đánh dấu vào ô đồng ý để mình được phép lưu thông tin nhé.", en: "Please tick the box so we may keep your details." },
  e_many: { vi: "Có quá nhiều lượt đăng ký từ mạng này. Bạn thử lại sau 15 phút nhé.", en: "Too many sign-ups from this network. Please try again in 15 minutes." },
  e_net: { vi: "Chưa gửi được. Bạn kiểm tra mạng rồi thử lại nhé.", en: "It wasn't sent. Check your connection and try again." },
  e_server: { vi: "Sổ Sạch đang gặp lỗi, chưa lưu được. Bạn thử lại sau một phút nhé.", en: "Something went wrong on our side and it wasn't saved. Please try again in a minute." },
  foot: { vi: "© 2026 Sổ Sạch. Bản thử nghiệm, miễn phí. Số liệu thuế là ước tính.", en: "© 2026 Sổ Sạch. An experiment, free of charge. Tax figures are estimates." },
  home: { vi: "Trang chính", en: "Home" },
};
const T = (k) => I18N[k][LANG];

let err = null, errField = null, doneName = null;
function render() {
  document.documentElement.lang = LANG;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.innerHTML = T(el.dataset.i18n); });
  $("#langBtn").textContent = LANG === "vi" ? "EN" : "VI";
  if (doneName !== null) {
    $("#joinBox").innerHTML = `<h2 class="join-h" id="doneT" tabindex="-1">${T("done_t").replace("{n}", () => escHtml(doneName))}</h2><p>${T("done_p")}</p>${zaloButton(LANG)}`;
    return;
  }
  // L'errore sta sotto il campo sbagliato: in fondo al modulo, con la tastiera
  // aperta, resta fuori dallo schermo.
  const box = $("#jErr");
  document.querySelectorAll("#joinForm [aria-invalid]").forEach((el) => { el.removeAttribute("aria-invalid"); el.removeAttribute("aria-describedby"); });
  if (errField) {
    $(errField).setAttribute("aria-invalid", "true"); $(errField).setAttribute("aria-describedby", "jErr");
    $(errField).closest(".field, .check").after(box);
  } else $("#jGo").before(box);
  box.textContent = err ? T(err) : "";
}
function fail(code, field = null) { err = code; errField = field; render(); if (field) $(field).focus(); }

$("#joinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#jName").value.trim(), phone = $("#jPhone").value.trim();
  if (!name) return fail("e_name", "#jName");
  if (phone.replace(/\D/g, "").length < 9) return fail("e_phone", "#jPhone");
  if (!$("#jOk").checked) return fail("e_ok", "#jOk");
  err = errField = null; render();
  $("#jGo").disabled = true; $("#jGo").textContent = T("sending");
  const r = await fetch("/api/waitlist", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, phone, trade: $("#jTrade").value, agree: true }) }).catch(() => null);
  $("#jGo").disabled = false;
  if (r?.ok) { doneName = name; render(); $("#doneT").focus(); return; }
  if (r?.status === 400) return fail("e_phone", "#jPhone");
  fail(!r ? "e_net" : r.status === 429 ? "e_many" : "e_server");
});

$("#langBtn").addEventListener("click", () => {
  LANG = LANG === "vi" ? "en" : "vi";
  try { localStorage.setItem("ss_lang", LANG); } catch {}
  render();
});
render();
