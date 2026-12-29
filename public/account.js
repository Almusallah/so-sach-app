// ============================================================================
//  Sổ Sạch — account layer (login/đăng ký, onboarding, đại lý thuế, Sheets).
//  Si aggancia ad app.js: usa window.SS, esposto da app.js.
// ============================================================================
(() => {
  const { api, postJson, fail, refresh, toast, showModal, closeModal, confirmModal, busy, T, L,
    showError, hideError, escHtml, vnd, dmy, getConfig, openDeclaration, anonUid } = window.SS;
  const $ = (s, r = document) => r.querySelector(s);
  const LANG = () => localStorage.getItem("ss_lang") || "vi";
  const t = (vi, en) => (LANG() === "vi" ? vi : en);

  // ---- Google Sheets: template Apps Script -----------------------------------
  // Fonte di verità: docs/sheets/Code.gs — testo incorporato QUI perché il
  // bottone di copia legge questa costante, mai il DOM: l'auto-traduzione del
  // browser riscrive il testo visibile e corromperebbe il codice incollato.
  const GS_CODE = `/**
 * Sổ Sạch → Google Sheets — ricevitore Apps Script.
 *
 * PERCHÉ QUESTO PATTERN. Niente OAuth Google sul server, niente Cloud project,
 * niente chiavi da custodire: il FOGLIO ospita un piccolo web-endpoint proprio
 * (questo script) e Sổ Sạch vi SPINGE i dati. L'utente resta proprietario del
 * foglio e del segreto; revocare l'accesso = cancellare il deployment.
 * È lo stesso schema già in produzione nei fogli di ricerca immobiliare.
 *
 * INSTALLAZIONE (una volta, ~2 minuti — istruzioni guidate sul sito):
 *   1. Crea un Google Sheet vuoto.
 *   2. Estensioni → Apps Script → incolla questo file.
 *   3. Imposta SECRET qui sotto (una stringa lunga qualsiasi).
 *   4. Deploy → New deployment → Web app → Execute as: Me →
 *      Who has access: Anyone. Copia l'URL /exec.
 *   5. Incolla URL + SECRET in Sổ Sạch (Tài khoản → Google Sheets).
 */

const SECRET = 'CAMBIAMI-STRINGA-LUNGA-A-CASO';

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (!body || body.secret !== SECRET) {
      return _json({ ok: false, error: 'bad secret' });
    }
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    // Il payload è { sheets: { "Sổ thu chi": [[...]], "Tổng hợp": [[...]] } }.
    // Ogni tab viene RISCRITTA per intero: idempotente, niente stati a metà —
    // un push fallito a metà non lascia il foglio incoerente, il prossimo
    // push lo sistema.
    for (const [name, rows] of Object.entries(body.sheets || {})) {
      if (!Array.isArray(rows) || !rows.length) continue;
      let sh = ss.getSheetByName(name);
      if (!sh) sh = ss.insertSheet(name);
      sh.clearContents();
      const width = Math.max.apply(null, rows.map(r => r.length));
      const norm = rows.map(r => r.concat(Array(width - r.length).fill('')));
      sh.getRange(1, 1, norm.length, width).setValues(norm);
      sh.setFrozenRows(1);
    }
    return _json({ ok: true, at: new Date().toISOString() });
  } catch (err) {
    return _json({ ok: false, error: String(err) });
  }
}

function _json(o) {
  return ContentService.createTextOutput(JSON.stringify(o))
    .setMimeType(ContentService.MimeType.JSON);
}`;

  const tokenKey = "ss_token";
  const getToken = () => localStorage.getItem(tokenKey);
  let ME = null;
  let pendingAgentCode = "";     // scritto nella registrazione, confermato subito dopo
  // voci di prova trovate al login (o dalla pagina claim): si chiede se portarle
  let pendingTrial = Number(sessionStorage.getItem("ss_trial")) || 0;
  sessionStorage.removeItem("ss_trial");

  // ---- UI topbar -----------------------------------------------------------
  async function renderAcct() {
    const area = $("#acctArea");
    if (!area) return;
    if (!getToken()) {
      ME = null;
      area.innerHTML = `<button class="btn solid" id="loginBtn">${t("Đăng nhập", "Sign in")}</button>`;
      $("#loginBtn").addEventListener("click", () => authModal("login"));
      $("#agentSec")?.classList.add("hidden");
      return;
    }
    const r = await api("/api/auth/me");
    if (!getToken()) return;     // era scaduto: api() ha già tolto il token e riaperto il login
    if (!r.ok) return fail(r);
    if (!r.account) return onLoginRequired();
    ME = r.account;
    // Finché è un esperimento gratuito non si parla di "gói": nessuno ne ha uno.
    const pilot = (await getConfig().catch(() => null))?.billing === "pilot";
    const pill = ME.role === "agent"
      ? `<span class="pill agent">${t("Đại lý thuế", "Tax agent")} · ${escHtml(ME.agentCode)}</span>`
      : pilot ? ""
      : r.subActive ? `<span class="pill ok">${ME.sub.plan === "pro" ? "Pro" : t("Cơ bản", "Core")}</span>`
      : `<span class="pill">${t("Chưa có gói", "No plan")}</span>`;
    area.innerHTML = `${pill}<button class="btn ghost" id="meBtn">${escHtml(ME.name || ME.phone)}</button>`;
    $("#meBtn").addEventListener("click", accountModal);

    refresh();
    if (pendingTrial) { const n = pendingTrial; pendingTrial = 0; await adoptTrial(n); if (!ME) return; }
    if (ME.role === "agent") { $("#agentSec")?.classList.remove("hidden"); renderAgent(); return; }
    $("#agentSec")?.classList.add("hidden");
    if (pendingAgentCode) { const code = pendingAgentCode; pendingAgentCode = ""; await linkAgent(code); }
    if (ME && !localStorage.getItem("ss_onboarded_" + ME.phone)) onboarding();
  }

  // Sessione scaduta: via il token, si torna alla sandbox e si chiede il login.
  function onLoginRequired() {
    localStorage.removeItem(tokenKey);
    renderAcct(); refresh();
    authModal("login", t("Phiên đăng nhập đã hết hạn. Bạn đăng nhập lại nhé.", "Your session has expired. Please sign in again."));
  }

  // ---- Auth modal ------------------------------------------------------------
  // I nuovi PIN sono di 6–8 cifre; chi si è registrato prima può averne 4.
  function authModal(mode = "login", notice = "", role = "ho") {
    const reg = mode === "register";
    showModal(`
      <div class="modal-head">${reg ? t("Tạo tài khoản Sổ Sạch", "Create your Sổ Sạch account") : t("Đăng nhập", "Sign in")}</div>
      <form class="modal-body" id="authForm" novalidate>
        ${notice ? `<div class="conf-note">${escHtml(notice)}</div>` : ""}
        <div class="field"><label for="aPhone">${t("Số điện thoại", "Phone number")}</label>
          <input id="aPhone" inputmode="tel" autocomplete="tel" placeholder="090 123 4567" /></div>
        <div class="field"><label for="aPin">${reg ? t("Mã PIN mới (6–8 số)", "New PIN (6–8 digits)") : t("Mã PIN", "PIN")}</label>
          <input id="aPin" inputmode="numeric" type="password" maxlength="8" autocomplete="${reg ? "new-password" : "current-password"}" /></div>
        ${reg ? `
        <div class="field"><label for="aRole">${t("Bạn là…", "You are…")}</label>
          <select id="aRole">
            <option value="ho">${t("Hộ kinh doanh", "Household business")}</option>
            <option value="agent" ${role === "agent" ? "selected" : ""}>${t("Đại lý thuế", "Tax agent (đại lý thuế)")}</option>
          </select></div>
        <div class="field"><label for="aName">${t("Tên (hộ KD hoặc đại lý)", "Name (business or agency)")}</label>
          <input id="aName" maxlength="120" placeholder="${t("VD: Quán Cơm Cô Ba", "e.g. Co Ba Eatery")}" /></div>
        <div class="field" id="aCodeWrap"><label for="aCode">${t("Mã đại lý thuế (nếu có)", "Tax-agent code (optional)")}</label>
          <input id="aCode" autocomplete="off" placeholder="DL1234" /></div>
        ${termsBlock(LANG(), "aTerms")}` : ""}
        <div class="err" id="aErr" aria-live="polite"></div>
        <div class="btn-row">
          <button class="btn solid block" id="aGo" type="submit" ${reg ? "disabled" : ""}>${reg ? t("Đăng ký", "Register") : t("Đăng nhập", "Sign in")}</button>
          <button class="btn ghost block" id="aSwap" type="button">${reg ? t("Đã có tài khoản", "I have an account") : t("Tạo tài khoản", "Create account")}</button>
        </div>
      </form>`);
    $("#aSwap").addEventListener("click", () => authModal(reg ? "login" : "register"));
    if (reg) {
      const codeRow = () => $("#aCodeWrap").classList.toggle("hidden", $("#aRole").value !== "ho");
      $("#aRole").addEventListener("change", codeRow); codeRow();
      $("#aTerms").addEventListener("change", (e) => { $("#aGo").disabled = !e.target.checked; });
    }
    $("#authForm").addEventListener("submit", (e) => {
      e.preventDefault();
      busy($("#aGo"), async () => {
        const body = { phone: $("#aPhone").value, pin: $("#aPin").value, anonUid };
        if (reg) Object.assign(body, { role: $("#aRole").value, name: $("#aName").value, acceptTerms: $("#aTerms").checked });
        // Il codice dell'đại lý NON parte con la registrazione: dà accesso al
        // libro, quindi prima si mostra di chi è e si chiede conferma.
        const code = reg && body.role === "ho" ? $("#aCode").value.trim() : "";
        const r = await postJson(`/api/auth/${reg ? "register" : "login"}`, body);
        if (!r.ok) { $("#aErr").textContent = r.error || T("err_server"); return; }
        localStorage.setItem(tokenKey, r.token);
        pendingAgentCode = code;
        pendingTrial = reg ? 0 : Number(r.anonEntries) || 0;
        closeModal(); hideError();
        const name = r.account.name || r.account.phone;
        toast(t(`Xin chào ${name}!`, `Welcome, ${name}!`) + (r.moved > 0 ? " " + movedText(r.moved) : ""));
        renderAcct();
      });
    });
  }

  const movedText = (n) => t(`${n} khoản bạn ghi trước đó đã vào sổ của tài khoản này.`, `Entries carried over into this account: ${n}.`);

  // Al login le voci di prova di questo browser NON si fondono da sole: il
  // telefono può essere di un altro, e il libro è quello vero.
  async function adoptTrial(n) {
    const yes = await confirmModal({
      title: t("Các khoản vừa thử", "Trial entries"),
      body: t(`Mang ${n} khoản vừa thử sang tài khoản này?`, `Bring the ${n} trial entries into this account?`),
      yes: t("Mang sang", "Bring them"), no: t("Không", "No"),
    });
    if (!yes) return;
    const r = await postJson("/api/auth/adopt", { anonUid });
    if (!r.ok) return fail(r);
    const said = [r.moved > 0 && movedText(r.moved),
      r.kept?.length && t(`Số tự khai ${r.kept.join(", ")} giữ theo sổ của tài khoản.`, `Self-declared ${r.kept.join(", ")}: kept the account's figures.`),
      r.both?.length && t(`⚠️ ${r.both.join(", ")} vừa có số tự khai vừa có khoản đã ghi, đang cộng cả hai: bạn kiểm tra lại ở "Mang sổ cũ sang" nhé.`, `⚠️ ${r.both.join(", ")} has both a declared total and recorded entries, added together: please check it under "Bring your old book".`)].filter(Boolean).join(" ");
    if (said) toast(said);
    refresh();
  }

  // ---- Đại lý thuế: collegare, con il nome davanti -------------------------------
  // Senza `confirm` il server dice solo di chi è il codice. Torna true se collegato.
  async function linkAgent(code) {
    const who = await postJson("/api/link-agent", { code });
    if (!who.ok || !who.agent) { fail(who); return false; }
    const yes = await confirmModal({
      title: t("Kết nối đại lý thuế", "Link a tax agent"),
      body: t(`Kết nối với <b>${escHtml(who.agent.name)}</b>? Đại lý này sẽ xem được toàn bộ sổ của bạn. Bạn ngắt kết nối lúc nào cũng được.`,
        `Link to <b>${escHtml(who.agent.name)}</b>? This agent will be able to see your whole book. You can disconnect at any time.`),
      yes: t("Kết nối", "Link"),
    });
    if (!yes) return false;
    const r = await postJson("/api/link-agent", { code, confirm: true });
    if (!r.ok) { fail(r); return false; }
    ME.agentPhone = r.agent?.phone || ME.agentPhone || "";
    toast(t(`Đã kết nối với ${who.agent.name}.`, `Linked to ${who.agent.name}.`));
    return true;
  }

  // Scollega Zalo o l'đại lý, dopo una domanda. Alla fine si torna all'account.
  async function unlink(path, question, done) {
    if (await confirmModal({ ...question, danger: true })) {
      const r = await api(path, { method: "DELETE" });
      if (r.ok) toast(done); else fail(r);
      await renderAcct();
    }
    if (ME) accountModal();
  }

  // ---- Cancellazione definitiva ----------------------------------------------------
  function deleteModal() {
    showModal(`
      <div class="modal-head">${t("Xoá tài khoản và dữ liệu", "Delete account and data")}</div>
      <form class="modal-body" id="delForm" novalidate>
        <div class="danger-note"><b>${t("Không khôi phục được.", "This cannot be undone.")}</b>
          ${t("Tài khoản và toàn bộ sổ của bạn sẽ bị xoá vĩnh viễn, kể cả các khoản ghi từ Zalo đã vào sổ này. Nếu cần giữ lại số liệu, bạn xuất Excel (CSV) trước.",
              "Your account and your whole book will be deleted for good, including entries from Zalo that are in this book. If you need the figures, export Excel (CSV) first.")}</div>
        <div class="field"><label for="delPin">${t("Nhập mã PIN để xác nhận", "Enter your PIN to confirm")}</label>
          <input id="delPin" type="password" inputmode="numeric" maxlength="8" autocomplete="current-password" /></div>
        <div class="err" id="delErr" aria-live="polite"></div>
        <div class="btn-row">
          <button class="btn danger block" id="delGo" type="submit">${t("Xoá vĩnh viễn", "Delete for good")}</button>
          <button class="btn ghost block" id="delNo" type="button">${T("cancel")}</button>
        </div>
      </form>`);
    $("#delNo").addEventListener("click", accountModal);
    $("#delForm").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!$("#delPin").value) { $("#delErr").textContent = t("Bạn nhập mã PIN nhé.", "Please enter your PIN."); return; }
      busy($("#delGo"), async () => {
        const r = await postJson("/api/account/delete", { pin: $("#delPin").value });
        if (!r.ok) { if (r.code !== "login_required") $("#delErr").textContent = r.error || T("err_server"); return; }
        localStorage.removeItem("ss_onboarded_" + ME.phone);
        signOut(t("Đã xoá tài khoản và toàn bộ sổ.", "Your account and book have been deleted."));
      });
    });
  }

  function signOut(msg) {
    localStorage.removeItem(tokenKey);
    closeModal(); renderAcct(); refresh(); toast(msg);
  }

  // CSV con token: fetch + blob (l'header Authorization non passa nei link).
  async function downloadCsv(url, filename) {
    const res = await fetch(url, { headers: { Authorization: "Bearer " + getToken() } }).catch(() => null);
    if (!res) return showError(T("err_net"));
    if (!res.ok) {
      const r = await res.json().catch(() => ({ error: T("err_server") }));
      return r.code === "login_required" ? onLoginRequired() : fail(r);
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = filename; a.click(); URL.revokeObjectURL(a.href);
  }

  // ---- Account modal (Zalo, đại lý, Sheets, đăng xuất) -----------------------------
  async function accountModal() {
    const cfg = await getConfig();
    const isPilot = cfg.billing === "pilot";
    // Stato Google Sheets: vive nel profilo del libro (il server redige il
    // secret — qui arrivano solo url e diagnostica di sincronizzazione).
    const led = await api("/api/ledger");
    if (!led.profile) return fail(led);
    const sh = led.profile.sheets || null;
    const fmtT = (iso) => { const d = new Date(iso); return `${dmy(d.toLocaleDateString("sv-SE"))} ${d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}`; };
    const shStatus = !sh ? "" : sh.lastPushAt
      ? (sh.lastPushOk
          ? `<div class="sheets-status ok">${T("sh_last_ok", { t: escHtml(fmtT(sh.lastPushAt)) })}</div>`
          : `<div class="sheets-status fail">${T("sh_last_fail", { t: escHtml(fmtT(sh.lastPushAt)) })}</div>`)
      : `<div class="sheets-status">${T("sh_never")}</div>`;
    const sheetsSection = `
      <div class="sheets-box" id="sheetsBox">
        <div class="sheets-head"><b>${T("sh_title")}</b></div>
        <div class="conf-note">${T("sh_sub")}</div>
        ${shStatus}
        <div class="field"><label for="shUrl">${T("sh_url")}</label>
          <input id="shUrl" value="${escHtml(sh?.url)}" placeholder="https://script.google.com/macros/s/…/exec" /></div>
        <div class="field"><label for="shSecret">${T("sh_secret")}</label>
          <input id="shSecret" type="password" placeholder="••••••••" autocomplete="new-password" />
          ${sh?.connected ? `<small class="sheets-hint">${T("sh_secret_saved")}</small>` : ""}</div>
        <div class="btn-row">
          <button class="btn solid block" id="shConnect">${T("sh_connect")}</button>
          ${sh ? `<button class="btn ghost block" id="shPushNow">${T("sh_push")}</button>
                  <button class="btn ghost block" id="shDisc">${T("sh_disconnect")}</button>` : ""}
        </div>
        ${sh ? `<div class="sheets-hint">${T("sh_auto_note")}</div>` : ""}
        <details class="gs-help">
          <summary>${T("sh_help_t")}</summary>
          <ol class="gs-steps">
            <li>${T("sh_step1")}</li><li>${T("sh_step2")}</li><li>${T("sh_step3")}</li>
            <li>${T("sh_step4")}</li><li>${T("sh_step5")}</li>
          </ol>
          <pre class="gs-code" translate="no">${escHtml(GS_CODE)}</pre>
          <button class="btn ghost block" id="shCopy">${T("sh_copy")}</button>
        </details>
      </div>`;
    // I piani a pagamento esistono solo con payOS acceso: in prova non si
    // mostra nessun prezzo.
    const planName = ME.sub?.plan === "pro" ? "Pro" : t("Cơ bản", "Core");
    const until = ME.sub?.activeUntil ? dmy(new Date(ME.sub.activeUntil).toLocaleDateString("sv-SE")) : "";
    const plansSection = isPilot
      ? `<div class="conf-note">${t("Bản thử nghiệm, miễn phí. Số liệu là bản nháp, bạn kiểm tra lại trước khi nộp.", "An experiment, free of charge. Figures are drafts: check them before you file anything.")}</div>`
      : `<div class="conf-note">${until ? t(`Gói ${planName} đến ${until}`, `${planName} plan until ${until}`) : t("Chưa kích hoạt gói nào.", "No active plan.")}</div>
         <div class="plans">
           ${Object.values(cfg.plans).map((p) => `
             <div class="plan">
               <b>${escHtml(L(p))}</b>
               <div class="price">${vnd(p.amountVND)}<small>/${t("tháng", "mo")}</small></div>
               <button class="btn solid block" data-plan="${escHtml(p.key)}">${t("Thanh toán VietQR", "Pay via VietQR")}</button>
             </div>`).join("")}
         </div>`;
    const linkSection = `
      <div class="field acct-row">
        <label ${ME.zaloLinked ? "" : `for="zaloLinkBtn"`}>${t("Kết nối Zalo", "Connect Zalo")}</label>
        ${ME.zaloLinked
          ? `<div class="conf-note">${t("Đã kết nối: sổ trên Zalo và trên web là một.", "Linked: your Zalo book and your web book are one.")}</div>
             ${zaloButton(LANG())}
             <button class="btn ghost block" id="zaloOff">${t("Ngắt kết nối Zalo", "Disconnect Zalo")}</button>`
          : `<button class="btn ghost block" id="zaloLinkBtn">${t("Lấy mã kết nối Zalo", "Get Zalo link code")}</button>
             <small>${t("Để hoá đơn bạn gửi trên Zalo cũng vào sổ của tài khoản này.", "So the receipts you send on Zalo also land in this account's book.")}</small>`}
      </div>
      <div class="field acct-row">
        ${ME.agentPhone
          ? `<label>${t("Đại lý thuế của bạn", "Your tax agent")}</label>
             <div class="conf-note">${t("Đang kết nối với đại lý", "Linked to agent")} <b>${escHtml(ME.agentPhone)}</b>. ${t("Đại lý này xem được sổ của bạn.", "This agent can see your book.")}</div>
             <button class="btn ghost block" id="agentOff">${t("Ngắt kết nối đại lý", "Disconnect agent")}</button>`
          : `<label for="linkCode">${t("Mã đại lý thuế của bạn", "Your tax agent's code")}</label>
             <div class="input-go"><input id="linkCode" autocomplete="off" placeholder="DL1234" /><button class="btn ghost" id="linkGo">${t("Kết nối", "Link")}</button></div>`}
      </div>`;
    showModal(`
      <div class="modal-head">${escHtml(ME.name || ME.phone)}</div>
      <div class="modal-body">
        ${ME.role === "agent"
          ? `<div class="conf-note">${t("Mã mời khách hàng của bạn:", "Your client invite code:")} <b>${escHtml(ME.agentCode)}</b><br/>${t("Khách nhập mã này và xác nhận thì sổ của họ hiện trong bảng của bạn.", "Clients enter this code and confirm, and their book appears on your dashboard.")}${isPilot ? "" : t(" Bạn hưởng 30% hoa hồng.", " You earn a 30% revenue share.")}</div>`
          : plansSection + linkSection}
        ${sheetsSection}
        <div class="btn-row">
          <button class="btn ghost block" id="csvBtn">${t("Xuất Excel (CSV)", "Export Excel (CSV)")}</button>
          <button class="btn ghost block" id="logoutBtn">${t("Đăng xuất", "Sign out")}</button>
        </div>
        <button class="link-danger" id="delAcct">${t("Xoá tài khoản và dữ liệu", "Delete account and data")}</button>
      </div>`);
    document.querySelectorAll("[data-plan]").forEach((b) =>
      b.addEventListener("click", async () => {
        const r = await postJson("/api/billing/subscribe", { plan: b.dataset.plan });
        if (r.checkoutUrl) { window.location.href = r.checkoutUrl; return; }
        if (r.ok) { closeModal(); renderAcct(); } else fail(r);
      }));
    $("#linkGo")?.addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
      const code = $("#linkCode").value.trim();
      if (!code) return $("#linkCode").focus();
      if (await linkAgent(code)) { hideError(); await renderAcct(); }
      if (ME) accountModal();
    }));
    $("#agentOff")?.addEventListener("click", () => unlink("/api/link-agent", {
      title: t("Ngắt kết nối đại lý", "Disconnect agent"),
      body: t("Đại lý sẽ không xem được sổ của bạn nữa. Sổ của bạn vẫn giữ nguyên.", "The agent will no longer see your book. Your book stays as it is."),
      yes: t("Ngắt kết nối", "Disconnect"),
    }, t("Đã ngắt kết nối đại lý.", "Agent disconnected.")));
    $("#zaloOff")?.addEventListener("click", () => unlink("/api/link/zalo", {
      title: t("Ngắt kết nối Zalo", "Disconnect Zalo"),
      body: t("Các khoản đã ghi vẫn ở tài khoản này. Những gì bạn gửi trên Zalo từ giờ sẽ không vào đây nữa.", "Entries already recorded stay in this account. Anything you send on Zalo from now on will no longer land here."),
      yes: t("Ngắt kết nối", "Disconnect"),
    }, t("Đã ngắt kết nối Zalo.", "Zalo disconnected.")));
    $("#zaloLinkBtn")?.addEventListener("click", async () => {
      const r = await api("/api/link/zalo-code", { method: "POST" });
      if (!r.ok) return fail(r);
      showModal(`
        <div class="modal-head">${t("Kết nối Zalo", "Connect Zalo")}</div>
        <div class="modal-body">
          <p class="modal-text">${t("Mở <b>Sổ Sạch</b> trên Zalo và gửi mã này vào khung chat:", "Open <b>Sổ Sạch</b> on Zalo and send this code in the chat:")}</p>
          <div class="link-code" translate="no">${escHtml(r.code)}</div>
          ${zaloButton(LANG())}
          ${zaloQr(LANG())}
          <div class="disc">${t("Mã có hiệu lực 15 phút. Sau khi gửi, hoá đơn bạn chụp trên Zalo sẽ vào sổ của tài khoản này.", "The code is valid for 15 minutes. Once sent, the receipts you snap on Zalo land in this account's book.")}</div>
          <button class="btn ghost block" id="zDone">${t("Mình đã gửi mã", "I have sent the code")}</button>
        </div>`);
      $("#zDone").addEventListener("click", () => { closeModal(); renderAcct(); });
    });
    // ---- Google Sheets: kết nối / đẩy ngay / ngắt kết nối ------------------
    // Gli ERRORI di questo flusso vanno nella striscia persistente, non nel
    // toast, dove svanivano non letti (audit, coda lunga).
    $("#shConnect").addEventListener("click", async () => {
      const r = await postJson("/api/sheets/config", { url: $("#shUrl").value.trim(), secret: $("#shSecret").value });
      if (!r.ok) return fail(r);
      if (r.push?.ok) { hideError(); toast(T("sh_saved")); }
      else showError(T("sh_test_fail", { e: r.push?.error || "?" }));
      accountModal();   // ri-renderizza con lo stato di sincronizzazione fresco
    });
    $("#shPushNow")?.addEventListener("click", async () => {
      const r = await api("/api/sheets/push", { method: "POST" });
      if (r.ok) { hideError(); toast(T("sh_pushed")); accountModal(); } else fail(r);
    });
    $("#shDisc")?.addEventListener("click", async () => {
      const r = await api("/api/sheets/config", { method: "DELETE" });
      if (r.ok) { toast(T("sh_removed")); accountModal(); } else fail(r);
    });
    $("#shCopy").addEventListener("click", async () => {
      // Si copia dalla costante GS_CODE, mai dal <pre>: l'auto-traduzione del
      // browser riscrive il DOM visibile e consegnerebbe codice corrotto.
      try { await navigator.clipboard.writeText(GS_CODE); toast(T("sh_copied")); }
      catch {
        const ta = document.createElement("textarea");
        ta.value = GS_CODE; document.body.appendChild(ta); ta.select();
        document.execCommand("copy"); ta.remove(); toast(T("sh_copied"));
      }
    });
    $("#csvBtn").addEventListener("click", () => downloadCsv("/api/export.csv", "so-sach.csv"));
    $("#logoutBtn").addEventListener("click", () => signOut(t("Đã đăng xuất", "Signed out")));
    $("#delAcct").addEventListener("click", deleteModal);
  }

  // ---- Onboarding (hộ, primo accesso) ------------------------------------------
  // Le frasi sono al condizionale ("nếu cả năm…"): una stima mensile non è un
  // fatturato, e nessuno ha ancora superato niente.
  async function onboarding() {
    const [cfg, led] = await Promise.all([getConfig(), api("/api/ledger")]);
    if (!led.profile) return;
    showModal(`
      <div class="modal-head">${t("Chào mừng! Cho Sổ Sạch biết về bạn", "Welcome! Tell Sổ Sạch about your business")}</div>
      <div class="modal-body">
        <div class="field"><label for="obCat">${t("Ngành nghề (quyết định thuế suất)", "Category (sets your tax rates)")}</label>
          <select id="obCat">${Object.entries(cfg.categories).map(([k, c]) => `<option value="${escHtml(k)}">${escHtml(L(c))}</option>`).join("")}</select></div>
        <div class="field"><label for="obRev">${t("Doanh thu một tháng khoảng bao nhiêu?", "Rough monthly revenue?")}</label>
          <select id="obRev">
            <option value="20000000">${t("Dưới 40 triệu", "Under 40M VND")}</option>
            <option value="60000000" selected>40–80 ${t("triệu", "M VND")}</option>
            <option value="120000000">80–160 ${t("triệu", "M VND")}</option>
            <option value="250000000">${t("Trên 160 triệu", "Over 160M VND")}</option>
          </select></div>
        <div class="conf-note" id="obNote"></div>
        <button class="btn solid block" id="obGo">${t("Bắt đầu ghi sổ →", "Start keeping books →")}</button>
      </div>`);
    // Chi entra da un secondo telefono ha già una categoria: non si sovrascrive.
    if (led.profile.category) $("#obCat").value = led.profile.category;
    const note = () => {
      $("#obNote").textContent = Number($("#obRev").value) * 12 <= cfg.thresholds.taxFree
        ? t("Nếu cả năm từ 1 tỷ trở xuống: bạn không phải nộp GTGT, TNCN và không phải nộp tờ khai quý. Bạn thông báo doanh thu cả năm (mẫu 01/TKN-CNKD), hạn 31/01 năm sau.",
            "If the full year stays at or below 1 tỷ (1 billion đồng): no GTGT, no TNCN and no quarterly tờ khai. You report the year's revenue (mẫu 01/TKN-CNKD) by 31/01 of the next year.")
        : t("Nếu cả năm trên 1 tỷ: bạn nộp tờ khai theo quý (mẫu 01/CNKD), hạn là ngày cuối của tháng sau quý đó. Sổ Sạch soạn bản nháp để bạn kiểm tra.",
            "If the full year goes above 1 tỷ (1 billion đồng): you file a quarterly tờ khai (mẫu 01/CNKD), due the last day of the month after the quarter. Sổ Sạch prepares a draft for you to check.");
    };
    $("#obRev").addEventListener("change", note); note();
    $("#obGo").addEventListener("click", (e) => busy(e.currentTarget, async () => {
      const r = await postJson("/api/profile", { category: $("#obCat").value, revenueEstimate: Number($("#obRev").value) });
      if (!r.ok) return fail(r, "err_save");
      if (ME) localStorage.setItem("ss_onboarded_" + ME.phone, "1");
      closeModal(); toast(led.entries?.length ? t("Đã lưu.", "Saved.") : t("Sẵn sàng! Bạn ghi khoản đầu tiên đi.", "Ready! Record your first entry.")); refresh();
    }));
  }

  // ---- Agent dashboard ----------------------------------------------------------
  // Il roster è un PIANO DI LAVORO, non una lista: per ogni cliente si vede se
  // il canale Zalo è collegato, se la sync Sheets gira o è rotta, quando ha
  // registrato l'ultima voce (chi ha smesso si chiama PRIMA della scadenza) —
  // e da qui si produce la bozza per il periodo scelto.
  const clientUrl = (phone) => "/api/agent/client/" + encodeURIComponent(phone);
  const openClientDeclaration = (phone) => openDeclaration(clientUrl(phone) + "/declaration");

  async function renderAgent() {
    const box = $("#agentBox");
    if (!box) return;
    const r = await api("/api/agent/clients");
    if (!r.ok) { box.innerHTML = `<div class="empty">${escHtml(r.error || "…")}</div>`; return; }
    $("#agentCodeShow").textContent = r.agentCode;
    if (!r.clients.length) {
      box.innerHTML = `<div class="empty">${t(`Chưa có khách. Gửi mã ${escHtml(r.agentCode)} cho khách của bạn, họ nhập khi đăng ký hoặc trong Tài khoản.`, `No clients yet. Share code ${escHtml(r.agentCode)}: clients enter it at sign-up or in their account.`)}</div>`;
      return;
    }
    // Chip di stato: Zalo collegato · Sheets (verde ok / ambra rotto) ·
    // lettera del Điểm Sổ Sạch. title= per il dettaglio al passaggio.
    const flags = (c) => {
      const shTitle = !c.sheets ? t("Chưa kết nối Google Sheets", "Google Sheets not connected")
        : c.sheets.lastPushOk === false ? t("Sheets: lần đẩy gần nhất LỖI", "Sheets: last push FAILED")
        : c.sheets.lastPushAt ? t("Sheets: đẩy lần cuối ", "Sheets: last push ") + dmy(c.sheets.lastPushAt)
        : t("Sheets: đã kết nối, chưa đẩy", "Sheets: connected, no push yet");
      return `
        <span class="flag ${c.zaloLinked ? "on" : "off"}" title="${c.zaloLinked ? t("Đã kết nối Zalo", "Zalo linked") : t("Chưa kết nối Zalo", "Zalo not linked")}">Zalo</span>
        <span class="flag ${!c.sheets ? "off" : c.sheets.lastPushOk === false ? "warn" : "on"}" title="${escHtml(shTitle)}">Sheets</span>
        <span class="gr g${escHtml(c.score)}" title="${t("Điểm Sổ Sạch", "Sổ Sạch Score")}">${escHtml(c.score)}</span>`;
    };
    const tax = (c) => ["empty", "partial", "early", "mayCross"].includes(c.yearStatus) ? "—" : c.exempt ? t("Không", "None") : c.taxKnown === false || c.quarterTax == null ? "—" : vnd(c.quarterTax);
    const quarter = escHtml(r.quarter);
    box.innerHTML = `<table>
      <tr><th>${t("Khách", "Client")}</th><th>${t("Số khoản", "Entries")}</th><th style="text-align:right">${t("Doanh thu ", "Revenue ")}${quarter}</th><th style="text-align:right">${t("Thuế ước tính", "Est. tax")}</th><th>${t("Kết nối", "Status")}</th><th></th></tr>
      ${r.clients.map((c) => `
        <tr>
          <td><b>${escHtml(c.name)}</b><div class="src">${escHtml(c.phone)}</div></td>
          <td>${Number(c.entries)}${c.lastEntryAt ? `<div class="src" title="${t("Khoản gần nhất", "Latest entry")}">${escHtml(dmy(c.lastEntryAt))}</div>` : ""}</td>
          <td class="amt">${vnd(c.quarterRevenue)}</td>
          <td class="amt">${tax(c)}</td>
          <td class="agent-flags">${flags(c)}</td>
          <td class="agent-actions">
            <button class="btn ghost" data-view="${escHtml(c.phone)}">${t("Xem sổ", "View")}</button>
            <button class="btn ghost" data-decl="${escHtml(c.phone)}">${t("Bản nháp", "Draft")}</button>
          </td>
        </tr>`).join("")}
    </table>
    <div class="src" style="margin-top:8px">${t("Chữ cái = Điểm Sổ Sạch · ngày dưới số khoản = lần ghi gần nhất", "Letter = Sổ Sạch Score · date under entries = latest entry")}</div>`;
    box.querySelectorAll("[data-decl]").forEach((b) => b.addEventListener("click", () => openClientDeclaration(b.dataset.decl)));
    box.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => clientModal(b.dataset.view)));
  }

  async function clientModal(phone) {
    const d = await api(clientUrl(phone));
    if (!d.ok) return fail(d);
    // tax.known === false: oltre una certa soglia il calcolo non è nostro, niente cifre.
    const showTax = d.tax && !d.tax.exempt && d.tax.known !== false;
    showModal(`
      <div class="modal-head">${escHtml(d.client.name || d.client.phone)} — ${escHtml(d.quarter.label)}</div>
      <div class="modal-body">
        <div class="conf-note">${t("Thu trong quý", "Income this quarter")}: <b>${vnd(d.quarter.revenue)}</b>${showTax ? ` · ${t("Thuế quý ước tính", "Est. quarterly tax")}: <b>${vnd(d.tax.total)}</b>` : ""}${d.filing?.deadline ? ` · ${t("Hạn", "Due")}: <b>${escHtml(dmy(d.filing.deadline))}</b>` : ""}</div>
        ${d.taxStatus ? `<div class="conf-note">${escHtml(L(d.taxStatus))}</div>` : ""}
        <div class="ledger">${d.entries.length ? `<table>
          ${d.entries.slice(0, 30).map((e) => `<tr class="${e.type === "thu" ? "thu" : "chi"}"><td>${escHtml(dmy(e.date))}</td><td>${escHtml(e.counterparty || e.description)}</td><td class="amt">${e.type === "thu" ? "+" : "−"}${vnd(e.amount)}</td></tr>`).join("")}
        </table>` : `<div class="empty">${t("Sổ trống", "Empty ledger")}</div>`}</div>
        <div class="btn-row">
          <button class="btn ghost block" id="agCsvBtn">CSV</button>
          <button class="btn ghost block" id="agDeclBtn">${t("Bản nháp", "Draft")}</button>
          <button class="btn ghost block" id="dClose2">${T("d_close")}</button>
        </div>
      </div>`);
    $("#dClose2").addEventListener("click", closeModal);
    $("#agCsvBtn").addEventListener("click", () => downloadCsv(clientUrl(phone) + "/export.csv", `so-sach-${phone}.csv`));
    $("#agDeclBtn").addEventListener("click", () => openClientDeclaration(phone));
  }

  // ---- Card Sheets (#how) → sezione Sheets del modal Tài khoản ----
  // Loggato: apre il modal account e scorre all'ancora #sheetsBox. Anonimo:
  // la sezione Sheets vive solo dietro il login → si apre la registrazione.
  async function openSheets() {
    if (!getToken()) return authModal("register");
    if (!ME) await renderAcct();
    if (!ME) return;
    await accountModal();
    $("#sheetsBox")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  $("#sheetsTrust")?.addEventListener("click", (e) => { e.preventDefault(); openSheets(); });

  Object.assign(window.SS, { renderAcct, onLoginRequired });
  renderAcct();
  // Dalla pagina per gli đại lý: si arriva già sulla registrazione giusta.
  if (location.hash === "#dai-ly" && !getToken()) authModal("register", "", "agent");
})();
