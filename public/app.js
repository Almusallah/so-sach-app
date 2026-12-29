// ============================================================================
//  Sổ Sạch — frontend (VI primario, EN toggle).
//  Flusso: foto → /api/extract → conferma → /api/ledger → dashboard + bozza.
//  Dashboard: card → Điểm Sổ Sạch → soglia 1 tỷ → stato fiscale → grafico.
//  Le frasi sul fisco arrivano dal server (taxStatus, notes): qui non se ne
//  compone nessuna, così sito e bot non possono dire due cose diverse.
//  Prima di questo file va caricato common.js (escHtml, vnd, dmy, termsBlock…).
// ============================================================================
const $ = (s, r = document) => r.querySelector(s);

// Sandbox anonima PRIVATA per visitatore (prima tutti condividevano uid=demo).
const ANON = localStorage.getItem("ss_anon") ||
  (() => { const v = "w" + Math.random().toString(36).slice(2, 12); localStorage.setItem("ss_anon", v); return v; })();
const Q = "?uid=" + ANON;

// api(): allega il Bearer token quando l'utente è loggato — il server allora
// usa il libro dell'account invece della sandbox anonima (stessi endpoint).
//   rete giù            → striscia d'errore persistente e rilancia, così il
//                         chiamante non prosegue con dati fantasma
//   risposta non-JSON   → { ok: false, error }: è il server, non la rete
//   401 login_required  → via il token morto, si apre il login
//   403 terms_required  → dialogo dei termini, poi la richiesta si ripete UNA volta
// quiet: true per le chiamate di contorno (lettura importo, lingua): niente
// strisce né dialoghi per qualcosa che l'utente non ha chiesto.
// open: true per ciò che non dipende da chi chiede: parte senza token, così una
// sessione scaduta non impedisce di leggere un importo.
const api = async (u, { quiet, open, repeated, ...opts } = {}) => {
  const token = open ? null : localStorage.getItem("ss_token");
  const headers = { ...(opts.headers || {}), ...(token ? { Authorization: "Bearer " + token } : {}) };
  let r;
  try { r = await fetch(u, { ...opts, headers }); }
  catch (e) { if (!quiet) showError(T("err_net")); throw e; }
  const d = (await r.json().catch(() => null)) || { ok: false, error: T("err_server") };
  if (quiet) return d;
  if (r.status === 401 && d.code === "login_required") {
    // Più richieste in volo con lo stesso token morto: il login si apre una volta.
    if (token && localStorage.getItem("ss_token") === token) {
      localStorage.removeItem("ss_token");
      window.SS.onLoginRequired?.();
    }
  } else if (r.status === 403 && d.code === "terms_required" && !repeated) {
    if (await askTerms()) return api(u, { ...opts, repeated: true });
    d.error = T("terms_needed");
  }
  return d;
};
const postJson = (u, body, extra = {}) =>
  api(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...extra });

// L'errore di una risposta, nella striscia. Il login scaduto ha già il suo dialogo.
const fail = (r, key = "err_generic") => { if (r?.code !== "login_required") showError(T(key, { e: r?.error || "?" })); };

let LANG = localStorage.getItem("ss_lang") || "vi";
let CONFIG = null;
let manualType = "thu";

const I18N = {
  nav_app: { vi: "Sổ của tôi", en: "My ledger" },
  trial_note: { vi: "<b>Bản thử nghiệm, miễn phí.</b> Số liệu là bản nháp, bạn kiểm tra lại trước khi nộp.", en: "<b>An experiment, free of charge.</b> Figures are drafts: check them before you file anything." },
  hero_h1: { vi: "Chụp hoá đơn.<br/><span class=\"hero-grad\">Sổ sách tự lo.</span>", en: "Snap the receipt.<br/><span class=\"hero-grad\">The books do themselves.</span>" },
  hero_p: { vi: "Gửi ảnh hoá đơn hoặc nhắn số tiền vào Zalo, <b>Sổ Sạch</b> ghi vào sổ thu chi, cho bạn xem doanh thu so với ngưỡng 1 tỷ và soạn bản nháp giấy tờ thuế. Tiếng Việt dễ hiểu, không cần biết kế toán.", en: "Send a receipt photo or type an amount on Zalo: <b>Sổ Sạch</b> writes it in your book, shows your revenue against the 1 tỷ (1 billion đồng) threshold and drafts the tax paperwork. Plain language, no accounting needed." },
  // La coppia CTA unica (identica in hero / #how / #ways).
  cta_zalo: COMMON.zalo_open,
  cta_join: { vi: "Đăng ký danh sách chờ", en: "Join the waiting list" },
  cta_web: { vi: "Thử trên web", en: "Try it on the web" },
  zalo_scan: COMMON.zalo_scan,
  trust1: { vi: "Dùng ngay trong Zalo", en: "Works inside Zalo" },
  trust2: { vi: "Xem doanh thu so với ngưỡng 1 tỷ", en: "See your revenue against the 1 tỷ threshold" },
  trust3: { vi: "Bản nháp giấy tờ thuế để bạn kiểm tra", en: "Draft tax paperwork for you to check" },
  s1: { vi: "hạn thông báo doanh thu năm {y} (dưới 1 tỷ)", en: "deadline to report {y} revenue (below 1 tỷ)" },
  s2_n: { vi: "1 tỷ", en: "1 tỷ (1 billion)" },
  s2: { vi: "doanh thu cả năm từ mức này trở xuống: không nộp GTGT, TNCN và tờ khai quý", en: "yearly revenue up to this: no GTGT (VAT), no TNCN (income tax), no quarterly tờ khai" },
  s3: { vi: "miễn phí, đang thử nghiệm", en: "free, still an experiment" },
  how_kicker: { vi: "Cách hoạt động", en: "How it works" },
  how_h2: { vi: "Ba bước, không cần biết kế toán", en: "Three steps, zero accounting" },
  // Card Google Sheets (#how): il click apre la sezione Sheets del modal.
  how_sheets: { vi: "Muốn có bản riêng? Sổ có thể tự chép sang một Google Sheet <b>của bạn</b>. Bạn ngắt kết nối lúc nào cũng được.", en: "Want your own copy? The book can copy itself to a Google Sheet <b>of yours</b>. Disconnect whenever you like." },
  how_sheets_go: { vi: "Cách kết nối →", en: "How to connect →" },
  // Mock chat dell'hero: SOLO comandi reali ("quý"/"sổ") e risposte nel
  // formato di src/zalo.js. In EN si traduce la cornice, i termini fiscali
  // (tờ khai, hạn nộp, 1 tỷ, quý, sổ) restano vietnamiti — come fa il bot.
  hc_entry: { vi: "Đã ghi vào Sổ Sạch:<br/>CHI 385.000đ · Đại lý gạo Minh Tâm, Mua gạo · 28/12/2026<br/><br/>Sai thì trả lời \"sửa\" · \"quý\" xem quý · \"sổ\" xem năm", en: "Recorded in Sổ Sạch:<br/>OUT 385.000đ · Đại lý gạo Minh Tâm, Mua gạo · 28/12/2026<br/><br/>Wrong? Reply \"undo\" · \"quarter\" · \"year\"" },
  hc_quarter: { vi: "Quý 4/2026, tính đến 28/12/2026<br/>Thu: 48.450.000đ<br/>Chi: 17.120.000đ<br/>Còn lại (thu − chi): 31.330.000đ<br/>Cả năm 2026, thu: 166.860.000đ<br/><br/>Dưới 1 tỷ: không phải nộp GTGT, TNCN và không phải nộp tờ khai quý. Chỉ cần thông báo doanh thu cả năm (mẫu 01/TKN-CNKD), chậm nhất 31/01/2027.", en: "Quý 4/2026 (quarter), as of 28/12/2026<br/>In (thu): 48.450.000đ<br/>Out (chi): 17.120.000đ<br/>Left (thu − chi): 31.330.000đ<br/>Year 2026, in: 166.860.000đ<br/><br/>Below 1 tỷ: no GTGT, no TNCN and no quarterly tờ khai. Just one notice of the year's revenue (mẫu 01/TKN-CNKD), by 31/01/2027." },
  w_kicker: { vi: "Doanh thu vào sổ", en: "Getting revenue in" },
  w_h2: { vi: "Không ai chụp 200 ly cà phê", en: "Nobody photographs 200 coffees" },
  w_p: { vi: "Hoá đơn mua hàng thì chụp là xong. Còn tiền bán mỗi ngày? Chọn cách nào tiện nhất cho bạn.", en: "Purchase invoices are easy: just snap them. But daily sales? Pick whichever way suits you." },
  w1_t: { vi: "Chụp tờ giấy ghi tay", en: "Photograph your handwritten sheet" },
  w1_p: { vi: "Bạn vẫn ghi sổ tay như xưa. Cuối ngày chụp tờ có dòng tổng, gửi vào Zalo. Mỗi ảnh Sổ Sạch đọc một khoản.", en: "Keep your paper notebook as always. At closing time photograph the sheet with the day's total and send it on Zalo. Each photo becomes one entry." },
  w2_t: { vi: "Gõ tổng ngày, 5 giây", en: "Type the day's total, 5 seconds" },
  w2_p: { vi: "Nhanh nhất: nhắn <b>thu 2tr4</b> hoặc <b>chi 500k</b>. Viết 2tr4, 2.400.000 hay 500 nghìn đều được.", en: "Fastest: send <b>thu 2tr4</b> (in) or <b>chi 500k</b> (out). 2tr4, 2.400.000 or 500 nghìn all work." },
  w3_t: { vi: "Nhập trên web", en: "Enter it on the web" },
  w3_p: { vi: "Mở trang này trên máy tính hay điện thoại, gõ số tiền rồi bấm Ghi vào sổ. Có tài khoản và kết nối Zalo thì sổ trên Zalo và trên web là một.", en: "Open this page on a computer or phone, type the amount and record it. With an account linked to Zalo, the Zalo book and the web book are one." },
  w_note: { vi: "Sổ Sạch không kết nối với tài khoản ngân hàng. Tiền mặt hay chuyển khoản, bạn gõ hoặc chụp thì mới có trong sổ.", en: "Sổ Sạch is not connected to any bank account. Cash or transfer, it is in the book only if you type it or photograph it." },
  how1_t: { vi: "Chụp & gửi", en: "Snap & send" },
  how1_p: { vi: "Chụp hoá đơn, biên lai, hay màn hình chuyển khoản, rồi gửi vào Zalo Sổ Sạch như gửi cho bạn bè.", en: "Photograph receipts, bills or bank-transfer screens and send them to Sổ Sạch on Zalo like you'd message a friend." },
  how2_t: { vi: "AI ghi sổ", en: "AI writes the ledger" },
  how2_p: { vi: "Sổ Sạch đọc ảnh, phân loại thu hay chi và ghi vào sổ. AI có thể đọc sai: bạn xem lại, sai thì trả lời \"sửa\".", en: "Sổ Sạch reads the photo, sorts it into money in or out and records it. The AI can misread: check it, and reply \"undo\" if it is wrong." },
  how3_t: { vi: "Có bản nháp giấy tờ thuế", en: "Draft tax paperwork" },
  how3_p: { vi: "Doanh thu năm từ 1 tỷ trở xuống: số liệu cho thông báo doanh thu năm (01/TKN-CNKD). Trên 1 tỷ: bản nháp tờ khai quý (01/CNKD). Bạn kiểm tra rồi tự nộp.", en: "Yearly revenue up to 1 tỷ: the figures for the yearly revenue notice (01/TKN-CNKD). Above 1 tỷ: a draft quarterly tờ khai (01/CNKD). You check it and file it yourself." },
  app_kicker: { vi: "Sổ của tôi · bản thử nghiệm", en: "My ledger · experimental" },
  app_h2: { vi: "Thử ngay trên web", en: "Try it on the web" },
  app_p: { vi: "Bản web của Sổ Sạch. Trên Zalo thì mọi thứ nằm trong khung chat.", en: "The web version of Sổ Sạch. On Zalo everything happens in the chat." },
  add_title: { vi: " Thêm hoá đơn", en: " Add a receipt" },
  drop_label: { vi: "Chụp hoặc chọn ảnh hoá đơn", en: "Snap or choose a receipt photo" },
  drop_hint: { vi: "AI đọc và điền sẵn, bạn xem lại rồi mới lưu", en: "AI reads and pre-fills; you check before saving" },
  or: { vi: "hoặc nhập tay", en: "or enter manually" },
  seg_thu: { vi: " Thu", en: " Income" },
  seg_chi: { vi: " Chi", en: " Expense" },
  ph_amount: { vi: "Số tiền", en: "Amount (đồng)" },
  amt_hint: { vi: "Gõ kiểu nào cũng được: 2tr4, 500k, 2.400.000", en: "Type it any way you like: 2tr4, 500k, 2.400.000" },
  amt_bad: { vi: "Mình chưa hiểu số tiền này. Bạn gõ lại giúp, ví dụ 2tr4, 500k hoặc 2.400.000.", en: "I can't read this amount. Please retype it, e.g. 2tr4, 500k or 2.400.000." },
  ph_who: { vi: "Khách / nhà cung cấp", en: "Customer / supplier" },
  ph_desc: { vi: "Mô tả", en: "Description" },
  ph_name: { vi: "Tên hộ kinh doanh (ghi trên bản nháp)", en: "Business name (printed on the draft)" },
  cat_none: { vi: "Chưa chọn", en: "Not chosen yet" },
  cat_label: { vi: "Ngành nghề (quyết định thuế suất)", en: "Business category (sets tax rates)" },
  add_btn: { vi: "Ghi vào sổ", en: "Record entry" },
  dash_title: { vi: " Tổng quan", en: " Overview" },
  decl_btn: { vi: "Xem giấy tờ thuế (bản nháp)", en: "View tax paperwork (draft)" },
  decl_btn_notice: { vi: "Xem thông báo doanh thu năm (bản nháp)", en: "View yearly revenue notice (draft)" },
  decl_btn_quarterly: { vi: "Xem tờ khai quý (bản nháp)", en: "View quarterly tờ khai (draft)" },
  ledger_title: { vi: " Sổ thu chi", en: " Ledger" },
  zb_kicker: { vi: "Trên Zalo", en: "On Zalo" },
  zb_h2: { vi: "Sổ Sạch sống trong Zalo của bạn", en: "Sổ Sạch lives inside your Zalo" },
  zb_p: { vi: "Không cần cài thêm ứng dụng. Mở Sổ Sạch trên Zalo, bấm Quan tâm, rồi gửi ảnh hoá đơn hoặc nhắn số tiền.", en: "No extra app to install. Open Sổ Sạch on Zalo, tap Quan tâm (follow), then send a receipt photo or type an amount." },
  foot: { vi: "© 2026 Sổ Sạch. Bản thử nghiệm, miễn phí. Số liệu thuế là ước tính, bạn kiểm tra lại trước khi nộp.", en: "© 2026 Sổ Sạch. An experiment, free of charge. Tax figures are estimates: check them before filing." },
  terms_link: COMMON.terms_link,
  foot_agent: { vi: "Dành cho đại lý thuế", en: "For tax agents" },
  foot_co: { vi: "Sổ Sạch là tên sản phẩm/dịch vụ do CÔNG TY TNHH OFFICINE GẶP sở hữu và vận hành", en: "Sổ Sạch is a product/service name owned and operated by CÔNG TY TNHH OFFICINE GẶP" },
  foot_mst: { vi: "Mã số doanh nghiệp: 0316904153 — Phòng Đăng ký kinh doanh, Sở Tài chính Thành phố Hồ Chí Minh", en: "Enterprise code: 0316904153 — Business Registration Office, Department of Finance, Ho Chi Minh City" },
  foot_addr: { vi: "Địa chỉ trụ sở chính: Lầu 1, Tòa nhà H3, 384 Hoàng Diệu, Phường Khánh Hội, Thành phố Hồ Chí Minh, Việt Nam", en: "Registered office: Floor 1, H3 Building, 384 Hoàng Diệu, Khánh Hội Ward, Ho Chi Minh City, Vietnam" },
  foot_rep: { vi: "Người đại diện theo pháp luật: YURI FRASSI — Chủ tịch Hội đồng thành viên", en: "Legal representative: YURI FRASSI — Chairman of the Members' Council" },
  foot_contact: { vi: "Điện thoại: 0373 771 521 · Email: yuri@officinegap.com · Website chính thức: sosach.com.vn", en: "Phone: 0373 771 521 · Email: yuri@officinegap.com · Official website: sosach.com.vn" },
  // dinamiche
  card_thu: { vi: "Thu năm {y}", en: "Income {y}" },
  card_chi: { vi: "Chi năm {y}", en: "Expenses {y}" },
  card_lai: { vi: "Còn lại (thu − chi)", en: "Left (in − out)" },
  bar_taxfree: { vi: "Ngưỡng chịu thuế (1 tỷ)", en: "Taxable threshold (1B)" },
  proj: { vi: "dự kiến cả năm", en: "projected/yr" },
  recorded: { vi: "đã ghi", en: "recorded" },
  next_year: { vi: "Năm {y} đến nay: thu {r}, chi {e}.", en: "{y} so far: in {r}, out {e}." },
  tax_deadline: { vi: "Hạn nộp tờ khai quý {q}", en: "Q{q} tờ khai due" },
  confirm_title: { vi: "Xác nhận hoá đơn", en: "Confirm receipt" },
  conf_demo: { vi: " Bản demo: AI chưa kết nối, số liệu ví dụ — hãy sửa cho đúng rồi lưu.", en: " Demo mode: AI not connected, sample values — edit then save." },
  conf_ai: { vi: "AI đã đọc ảnh (độ tin cậy {c}%) — kiểm tra rồi lưu.", en: "AI read the image ({c}% confidence) — check and save." },
  save: { vi: "Lưu vào sổ", en: "Save to ledger" },
  cancel: { vi: "Huỷ", en: "Cancel" },
  saved: { vi: " Đã ghi vào sổ", en: " Recorded" },
  deleted: { vi: "Đã xoá", en: "Deleted" },
  reading: { vi: "AI đang đọc ảnh…", en: "AI is reading the photo…" },
  photo_fail: { vi: "Mình chưa đọc được ảnh này. Bạn chụp lại rõ số tiền, hoặc nhập tay bên dưới.", en: "I couldn't read this photo. Take it again with the amount clearly visible, or type it in below." },
  th_date: { vi: "Ngày", en: "Date" }, th_what: { vi: "Nội dung", en: "Item" }, th_amt: { vi: "Số tiền", en: "Amount" },
  empty_ledger: { vi: "Chưa có gì trong sổ — chụp hoá đơn đầu tiên đi! ", en: "Ledger is empty — snap your first receipt! " },
  sample_btn: { vi: " Xem thử với sổ mẫu 4 tháng", en: " Load a 4-month sample book" },
  sample_hint: { vi: "Chưa muốn nhập số thật? Nạp sổ mẫu của một quán bún bò để xem điểm, biểu đồ và bản nháp hoạt động.", en: "Not ready for real numbers? Load a noodle-shop sample book to see the score, chart and draft in action." },
  sample_on: { vi: "Trong sổ đang có số liệu mẫu.", en: "The book contains sample figures." },
  sample_clear: { vi: "Xoá sổ mẫu", en: "Clear sample" },
  sample_loaded: { vi: " Đã nạp sổ mẫu — xem điểm và biểu đồ!", en: " Sample loaded — check the score and chart!" },
  sample_cleared: { vi: "Đã xoá sổ mẫu", en: "Sample cleared" },
  sample_tag: { vi: "sổ mẫu", en: "sample" },
  del_arm: { vi: "Chạm lần nữa để xoá", en: "Tap again to delete" },
  reader_down: { vi: "Máy đọc ảnh đang trục trặc, không phải do ảnh của bạn. Bạn nhập tay bên dưới giúp mình nhé.", en: "The photo reader is having trouble; it is not your photo. Please type the entry in below." },
  more_entries_out: { vi: "… còn {n} khoản cũ hơn", en: "… {n} older entries" },
  more_entries: { vi: "… còn {n} khoản cũ hơn — xuất CSV để xem tất cả", en: "… {n} older entries — export CSV to see all" },
  // Bảng khách hàng của đại lý (#agentSec)
  as_kicker: { vi: "Đại lý thuế", en: "Tax agent" },
  as_h2: { vi: "Khách hàng của bạn", en: "Your clients" },
  as_code: { vi: "Mã mời:", en: "Invite code:" },
  as_p: { vi: "Khách nhập mã của bạn và xác nhận, sổ của họ hiện ở đây. Bạn xem được doanh thu, thuế ước tính và bản nháp giấy tờ thuế của từng khách.", en: "Clients enter your code and confirm, and their book appears here. You can see each client's revenue, estimated tax and draft tax paperwork." },
  // Điểm Sổ Sạch
  score_title: { vi: "Điểm Sổ Sạch", en: "Sổ Sạch Score" },
  score_sub: { vi: "Sổ ghi đều và đủ đến đâu", en: "How regular and complete your book is" },
  grade_A: { vi: "Sổ rất đều và đầy đủ", en: "Very regular, complete book" },
  grade_B: { vi: "Sổ tốt, còn thiếu chút ít", en: "Good book, a few gaps left" },
  grade_C: { vi: "Khá, cần ghi đều tay hơn", en: "Fair, needs more regular entries" },
  grade_D: { vi: "Mới bắt đầu, cứ ghi tiếp!", en: "Just starting, keep going!" },
  score_note: { vi: "Điểm này chỉ đo độ đều và độ đầy đủ của sổ. Đây không phải điểm tín dụng.", en: "This only measures how regular and complete the book is. It is not a credit score." },
  chart_title: { vi: "Dòng tiền năm {y}", en: "Cash flow {y}" },
  leg_thu: { vi: "Thu", en: "In" },
  leg_chi: { vi: "Chi", en: "Out" },
  d_made: { vi: "Ngày lập", en: "Prepared on" },
  d_due: { vi: "Hạn nộp", en: "Deadline" },
  d_declared: { vi: "Trong đó tự khai (chưa có chứng từ)", en: "Of which self-declared (no document)" },
  op_btn: { vi: "Mang sổ cũ sang", en: "Bring your old book across" },
  op_title: { vi: "Mang sổ cũ sang", en: "Bring your old book across" },
  op_why: {
    vi: "Ngưỡng 1 tỷ tính theo doanh thu <b>cả năm</b>. Nếu bạn bắt đầu giữa năm, sổ thiếu các tháng trước nên Sổ Sạch không biết bạn đã tới ngưỡng hay chưa. Điền doanh thu từng quý theo sổ cũ (quyển tay, Excel, phần mềm khác) là đủ. Quý chưa mở bán thì điền 0. Quý đang có khoản trong sổ thì chỉ điền phần chưa ghi.",
    en: "The 1 tỷ threshold is measured on <b>full-year</b> revenue. If you start mid-year the earlier months are missing, so Sổ Sạch can't tell whether you have reached it. Enter each quarter's revenue from your old book (notebook, Excel, another app). Enter 0 for a quarter before you opened. For a quarter already in the book, enter only what is not recorded yet." },
  op_note: {
    vi: "Các số này được ghi là <b>tự khai</b>: tính vào doanh thu năm và bản nháp giấy tờ thuế, nhưng <b>không tính vào Điểm Sổ Sạch</b>.",
    en: "These are recorded as <b>self-declared</b>: they count towards the year's revenue and the draft paperwork, but <b>not</b> towards your Sổ Sạch Score." },
  op_year: { vi: "Năm", en: "Year" },
  op_rev: { vi: "Doanh thu", en: "Revenue" },
  op_exp: { vi: "Chi phí", en: "Expenses" },
  op_save: { vi: "Lưu", en: "Save" },
  op_saved: { vi: "Đã lưu số liệu cũ.", en: "Earlier figures saved." },
  d_period: { vi: "Kỳ", en: "Period" },
  d_taxpayer: { vi: "Người nộp thuế", en: "Taxpayer" },
  d_cat: { vi: "Ngành nghề", en: "Category" },
  d_rev: { vi: "Doanh thu trong quý", en: "Revenue this quarter" },
  d_year_rev: { vi: "Doanh thu cả năm {y}", en: "Revenue for {y}" },
  d_vat: { vi: "Thuế GTGT (thuế suất {r}%)", en: "GTGT / VAT (rate {r}%)" },
  d_pit: { vi: "Thuế TNCN (thuế suất {r}%)", en: "TNCN / income tax (rate {r}%)" },
  d_pitcut: { vi: "đã giảm {n}", en: "after a {n} reduction" },
  d_tax: { vi: "Số thuế", en: "Tax amount" },
  d_tax_trade: { vi: "Chưa chọn ngành nghề nên chưa tính", en: "Not worked out: no category chosen yet" },
  d_tax_unknown: { vi: "Chưa tính được, xem ghi chú bên dưới", en: "Not calculated, see the notes below" },
  d_tot: { vi: "TỔNG THUẾ (ƯỚC TÍNH)", en: "TOTAL TAX (ESTIMATE)" },
  d_agent: { vi: "Đại lý thuế của bạn", en: "Your tax agent" },
  d_by_agent: { vi: "Đại lý thuế lập", en: "Prepared by tax agent" },
  d_madewith: { vi: "Tạo bởi", en: "Made with" },
  d_print: { vi: " In / Lưu PDF", en: " Print / Save PDF" },
  d_close: { vi: "Đóng", en: "Close" },
  // Google Sheets (modal Tài khoản)
  sh_title: { vi: " Google Sheets", en: " Google Sheets" },
  sh_sub: { vi: "Sổ của bạn tự chép sang một Google Sheet do <b>chính bạn</b> sở hữu — xem, chia sẻ, làm báo cáo tuỳ ý. Muốn thu hồi quyền? Xoá deployment trong Apps Script là xong.", en: "Your ledger auto-copies to a Google Sheet <b>you</b> own — view, share, build reports at will. To revoke access, just delete the Apps Script deployment." },
  sh_url: { vi: "Đường dẫn Apps Script (kết thúc bằng /exec)", en: "Apps Script URL (ends in /exec)" },
  sh_secret: { vi: "Mã bí mật (SECRET trong Apps Script)", en: "Secret (SECRET in the Apps Script)" },
  sh_secret_saved: { vi: "Mã bí mật đã lưu — không bao giờ hiển thị lại. Nhập mã mới nếu muốn đổi.", en: "Secret saved — never shown again. Enter a new one to change it." },
  sh_connect: { vi: "Kết nối", en: "Connect" },
  sh_disconnect: { vi: "Ngắt kết nối", en: "Disconnect" },
  sh_push: { vi: "Đẩy ngay", en: "Push now" },
  sh_last_ok: { vi: " Đồng bộ gần nhất: {t}", en: " Last sync: {t}" },
  sh_last_fail: { vi: " Lần đẩy gần nhất thất bại ({t}) — bấm Đẩy ngay để thử lại.", en: " Last push failed ({t}) — hit Push now to retry." },
  sh_never: { vi: "Chưa đồng bộ lần nào — bấm Đẩy ngay.", en: "Never synced yet — hit Push now." },
  sh_auto_note: { vi: "Sau khi kết nối, sổ tự đẩy sang Sheet khoảng 30 giây sau mỗi thay đổi.", en: "Once connected, the ledger pushes to your Sheet ~30 seconds after every change." },
  sh_saved: { vi: " Đã kết nối — dữ liệu thử đã sang Sheet của bạn.", en: " Connected — test data landed in your Sheet." },
  sh_test_fail: { vi: " Đã lưu cấu hình nhưng đẩy thử thất bại: {e}", en: " Config saved but the test push failed: {e}" },
  sh_pushed: { vi: " Đã đẩy sổ sang Google Sheet.", en: " Ledger pushed to your Google Sheet." },
  sh_removed: { vi: "Đã ngắt kết nối Google Sheets.", en: "Google Sheets disconnected." },
  sh_help_t: { vi: "Hướng dẫn cài đặt (một lần, ~2 phút)", en: "Setup guide (one time, ~2 minutes)" },
  sh_step1: { vi: "Tạo một Google Sheet trống.", en: "Create an empty Google Sheet." },
  sh_step2: { vi: "Mở <b>Tiện ích mở rộng → Apps Script</b> và dán đoạn mã bên dưới.", en: "Open <b>Extensions → Apps Script</b> and paste the code below." },
  sh_step3: { vi: "Đổi <b>SECRET</b> trong mã thành một chuỗi dài bất kỳ.", en: "Set <b>SECRET</b> in the code to any long random string." },
  sh_step4: { vi: "Bấm <b>Deploy → New deployment → Web app</b> · Execute as: <b>Me</b> · Who has access: <b>Anyone</b>, rồi sao chép đường dẫn <b>/exec</b>.", en: "Hit <b>Deploy → New deployment → Web app</b> · Execute as: <b>Me</b> · Who has access: <b>Anyone</b>, then copy the <b>/exec</b> URL." },
  sh_step5: { vi: "Dán đường dẫn + SECRET vào hai ô phía trên và bấm <b>Kết nối</b>.", en: "Paste the URL + SECRET into the two fields above and hit <b>Connect</b>." },
  sh_copy: { vi: " Sao chép mã", en: " Copy the code" },
  sh_copied: { vi: " Đã sao chép — dán vào Apps Script.", en: " Copied — paste it into Apps Script." },
  // Striscia d'errore persistente (rete giù / salvataggi falliti / Sheets).
  err_net: { vi: " Mất mạng — kiểm tra kết nối rồi thử lại.", en: " No connection — check your network and retry." },
  err_server: { vi: "Máy chủ chưa trả lời được. Bạn thử lại sau ít phút nhé.", en: "The server couldn't answer. Please try again in a few minutes." },
  // Termini d'uso: si chiedono alla prima scrittura (403 terms_required).
  terms_title: { vi: "Trước khi ghi sổ", en: "Before you start" },
  terms_yes: { vi: "Đồng ý", en: "Agree" },
  terms_later: { vi: "Để sau", en: "Not now" },
  terms_needed: { vi: "Bạn cần đồng ý với điều khoản thì Sổ Sạch mới ghi được.", en: "Sổ Sạch can only record once you accept the terms." },
  err_amount: { vi: "Bạn nhập số tiền trước nhé.", en: "Enter an amount first." },
  err_save: { vi: " Chưa ghi được vào sổ: {e}", en: " Could not save the entry: {e}" },
  err_generic: { vi: " Có lỗi: {e}", en: " Something went wrong: {e}" },
};
// I valori entrano COSÌ COME SONO: chi li mette in innerHTML li passa da escHtml.
const T = (k, vars) => {
  let s = (I18N[k] || {})[LANG] || (I18N[k] || {}).vi || k;
  if (vars) for (const [key, v] of Object.entries(vars)) s = s.replace(`{${key}}`, () => v);
  return s;
};
// Testo bilingue del server ({ vi, en }).
const L = (o) => (o ? (LANG === "vi" ? o.vi : o.en) || o.vi : "") || "";
const MONTHS = { vi: ["T1","T2","T3","T4","T5","T6","T7","T8","T9","T10","T11","T12"], en: ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"] };

function applyI18n() {
  document.documentElement.lang = LANG;
  document.querySelectorAll("[data-i18n]").forEach((el) => { const k = el.dataset.i18n; if (I18N[k]) el.innerHTML = T(k); });
  $("#langBtn").textContent = LANG === "vi" ? "EN" : "VI";
  $("#drop").setAttribute("aria-label", T("drop_label"));
  // La comunicazione dei ricavi scade il 31/01 dell'anno dopo: a scadenza
  // passata si passa alla prossima, invece di lasciare in vetrina una data morta.
  const now = new Date();
  const due = now.getMonth() === 0 ? now.getFullYear() : now.getFullYear() + 1;
  $("#noticeDate").textContent = `31/01/${due}`;
  $("#noticeText").textContent = T("s1", { y: due - 1 });
}

let toastTimer;
function toast(msg, ms = Math.max(2200, String(msg).length * 60)) {
  const t = $("#toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, ms);
}
function hideToast() { $("#toast").classList.remove("show"); }
// Striscia d'errore PERSISTENTE: il toast va bene per i successi, ma un errore
// (rete, salvataggio, connessione Sheets) deve restare leggibile finché
// l'utente non lo chiude. Un nuovo errore sostituisce il testo.
function showError(msg) {
  const s = $("#errStrip");
  if (!s) return;
  $("#errStripMsg").textContent = msg;
  s.classList.remove("hidden");
}
function hideError() { $("#errStrip")?.classList.add("hidden"); }

// ---- Dialoghi ---------------------------------------------------------------------
// Un solo dialogo alla volta (#modal); `onClose` scatta comunque lo si chiuda:
// ✕, Esc, tocco fuori, o un altro dialogo che ne prende il posto.
let modalOnClose = null, focusBefore = null;
function dressDialog(box, titleId, onX) {
  const head = $(".modal-head", box);
  head.id = titleId;
  head.insertAdjacentHTML("beforeend", `<button type="button" class="modal-x" aria-label="${T("d_close")}">✕</button>`);
  $(".modal-x", head).addEventListener("click", onX);
  box.scrollTop = 0;
  box.focus({ preventScroll: true });
}
function showModal(html, { onClose = null } = {}) {
  const prev = modalOnClose; modalOnClose = null; prev?.();
  const bg = $("#modalBg");
  if (!bg.classList.contains("open")) focusBefore = document.activeElement;
  $("#modal").innerHTML = html;
  bg.classList.add("open");
  modalOnClose = onClose;
  dressDialog($("#modal"), "modalTitle", closeModal);
}
function closeModal() {
  const bg = $("#modalBg");
  if (!bg.classList.contains("open")) return;
  bg.classList.remove("open");
  const cb = modalOnClose; modalOnClose = null; cb?.();
  if (focusBefore?.isConnected) focusBefore.focus({ preventScroll: true });
}
// Domanda sì/no. `body` è HTML già pronto (i valori vanno passati da escHtml).
function confirmModal({ title, body, yes, no = T("cancel"), danger = false }) {
  return new Promise((resolve) => {
    showModal(`
      <div class="modal-head">${escHtml(title)}</div>
      <div class="modal-body">
        <p class="modal-text">${body}</p>
        <div class="btn-row">
          <button class="btn ${danger ? "danger" : "solid"} block" id="yesBtn">${escHtml(yes)}</button>
          <button class="btn ghost block" id="noBtn">${escHtml(no)}</button>
        </div>
      </div>`, { onClose: () => resolve(false) });
    $("#yesBtn").addEventListener("click", () => { resolve(true); closeModal(); });
    $("#noBtn").addEventListener("click", closeModal);
  });
}

// Dialogo dei termini. Sta su un livello SUO, sopra #modal: scatta mentre si
// salva una foto già corretta a mano, e quel modulo non deve andare perso.
let termsAsk = null, termsDecline = null;
function askTerms() {
  return (termsAsk ||= new Promise((resolve) => {
    const from = document.activeElement;
    const bg = document.createElement("div");
    bg.className = "modal-bg open terms-bg";
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="termsTitle" tabindex="-1">
      <div class="modal-head">${T("terms_title")}</div>
      <div class="modal-body">
        ${termsBlock(LANG, "termsOk")}
        <div class="err" id="termsErr" aria-live="polite"></div>
        <div class="btn-row">
          <button class="btn solid block" id="termsYes" disabled>${T("terms_yes")}</button>
          <button class="btn ghost block" id="termsNo">${T("terms_later")}</button>
        </div>
      </div></div>`;
    document.body.appendChild(bg);
    const done = (ok) => { termsAsk = termsDecline = null; bg.remove(); if (from?.isConnected) from.focus({ preventScroll: true }); resolve(ok); };
    termsDecline = () => done(false);
    dressDialog($(".modal", bg), "termsTitle", termsDecline);
    $("#termsOk", bg).addEventListener("change", (e) => { $("#termsYes", bg).disabled = !e.target.checked; });
    $("#termsNo", bg).addEventListener("click", termsDecline);
    $("#termsYes", bg).addEventListener("click", async (e) => {
      e.target.disabled = true;
      const cfg = await getConfig().catch(() => null);
      const r = await postJson("/api/terms/accept" + Q, { version: cfg?.terms?.version }, { quiet: true })
        .catch(() => ({ ok: false, error: T("err_net") }));
      if (r.ok) return done(true);
      $("#termsErr", bg).textContent = r.error || T("err_server");
      e.target.disabled = false;
    });
  }));
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (termsDecline) termsDecline(); else closeModal();
});

// Un salvataggio alla volta: due tocchi veloci scrivevano due voci.
async function busy(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try { return await fn(); } finally { btn.disabled = false; }
}

// ---- Importi scritti a mano -------------------------------------------------------
// Il testo si legge SOLO sul server (POST /api/amount, lo stesso lettore del
// bot). Toglierne le lettere qui trasformava "2tr4" in 24đ.
const amountRead = new Map();
async function readAmount(text) {
  const s = text.trim();
  if (!amountRead.has(s)) {
    const r = await postJson("/api/amount", { text: s }, { quiet: true, open: true });
    if (!("amount" in r)) throw new Error(r.error || T("err_server"));
    amountRead.set(s, r.amount);
  }
  return amountRead.get(s);
}
// Mostra sotto il campo l'importo capito ("= 2.400.000đ") mentre si scrive.
// value(): l'importo letto, 0 se il campo è vuoto o zero, null se non si legge
// (e allora lo dice in rosso e porta lì il cursore).
function amountField(input, hint) {
  let timer, turn = 0;
  const paint = (text, tone = "") => { hint.textContent = text; hint.className = "amt-hint " + tone; };
  const idle = () => paint(hint.dataset.idle ? T(hint.dataset.idle) : "");
  const look = async () => {
    const mine = ++turn;
    if (!input.value.trim()) return idle();
    const n = await readAmount(input.value).catch(() => null);
    if (mine !== turn) return;
    if (n) paint("= " + vnd(n), "ok"); else idle();
  };
  input.addEventListener("input", () => { turn++; clearTimeout(timer); timer = setTimeout(look, 220); });
  look();
  return {
    clear: () => { turn++; clearTimeout(timer); idle(); },
    refresh: look,
    empty: () => !input.value.trim(),
    async value() {
      const s = input.value.trim();
      if (!s || /^0+đ?$/.test(s)) return 0;
      clearTimeout(timer); turn++;
      const n = await readAmount(s);
      if (n) { paint("= " + vnd(n), "ok"); return n; }
      this.refuse("amt_bad");
      return null;
    },
    refuse(key) { turn++; paint(T(key), "bad"); input.focus(); },
  };
}
// Per i moduli che pretendono un importo: true solo se c'è e si legge.
async function amountReady(field) {
  try {
    const n = await field.value();
    if (n === 0) field.refuse("err_amount");
    return !!n;
  } catch (e) { showError(T(e instanceof TypeError ? "err_net" : "err_server")); return false; }
}

// ---- Điểm Sổ Sạch (ring + componenti) --------------------------------------------
function renderScore(sc) {
  const C = 2 * Math.PI * 34; // circonferenza ring r=34
  const off = C * (1 - sc.score / 100);
  const tip = (p) => escHtml(LANG === "vi" ? p.tip_vi : p.tip_en);
  // il consiglio: la componente più debole
  const weakest = [...sc.parts].sort((a, b) => a.points / a.max - b.points / b.max)[0];
  $("#scoreBox").innerHTML = `
    <div class="score-head"><b> ${T("score_title")}</b><span>${T("score_sub")}</span></div>
    <div class="score-wrap">
      <svg class="ring g${escHtml(sc.grade)}" viewBox="0 0 84 84" role="img" aria-label="${Number(sc.score)}/100">
        <circle class="ring-bg" cx="42" cy="42" r="34"/>
        <circle class="ring-fg" cx="42" cy="42" r="34" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/>
        <text x="42" y="44" class="ring-num">${Number(sc.score)}</text>
        <text x="42" y="60" class="ring-grade">${escHtml(sc.grade)}</text>
      </svg>
      <div class="score-side">
        <div class="score-grade-label">${T("grade_" + sc.grade)}</div>
        ${sc.parts.map((p) => `
          <div class="sp-row" title="${tip(p)}">
            <span>${escHtml(L(p))}</span>
            <div class="sp-bar"><i style="width:${(p.points / p.max * 100).toFixed(0)}%"></i></div>
            <em>${Number(p.points)}/${Number(p.max)}</em>
          </div>`).join("")}
      </div>
    </div>
    ${sc.score < 100 ? `<div class="score-tip"> ${tip(weakest)}</div>` : ""}
    <div class="score-note">${T("score_note")}</div>`;
}

// ---- Grafico cash-flow 12 mesi (SVG inline, zero dipendenze) ----------------------
function renderChart(monthly, year) {
  const hasData = monthly.some((m) => m.thu || m.chi);
  const box = $("#chartBox");
  if (!hasData) { box.innerHTML = ""; box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  const max = Math.max(...monthly.flatMap((m) => [m.thu, m.chi]));
  const H = 128, base = H - 22, scale = (H - 38) / max;
  const bars = monthly.map((m, i) => {
    const gx = 8 + i * 30.5;
    const ht = Math.max(m.thu ? 2 : 0, m.thu * scale), hc = Math.max(m.chi ? 2 : 0, m.chi * scale);
    return `
      <rect class="b-thu" x="${gx}" y="${(base - ht).toFixed(1)}" width="9" height="${ht.toFixed(1)}" rx="2"><title>${MONTHS[LANG][i]} · ${T("leg_thu")}: ${vnd(m.thu)}</title></rect>
      <rect class="b-chi" x="${gx + 11}" y="${(base - hc).toFixed(1)}" width="9" height="${hc.toFixed(1)}" rx="2"><title>${MONTHS[LANG][i]} · ${T("leg_chi")}: ${vnd(m.chi)}</title></rect>
      <text x="${gx + 10}" y="${H - 8}" class="b-lbl">${MONTHS[LANG][i]}</text>`;
  }).join("");
  box.innerHTML = `
    <div class="chart-head"><b>${T("chart_title", { y: year })}</b>
      <span class="legend"><i class="dot thu"></i>${T("leg_thu")} <i class="dot chi"></i>${T("leg_chi")}</span></div>
    <svg viewBox="0 0 378 ${H}" class="chart">
      <line x1="4" y1="${base}" x2="374" y2="${base}" class="axis"/>
      ${bars}
    </svg>`;
}

// ---- Sổ mẫu -----------------------------------------------------------------------
async function seedSample() {
  toast("…");
  const r = await api("/api/demo-seed" + Q, { method: "POST" });
  if (r.ok) { toast(T("sample_loaded")); refresh(); } else { hideToast(); fail(r); }
}
async function clearSample() {
  const r = await api("/api/demo-seed" + Q, { method: "DELETE" });
  if (r.ok) { toast(T("sample_cleared")); refresh(); } else fail(r);
}

// ---- Dashboard -----------------------------------------------------------------
const TRASH = '<img src="/icons/trash-2.svg" width="16" height="16" alt="" />';
let refreshTurn = 0;
async function refresh() {
  const mine = ++refreshTurn;
  const d = await api("/api/ledger" + Q);
  if (mine !== refreshTurn) return;      // nel frattempo è entrato o uscito qualcuno
  if (!d.profile) return fail(d);
  // profilo
  if ($("#bizName") !== document.activeElement) $("#bizName").value = d.profile.name || "";
  // Oltre 1 tỷ e mestiere mai scelto: campo su "Chưa chọn", o confermare quello
  // di base non sarebbe un cambio e non si salverebbe.
  $("#category").value = d.filing?.kind === "quarterly" && !d.categoryChosen ? "" : d.profile.category;

  const y = Number(d.year.label);
  $("#cards").innerHTML = `
    <div class="card thu"><b>${vnd(d.year.revenue)}</b><span>${T("card_thu", { y })}</span></div>
    <div class="card chi"><b>${vnd(d.year.expenses)}</b><span>${T("card_chi", { y })}</span></div>
    <div class="card"><b>${vnd(d.year.net)}</b><span>${T("card_lai")}</span></div>`;

  renderScore(d.score);
  renderChart(d.monthly, y);

  const th = d.thresholds;
  $("#bars").innerHTML = `
    <div class="bar-row">
      <label><span>${T("bar_taxfree")}</span><span>${vndShort(th.projection ?? th.recorded)} ${T(th.projection == null ? "recorded" : "proj")}</span></label>
      <div class="bar ${th.taxFree.pct > .8 ? "warn" : ""}"><i style="width:${(th.taxFree.pct * 100).toFixed(1)}%"></i></div>
    </div>`;

  const kind = d.filing?.kind, tone = d.taxStatus?.tone;
  $("#taxBox").className = "tax-box" + (tone === "warn" || tone === "info" ? " " + tone : "");
  $("#taxBox").innerHTML = escHtml(L(d.taxStatus)) +
    (kind === "quarterly" && d.filing.deadline ? `<br/>${T("tax_deadline", { q: Number(d.filing.quarter) })}: <b>${escHtml(dmy(d.filing.deadline))}</b>` : "") +
    (d.next ? `<br/>${T("next_year", { y: Number(d.next.year), r: vnd(d.next.revenue), e: vnd(d.next.expenses) })}` : "");
  $("#declBtn").textContent = T(kind === "notice" || kind === "quarterly" ? "decl_btn_" + kind : "decl_btn");

  // libro
  const hasSample = d.entries.some((e) => e.sample);
  const loggedOut = !localStorage.getItem("ss_token");
  if (!d.entries.length) {
    $("#ledger").innerHTML = `<div class="empty">
      <div class="empty-ico"><img src="/icons/book-open.svg" width="32" height="32" alt="" /></div>
      <p>${T("empty_ledger")}</p>
      ${loggedOut ? `<button class="btn solid" id="seedBtn">${T("sample_btn")}</button>
      <small>${T("sample_hint")}</small>` : ""}
    </div>`;
    $("#seedBtn")?.addEventListener("click", seedSample);
    return;
  }
  $("#ledger").innerHTML = `
    ${hasSample ? `<div class="sample-strip"> ${T("sample_on")} <button class="chip-btn" id="clearSampleBtn"> ${T("sample_clear")}</button></div>` : ""}
    <table>
    <tr><th>${T("th_date")}</th><th>${T("th_what")}</th><th style="text-align:right">${T("th_amt")}</th><th></th></tr>
    ${d.entries.slice(0, 40).map((e) => `
      <tr class="${e.type === "thu" ? "thu" : "chi"}">
        <td>${escHtml(dmy(e.date))}<div class="src">${e.source === "zalo" ? "Zalo" : "web"}${e.engine === "demo" ? " · demo" : ""}${e.sample ? ` · ${T("sample_tag")}` : ""}</div></td>
        <td>${escHtml(e.counterparty)}<div class="src">${escHtml(e.description)}</div></td>
        <td class="amt">${e.type === "thu" ? "+" : "−"}${vnd(e.amount)}</td>
        <td><button class="del" data-del="${escHtml(e.id)}" title="${T("del_arm")}" aria-label="${LANG === "vi" ? "Xoá khoản này" : "Delete entry"}">${TRASH}</button></td>
      </tr>`).join("")}
  </table>
  ${d.entries.length > 40 ? `<div class="src" style="padding:10px;text-align:center">${T(loggedOut ? "more_entries_out" : "more_entries", { n: d.entries.length - 40 })}</div>` : ""}`;
  markLedgerScrollable();
  $("#clearSampleBtn")?.addEventListener("click", clearSample);
  // eliminazione in due tocchi (niente cancellazioni accidentali)
  $("#ledger").querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!b.dataset.armed) {
        b.dataset.armed = "1"; b.textContent = LANG === "vi" ? "Xoá?" : "Delete?"; b.classList.add("arm");
        setTimeout(() => { b.dataset.armed = ""; b.innerHTML = TRASH; b.classList.remove("arm"); }, 2600);
        return;
      }
      const r = await api(`/api/ledger/${encodeURIComponent(b.dataset.del)}${Q}`, { method: "DELETE" });
      if (!r.ok) return fail(r);
      toast(T("deleted")); refresh();
    })
  );
}

// La sfumatura-indizio sulla colonna  sticky compare solo quando la tabella
// trabocca DAVVERO: l'affordance "c'è altro sotto" non deve mentire su desktop.
function markLedgerScrollable() {
  const led = $("#ledger");
  if (led) led.classList.toggle("scrollable", led.scrollWidth > led.clientWidth + 1);
}
window.addEventListener("resize", markLedgerScrollable);

// ---- Estrazione da foto -----------------------------------------------------------
// La foto si rimpicciolisce QUI (lato lungo 2000 px, JPEG): 4-10 MB su rete
// mobile non arrivavano, e per leggere uno scontrino 2000 px bastano.
const PHOTO_MAX = 2000;
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();      // raddrizza anche secondo l'EXIF
    const k = Math.min(1, PHOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const g = c.getContext("2d");
    g.fillStyle = "white"; g.fillRect(0, 0, c.width, c.height);   // i PNG trasparenti diventerebbero neri
    g.drawImage(img, 0, 0, c.width, c.height);
    const base64 = c.toDataURL("image/jpeg", .85).split(",")[1];
    if (!base64) throw new Error("empty canvas");
    return base64;
  } finally { URL.revokeObjectURL(url); }
}

async function handleFile(file) {
  hideError();
  toast(T("reading"), 60_000);
  try {
    let image;
    try { image = await shrinkPhoto(file); }
    catch { return showError(T("photo_fail")); }
    const r = await postJson("/api/extract" + Q, { image, mediaType: "image/jpeg" });
    if (r.ok && r.extracted) return confirmEntry(r.extracted);
    if (r.code === "login_required") return;
    showError(r.code === "unreadable" ? T("photo_fail") : r.code === "reader_down" ? T("reader_down") : r.error || T("photo_fail"));
  } catch { /* rete giù: api() l'ha già detto */ }
  finally { hideToast(); }
}

function confirmEntry(x) {
  const note = x.engine === "demo" ? T("conf_demo") : T("conf_ai", { c: Math.round((x.confidence || 0) * 100) });
  showModal(`
    <div class="modal-head">${T("confirm_title")}</div>
    <div class="modal-body">
      <div class="conf-note">${note}</div>
      <div class="field"><label for="cType">${T("seg_thu")} / ${T("seg_chi")}</label>
        <select id="cType"><option value="thu" ${x.type === "thu" ? "selected" : ""}>${T("seg_thu")}</option><option value="chi" ${x.type === "chi" ? "selected" : ""}>${T("seg_chi")}</option></select></div>
      <div class="field"><label for="cAmount">${T("ph_amount")}</label>
        <input id="cAmount" autocomplete="off" aria-describedby="cAmountHint" value="${x.amount ? Number(x.amount).toLocaleString("vi-VN") : ""}" />
        <div class="amt-hint" id="cAmountHint" data-idle="amt_hint" aria-live="polite"></div></div>
      <div class="field"><label for="cWho">${T("ph_who")}</label><input id="cWho" maxlength="120" value="${escHtml(x.counterparty)}" /></div>
      <div class="field"><label for="cDesc">${T("ph_desc")}</label><input id="cDesc" maxlength="200" value="${escHtml(x.description)}" /></div>
      <div class="field"><label for="cDate">${T("th_date")}</label><input id="cDate" type="date" value="${escHtml(x.date)}" /></div>
      <div class="btn-row">
        <button class="btn solid block" id="cSave">${T("save")}</button>
        <button class="btn ghost block" id="cCancel">${T("cancel")}</button>
      </div>
    </div>`);
  const amt = amountField($("#cAmount"), $("#cAmountHint"));
  $("#cCancel").addEventListener("click", closeModal);
  $("#cSave").addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
    if (!(await amountReady(amt))) return;
    // La voce nasce da una foto letta da /api/extract: la colonna "Gốc" deve
    // dire "photo" come fa il ramo foto del bot Zalo — il form manuale invece
    // non manda provenance e il server default a "manual".
    const r = await postJson("/api/ledger" + Q, {
      type: $("#cType").value, amountText: $("#cAmount").value.trim(),
      counterparty: $("#cWho").value, description: $("#cDesc").value, date: $("#cDate").value,
      provenance: "photo",
    });
    if (r.ok) { closeModal(); hideError(); toast(T("saved")); refresh(); }
    else fail(r, "err_save");
  }));
}

// ---- Bozza fiscale (tờ khai quý o thông báo doanh thu năm) -------------------------
// Una sola finestra per l'hộ e per l'đại lý: cambia solo l'indirizzo. Quale
// documento serve, per quale periodo e con quali note lo decide il server.
const pct = (n) => { const s = (n * 100).toFixed(1).replace(".0", ""); return LANG === "vi" ? s.replace(".", ",") : s; };
async function openDeclaration(base) {
  const url = base || "/api/declaration" + Q;
  const load = async (p) => {
    const d = await api(p ? `${url}${url.includes("?") ? "&" : "?"}year=${p.year}&q=${p.q}` : url);
    if (!d.kind) return fail(d);
    const notice = d.kind === "notice";
    // due: false = trimestre chiuso prima che l'anno passasse 1 tỷ. Non c'è
    // niente da depositare: parlano le note, senza imposte né scadenza.
    const due = d.due !== false;
    const periods = d.periods || [];
    const row = (label, value, cls = "") => `<tr${cls ? ` class="${cls}"` : ""}><td>${label}</td><td>${value}</td></tr>`;
    const rows = [
      row(T("d_made"), escHtml(dmy(d.generatedAt))),
      row(T("d_taxpayer"), `<b>${escHtml(d.taxpayer)}</b>${d.client ? ` (${escHtml(d.client.phone)})` : ""}`),
      row(T("d_cat"), notice || d.categoryChosen ? escHtml(L(d.category)) : T("cat_none")),
      notice ? row(T("d_year_rev", { y: Number(d.year) }), `<b>${vnd(d.yearRevenue ?? d.revenue)}</b>`)
        : row(T("d_rev"), `<b>${vnd(d.revenue)}</b>`),
    ];
    const declared = notice ? d.yearDeclaredRevenue ?? d.declaredRevenue : d.declaredRevenue;
    if (declared) rows.push(row(T("d_declared"), vnd(declared)));
    // L'aliquota dipende dal mestiere: finché non è scelto, nessuna cifra.
    const taxed = d.taxKnown && d.categoryChosen;
    if (!notice && due && taxed) rows.push(
      row(T("d_vat", { r: pct(d.rates.vat) }), vnd(d.vat)),
      row(T("d_pit", { r: pct(d.rates.pit) }), vnd(d.pit) + (d.pitCut > 0 ? `<div class="cut">${T("d_pitcut", { n: vnd(d.pitCut) })}</div>` : "")),
      row(T("d_tot"), vnd(d.total), "tot"));
    if (!notice && due && !taxed) rows.push(row(T("d_tax"), T(d.taxKnown ? "d_tax_trade" : "d_tax_unknown")));
    if (due && d.deadline) rows.push(row(T("d_due"), `<b>${escHtml(dmy(d.deadline))}</b>`));

    showModal(`
      <div class="modal-head">${escHtml(L(d.title))}</div>
      <div class="modal-body decl">
        <h4>${escHtml(d.form)}</h4>
        <div class="sub">${escHtml(d.period)}${LANG === "en" ? ` (${notice ? `year ${Number(d.year)}` : `Q${Number(d.quarter)} ${Number(d.year)}`})` : ""}</div>
        ${periods.length > 1 ? `<div class="field no-print"><label for="dPeriod">${T("d_period")}</label>
          <select id="dPeriod">${periods.map((o, i) => `<option value="${i}" ${o.year === d.year && o.q === d.quarter ? "selected" : ""}>${escHtml(o.label)}</option>`).join("")}</select></div>` : ""}
        <table>${rows.join("")}</table>
        ${(d.notes || []).map((n) => `<div class="conf-note">${escHtml(L(n))}</div>`).join("")}
        ${d.agent ? `<div class="conf-note">${T(d.client ? "d_by_agent" : "d_agent")}: <b>${escHtml(d.agent.name)}</b> (${escHtml(d.agent.phone)})</div>` : ""}
        <div class="disc">${escHtml(d.disclaimer)}</div>
        <div class="share-foot">${T("d_madewith")} <b>Sổ Sạch</b> — sosach.com.vn</div>
        <div class="btn-row no-print">
          <button class="btn solid block" id="dPrint">${T("d_print")}</button>
          <button class="btn ghost block" id="dClose">${T("d_close")}</button>
        </div>
      </div>`);
    $("#dPeriod")?.addEventListener("change", (e) => load(periods[e.target.value]));
    $("#dPrint").addEventListener("click", () => window.print());
    $("#dClose").addEventListener("click", closeModal);
  };
  return load();
}

// ---- Số dư đầu kỳ ----------------------------------------------------------------
// A gennaio la comunicazione da fare è quella dell'anno CHIUSO: si parte da lì,
// e l'anno resta comunque selezionabile.
async function openOpening(year) {
  const now = new Date(), thisYear = now.getFullYear();
  year = year || (now.getMonth() === 0 ? thisYear - 1 : thisYear);
  const nowQ = Math.floor(now.getMonth() / 3) + 1;
  const lastQ = year < thisYear ? 4 : nowQ;
  const cur = await api(`/api/opening${Q}&year=${year}`);
  if (!cur.quarters) return fail(cur);
  const cell = (q, key, label) => {
    const id = `op${key}${q}`, v = cur.quarters[q]?.[key === "R" ? "revenue" : "expenses"];
    const shown = v ? Number(v).toLocaleString("vi-VN") : key === "R" && cur.quarters[q]?.noSales ? "0" : "";
    return `<td><input type="text" id="${id}" autocomplete="off" aria-label="${label} Q${q}/${year}" aria-describedby="${id}h" value="${shown}" />
      <div class="amt-hint" id="${id}h" aria-live="polite"></div></td>`;
  };
  const row = (q) => `<tr>
      <td><b>Q${q}/${year}</b>${year === thisYear && q === nowQ ? ` <span class="muted">(${LANG === "vi" ? "đang diễn ra" : "in progress"})</span>` : ""}</td>
      ${cell(q, "R", T("op_rev"))}${cell(q, "E", T("op_exp"))}
    </tr>`;
  showModal(`
    <div class="modal-head">${T("op_title")}</div>
    <div class="modal-body">
      <p class="modal-text">${T("op_why")}</p>
      <div class="field"><label for="opYear">${T("op_year")}</label>
        <select id="opYear">${[thisYear, thisYear - 1].filter((y) => y >= 2026).map((y) => `<option ${y === year ? "selected" : ""}>${y}</option>`).join("")}</select></div>
      <table class="op-table">
        <tr><th></th><th>${T("op_rev")}</th><th>${T("op_exp")}</th></tr>
        ${Array.from({ length: lastQ }, (_, i) => row(i + 1)).join("")}
      </table>
      <div class="conf-note">${T("amt_hint")}</div>
      <div class="conf-note">${T("op_note")}</div>
      <div class="btn-row">
        <button class="btn solid block" id="opSave">${T("op_save")}</button>
        <button class="btn ghost block" id="opClose">${T("d_close")}</button>
      </div>
    </div>`);
  const fields = Array.from({ length: lastQ }, (_, i) => i + 1).map((q) => ({
    q, revenue: amountField($(`#opR${q}`), $(`#opR${q}h`)), expenses: amountField($(`#opE${q}`), $(`#opE${q}h`)),
  }));
  $("#opYear").addEventListener("change", (e) => openOpening(Number(e.target.value)));
  $("#opClose").addEventListener("click", closeModal);
  $("#opSave").addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
    const quarters = {};
    try {
      for (const f of fields) {
        const revenue = await f.revenue.value(), expenses = await f.expenses.value();
        if (revenue === null || expenses === null) return;      // il campo l'ha già detto
        // vuoto = niente da dichiarare; 0 = in quel trimestre non vendeva
        quarters[f.q] = { revenue: f.revenue.empty() ? "" : revenue, expenses };
      }
    } catch { return showError(T("err_server")); }
    const r = await postJson("/api/opening" + Q, { year, quarters });
    if (!r.ok) return fail(r, "err_save");
    closeModal(); hideError(); toast(T("op_saved")); refresh();
  }));
}

// ---- Wiring ----------------------------------------------------------------------
let configAsk = null;
const getConfig = () => (configAsk ||= api("/api/config").then(
  (c) => { if (!c.categories) throw new Error(c.error); return (CONFIG = c); })
  .catch((e) => { configAsk = null; throw e; }));

function fillCategories() {
  const sel = $("#category"), cur = sel.value;
  sel.innerHTML = `<option value="" hidden>${T("cat_none")}</option>` + Object.entries(CONFIG.categories)
    .map(([k, c]) => `<option value="${escHtml(k)}">${escHtml(L(c))} (${pct(c.vat)}% + ${pct(c.pit)}%)</option>`).join("");
  if (cur) sel.value = cur;
}

function wire() {
  const saveProfile = async (body) => {
    const r = await postJson("/api/profile" + Q, body);
    if (!r.ok) fail(r, "err_save");
    refresh();             // anche dopo un rifiuto: il campo torna a ciò che è salvato
  };
  $("#category").addEventListener("change", (e) => saveProfile({ category: e.target.value }));
  $("#bizName").addEventListener("change", (e) => saveProfile({ name: e.target.value }));
  $("#drop").addEventListener("click", () => $("#file").click());
  // Make the receipt picker accessible without a pointing device.
  $("#drop").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#file").click(); }
  });
  $("#file").addEventListener("change", (e) => { if (e.target.files[0]) handleFile(e.target.files[0]); e.target.value = ""; });
  $("#segType").querySelectorAll(".seg-btn").forEach((b) =>
    b.addEventListener("click", () => {
      manualType = b.dataset.type;
      $("#segType").querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b));
    })
  );
  const amt = amountField($("#mAmount"), $("#mAmountHint"));
  $("#manualForm").addEventListener("submit", (e) => {
    e.preventDefault();
    busy($("#manualForm [type=submit]"), async () => {
      if (!(await amountReady(amt))) return;
      const r = await postJson("/api/ledger" + Q, {
        type: manualType, amountText: $("#mAmount").value.trim(),
        counterparty: $("#mWho").value, description: $("#mDesc").value,
        date: $("#mDate").value || undefined,
      });
      if (r.ok) { $("#manualForm").reset(); amt.clear(); hideError(); toast(T("saved")); refresh(); }
      else fail(r, "err_save");
    });
  });
  $("#declBtn").addEventListener("click", () => openDeclaration());
  $("#openingBtn").addEventListener("click", () => openOpening());
  $("#errStripX").addEventListener("click", hideError);
  $("#modalBg").addEventListener("click", (e) => { if (e.target.id === "modalBg") closeModal(); });
  $("#langBtn").addEventListener("click", () => {
    LANG = LANG === "vi" ? "en" : "vi";
    localStorage.setItem("ss_lang", LANG);
    // Loggato → la scelta si scrive anche sul profilo del libro, così il bot
    // Zalo risponde nella stessa lingua del sito (web e Zalo devono
    // concordare). Anonimo → resta solo in localStorage: la sandbox non è un
    // libro che il bot vedrà mai. Un errore qui non deve bloccare il toggle.
    if (localStorage.getItem("ss_token")) postJson("/api/profile" + Q, { lang: LANG }, { quiet: true }).catch(() => {});
    applyI18n();
    amt.refresh();
    if (CONFIG) fillCategories();
    refresh();
    window.SS.renderAcct?.();
  });
}

// Espone gli helper condivisi ad account.js (auth, đại lý thuế, Sheets).
window.SS = { api, postJson, fail, refresh, toast, showModal, closeModal, confirmModal, busy, T, L,
  showError, hideError, escHtml, vnd, dmy, getConfig, openDeclaration, anonUid: ANON };

async function init() {
  applyI18n();
  wire();
  // Messaggio lasciato dalla pagina claim, che manda qui appena finito.
  const flash = sessionStorage.getItem("ss_flash");
  if (flash) { sessionStorage.removeItem("ss_flash"); toast(flash, Math.max(6000, flash.length * 60)); }
  await getConfig().then(fillCategories).catch(() => {});
  refresh();
}
init();
