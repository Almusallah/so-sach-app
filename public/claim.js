// =======================================================================
//  Pagina claim (docs/ONBOARDING_SPEC.md): il link firmato arriva dal bot
//  Zalo; qui SĐT + PIN → POST /api/claim → il libro Zalo si fonde
//  nell'account e si atterra su /#app già loggati.
//  Indipendente da app.js, che appartiene alla home; ma chiave del token
//  (ss_token), id anonimo (ss_anon) e lingua (ss_lang) sono LE STESSE.
// =======================================================================
const $ = (s) => document.querySelector(s);
let LANG = localStorage.getItem("ss_lang") || "vi";

// VI-first, coppia EN — stessa forma del dizionario I18N di app.js.
const I18N = {
  ...COMMON,
  title: { vi: "Kết nối sổ Zalo với tài khoản của bạn", en: "Link your Zalo book to an account" },
  sub: { vi: "Sổ bạn đã ghi trên Zalo sẽ gộp vào tài khoản web — xem được trên máy tính, và không mất sổ khi đổi điện thoại.", en: "The book you keep on Zalo merges into a web account: view it on a computer, and don't lose it when you change phones." },
  count: { vi: "Sổ của bạn trên Zalo: {n} khoản", en: "Your Zalo book: {n} entries" },
  phone: { vi: "Số điện thoại", en: "Phone number" },
  own: { vi: "Chỉ tiếp tục nếu bạn nhận được liên kết này trong khung chat Zalo của chính bạn.", en: "Only continue if you received this link in your own Zalo chat." },
  pin: { vi: "Mã PIN (tài khoản mới: 6–8 số)", en: "PIN (new account: 6–8 digits)" },
  name: { vi: "Tên hộ kinh doanh (không bắt buộc)", en: "Business name (optional)" },
  go: { vi: "Kết nối sổ", en: "Link my book" },
  hint: { vi: "Đã có tài khoản Sổ Sạch? Nhập đúng số điện thoại và PIN của tài khoản đó, sổ Zalo sẽ gộp vào. Chưa có? Sổ Sạch tạo tài khoản mới cho bạn, miễn phí.", en: "Already have a Sổ Sạch account? Enter that phone and PIN and your Zalo book merges into it. New here? Sổ Sạch creates the account for you, free." },
  fallback: { vi: "Cách khác: vào <a href=\"/\">sosach.com.vn</a> → đăng nhập / tạo tài khoản → Tài khoản → “Lấy mã kết nối Zalo”, rồi gửi mã 6 ký tự vào khung chat Zalo Sổ Sạch.", en: "Another way: open <a href=\"/\">sosach.com.vn</a> → sign in / create an account → your account → “Get Zalo link code”, then send the 6-character code in the Sổ Sạch Zalo chat." },
  foot: { vi: "Bản thử nghiệm, miễn phí", en: "An experiment, free of charge" },
  err_expired: { vi: "Đường dẫn đã hết hạn (72 giờ). Bạn mở Zalo Sổ Sạch, gõ \"menu\" để nhận đường dẫn mới nhé.", en: "This link has expired (72 hours). Open Sổ Sạch on Zalo and type \"menu\" to get a fresh one." },
  err_used: { vi: "Đường dẫn này đã được dùng rồi. Bạn đăng nhập trên web là thấy sổ. Nếu đã xoá tài khoản, bạn ghi một khoản trên Zalo để nhận đường dẫn mới nhé.", en: "This link was already used. Sign in on the web to see your book. If you deleted the account, record an entry on Zalo to get a new link." },
  err_other_zalo: { vi: "Tài khoản này đang nối với một Zalo khác. Muốn đổi sang Zalo này: đăng nhập trên web → Tài khoản → Ngắt kết nối Zalo, rồi mở lại đường dẫn này.", en: "This account is linked to another Zalo. To switch to this one: sign in on the web → Account → Disconnect Zalo, then open this link again." },
  err_invalid: { vi: "Đường dẫn không hợp lệ hoặc đã được thay bằng đường dẫn mới hơn. Bạn mở Zalo Sổ Sạch, gõ \"menu\" để nhận đường dẫn mới nhé.", en: "This link is not valid, or a newer one has replaced it. Open Sổ Sạch on Zalo and type \"menu\" to get a fresh one." },
  err_net: { vi: "Không kết nối được — bạn kiểm tra mạng rồi thử lại nhé.", en: "Couldn't reach the server — check your connection and try again." },
  linking: { vi: "Đang kết nối…", en: "Linking…" },
  done: { vi: "Xong! Đang mở sổ của bạn…", en: "Done! Opening your book…" },
  moved: { vi: "Xong! {n} khoản đã vào sổ của tài khoản này.", en: "Done! Entries now in this account: {n}." },
  kept: { vi: "Số tự khai {q} giữ theo số đã có trong sổ.", en: "Self-declared {q}: kept the figures already in the book." },
  both: { vi: "⚠️ {q} vừa có số tự khai vừa có khoản đã ghi, đang cộng cả hai: bạn kiểm tra lại ở \"Mang sổ cũ sang\" nhé.", en: "⚠️ {q} has both a declared total and recorded entries, added together: please check it under \"Bring your old book\"." },
};
// Codici che uccidono il LINK. Gli altri errori (PIN, telefono, termini) si
// correggono restando sul modulo.
const DEAD = new Set(["expired", "used", "invalid"]);

const T = (k, vars) => {
  let s = (I18N[k] || {})[LANG] || (I18N[k] || {}).vi || k;
  if (vars) for (const [key, v] of Object.entries(vars)) s = s.replace("{" + key + "}", () => v);
  return s;
};
function applyI18n() {
  document.documentElement.lang = LANG;
  document.querySelectorAll("[data-i18n]").forEach((el) => { if (I18N[el.dataset.i18n]) el.innerHTML = T(el.dataset.i18n); });
  $("#langBtn").textContent = LANG === "vi" ? "EN" : "VI";
  const agreed = !!$("#cTerms")?.checked;
  $("#termsBox").innerHTML = termsBlock(LANG, "cTerms");
  $("#cTerms").checked = agreed;
  $("#cTerms").addEventListener("change", ready);
}
const ready = () => { $("#cGo").disabled = !$("#cTerms").checked; };

let lastCount = null, lastErrCode = null, lastErrText = "";
$("#langBtn").addEventListener("click", () => {
  LANG = LANG === "vi" ? "en" : "vi";
  localStorage.setItem("ss_lang", LANG);
  applyI18n();
  if (lastCount !== null && !lastErrCode) renderCount(lastCount);
  if (lastErrCode) renderDead(lastErrCode, lastErrText);
});

// Il token è l'ultimo segmento del percorso: /claim/<token>.
const TOKEN = decodeURIComponent((location.pathname.split("/claim/")[1] || "").split("/")[0] || "");

function renderCount(n) {
  lastCount = Number(n) || 0;
  $("#countLine").innerHTML = T("count", { n: "<b>" + lastCount + "</b>" });
  $("#countBox").classList.remove("hidden");
}
function renderDead(code, serverText) {
  lastErrCode = code; lastErrText = serverText || "";
  // textContent, mai innerHTML: il testo del server non deve poter
  // iniettare markup nella pagina.
  $("#deadMsg").textContent = I18N["err_" + code] ? T("err_" + code) : (serverText || T("err_invalid"));
  $("#deadBox").classList.remove("hidden");
  $("#claimForm").classList.add("hidden");
  $("#countBox").classList.add("hidden");
  // Qui aprire Zalo è la cosa da fare: il bottone diventa quello principale.
  $("#zaloGo").className = "btn solid block";
}

// Anteprima: solo il conteggio. La validazione del token avviene QUI (la
// pagina si serve sempre): un link morto mostra il messaggio garbato e il
// fallback, mai un form che fallirebbe solo alla fine.
async function preview() {
  // Senza token (es. /claim.html raggiunta dal file statico) la pagina
  // non chiama NULLA: subito lo stato "link non valido" + fallback.
  if (!TOKEN) {
    $("#loadingBox").classList.add("hidden");
    return renderDead("invalid");
  }
  try {
    const r = await fetch("/api/claim/preview/" + encodeURIComponent(TOKEN));
    const d = await r.json().catch(() => ({}));
    $("#loadingBox").classList.add("hidden");
    if (!r.ok || !d.ok) return renderDead(d.code || "invalid", d.error);
    renderCount(d.entries);
    $("#claimForm").classList.remove("hidden");
    $("#cPhone").focus();
  } catch {
    $("#loadingBox").classList.add("hidden");
    renderDead("net");
  }
}

$("#claimForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#cGo");
  if (btn.disabled) return;
  btn.disabled = true; btn.textContent = T("linking");
  $("#cErr").textContent = "";
  const retry = (msg) => { $("#cErr").textContent = msg; btn.textContent = T("go"); ready(); };
  try {
    const r = await fetch("/api/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: TOKEN, phone: $("#cPhone").value, pin: $("#cPin").value, name: $("#cName").value,
        acceptTerms: $("#cTerms").checked,
        // Chi ha già provato il sito da questo browser ha anche una sandbox.
        anonUid: localStorage.getItem("ss_anon") || undefined,
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) return DEAD.has(d.code) ? renderDead(d.code, d.error) : retry(I18N["err_" + d.code] ? T("err_" + d.code) : d.error || T("err_net"));
    // Stessa chiave di app.js (ss_token): su /#app si è già dentro, ed è la
    // home a dire quante voci sono arrivate (ss_flash).
    localStorage.setItem("ss_token", d.token);
    const flash = [d.moved > 0 && T("moved", { n: Number(d.moved) }),
      d.kept?.length && T("kept", { q: d.kept.join(", ") }), d.both?.length && T("both", { q: d.both.join(", ") })].filter(Boolean).join(" ");
    if (flash) sessionStorage.setItem("ss_flash", flash);
    if (d.anonEntries) sessionStorage.setItem("ss_trial", d.anonEntries);
    btn.textContent = T("done");
    location.href = "/#app";
  } catch { retry(T("err_net")); }
});

applyI18n();
preview();
