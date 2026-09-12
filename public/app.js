// ============================================================================
//  Sổ Sạch — frontend (VI primario, EN toggle).
//  Flusso: foto → /api/extract → conferma → /api/ledger → dashboard + tờ khai.
//  Dashboard: card → Điểm Sổ Sạch (credit-readiness) → soglie → grafico 12 mesi.
// ============================================================================
const $ = (s, r = document) => r.querySelector(s);

// Sandbox anonima PRIVATA per visitatore (prima tutti condividevano uid=demo).
const ANON = localStorage.getItem("ss_anon") ||
  (() => { const v = "w" + Math.random().toString(36).slice(2, 12); localStorage.setItem("ss_anon", v); return v; })();
const Q = "?uid=" + ANON;

// api(): allega il Bearer token quando l'utente è loggato — il server allora
// usa il libro dell'account invece della sandbox anonima (stessi endpoint).
// Rete giù / risposta non-JSON: prima moriva in silenzio (audit, form muti) —
// ora mostra la striscia d'errore persistente e rilancia, così il chiamante
// non prosegue con dati fantasma.
const api = async (u, opts = {}) => {
  const token = localStorage.getItem("ss_token");
  if (token) opts.headers = { ...(opts.headers || {}), Authorization: "Bearer " + token };
  try {
    const r = await fetch(u, opts);
    return await r.json();
  } catch (e) {
    showError(T("err_net"));
    throw e;
  }
};
const vnd = (n) => (Number(n) || 0).toLocaleString("vi-VN") + "đ";
// Formato compatto per numeri grandi (barre/etichette): 1,2 tỷ · 850 triệu.
const vndShort = (n) => {
  n = Number(n) || 0;
  if (n >= 1e9) return (n / 1e9).toLocaleString("vi-VN", { maximumFractionDigits: 2 }) + " tỷ";
  if (n >= 1e6) return Math.round(n / 1e6).toLocaleString("vi-VN") + " triệu";
  return vnd(n);
};
let LANG = localStorage.getItem("ss_lang") || "vi";
let CONFIG = null;
let manualType = "thu";

const I18N = {
  nav_app: { vi: "Sổ của tôi", en: "My ledger" },
  // Chip decreto in hero: cita SOLO la legge corrente, NĐ 254/2026/NĐ-CP
  // (in vigore dal 01/07/2026, abroga 123/2020 e 70/2025).
  decree_chip: { vi: "✓ Sẵn sàng đáp ứng NĐ 254/2026/NĐ-CP về hoá đơn điện tử", en: "✓ Ready for Decree 254/2026/NĐ-CP on e-invoices" },
  hero_h1: { vi: "Chụp hoá đơn.<br/><span class=\"hero-grad\">Sổ sách tự lo.</span>", en: "Snap the receipt.<br/><span class=\"hero-grad\">The books do themselves.</span>" },
  hero_p: { vi: "Gửi ảnh hoá đơn vào Zalo, <b>Sổ Sạch</b> tự ghi sổ thu chi, canh ngưỡng thuế giúp bạn và soạn sẵn tờ khai quý — bằng tiếng Việt dễ hiểu, không cần biết kế toán.", en: "Send a receipt photo on Zalo and <b>Sổ Sạch</b> writes your ledger, watches the tax thresholds for you and pre-fills the quarterly declaration — in plain language, no accounting needed." },
  // La coppia CTA unica (identica in hero / #how / #ways / pre-footer).
  // La "→" vive nel testo HTML: Be Vietnam Pro copre U+2192.
  cta_try: { vi: "Dùng thử ngay — miễn phí", en: "Try it now — free" },
  cta_join: { vi: "Đăng ký 100 hộ đầu tiên →", en: "Join the first 100 →" },
  trust1: { vi: " Chạy trong Zalo", en: " Lives inside Zalo" },
  trust2: { vi: " Báo trước khi chạm ngưỡng thuế", en: " Warns before you cross tax thresholds" },
  trust3: { vi: " Tờ khai 01/CNKD soạn sẵn", en: " Form 01/CNKD pre-filled" },
  s1: { vi: "hộ kinh doanh phải tự khai từ 2026", en: "household businesses must self-declare from 2026" },
  s2: { vi: "hạn nộp tờ khai quý đầu tiên", en: "first quarterly filing deadline" },
  s3: { vi: "mỗi tháng — rẻ hơn một bữa trưa", en: "per month — cheaper than lunch" },
  how_kicker: { vi: "Cách hoạt động", en: "How it works" },
  how_h2: { vi: "Ba bước, không cần biết kế toán", en: "Three steps, zero accounting" },
  // Card fiducia Google Sheets (#how): VI dal work-order dell'audit #6, EN
  // sulla falsariga di sh_sub. Il click apre la sezione Sheets del modal.
  how_sheets: { vi: "Sổ tự chép sang Google Sheet <b>CỦA BẠN</b> — bạn giữ chìa khoá, không ai khác.", en: "Your ledger auto-copies to a Google Sheet <b>YOU</b> own — you hold the keys, no one else." },
  how_sheets_go: { vi: "Cách kết nối →", en: "How to connect →" },
  // Mock chat dell'hero: SOLO comandi reali ("quý"/"sổ") e risposte nel
  // formato di src/zalo.js. In EN si traduce la cornice, i termini fiscali
  // (tờ khai, hạn nộp, 1 tỷ, quý, sổ) restano vietnamiti — come fa il bot.
  hc_entry: { vi: " Đã ghi vào Sổ Sạch:<br/> CHI 385.000đ<br/>Đại lý gạo Minh Tâm — Mua gạo, nguyên liệu<br/>Ngày: 04/08/2026<br/>Trả lời \"sửa\" nếu cần chỉnh · \"quý\" xem quý này.", en: " Recorded in Sổ Sạch:<br/> OUT 385.000đ<br/>Đại lý gạo Minh Tâm — Mua gạo, nguyên liệu<br/>Date: 04/08/2026<br/>Reply \"undo\" to fix · \"quý\" for this quarter." },
  hc_quarter: { vi: " Quý 3/2026 — tính đến 04/08/2026<br/>Thu: 18.450.000đ · Chi: 7.120.000đ<br/>Lãi gộp: 11.330.000đ<br/><br/> Doanh thu dự kiến cả năm 166.860.000đ — dưới ngưỡng 1 tỷ. Quý này chưa phải nộp thuế, nhưng VẪN phải nộp tờ khai.<br/> Hạn nộp tờ khai: 31/10/2026", en: " Quý 3/2026 (quarter) — as of 04/08/2026<br/>In (thu): 18.450.000đ · Out (chi): 7.120.000đ<br/>Gross: 11.330.000đ<br/><br/> Projected full-year revenue 166.860.000đ — below the 1 tỷ threshold. No tax due this quarter, but the tờ khai STILL has to be filed.<br/> Hạn nộp tờ khai (filing deadline): 31/10/2026" },
  hc_year: { vi: " Sổ năm 2026<br/>Thu: 98.750.000đ · Chi: 41.980.000đ<br/>Lãi gộp: 56.770.000đ<br/><br/>Dự kiến cả năm: 166.860.000đ<br/> Còn 833.140.000đ nữa mới tới ngưỡng 1 tỷ.", en: " Book 2026<br/>In (thu): 98.750.000đ · Out (chi): 41.980.000đ<br/>Gross: 56.770.000đ<br/><br/>Projected full year: 166.860.000đ<br/> 833.140.000đ to go before the 1 tỷ threshold." },
  w_kicker: { vi: "Doanh thu vào sổ", en: "Getting revenue in" },
  w_h2: { vi: "Không ai chụp 200 ly cà phê", en: "Nobody photographs 200 coffees" },
  w_p: { vi: "Hoá đơn mua hàng thì chụp là xong. Còn tiền bán mỗi ngày? Chọn cách nào tiện nhất cho bạn — cả ba đều vào chung một sổ.", en: "Purchase invoices are easy — just snap them. But daily sales? Pick whichever way suits you; all three land in the same book." },
  w_cap: { vi: "Cô Tư bán rau ngoài chợ. Cuối ngày cô chụp tờ giấy ghi tay — Sổ Sạch đọc và ghi vào sổ.", en: "Cô Tư sells vegetables at the market. At closing time she photographs her handwritten sheet — Sổ Sạch reads it and books it." },
  w1_t: { vi: "Chụp tờ giấy ghi tay", en: "Photograph your handwritten sheet" },
  w1_p: { vi: "Bạn vẫn ghi sổ tay như xưa. Cuối ngày chụp một tấm gửi vào Zalo — cả cột thu lẫn cột chi, Sổ Sạch đọc hết.", en: "Keep your paper notebook exactly as you always have. One photo at closing time — both the money-in and money-out columns get read." },
  w2_t: { vi: "Gõ tổng ngày, 5 giây", en: "Type the day's total, 5 seconds" },
  w2_p: { vi: "Nhanh nhất: nhắn <b>thu 2tr4</b> hoặc <b>chi 500k</b>. Viết kiểu nào cũng hiểu — 2tr4, 2.400.000, 500 nghìn.", en: "Fastest of all: send <b>thu 2tr4</b> or <b>chi 500k</b>. Written any way you like — 2tr4, 2.400.000, 500 nghìn." },
  w3_t: { vi: "Tự động từ chuyển khoản", en: "Automatic from bank transfers" },
  w3_p: { vi: "Khách quét QR trả tiền vào tài khoản của bạn — Sổ Sạch ghi luôn, khỏi gõ. Số liệu ngân hàng xác nhận, ngân hàng tin được khi bạn cần vay vốn.", en: "Customers pay your account by QR — booked automatically, nothing to type. Bank-verified figures, which is what a lender trusts when you need credit." },
  w_now: { vi: "Dùng được ngay", en: "Available now" },
  w_soon: { vi: "Đang phát triển", en: "In development" },
  w_note: { vi: " Bán bằng tiền mặt thì chưa có cách nào tự động — bạn gõ tổng tiền mặt cuối ngày. Sổ Sạch ghi rõ khoản nào ngân hàng xác nhận, khoản nào bạn tự khai, không trộn lẫn.", en: " Cash sales can't be captured automatically by anyone — you type the day's cash total. Sổ Sạch records which figures are bank-verified and which are self-declared, and never mixes the two." },
  how1_t: { vi: "Chụp & gửi", en: "Snap & send" },
  how1_p: { vi: "Chụp hoá đơn, biên lai, hay tin nhắn chuyển khoản — gửi vào Zalo Sổ Sạch như gửi cho bạn bè.", en: "Photograph receipts, bills or bank-transfer screenshots — send them to the Sổ Sạch Zalo like you'd message a friend." },
  how2_t: { vi: "AI ghi sổ", en: "AI writes the ledger" },
  how2_p: { vi: "Sổ Sạch đọc ảnh, tự phân loại thu/chi, ghi vào sổ. Sai thì sửa một chạm. Cuối tháng có tổng kết rõ ràng.", en: "Sổ Sạch reads the image, classifies income/expense, writes the entry. One tap to fix. Clear monthly summary." },
  how3_t: { vi: "Tờ khai soạn sẵn", en: "Declaration pre-filled" },
  how3_p: { vi: "Đến kỳ, tờ khai 01/CNKD đã điền sẵn số liệu. Ký, nộp — hoặc gửi thẳng cho đại lý thuế của bạn.", en: "When the quarter ends, form 01/CNKD is already filled in. Sign and file — or send it to your tax agent." },
  // Sezione prova (ordine meInvoice, numeri onesti: le chip citano ciò che
  // lo screenshot mostra davvero).
  pf_kicker: { vi: "Sổ thật, số thật", en: "Real books, real numbers" },
  pf_h2: { vi: "Đây là sổ của một quán bún bò", en: "This is a noodle shop's ledger" },
  pf_p: { vi: "Không ảnh dựng, không số vẽ — màn hình thật của bản dùng thử, tính bằng chính công cụ thuế của sản phẩm.", en: "No mock-ups, no invented figures — a real screen from the live demo, computed by the product's actual tax engines." },
  pf_chip1: { vi: " Điểm Sổ Sạch 98/A", en: " Sổ Sạch Score 98/A" },
  pf_chip2: { vi: "Còn cách ngưỡng 1 tỷ ✓", en: "Still under the 1B threshold ✓" },
  pf_chip3: { vi: " Hạn nộp tờ khai: 31/10/2026", en: " Filing deadline: 31/10/2026" },
  pf_legal: { vi: "Mọi tờ khai Sổ Sạch tạo ra đều là <b>BẢN NHÁP</b> — số liệu thuế là ước tính, hãy kiểm tra với đại lý thuế của bạn trước khi nộp.", en: "Every declaration Sổ Sạch produces is a <b>DRAFT</b> — tax figures are estimates; check with your tax agent before filing." },
  pf_count: { vi: "<b>{n}</b> hộ kinh doanh đã đăng ký danh sách chờ", en: "<b>{n}</b> household businesses already on the waitlist" },
  app_kicker: { vi: "Sổ của tôi · bản dùng thử", en: "My ledger · live demo" },
  app_h2: { vi: "Thử ngay trên web", en: "Try it on the web" },
  app_p: { vi: "Đây chính là sản phẩm — phiên bản web. Trên Zalo, mọi thứ diễn ra trong khung chat.", en: "This is the actual product — web edition. On Zalo, everything happens in the chat." },
  add_title: { vi: " Thêm hoá đơn", en: " Add a receipt" },
  drop_label: { vi: "Chụp hoặc chọn ảnh hoá đơn", en: "Snap or choose a receipt photo" },
  drop_hint: { vi: "AI sẽ đọc và điền sẵn — bạn chỉ xác nhận", en: "AI reads and pre-fills — you just confirm" },
  or: { vi: "hoặc nhập tay", en: "or enter manually" },
  seg_thu: { vi: " Thu", en: " Income" },
  seg_chi: { vi: " Chi", en: " Expense" },
  ph_amount: { vi: "Số tiền (đ)", en: "Amount (VND)" },
  ph_who: { vi: "Khách / nhà cung cấp", en: "Customer / supplier" },
  ph_desc: { vi: "Mô tả", en: "Description" },
  ph_name: { vi: "Tên hộ kinh doanh (cho tờ khai)", en: "Business name (for the declaration)" },
  cat_label: { vi: "Ngành nghề (quyết định thuế suất)", en: "Business category (sets tax rates)" },
  add_btn: { vi: "Ghi vào sổ", en: "Record entry" },
  dash_title: { vi: " Tổng quan", en: " Overview" },
  decl_btn: { vi: " Xem tờ khai quý (bản nháp)", en: " View quarterly declaration (draft)" },
  ledger_title: { vi: " Sổ thu chi", en: " Ledger" },
  zb_kicker: { vi: "Trên Zalo", en: "On Zalo" },
  zb_h2: { vi: "Sổ Sạch sống trong Zalo của bạn", en: "Sổ Sạch lives inside your Zalo" },
  zb_p: { vi: "Không app mới, không mật khẩu mới. Kết bạn với OA Sổ Sạch, gửi ảnh hoá đơn là xong. Bản OA đang mở cho 100 hộ đầu tiên tại TP.HCM.", en: "No new app, no new password. Follow the Sổ Sạch OA, send receipt photos, done. The OA is opening to the first 100 households in HCMC." },
  zb_btn: { vi: "Đăng ký 100 hộ đầu tiên", en: "Join the first 100" },
  foot: { vi: "© 2026 Sổ Sạch — bản dùng thử. Số liệu thuế là ước tính, kiểm tra với đại lý thuế trước khi nộp.", en: "© 2026 Sổ Sạch — demo. Tax figures are estimates; verify with a licensed tax agent before filing." },
  foot_co: { vi: "Sổ Sạch là tên sản phẩm/dịch vụ do CÔNG TY TNHH OFFICINE GẶP sở hữu và vận hành", en: "Sổ Sạch is a product/service name owned and operated by CÔNG TY TNHH OFFICINE GẶP" },
  foot_mst: { vi: "Mã số doanh nghiệp: 0316904153 — Phòng Đăng ký kinh doanh, Sở Tài chính Thành phố Hồ Chí Minh", en: "Enterprise code: 0316904153 — Business Registration Office, Department of Finance, Ho Chi Minh City" },
  foot_addr: { vi: "Địa chỉ trụ sở chính: Lầu 1, Tòa nhà H3, 384 Hoàng Diệu, Phường Khánh Hội, Thành phố Hồ Chí Minh, Việt Nam", en: "Registered office: Floor 1, H3 Building, 384 Hoàng Diệu, Khánh Hội Ward, Ho Chi Minh City, Vietnam" },
  foot_rep: { vi: "Người đại diện theo pháp luật: YURI FRASSI — Chủ tịch Hội đồng thành viên", en: "Legal representative: YURI FRASSI — Chairman of the Members' Council" },
  foot_contact: { vi: "Điện thoại: 0373 771 521 · Email: yuri@officinegap.com · Website chính thức: sosach.com.vn", en: "Phone: 0373 771 521 · Email: yuri@officinegap.com · Official website: sosach.com.vn" },
  // dinamiche
  card_thu: { vi: "Thu năm nay", en: "Income YTD" },
  card_chi: { vi: "Chi năm nay", en: "Expenses YTD" },
  card_lai: { vi: "Lãi gộp", en: "Gross profit" },
  bar_taxfree: { vi: "Ngưỡng chịu thuế (1 tỷ)", en: "Taxable threshold (1B)" },
  bar_einv: { vi: "Ngưỡng e-invoice máy tính tiền (1 tỷ)", en: "Cash-register e-invoice threshold (1B)" },
  proj: { vi: "dự kiến cả năm", en: "projected/yr" },
  tax_exempt: { vi: " Doanh thu dự kiến dưới ngưỡng — quý này KHÔNG phải nộp thuế, nhưng vẫn nộp tờ khai.", en: " Projected revenue below threshold — NO tax due this quarter, but you still file the declaration." },
  tax_due: { vi: "Thuế ước tính quý này", en: "Estimated tax this quarter" },
  deadline: { vi: "Hạn nộp", en: "Deadline" },
  confirm_title: { vi: "Xác nhận hoá đơn", en: "Confirm receipt" },
  conf_demo: { vi: " Bản demo: AI chưa kết nối, số liệu ví dụ — hãy sửa cho đúng rồi lưu.", en: " Demo mode: AI not connected, sample values — edit then save." },
  conf_ai: { vi: "AI đã đọc ảnh (độ tin cậy {c}%) — kiểm tra rồi lưu.", en: "AI read the image ({c}% confidence) — check and save." },
  save: { vi: "Lưu vào sổ", en: "Save to ledger" },
  cancel: { vi: "Huỷ", en: "Cancel" },
  saved: { vi: " Đã ghi vào sổ", en: " Recorded" },
  deleted: { vi: "Đã xoá", en: "Deleted" },
  reading: { vi: " AI đang đọc ảnh…", en: " AI is reading…" },
  th_date: { vi: "Ngày", en: "Date" }, th_what: { vi: "Nội dung", en: "Item" }, th_amt: { vi: "Số tiền", en: "Amount" },
  empty_ledger: { vi: "Chưa có gì trong sổ — chụp hoá đơn đầu tiên đi! ", en: "Ledger is empty — snap your first receipt! " },
  sample_btn: { vi: " Xem thử với sổ mẫu 4 tháng", en: " Load a 4-month sample book" },
  sample_hint: { vi: "Chưa muốn nhập số thật? Nạp sổ mẫu của một quán bún bò để xem điểm, biểu đồ và tờ khai hoạt động.", en: "Not ready for real numbers? Load a noodle-shop sample book to see the score, chart and declaration in action." },
  sample_clear: { vi: "Xoá sổ mẫu", en: "Clear sample" },
  sample_loaded: { vi: " Đã nạp sổ mẫu — xem điểm và biểu đồ!", en: " Sample loaded — check the score and chart!" },
  sample_cleared: { vi: "Đã xoá sổ mẫu", en: "Sample cleared" },
  sample_tag: { vi: "sổ mẫu", en: "sample" },
  del_arm: { vi: "Chạm lần nữa để xoá", en: "Tap again to delete" },
  more_entries: { vi: "… còn {n} bút toán cũ hơn — xuất CSV để xem tất cả", en: "… {n} older entries — export CSV to see all" },
  // Đại lý thuế · kênh phân phối
  ag_kicker: { vi: "Kênh phân phối", en: "Distribution channel" },
  ag_h2: { vi: "Một đại lý thuế, cả trăm hộ kinh doanh", en: "One tax agent, a hundred households" },
  ag_p: { vi: "Sổ Sạch không đi tìm từng hộ một. Đại lý thuế — người đã làm sổ sách cho hàng chục hộ — mời khách bằng mã của mình, hưởng 30% doanh thu, và quản lý cả danh sách trong một bảng. Đây là bảng thật của một đại lý mẫu.", en: "Sổ Sạch doesn't chase households one by one. Tax agents — who already keep the books for dozens of them — invite clients with their code, earn a 30% revenue share, and run the whole roster from one board. This is a live sample agency." },
  ag_clients: { vi: "hộ kinh doanh", en: "households" },
  ag_receipts: { vi: "bút toán đã xử lý", en: "receipts processed" },
  ag_tracked: { vi: "doanh thu đang theo dõi", en: "revenue tracked" },
  ag_avg: { vi: "điểm trung bình", en: "average score" },
  ag_ready: { vi: "đủ chuẩn hồ sơ vay", en: "loan-ready" },
  ag_income: { vi: "hoa hồng đại lý / tháng", en: "agent commission / mo" },
  ag_at100: { vi: "{v} với 100 hộ", en: "{v} at 100 households" },
  ag_credit_t: { vi: " Hồ sơ tín dụng danh mục", en: " Portfolio credit file" },
  ag_credit_p: { vi: "Đây là thứ một ngân hàng hay quỹ tín dụng thực sự mua: dòng tiền có kiểm chứng của cả một danh mục hộ kinh doanh — nhóm khách xưa nay không có hồ sơ tín dụng nào.", en: "This is what a bank or credit fund actually buys: verified cash flow across a whole portfolio of micro-businesses — a segment that has never had a credit file." },
  ag_th_name: { vi: "Hộ kinh doanh", en: "Household" },
  ag_th_score: { vi: "Điểm", en: "Score" },
  ag_th_rev: { vi: "Doanh thu quý", en: "Quarter revenue" },
  ag_th_proj: { vi: "Dự kiến năm", en: "Projected/yr" },
  ag_th_tax: { vi: "Thuế quý", en: "Quarter tax" },
  ag_exempt: { vi: "miễn", en: "exempt" },
  ag_demo_note: { vi: "Dữ liệu trình diễn — nhưng thuế và điểm được tính bằng chính công cụ của sản phẩm.", en: "Demo data — but the tax and scores are computed by the product's real engines." },
  // Danh sách chờ
  wl_title: { vi: "Đăng ký 100 hộ đầu tiên", en: "Join the first 100" },
  wl_intro: { vi: "Bản OA đang mở cho 100 hộ kinh doanh đầu tiên tại TP.HCM. Để lại số điện thoại, Sổ Sạch sẽ liên hệ khi tới lượt bạn.", en: "The OA is opening to the first 100 households in HCMC. Leave your number and Sổ Sạch will reach out when it's your turn." },
  wl_name: { vi: "Tên hộ kinh doanh / của bạn", en: "Business or your name" },
  wl_phone: { vi: "Số điện thoại", en: "Phone number" },
  wl_city: { vi: "Quận / tỉnh thành", en: "District / city" },
  wl_role: { vi: "Bạn là…", en: "You are…" },
  wl_role_ho: { vi: "Hộ kinh doanh", en: "A household business" },
  wl_role_agent: { vi: "Đại lý thuế", en: "A tax agent" },
  wl_send: { vi: "Đăng ký", en: "Sign up" },
  wl_ok: { vi: " Xong! Bạn là người thứ {n} trong danh sách.", en: " Done! You're number {n} on the list." },
  wl_again: { vi: "Số này đã có trong danh sách — bạn là người thứ {n}.", en: "Already on the list — you're number {n}." },
  wl_count: { vi: " {n} đã đăng ký", en: " {n} already signed up" },
  // Điểm Sổ Sạch
  score_title: { vi: "Điểm Sổ Sạch", en: "Sổ Sạch Score" },
  score_sub: { vi: "Sổ càng sạch — càng dễ vay vốn", en: "Cleaner books — easier credit" },
  grade_A: { vi: "Hồ sơ đẹp, sẵn sàng vay vốn ", en: "Loan-ready books " },
  grade_B: { vi: "Sổ tốt — gần đạt chuẩn", en: "Good books — nearly there" },
  grade_C: { vi: "Khá — cần đều tay hơn", en: "Fair — needs regularity" },
  grade_D: { vi: "Mới bắt đầu — cứ ghi tiếp!", en: "Just starting — keep going!" },
  score_note: { vi: "Ngân hàng và quỹ tín dụng nhìn vào nề nếp sổ sách khi xét vay. Điểm này đo mức độ \"sẵn sàng hồ sơ\" của sổ — không phải điểm tín dụng chính thức.", en: "Banks and credit funds look at bookkeeping discipline when assessing loans. This measures how loan-ready your books are — not an official credit score." },
  chart_title: { vi: " Dòng tiền 12 tháng", en: " 12-month cash flow" },
  leg_thu: { vi: "Thu", en: "In" },
  leg_chi: { vi: "Chi", en: "Out" },
  decl_title: { vi: "Tờ khai thuế quý — BẢN NHÁP", en: "Quarterly tax declaration — DRAFT" },
  d_made: { vi: "Ngày lập", en: "Prepared on" },
  d_due: { vi: "Hạn nộp tờ khai", en: "Filing deadline" },
  d_declared: { vi: "Trong đó tự khai (chưa có chứng từ)", en: "Of which self-declared (no document)" },
  op_btn: { vi: " Tôi đã ghi sổ theo cách khác", en: " I already keep books elsewhere" },
  op_title: { vi: "Số dư đầu kỳ — mang sổ cũ sang", en: "Opening balances — bring your old book across" },
  op_why: {
    vi: "Sổ Sạch tính ngưỡng 1 tỷ theo doanh thu <b>cả năm</b>. Nếu bạn bắt đầu giữa năm với sổ trống, phần mềm sẽ tưởng những tháng trước bạn không bán gì — và báo miễn thuế trong khi thực tế bạn đã vượt ngưỡng. Điền doanh thu từng quý theo sổ cũ (quyển tay, Excel, phần mềm khác) là đủ.",
    en: "Sổ Sạch measures the 1 billion threshold on <b>annual</b> revenue. Start mid-year with an empty book and it reads the earlier months as no trading — and tells you you're exempt when you have in fact crossed. Enter each quarter's revenue from your old book (notebook, Excel, another app)." },
  op_note: {
    vi: "Các số này được ghi là <b>tự khai</b>: dùng cho tờ khai và ngưỡng thuế, nhưng <b>không tính vào Điểm Sổ Sạch</b> — điểm chỉ tính những gì có chứng từ, kể từ hôm nay.",
    en: "These are recorded as <b>self-declared</b>: they count for the declaration and the threshold, but <b>not</b> towards your Sổ Sạch Score — the score only counts evidenced entries, from today onward." },
  op_rev: { vi: "Doanh thu", en: "Revenue" },
  op_exp: { vi: "Chi phí", en: "Expenses" },
  op_save: { vi: "Lưu số dư đầu kỳ", en: "Save opening balances" },
  op_saved: { vi: "Đã lưu số dư đầu kỳ.", en: "Opening balances saved." },
  d_period: { vi: "Kỳ tính thuế", en: "Tax period" },
  // In EN il valore del periodo resta "Quý N năm Y" con la glossa (QN YYYY);
  // la nota di esenzione dal server è solo VI → coppia EN qui (il testo VI
  // DEVE restare identico a src/declaration.js).
  d_exempt_note: { vi: "Doanh thu dự kiến cả năm dưới ngưỡng chịu thuế — vẫn phải nộp tờ khai.", en: "Projected full-year revenue is below the taxable threshold — the tờ khai still has to be filed." },
  d_taxpayer: { vi: "Người nộp thuế", en: "Taxpayer" },
  d_cat: { vi: "Ngành nghề", en: "Category" },
  d_rev: { vi: "Doanh thu tính thuế trong quý", en: "Taxable revenue this quarter" },
  d_vat: { vi: "Thuế GTGT ({r}%)", en: "VAT ({r}%)" },
  d_pit: { vi: "Thuế TNCN ({r}%)", en: "PIT ({r}%)" },
  d_tot: { vi: "TỔNG THUẾ PHẢI NỘP", en: "TOTAL TAX DUE" },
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
  err_amount: { vi: " Chưa nhập số tiền — nhập số tiền rồi bấm \"Ghi vào sổ\".", en: " Amount missing — enter an amount, then hit \"Record entry\"." },
  err_save: { vi: " Chưa ghi được vào sổ: {e}", en: " Could not save the entry: {e}" },
  err_generic: { vi: " Có lỗi: {e}", en: " Something went wrong: {e}" },
};
const T = (k, vars) => {
  let s = (I18N[k] || {})[LANG] || (I18N[k] || {}).vi || k;
  if (vars) for (const [key, v] of Object.entries(vars)) s = s.replace(`{${key}}`, v);
  return s;
};
const MONTHS = { vi: ["T1","T2","T3","T4","T5","T6","T7","T8","T9","T10","T11","T12"], en: ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"] };

function applyI18n() {
  document.documentElement.lang = LANG;
  document.querySelectorAll("[data-i18n]").forEach((el) => { const k = el.dataset.i18n; if (I18N[k]) el.innerHTML = T(k); });
  document.querySelectorAll("[data-i18n-ph]").forEach((el) => { const k = el.dataset.i18nPh; if (I18N[k]) el.placeholder = T(k); });
  $("#langBtn").textContent = LANG === "vi" ? "EN" : "VI";
  $("#drop").setAttribute("aria-label", T("drop_label"));
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}
// Striscia d'errore PERSISTENTE: il toast da 2,2s va bene per i successi, ma
// un errore (rete, salvataggio, connessione Sheets) deve restare leggibile
// finché l'utente non lo chiude. Un nuovo errore sostituisce il testo.
function showError(msg) {
  const s = $("#errStrip");
  if (!s) return;
  $("#errStripMsg").textContent = msg;
  s.classList.remove("hidden");
}
function hideError() { $("#errStrip")?.classList.add("hidden"); }
function showModal(html) { $("#modal").innerHTML = html; $("#modalBg").classList.add("open"); }
function closeModal() { $("#modalBg").classList.remove("open"); }

// ---- Điểm Sổ Sạch (ring + componenti) --------------------------------------------
function renderScore(sc) {
  const C = 2 * Math.PI * 34; // circonferenza ring r=34
  const off = C * (1 - sc.score / 100);
  // il consiglio: la componente più debole
  const weakest = [...sc.parts].sort((a, b) => a.points / a.max - b.points / b.max)[0];
  $("#scoreBox").innerHTML = `
    <div class="score-head"><b> ${T("score_title")}</b><span>${T("score_sub")}</span></div>
    <div class="score-wrap">
      <svg class="ring g${sc.grade}" viewBox="0 0 84 84" role="img" aria-label="${sc.score}/100">
        <circle class="ring-bg" cx="42" cy="42" r="34"/>
        <circle class="ring-fg" cx="42" cy="42" r="34" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}"/>
        <text x="42" y="44" class="ring-num">${sc.score}</text>
        <text x="42" y="60" class="ring-grade">${sc.grade}</text>
      </svg>
      <div class="score-side">
        <div class="score-grade-label">${T("grade_" + sc.grade)}</div>
        ${sc.parts.map((p) => `
          <div class="sp-row" title="${LANG === "vi" ? p.tip_vi : p.tip_en}">
            <span>${LANG === "vi" ? p.vi : p.en}</span>
            <div class="sp-bar"><i style="width:${(p.points / p.max * 100).toFixed(0)}%"></i></div>
            <em>${p.points}/${p.max}</em>
          </div>`).join("")}
      </div>
    </div>
    ${sc.score < 100 ? `<div class="score-tip"> ${LANG === "vi" ? weakest.tip_vi : weakest.tip_en}</div>` : ""}
    <div class="score-note">${T("score_note")}</div>`;
}

// ---- Grafico cash-flow 12 mesi (SVG inline, zero dipendenze) ----------------------
function renderChart(monthly) {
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
    <div class="chart-head"><b>${T("chart_title")}</b>
      <span class="legend"><i class="dot thu"></i>${T("leg_thu")} <i class="dot chi"></i>${T("leg_chi")}</span></div>
    <svg viewBox="0 0 378 ${H}" class="chart">
      <line x1="4" y1="${base}" x2="374" y2="${base}" class="axis"/>
      ${bars}
    </svg>`;
}

// ---- Bảng đại lý thuế (kênh phân phối) + hồ sơ tín dụng danh mục -------------------
async function renderAgency() {
  const box = $("#agencyBox");
  if (!box) return;
  const d = await api("/api/agent/demo");
  if (!d.ok) { box.innerHTML = ""; return; }
  const p = d.portfolio;
  const seg = (g, n) => n ? `<i class="g${g}" style="flex:${n}" title="${g}: ${n}"><b>${n}</b></i>` : "";
  box.innerHTML = `
    <div class="ag-head">
      <div><b> ${d.agency.name}</b><span>${d.agency.district} · ${LANG === "vi" ? "Mã mời" : "Invite code"} <b>${d.agency.code}</b> · ${d.quarter}</span></div>
    </div>

    <div class="ag-stats">
      <div><b>${p.households}</b><span>${T("ag_clients")}</span></div>
      <div><b>${p.receipts.toLocaleString("vi-VN")}</b><span>${T("ag_receipts")}</span></div>
      <div><b>${vndShort(p.tracked)}</b><span>${T("ag_tracked")}</span></div>
      <div><b>${p.avgScore}</b><span>${T("ag_avg")}</span></div>
      <div><b>${p.loanReadyPct}%</b><span>${T("ag_ready")}</span></div>
      <div><b>${vndShort(p.agentMonthlyVND)}</b><span>${T("ag_income")}<br/><em>${T("ag_at100", { v: vndShort(p.agentAt100VND) })}</em></span></div>
    </div>

    <div class="ag-credit">
      <div class="ag-credit-h"><b>${T("ag_credit_t")}</b></div>
      <div class="ag-dist">${seg("A", p.distribution.A)}${seg("B", p.distribution.B)}${seg("C", p.distribution.C)}${seg("D", p.distribution.D)}</div>
      <p>${T("ag_credit_p")}</p>
    </div>

    <div class="ledger">
      <table>
        <tr><th>${T("ag_th_name")}</th><th>${T("ag_th_score")}</th>
            <th style="text-align:right">${T("ag_th_rev")}</th>
            <th style="text-align:right">${T("ag_th_proj")}</th>
            <th style="text-align:right">${T("ag_th_tax")}</th></tr>
        ${d.clients.map((c) => `
          <tr>
            <td><b>${c.name}</b><div class="src">${LANG === "vi" ? c.categoryVi : c.categoryEn}</div></td>
            <td><span class="gr g${c.grade}">${c.score}<small>${c.grade}</small></span></td>
            <td class="amt">${vndShort(c.quarterRevenue)}</td>
            <td class="amt">${vndShort(c.projection)}</td>
            <td class="amt">${c.exempt ? `<span class="ex">${T("ag_exempt")}</span>` : vnd(c.quarterTax)}</td>
          </tr>`).join("")}
      </table>
    </div>
    <div class="score-note" style="margin-top:10px">${T("ag_demo_note")}</div>`;
}

// ---- Danh sách chờ (thay cho mailto: — il lead resta, l'email si perde) ------------
async function refreshWaitlistCount() {
  // Due punti di rendita per lo stesso contatore: la riga nel banner Zalo
  // (#wlCount) e il contatore della sezione prova (#proofCount).
  const el = $("#wlCount"), pf = $("#proofCount");
  if (!el && !pf) return;
  const r = await api("/api/waitlist/count");
  const has = r.ok && r.count > 0;
  if (el) el.innerHTML = has ? T("wl_count", { n: r.count }) : "";
  if (pf) pf.innerHTML = has ? T("pf_count", { n: r.count }) : "";
}

function waitlistModal() {
  showModal(`
    <div class="modal-head">${T("wl_title")}</div>
    <div class="modal-body">
      <div class="conf-note">${T("wl_intro")}</div>
      <div class="field"><label>${T("wl_name")}</label><input id="wName" /></div>
      <div class="field"><label>${T("wl_phone")}</label><input id="wPhone" inputmode="numeric" placeholder="090 123 4567" /></div>
      <div class="field"><label>${T("wl_city")}</label><input id="wCity" placeholder="Q. Bình Thạnh, TP.HCM" /></div>
      <div class="field"><label>${T("wl_role")}</label>
        <select id="wRole">
          <option value="ho">${T("wl_role_ho")}</option>
          <option value="agent">${T("wl_role_agent")}</option>
        </select></div>
      <div class="err" id="wErr"></div>
      <button class="btn solid block" id="wGo">${T("wl_send")}</button>
    </div>`);
  $("#wGo").addEventListener("click", async () => {
    const body = { name: $("#wName").value, phone: $("#wPhone").value, city: $("#wCity").value, role: $("#wRole").value };
    const r = await api("/api/waitlist", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!r.ok) { $("#wErr").textContent = r.error || "error"; return; }
    closeModal();
    toast(T(r.already ? "wl_again" : "wl_ok", { n: r.position }));
    refreshWaitlistCount();
  });
}

// ---- Sổ mẫu -----------------------------------------------------------------------
async function seedSample() {
  toast(" …");
  const r = await api("/api/demo-seed" + Q, { method: "POST" });
  if (r.ok) { toast(T("sample_loaded")); refresh(); } else showError(T("err_generic", { e: r.error || "?" }));
}
async function clearSample() {
  const r = await api("/api/demo-seed" + Q, { method: "DELETE" });
  if (r.ok) { toast(T("sample_cleared")); refresh(); }
}

// ---- Dashboard -----------------------------------------------------------------
async function refresh() {
  const d = await api("/api/ledger" + Q);
  // profilo
  if ($("#bizName") !== document.activeElement) $("#bizName").value = d.profile.name || "";
  $("#category").value = d.profile.category;

  $("#cards").innerHTML = `
    <div class="card thu"><b>${vnd(d.year.revenue)}</b><span>${T("card_thu")}</span></div>
    <div class="card chi"><b>${vnd(d.year.expenses)}</b><span>${T("card_chi")}</span></div>
    <div class="card"><b>${vnd(d.year.net)}</b><span>${T("card_lai")}</span></div>`;

  renderScore(d.score);
  renderChart(d.monthly);

  const th = d.thresholds;
  $("#bars").innerHTML = `
    <div class="bar-row">
      <label><span>${T("bar_taxfree")}</span><span>${vndShort(th.projection)} ${T("proj")}</span></label>
      <div class="bar ${th.taxFree.pct > .8 ? "warn" : ""}"><i style="width:${(th.taxFree.pct * 100).toFixed(1)}%"></i></div>
    </div>
    <div class="bar-row">
      <label><span>${T("bar_einv")}</span><span>${(th.eInvoice.pct * 100).toFixed(0)}%</span></label>
      <div class="bar ${th.eInvoice.pct > .8 ? "warn" : ""}"><i style="width:${(th.eInvoice.pct * 100).toFixed(1)}%"></i></div>
    </div>`;

  $("#taxBox").innerHTML = d.tax.exempt
    ? `<span class="exempt">${T("tax_exempt")}</span><br/>${T("deadline")}: <b>${d.deadline.deadline}</b> (${d.deadline.quarter})`
    : `${T("tax_due")} (${d.quarter.label}): <b>${vnd(d.tax.total)}</b><br/>GTGT ${vnd(d.tax.vat)} + TNCN ${vnd(d.tax.pit)} · ${T("deadline")}: <b>${d.deadline.deadline}</b>`;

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
  } else {
    $("#ledger").innerHTML = `
      ${hasSample ? `<div class="sample-strip"> ${T("sample_hint").split("?")[0]}? <button class="chip-btn" id="clearSampleBtn"> ${T("sample_clear")}</button></div>` : ""}
      <table>
      <tr><th>${T("th_date")}</th><th>${T("th_what")}</th><th style="text-align:right">${T("th_amt")}</th><th></th></tr>
      ${d.entries.slice(0, 40).map((e) => `
        <tr class="${e.type}">
          <td>${e.date}<div class="src">${e.source === "zalo" ? " Zalo" : " web"}${e.engine === "demo" ? " · demo" : ""}${e.sample ? ` · ${T("sample_tag")}` : ""}</div></td>
          <td>${e.counterparty || ""}<div class="src">${e.description || ""}</div></td>
          <td class="amt">${e.type === "thu" ? "+" : "−"}${vnd(e.amount)}</td>
          <td><button class="del" data-del="${e.id}" title="${T("del_arm")}" aria-label="${LANG === "vi" ? "Xoá bút toán" : "Delete entry"}"><img src="/icons/trash-2.svg" width="16" height="16" alt="" /></button></td>
        </tr>`).join("")}
    </table>
    ${d.entries.length > 40 ? `<div class="src" style="padding:10px;text-align:center">${T("more_entries", { n: d.entries.length - 40 })}</div>` : ""}`;
    markLedgerScrollable();
    $("#clearSampleBtn")?.addEventListener("click", clearSample);
    // eliminazione in due tocchi (niente cancellazioni accidentali)
    $("#ledger").querySelectorAll("[data-del]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!b.dataset.armed) {
          b.dataset.armed = "1"; b.textContent = LANG === "vi" ? "Xoá?" : "Delete?"; b.classList.add("arm");
          setTimeout(() => { b.dataset.armed = ""; b.innerHTML = '<img src="/icons/trash-2.svg" width="16" height="16" alt="" />'; b.classList.remove("arm"); }, 2600);
          return;
        }
        await api(`/api/ledger/${b.dataset.del}${Q}`, { method: "DELETE" });
        toast(T("deleted")); refresh();
      })
    );
  }
}

// La sfumatura-indizio sulla colonna  sticky compare solo quando la tabella
// trabocca DAVVERO: l'affordance "c'è altro sotto" non deve mentire su desktop.
function markLedgerScrollable() {
  const led = $("#ledger");
  if (led) led.classList.toggle("scrollable", led.scrollWidth > led.clientWidth + 1);
}
window.addEventListener("resize", markLedgerScrollable);

// ---- Estrazione da foto -----------------------------------------------------------
async function handleFile(file) {
  const buf = await file.arrayBuffer();
  let bin = ""; const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  const base64 = btoa(bin);
  toast(T("reading"));
  const r = await api("/api/extract", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: base64, mediaType: file.type || "image/jpeg" }),
  });
  if (!r.ok) { showError(T("err_generic", { e: r.error || "error" })); return; }
  confirmEntry(r.extracted);
}

function confirmEntry(x) {
  const note = x.engine === "demo" ? T("conf_demo") : T("conf_ai", { c: Math.round((x.confidence || 0) * 100) });
  showModal(`
    <div class="modal-head">${T("confirm_title")}</div>
    <div class="modal-body">
      <div class="conf-note">${note}</div>
      <div class="field"><label>${T("seg_thu")} / ${T("seg_chi")}</label>
        <select id="cType"><option value="thu" ${x.type === "thu" ? "selected" : ""}> Thu</option><option value="chi" ${x.type === "chi" ? "selected" : ""}> Chi</option></select></div>
      <div class="field"><label>${T("ph_amount")}</label><input id="cAmount" inputmode="numeric" value="${x.amount || ""}" /></div>
      <div class="field"><label>${T("ph_who")}</label><input id="cWho" value="${(x.counterparty || "").replace(/"/g, "&quot;")}" /></div>
      <div class="field"><label>${T("ph_desc")}</label><input id="cDesc" value="${(x.description || "").replace(/"/g, "&quot;")}" /></div>
      <div class="field"><label>${T("th_date")}</label><input id="cDate" type="date" value="${x.date || ""}" /></div>
      <div style="display:flex;gap:9px;margin-top:14px">
        <button class="btn solid block" id="cSave">${T("save")}</button>
        <button class="btn ghost block" id="cCancel">${T("cancel")}</button>
      </div>
    </div>`);
  $("#cCancel").addEventListener("click", closeModal);
  $("#cSave").addEventListener("click", async () => {
    const body = {
      type: $("#cType").value,
      amount: Number(String($("#cAmount").value).replace(/[^\d]/g, "")),
      counterparty: $("#cWho").value, description: $("#cDesc").value, date: $("#cDate").value,
      // La voce nasce da una foto letta da /api/extract: la colonna "Gốc"
      // deve dire "photo" come fa il ramo foto del bot Zalo — il form manuale
      // invece non manda provenance e il server default a "manual".
      provenance: "photo",
    };
    const r = await api("/api/ledger" + Q, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) { closeModal(); hideError(); toast(T("saved")); refresh(); }
    else showError(T("err_save", { e: r.error || "?" }));
  });
}

// ---- Tờ khai --------------------------------------------------------------------
async function openDeclaration() {
  const d = await api("/api/declaration" + Q);
  const pr = (n) => (n * 100).toFixed(1).replace(".0", "");
  // Date ISO (2026-10-31) → dd/mm/yyyy: è il formato che l'hộ legge davvero.
  const dmy = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : (iso || "");
  // In EN i nomi dei moduli restano vietnamiti con UNA glossa tra parentesi
  // (01/CNKD e BẢN NHÁP); il periodo "Quý N năm Y" prende la glossa (QN YYYY).
  const formLine = LANG === "en"
    ? `${d.form} <small>(01/CNKD — the hộ kinh doanh quarterly tax form; BẢN NHÁP = draft)</small>`
    : d.form;
  const periodLine = LANG === "en" ? `${d.period} (Q${d.quarter} ${d.year})` : d.period;
  showModal(`
    <div class="modal-head">${T("decl_title")}</div>
    <div class="modal-body decl">
      <h4>${formLine}</h4>
      <div class="sub">${periodLine}</div>
      <table>
        <tr><td>${T("d_made")}</td><td>${dmy(d.generatedAt)}</td></tr>
        <tr><td>${T("d_taxpayer")}</td><td><b>${d.taxpayer}</b></td></tr>
        <tr><td>${T("d_cat")}</td><td>${LANG === "vi" ? d.category.vi : d.category.en}</td></tr>
        <tr><td>${T("d_rev")}</td><td><b>${vnd(d.revenue)}</b></td></tr>
        <tr><td>${T("d_vat", { r: pr(d.rates.vat) })}</td><td>${vnd(d.vat)}</td></tr>
        <tr><td>${T("d_pit", { r: pr(d.rates.pit) })}</td><td>${vnd(d.pit)}</td></tr>
        <tr class="tot"><td>${T("d_tot")}</td><td>${vnd(d.total)}</td></tr>
        <tr><td>${T("d_due")}</td><td><b>${dmy(d.deadline)}</b></td></tr>
        ${d.declaredRevenue ? `<tr><td>${T("d_declared")}</td><td>${vnd(d.declaredRevenue)}</td></tr>` : ""}
      </table>
      ${d.exempt ? `<div class="conf-note">${T("d_exempt_note")}</div>` : ""}
      ${d.agent ? `<div class="conf-note"> ${LANG === "vi" ? "Đại lý thuế của bạn" : "Your tax agent"}: <b>${d.agent.name}</b> (${d.agent.phone})</div>` : ""}
      <div class="disc">${d.disclaimer}</div>
      <div class="share-foot"> ${LANG === "vi" ? "Tạo bởi" : "Made with"} <b>Sổ Sạch</b> — sosach.com.vn</div>
      <div style="display:flex;gap:9px;margin-top:14px">
        <button class="btn solid block" onclick="window.print()">${T("d_print")}</button>
        <button class="btn ghost block" id="dClose">${T("d_close")}</button>
      </div>
    </div>`);
  $("#dClose").addEventListener("click", closeModal);
}

// ---- Số dư đầu kỳ ----------------------------------------------------------------
async function openOpening() {
  const year = new Date().getFullYear();
  const cur = await api(`/api/opening${Q ? Q + "&" : "?"}year=${year}`);
  const nowQ = Math.floor(new Date().getMonth() / 3) + 1;
  const row = (q) => {
    const v = cur.quarters?.[q] || {};
    return `<tr>
      <td><b>Q${q}/${year}</b>${q === nowQ ? ` <span class="muted">(${LANG === "vi" ? "đang diễn ra" : "in progress"})</span>` : ""}</td>
      <td><input type="text" inputmode="numeric" id="opR${q}" value="${v.revenue || ""}" placeholder="${T("op_rev")}" /></td>
      <td><input type="text" inputmode="numeric" id="opE${q}" value="${v.expenses || ""}" placeholder="${T("op_exp")}" /></td>
    </tr>`;
  };
  showModal(`
    <div class="modal-head">${T("op_title")}</div>
    <div class="modal-body">
      <p class="sub">${T("op_why")}</p>
      <table class="op-table">
        <tr><th></th><th>${T("op_rev")} (đ)</th><th>${T("op_exp")} (đ)</th></tr>
        ${Array.from({ length: nowQ }, (_, i) => row(i + 1)).join("")}
      </table>
      <div class="conf-note">${T("op_note")}</div>
      <div style="display:flex;gap:9px;margin-top:14px">
        <button class="btn solid block" id="opSave">${T("op_save")}</button>
        <button class="btn ghost block" id="opClose">${T("d_close")}</button>
      </div>
    </div>`);
  $("#opClose").addEventListener("click", closeModal);
  $("#opSave").addEventListener("click", async () => {
    const quarters = {};
    for (let q = 1; q <= nowQ; q++) {
      // I punti sono separatori di MIGLIAIA in Việt Nam: vanno tolti, non letti
      // come decimali, o "30.000" diventa 30 (lo stesso bug degli scontrini).
      const num = (id) => Number(String($(id).value || "").replace(/[^0-9]/g, "")) || 0;
      quarters[q] = { revenue: num(`#opR${q}`), expenses: num(`#opE${q}`) };
    }
    const r = await api("/api/opening" + Q, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ year, quarters }) });
    if (!r.ok) { showError(T("err_save", { e: r.error || "?" })); return; }
    closeModal(); hideError(); toast(T("op_saved")); await refresh();
  });
}

// ---- Wiring ----------------------------------------------------------------------
async function init() {
  applyI18n();
  CONFIG = await api("/api/config");
  const sel = $("#category");
  sel.innerHTML = Object.entries(CONFIG.categories)
    .map(([k, c]) => `<option value="${k}">${LANG === "vi" ? c.vi : c.en} (${(c.vat * 100).toFixed(0)}%+${(c.pit * 100).toFixed(1)}%)</option>`)
    .join("");
  sel.addEventListener("change", async () => {
    await api("/api/profile" + Q, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category: sel.value }) });
    refresh();
  });
  $("#bizName").addEventListener("change", async () => {
    await api("/api/profile" + Q, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: $("#bizName").value }) });
    refresh();
  });
  $("#drop").addEventListener("click", () => $("#file").click());
  $("#file").addEventListener("change", (e) => { if (e.target.files[0]) handleFile(e.target.files[0]); e.target.value = ""; });
  $("#segType").querySelectorAll(".seg-btn").forEach((b) =>
    b.addEventListener("click", () => {
      manualType = b.dataset.type;
      $("#segType").querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b));
    })
  );
  $("#manualForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      type: manualType,
      amount: Number(String($("#mAmount").value).replace(/[^\d]/g, "")),
      counterparty: $("#mWho").value, description: $("#mDesc").value,
      date: $("#mDate").value || undefined,
    };
    // Prima l'importo mancante usciva in silenzio (audit, form muti): ora
    // l'errore resta visibile finché l'utente non lo chiude.
    if (!body.amount) { showError(T("err_amount")); return; }
    const r = await api("/api/ledger" + Q, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) { $("#manualForm").reset(); hideError(); toast(T("saved")); refresh(); }
    else showError(T("err_save", { e: r.error || "?" }));
  });
  $("#declBtn").addEventListener("click", openDeclaration);
  $("#openingBtn").addEventListener("click", openOpening);
  $("#waitlistBtn")?.addEventListener("click", waitlistModal);
  $("#errStripX")?.addEventListener("click", hideError);
  $("#modalBg").addEventListener("click", (e) => { if (e.target.id === "modalBg") closeModal(); });
  $("#langBtn").addEventListener("click", () => {
    LANG = LANG === "vi" ? "en" : "vi";
    localStorage.setItem("ss_lang", LANG);
    // Loggato → la scelta si scrive anche sul profilo del libro, così il bot
    // Zalo risponde nella stessa lingua del sito (web e Zalo devono
    // concordare). Anonimo → resta solo in localStorage: la sandbox non è un
    // libro che il bot vedrà mai. Fire-and-forget: un errore di rete non deve
    // bloccare il toggle visivo.
    if (localStorage.getItem("ss_token")) {
      api("/api/profile" + Q, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lang: LANG }),
      }).catch(() => {});
    }
    applyI18n(); init2();
  });
  refresh();
  renderAgency();
  refreshWaitlistCount();
}
// re-render dinamiche dopo cambio lingua senza rifare i listener
async function init2() {
  const sel = $("#category");
  const cur = sel.value;
  sel.innerHTML = Object.entries(CONFIG.categories)
    .map(([k, c]) => `<option value="${k}">${LANG === "vi" ? c.vi : c.en} (${(c.vat * 100).toFixed(0)}%+${(c.pit * 100).toFixed(1)}%)</option>`)
    .join("");
  sel.value = cur;
  refresh();
  renderAgency();          // la tabella agenzia ha stringhe localizzate
  refreshWaitlistCount();
  window.SS?.renderAcct?.();
}

// Espone gli helper condivisi ad account.js (auth, gói, đại lý thuế, Sheets).
// T incluso: la sezione Google Sheets del modal account usa il dizionario I18N.
// showError/hideError: gli errori del flusso Sheets devono restare visibili,
// non svanire nel toast (audit, coda lunga).
window.SS = { api, refresh, toast, showModal, closeModal, vnd, T, showError, hideError };

init();

// Make the receipt picker accessible without a pointing device.
$("#drop").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); $("#file").click(); }
});
