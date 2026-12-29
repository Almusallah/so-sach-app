// ============================================================================
//  Sổ Sạch — la bozza fiscale, calcolata UNA volta sola.
//  La rotta HTTP, il comando "quý" del bot e la vista dell'đại lý devono dare
//  la stessa risposta: due implementazioni della stessa dichiarazione è il modo
//  migliore per farle divergere in silenzio.
//
//  Due documenti diversi, secondo i ricavi dell'ANNO:
//    kind "notice"     fino a 1 tỷ: niente tờ khai trimestrale, una sola
//                      comunicazione dei ricavi (01/TKN-CNKD) entro il 31/01
//    kind "quarterly"  sopra 1 tỷ, o avviato a superarlo: 01/CNKD
// ============================================================================
import { totals, quarterlyTax, quarterDeadline, noticeDeadline, duePeriod, nextDeadline, CATEGORIES } from "./tax.js";
import { declaredRevenue } from "./opening.js";
import { todayVN, vnDate } from "./vndate.js";

export { nextDeadline, quarterDeadline as deadlineFor };

const vnd = (n) => Number(n || 0).toLocaleString("vi-VN") + "đ";
const T = (vi, en) => ({ vi, en });

// Le ultime cinque scelte del selettore, dalla più utile oggi.
export function periodsFor(now = new Date()) {
  let [year, , ] = todayVN(now).split("-").map(Number);
  let q = Math.floor((Number(todayVN(now).slice(5, 7)) - 1) / 3) + 1;
  const out = [];
  for (let i = 0; i < 5; i++) { out.push({ year, q, label: `Q${q}/${year}` }); if (--q === 0) { q = 4; year--; } }
  return out;
}

// La frase sullo stato fiscale dell'anno: UNA fonte per bot, sito e bozza.
export function taxStatus(pic) {
  const Y = pic.year, due = vnDate(noticeDeadline(Y));
  const notice = T(
    `Từ 1 tỷ/năm trở xuống: không phải nộp thuế, không phải nộp tờ khai quý. Chỉ cần thông báo doanh thu cả năm (mẫu 01/TKN-CNKD), chậm nhất ${due}.`,
    `At or below 1 tỷ a year: no tax and no quarterly tờ khai. Just one notice of the year's revenue (mẫu 01/TKN-CNKD), by ${due}.`);
  switch (pic.status) {
    case "empty": return { tone: "info", ...T(
      `Năm ${Y} chưa có khoản nào trong sổ, nên chưa nói được gì về thuế.`,
      `Nothing recorded for ${Y} yet, so there is nothing to say about tax.`) };
    case "crossed": return { tone: "warn", ...T(
      `Doanh thu đã ghi năm ${Y} là ${vnd(pic.revenue)}, trên 1 tỷ: phải khai thuế theo quý (mẫu 01/CNKD).`,
      `Recorded revenue for ${Y} is ${vnd(pic.revenue)}, above 1 tỷ: quarterly filing applies (mẫu 01/CNKD).`) };
    case "mayCross": return { tone: "warn", ...T(
      `Nếu cứ bán như vậy, cả năm ${Y} khoảng ${vnd(pic.projection)}, có thể vượt 1 tỷ. Khi vượt thì phải khai thuế theo quý.`,
      `At this pace ${Y} would reach about ${vnd(pic.projection)}, possibly above 1 tỷ. Once past it, quarterly filing applies.`) };
    case "partial": return { tone: "info", ...T(
      `Sổ mới có số liệu từ ${vnDate(pic.since)}, thiếu các tháng trước, nên chưa kết luận được. Gõ "khai" để thêm doanh thu các quý trước.`,
      `The book only starts on ${vnDate(pic.since)}; earlier months are missing, so no conclusion yet. Type "khai" to add earlier quarters.`) };
    case "early": return { tone: "info", ...T(
      `Mới đầu năm ${Y}, còn sớm để ước tính cả năm.`,
      `It is early in ${Y}: too soon to estimate the full year.`) };
    default: return { tone: "ok", ...(pic.closed ? notice : T(
      `Ước tính cả năm ${Y}: ${vnd(pic.projection)}, dưới 1 tỷ. ${notice.vi}`,
      `Estimated full year ${Y}: ${vnd(pic.projection)}, below 1 tỷ. ${notice.en}`)) };
  }
}

export function buildDeclaration(book, { year, q, now = new Date() } = {}) {
  const due = duePeriod(now);
  const Y = Number(year) || due.year;
  const Q = [1, 2, 3, 4].includes(Number(q)) ? Number(q) : due.q;
  const t = totals(book.entries, { year: Y, q: Q });
  const tax = quarterlyTax(book.entries, book.profile.category, { year: Y, q: Q, now });
  const { pic } = tax;
  const cat = CATEGORIES[book.profile.category] || CATEGORIES.services_goods;
  const kind = tax.exempt ? "notice" : "quarterly";
  const status = taxStatus(pic);

  const notes = [T(status.vi, status.en)];
  if (kind === "quarterly") {
    if (!tax.known) notes.push(T(
      "Doanh thu ở mức này tính thuế theo cách khác (trên lợi nhuận). Sổ Sạch không tính được, bạn hỏi đại lý thuế nhé.",
      "At this level tax is calculated on profit. Sổ Sạch cannot compute it: ask a đại lý thuế."));
    else notes.push(T(
      "GTGT tính trên toàn bộ doanh thu quý. TNCN chỉ tính trên phần doanh thu cả năm vượt 1 tỷ" +
        (tax.pitCut ? ", đã giảm 30% (NĐ 398/2026)." : "."),
      "GTGT is on the whole quarter's revenue. TNCN is only on the part of the year above 1 tỷ" +
        (tax.pitCut ? ", after the 30% cut (NĐ 398/2026)." : ".")));
    if (tax.known && tax.crossedHere) notes.push(T(
      "Quý này doanh thu mới vượt 1 tỷ. Nếu các quý trước bạn chưa khai, có thể phải khai cả doanh thu từ đầu năm vào tờ khai này: hỏi cơ quan thuế trước khi nộp.",
      "Revenue passed 1 tỷ in this quarter. If earlier quarters were not filed, this return may have to cover the year so far: ask the tax office before filing."));
    if (tax.known && Y === 2026) notes.push(T(
      "Chưa tính khoản giảm thuế suất GTGT của năm 2026 (nếu hàng của bạn được giảm).",
      "The 2026 GTGT rate reduction is not included (if your goods qualify)."));
  }

  return {
    kind,
    title: kind === "notice"
      ? T(`Doanh thu năm ${Y}: bản nháp để thông báo`, `Revenue for ${Y}: draft for the yearly notice`)
      : T(`Tờ khai thuế quý ${Q}/${Y}: bản nháp`, `Quarterly tax return Q${Q}/${Y}: draft`),
    form: kind === "notice"
      ? "Số liệu cho mẫu 01/TKN-CNKD — BẢN NHÁP / DRAFT"
      : "01/CNKD — BẢN NHÁP / DRAFT",
    period: kind === "notice" ? `Năm ${Y}` : `Quý ${Q} năm ${Y}`,
    year: Y, quarter: Q, periods: periodsFor(now),
    generatedAt: todayVN(now),
    deadline: kind === "notice" ? noticeDeadline(Y) : quarterDeadline(Y, Q),
    taxpayer: book.profile.name || "—",
    category: { key: book.profile.category, vi: cat.vi, en: cat.en },
    revenue: t.revenue, expenses: t.expenses, net: t.net,
    yearRevenue: pic.revenue, yearExpenses: pic.expenses, yearStatus: pic.status, since: pic.since,
    declaredRevenue: declaredRevenue(book.entries, kind === "notice" ? { year: Y } : { year: Y, q: Q }),
    projection: pic.projection,
    rates: tax.rates, vat: tax.vat, pit: tax.pit, pitCut: tax.pitCut, total: tax.total,
    taxKnown: tax.known, exempt: tax.exempt,
    exemptNote: tax.exempt ? status.vi : null,
    notes,
    disclaimer: "Bản nháp do Sổ Sạch, công cụ thử nghiệm, soạn từ số liệu bạn ghi. Bạn chịu trách nhiệm kiểm tra trước khi nộp; nên hỏi lại đại lý thuế hoặc cơ quan thuế. / Draft prepared by Sổ Sạch, an experimental tool, from the figures you recorded. You are responsible for checking it before filing.",
  };
}
