// ============================================================================
//  Sổ Sạch — pagina per gli đại lý thuế: tabella dimostrativa (/api/agent/demo).
//  Stava nella home, dove a chi vende bún bò non serve. La dashboard VERA
//  dell'đại lý resta nella home, dopo il login (account.js, #agentSec).
// ============================================================================
const $ = (s) => document.querySelector(s);
let LANG = localStorage.getItem("ss_lang") || "vi";
let DEMO = null, PILOT = true;

const I18N = {
  ...COMMON,
  kicker: { vi: "Dành cho đại lý thuế", en: "For tax agents" },
  h1: { vi: "Sổ của nhiều hộ kinh doanh trong một bảng", en: "Many households' books on one board" },
  trial_note: { vi: "<b>Bản thử nghiệm, miễn phí.</b> Số liệu là bản nháp, bạn kiểm tra lại trước khi nộp.", en: "<b>An experiment, free of charge.</b> Figures are drafts: check them before you file anything." },
  intro: { vi: "Bạn mời khách bằng mã của mình. Khách xác nhận thì sổ của họ hiện trong bảng của bạn: doanh thu, thuế ước tính, bản nháp giấy tờ thuế, xuất CSV. Bên dưới là một đại lý mẫu.", en: "You invite clients with your code. Once they confirm, their book appears on your board: revenue, estimated tax, draft tax paperwork, CSV export. Below is a sample agency." },
  cta: { vi: "Tạo tài khoản đại lý", en: "Create an agent account" },
  foot: { vi: "© 2026 Sổ Sạch. Bản thử nghiệm, miễn phí. Số liệu thuế là ước tính.", en: "© 2026 Sổ Sạch. An experiment, free of charge. Tax figures are estimates." },
  home: { vi: "Trang chính", en: "Home" },
  code: { vi: "Mã mời", en: "Invite code" },
  clients: { vi: "hộ kinh doanh", en: "households" },
  receipts: { vi: "khoản đã ghi", en: "entries" },
  tracked: { vi: "doanh thu đã ghi trong năm", en: "revenue recorded this year" },
  avg: { vi: "điểm trung bình", en: "average score" },
  ready: { vi: "sổ đạt điểm A hoặc B", en: "books graded A or B" },
  income: { vi: "hoa hồng đại lý / tháng", en: "agent commission / mo" },
  at100: { vi: "{v} với 100 hộ", en: "{v} at 100 households" },
  credit_t: { vi: "Hồ sơ tín dụng danh mục", en: "Portfolio credit file" },
  credit_p: { vi: "Điều một ngân hàng hay quỹ tín dụng muốn xem: dòng tiền được ghi đều đặn của cả một danh mục hộ kinh doanh, nhóm khách xưa nay chưa có hồ sơ tín dụng nào. Đây mới là hướng đang thử nghiệm.", en: "What a bank or credit fund wants to see: regularly recorded cash flow across a whole portfolio of micro-businesses, a segment that has never had a credit file. This is still only a direction under test." },
  th_name: { vi: "Hộ kinh doanh", en: "Household" },
  th_score: { vi: "Điểm", en: "Score" },
  th_rev: { vi: "Doanh thu quý", en: "Quarter revenue" },
  th_proj: { vi: "Ước tính năm", en: "Estimated year" },
  th_tax: { vi: "Thuế quý (ước tính)", en: "Quarter tax (est.)" },
  exempt: { vi: "không", en: "none" },
  demo_note: { vi: "Dữ liệu trình diễn, không phải khách thật. Thuế và điểm được tính bằng chính công cụ của Sổ Sạch.", en: "Demo data, not real clients. Tax and scores are computed by the same tools Sổ Sạch uses." },
};
const T = (k, vars) => {
  let s = I18N[k][LANG] || I18N[k].vi;
  if (vars) for (const [key, v] of Object.entries(vars)) s = s.replace(`{${key}}`, () => v);
  return s;
};

function render() {
  document.documentElement.lang = LANG;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.innerHTML = T(el.dataset.i18n); });
  $("#langBtn").textContent = LANG === "vi" ? "EN" : "VI";
  const box = $("#agencyBox");
  box.parentElement.classList.toggle("hidden", !DEMO);
  if (!DEMO) return;
  const d = DEMO, p = d.portfolio;
  const seg = (g, n) => n ? `<i class="g${g}" style="flex:${Number(n)}" title="${g}: ${Number(n)}"><b>${Number(n)}</b></i>` : "";
  const stat = (v, label) => `<div><b>${v}</b><span>${label}</span></div>`;
  box.innerHTML = `
    <div class="ag-head">
      <div><b>${escHtml(d.agency.name)}</b><span>${escHtml(d.agency.district)} · ${T("code")} <b>${escHtml(d.agency.code)}</b> · ${escHtml(d.quarter)}</span></div>
    </div>
    <div class="ag-stats${PILOT ? " five" : ""}">
      ${stat(Number(p.households), T("clients"))}
      ${stat(Number(p.receipts).toLocaleString("vi-VN"), T("receipts"))}
      ${stat(vndShort(p.tracked), T("tracked"))}
      ${stat(Number(p.avgScore), T("avg"))}
      ${stat(Number(p.loanReadyPct) + "%", T("ready"))}
      ${PILOT ? "" : stat(vndShort(p.agentMonthlyVND), `${T("income")}<br/><em>${T("at100", { v: vndShort(p.agentAt100VND) })}</em>`)}
    </div>
    <div class="ag-credit">
      <div class="ag-credit-h"><b>${T("credit_t")}</b></div>
      <div class="ag-dist">${["A", "B", "C", "D"].map((g) => seg(g, p.distribution[g])).join("")}</div>
      <p>${T("credit_p")}</p>
    </div>
    <div class="ledger">
      <table>
        <tr><th>${T("th_name")}</th><th>${T("th_score")}</th>
            <th style="text-align:right">${T("th_rev")}</th>
            <th style="text-align:right">${T("th_proj")}</th>
            <th style="text-align:right">${T("th_tax")}</th></tr>
        ${d.clients.map((c) => `
          <tr>
            <td><b>${escHtml(c.name)}</b><div class="src">${escHtml(LANG === "vi" ? c.categoryVi : c.categoryEn)}</div></td>
            <td><span class="gr g${escHtml(c.grade)}">${Number(c.score)}<small>${escHtml(c.grade)}</small></span></td>
            <td class="amt">${vndShort(c.quarterRevenue)}</td>
            <td class="amt">${vndShort(c.projection)}</td>
            <td class="amt">${c.exempt ? `<span class="ex">${T("exempt")}</span>` : c.quarterTax == null ? "—" : vnd(c.quarterTax)}</td>
          </tr>`).join("")}
      </table>
    </div>
    <div class="score-note" style="margin-top:10px">${T("demo_note")}</div>`;
}

$("#langBtn").addEventListener("click", () => {
  LANG = LANG === "vi" ? "en" : "vi";
  localStorage.setItem("ss_lang", LANG);
  render();
});

render();
const get = (u) => fetch(u).then((r) => r.json()).catch(() => null);
Promise.all([get("/api/agent/demo"), get("/api/config")]).then(([demo, cfg]) => {
  if (demo?.ok) DEMO = demo;
  // La commissione si mostra solo quando esiste qualcosa da pagare.
  if (cfg?.billing) PILOT = cfg.billing === "pilot";
  render();
});
