// ============================================================================
//  Sổ Sạch — la tabella dei messaggi in denaro.
//  Ogni riga: quello che scrive il negoziante → il risultato ESATTO (deepEqual).
//  Un importo sbagliato che sembra giusto è il guasto peggiore: dove le letture
//  plausibili sono due, qui ci deve essere una domanda, mai una voce.
// ============================================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMoneyCommand, parseAmount, completeMoney, saidYes, saidNo } from "../src/amount.js";
import { foldVietnamese } from "../src/text.js";

const today = "2026-12-29";              // un martedì
const YESTERDAY = "2026-12-28";
const parse = (raw, t = today) => parseMoneyCommand(raw, { today: t });

// description/date assenti = la chiave NON esiste nel risultato
const rec = (type, amount, description, date) =>
  ({ type, amount, ...(date ? { date } : {}), ...(description ? { description } : {}) });
const thu = (amount, description, date) => rec("thu", amount, description, date);
const chi = (amount, description, date) => rec("chi", amount, description, date);
const confirm = (r) => ({ needsConfirm: true, ...r });
const askType = (amount, description, date) => {
  const { type, ...r } = rec("", amount, description, date);
  return { needsType: true, ...r };
};
const askUnit = (type, amount, options, description, date) =>
  ({ needsUnit: true, options, ...rec(type, amount, description, date) });
const askDate = (r) => ({ needsDate: true, ...r });
const askAmount = (type, description, extra) =>
  ({ needsAmount: true, type, ...(description ? { description } : {}), ...extra });

// ---- 1. Voci chiare: si registrano subito -----------------------------------
const CLEAR = [
  // forme che funzionavano già
  ["thu 2tr4", thu(2_400_000)],
  ["thu 2 triệu 4", thu(2_400_000)],
  ["thu 2 trieu 4", thu(2_400_000)],
  ["thu 2tr45", thu(2_450_000)],
  ["thu 2tr450", thu(2_450_000)],
  ["thu 2.400.000", thu(2_400_000)],
  ["thu 2,400,000", thu(2_400_000)],
  ["thu 2 400 000", thu(2_400_000)],
  ["thu 2400000", thu(2_400_000)],
  ["thu 2,4tr", thu(2_400_000)],
  ["thu 2.4tr", thu(2_400_000)],
  ["thu 2 chai", thu(2_000_000)],
  ["thu 2 củ", thu(2_000_000)],
  ["thu 2 củ rưỡi", thu(2_500_000)],
  ["chi 2 lít", chi(200_000)],
  ["CHI 500K", chi(500_000)],
  ["THU 2TR4 CÀ PHÊ", thu(2_400_000, "CÀ PHÊ")],
  // rưỡi, tư, unità composte
  ["thu 3 triệu rưỡi", thu(3_500_000)],
  ["thu 3 trieu ruoi", thu(3_500_000)],
  ["thu 3tr rưỡi", thu(3_500_000)],
  ["chi 1 triệu rưỡi", chi(1_500_000)],
  ["chi 1 triệu rưỡi tiền hàng", chi(1_500_000, "tiền hàng")],
  ["chi triệu rưỡi", chi(1_500_000)],
  ["chi nửa triệu", chi(500_000)],
  ["thu 3 triệu tư", thu(3_400_000)],
  ["thu 3 trieu tu", thu(3_400_000)],
  ["thu 3 triệu hai", thu(3_200_000)],
  ["thu 3 triệu hai trăm", thu(3_200_000)],
  ["thu 1 triệu 50 ngàn", thu(1_050_000)],
  ["thu 1 trieu 50 ngan", thu(1_050_000)],
  ["thu 1tr50k", thu(1_050_000)],
  ["thu 1tr05", thu(1_050_000)],
  ["thu 1 triệu 500 nghìn", thu(1_500_000)],
  ["chi 1 triệu 5 trăm", chi(1_500_000)],
  ["chi 5 trăm nghìn", chi(500_000)],
  ["chi 1.500k", chi(1_500_000)],
  ["chi 25k5", chi(25_500)],
  // la cifra dopo "triệu" conta la merce, non i soldi
  ["chi 1 triệu 5 bao xi măng", chi(1_000_000, "5 bao xi măng")],
  ["chi 1 trieu 5 bao xi mang", chi(1_000_000, "5 bao xi mang")],
  ["chi 2tr 3 bao gạo", chi(2_000_000, "3 bao gạo")],
  ["thu 5tr 20 khách", thu(5_000_000, "20 khách")],
  ["chi 500k 3 bao gạo", chi(500_000, "3 bao gạo")],
  ["chi 3 bao gạo 900k", chi(900_000, "3 bao gạo")],
  ["chi 2 chai nước 30k", chi(30_000, "2 chai nước")],
  ["thu 2 triệu 4 bán sáng", thu(2_400_000, "bán sáng")],
  ["thu 3 triệu tư khách lẻ", thu(3_400_000, "khách lẻ")],
  ["thu 5tr 22/12 tháng 12", thu(5_000_000, null, "2026-12-22")],
  ["chi 3 ti vi 15tr", chi(15_000_000, "3 ti vi")],
  ["thu 2tr4 ngan hang", thu(2_400_000, "ngan hang")],
  // frasi semplici con la direzione esplicita in testa
  ["chi tiền điện 450k", chi(450_000, "tiền điện")],
  ["chi tien dien 450k", chi(450_000, "tien dien")],
  ["chi tiền điện tháng 11 450k", chi(450_000, "tiền điện tháng 11")],
  ["chi mua rau hết 200k", chi(200_000, "mua rau")],
  ["thu được 3 triệu", thu(3_000_000)],
  ["thu: 500k", thu(500_000)],
  ["Thu:500k", thu(500_000)],
  ["thu - 500k", thu(500_000)],
  ["Thu 2tr4.", thu(2_400_000)],
  ["thu 200.000đ", thu(200_000)],
  ["thu 200.000 đ", thu(200_000)],
  ["thu 200.000 vnđ", thu(200_000)],
  ["thu 200000 VND", thu(200_000)],
  ["thu 200000 đồng", thu(200_000)],
  ["thu 200000 dong", thu(200_000)],
  ["thu 5.000đ", thu(5_000)],
  ["chi500k", chi(500_000)],
  ["thu2tr4 cà phê", thu(2_400_000, "cà phê")],
  ["ghi thu 500k", thu(500_000)],
  ["ghi giúp mình chi 500k tiền rau", chi(500_000, "tiền rau")],
  ["- chi 500k rau", chi(500_000, "rau")],
  ["📈 thu 500k", thu(500_000)],
  ["tổng thu 3tr", thu(3_000_000)],
  ["doanh thu 3tr", thu(3_000_000)],
  ["chi phí 500 nghìn cà phê", chi(500_000, "cà phê")],
  ["bán 1tr2", thu(1_200_000)],
  ["ban 1tr2", thu(1_200_000)],
  ["mua 350k rau", chi(350_000, "rau")],
  ["thú 2 triều 4", thu(2_400_000)],      // segno sbagliato ma importo chiaro
  // note: via i resti, restano le parole vere
  ["chi 500 nghìn đồng tiền điện", chi(500_000, "tiền điện")],
  ["chi 200k đ rau", chi(200_000, "rau")],
  ["chi 200k rau nhé", chi(200_000, "rau")],
  ["chi 200k rau nha", chi(200_000, "rau")],
  ["chi 200k rau ạ", chi(200_000, "rau")],
  ["chi 200k rau a", chi(200_000, "rau")],
  ["thu 2 củ nhé", thu(2_000_000)],
  ["chi 5tr tiền nhà", chi(5_000_000, "tiền nhà")],
  ["chi 5tr tien nha", chi(5_000_000, "tien nha")],
  ["chi 200k đóng thuế", chi(200_000, "đóng thuế")],
  ["chi 200k dong thue", chi(200_000, "dong thue")],
  ["chi 200k nhóm A", chi(200_000, "nhóm A")],
  ["thu 500k chị Lan", thu(500_000, "chị Lan")],
];

// ---- 2. Date ----------------------------------------------------------------
const DATES = [
  ["thu hôm nay 3tr", thu(3_000_000, "", today)],
  ["hôm nay thu 3tr", thu(3_000_000, "", today)],
  ["thu 2tr4 hôm qua", thu(2_400_000, "", YESTERDAY)],
  ["thu 2 triệu 4 hom qua", thu(2_400_000, "", YESTERDAY)],
  ["chi 500k tiền rau hôm kia", chi(500_000, "tiền rau", "2026-12-27")],
  ["tối qua thu 2tr", thu(2_000_000, "tối", YESTERDAY)],
  ["chi 500k 3 ngày trước", chi(500_000, "", "2026-12-26")],
  ["chi 500k 22/12", chi(500_000, "", "2026-12-22")],
  ["chi 22/12 500k tiền rau", chi(500_000, "tiền rau", "2026-12-22")],
  ["thu 5tr 5/12", thu(5_000_000, "", "2026-12-05")],
  ["thu 3tr ngày 22/12/2026", thu(3_000_000, "", "2026-12-22")],
  ["thu 3tr ngày 22-12", thu(3_000_000, "", "2026-12-22")],
  ["thu ngày 5 tháng 12 2tr", thu(2_000_000, "", "2026-12-05")],
  ["thu ngày 20 2tr", thu(2_000_000, "", "2026-12-20")],
  ["chi 500k 2/9", chi(500_000, "", "2026-09-02")],
  // 2/9 e simili che NON sono date
  ["chi 100k 1/2 kg thịt", chi(100_000, "1/2 kg thịt")],
  ["chi 300k 2/9 thùng", chi(300_000, "2/9 thùng")],
  ["chi 500k thưởng lễ 2/9", chi(500_000, "thưởng lễ 2/9")],
  ["chi 500k ship đường 3/2", chi(500_000, "ship đường 3/2")],
  ["chi 500k lần thứ 2", chi(500_000, "lần thứ 2")],
  // oltre sei mesi fa: la data si risolve, ma si chiede conferma
  ["chi 500k ngày 31/12", confirm(chi(500_000, "", "2025-12-31"))],
  // non risolvibili o inesistenti
  ["chi 500k hôm trước", askDate(chi(500_000))],
  ["chi 500k tuần trước", askDate(chi(500_000))],
  ["chi tháng trước 5tr tiền nhà", askDate(chi(5_000_000, "tiền nhà"))],
  ["chi 500k thứ 2", askDate(chi(500_000))],
  ["chi 500k tiền rau thứ hai", askDate(chi(500_000, "tiền rau"))],
  ["thứ 2 thu 500k", askDate(thu(500_000))],
  ["chi 500k chủ nhật", askDate(chi(500_000))],
  ["chi 500k 30/02", askDate(chi(500_000))],
  ["chi 500k ngày 30/2", askDate(chi(500_000))],
  ["chi 500k 31/12/2027", askDate(chi(500_000))],
  ["chi 500k 1/2", askDate(chi(500_000))],     // 1 febbraio o mezzo?
  ["thu tháng 11 90tr", askDate(thu(90_000_000))],
];

// ---- 3. Direzione dedotta: si chiede conferma -------------------------------
const CONFIRM = [
  ["mua rau 200k", chi(200_000, "rau")],
  ["bán hàng 2tr", thu(2_000_000, "bán hàng")],
  ["bán cho chị Lan 200k", thu(200_000, "cho chị Lan")],
  ["mua chịu 200k", confirm(chi(200_000, "chịu"))],
  ["mua nhầm 200k", confirm(chi(200_000, "nhầm"))],
  ["mua bán 200k", confirm(thu(200_000, "mua bán"))],
  ["bán 5 ly cà phê 125k", confirm(thu(125_000, "5 ly cà phê"))],
  ["trả tiền điện 450k", confirm(chi(450_000, "tiền điện"))],
  ["tra tien dien 450k", confirm(chi(450_000, "tien dien"))],
  ["trả lương 5tr", confirm(chi(5_000_000, "trả lương"))],
  ["tiền rau 200k", confirm(chi(200_000, "tiền rau"))],
  ["200k tiền rau", confirm(chi(200_000, "tiền rau"))],
  ["bán được 3 triệu hôm nay", thu(3_000_000, "", today)],
  ["hôm nay bán được 3 triệu", (thu(3_000_000, "", today))],
  ["hom nay ban duoc 3 trieu", confirm(thu(3_000_000, "", today))],
  ["khách trả 500k", confirm(thu(500_000, "khách trả"))],
  ["nhập hàng 5tr", confirm(chi(5_000_000, "nhập hàng"))],
  ["mình thu 3tr", confirm(thu(3_000_000))],
  ["bạn ơi thu 500k", confirm(thu(500_000))],
  // un secondo importo che non è una voce, o una stima
  ["thu khoảng 3tr", confirm(thu(3_000_000))],
  ["chi 200k rau 20k/kg", confirm(chi(200_000, "rau 20k/kg"))],
  ["thu 3tr, lời 500k", confirm(thu(3_000_000, "lời 500k"))],
  ["thu 1 tỷ 2", confirm(thu(1_200_000_000))],
  ["thu 1 tỷ 200 triệu", confirm(thu(1_200_000_000))],
  ["chi dự kiến 500k", confirm(chi(500_000, "dự kiến"))],
];

// ---- 4. Domande mirate ------------------------------------------------------
const ASK = [
  ["thu 500", askUnit("thu", 500, [500, 500_000])],
  ["chi 200", askUnit("chi", 200, [200, 200_000])],
  ["chi 200 rau", askUnit("chi", 200, [200, 200_000], "rau")],
  ["thu 500đ", askUnit("thu", 500, [500, 500_000])],
  ["thu 2.5", askUnit("thu", 2.5, [2_500, 2_500_000])],
  ["thu 2,5", askUnit("thu", 2.5, [2_500, 2_500_000])],
  ["thu 3 rưỡi", askUnit("thu", 3.5, [3_500, 3_500_000])],
  ["thu 25", askUnit("thu", 25, [25_000, 25_000_000])],
  ["thu 1500", askUnit("thu", 1_500, [1_500, 1_500_000])],
  ["chi 5 trăm", askUnit("chi", 500, [500, 500_000])],
  // "1 triệu 50": 1.050.000 (parlato) o 1.500.000 (come 2tr45)?
  ["thu 1tr50", askUnit("thu", 1_050_000, [1_050_000, 1_500_000])],
  ["chi 2.450tr", askUnit("chi", 2_450_000, [2_450_000, 2_450_000_000])],
  ["thu 3 trieu tu khach le", askUnit("thu", 3_000_000, [3_000_000, 3_400_000], "tu khach le")],
  // la cifra staccata è coda dell'importo o conta la merce?
  ["thu 2 triệu 4 cà phê", askUnit("thu", 2_000_000, [2_000_000, 2_400_000], "4 cà phê")],
  ["thu 2 triệu 4 khách", askUnit("thu", 2_000_000, [2_000_000, 2_400_000], "4 khách")],
  ["thu 2 triệu 4 tháng 12", { ...askUnit("thu", 2_000_000, [2_000_000, 2_400_000], "4"), dateUnclear: true }],
  ["thu 3tr 2 ngày trước", { ...askUnit("thu", 3_000_000, [3_000_000, 3_200_000]), dateUnclear: true }],
  ["thu 200.000k", askUnit("thu", 200_000, [200_000, 200_000_000])],
  ["500k", askType(500_000)],
  ["25k", askType(25_000)],
  ["2 chai", askType(2_000_000)],
  ["500k hôm qua", askType(500_000, "", YESTERDAY)],
  ["cà phê 500k", askType(500_000, "cà phê")],
  ["thu", askAmount("thu")],
  ["chi", askAmount("chi")],
  ["chi hôm qua", askAmount("chi", "", { date: YESTERDAY })],
  ["chi tiền điện", askAmount("chi", "tiền điện")],
  ["thu 25 khách", askAmount("thu", "25 khách")],
  ["chi 2 chai nước", askAmount("chi", "2 chai nước")],
  ["mua 2 lít", askAmount("chi", "2 lít")],
  ["thu 2 xị", askAmount("thu", "", { ambiguousUnit: "xị" })],
  ["thu hai triệu 500k", askAmount("thu", "")],
  ["thu 3-4tr", askAmount("thu", "")],
  ["thu 500k x 2", askAmount("thu", "")],
  ["chi 500k còn nợ 200k", confirm(chi(500_000, "còn nợ 200k"))],
  ["thu 0912345678", askAmount("thu", "0912345678")],
  ["thuu 500k cà phê", { suggestions: ["thu 500k cà phê"] }],
  ["thu 2 treiu", { suggestions: ["thu 2 trieu"] }],
];

// ---- 5. Più voci in un messaggio --------------------------------------------
const MANY = [
  ["chi 200k rau\nchi 300k thịt\nchi 50k đá",
    { entries: [chi(200_000, "rau"), chi(300_000, "thịt"), chi(50_000, "đá")] }],
  ["chi 200k rau / chi 300k thịt / chi 50k đá",
    { entries: [chi(200_000, "rau"), chi(300_000, "thịt"), chi(50_000, "đá")] }],
  ["thu 3tr chi 500k", { entries: [thu(3_000_000), chi(500_000)] }],
  ["thu 2 triệu 4 chi 500k", { entries: [thu(2_400_000), chi(500_000)] }],
  ["Thu 3tr, chi 500k tiền rau.", { entries: [thu(3_000_000), chi(500_000, "tiền rau")] }],
  ["thu 500k tiền mặt, 300k chuyển khoản",
    { entries: [thu(500_000, "tiền mặt"), thu(300_000, "chuyển khoản")] }],
  ["chi rau 200k, thịt 300k", { entries: [chi(200_000, "rau"), chi(300_000, "thịt")] }],
  ["chi:\n200k rau\n300k thịt", { entries: [chi(200_000, "rau"), chi(300_000, "thịt")] }],
  ["hôm qua thu 3tr chi 500k",
    { entries: [thu(3_000_000, "", YESTERDAY), chi(500_000, "", YESTERDAY)] }],
  ["22/12\nthu 3tr\nchi 500k",
    { entries: [thu(3_000_000, "", "2026-12-22"), chi(500_000, "", "2026-12-22")] }],
  ["1. chi 200k rau\n2. chi 300k thịt", { entries: [chi(200_000, "rau"), chi(300_000, "thịt")] }],
  ["chi 200k rau\nchi 300k thịt\ntổng 500k", { entries: [chi(200_000, "rau"), chi(300_000, "thịt")] }],
  ["thu 3tr\ncà phê", thu(3_000_000, "cà phê")],
  // la direzione non passa a una riga di forma diversa; "còn" è un conto, non una voce
  ["thu 3tr\nrau 200k", { suggestions: ["thu 3tr", "thu 200k rau"] }],
  ["thu 3tr\nchi 500k\ncòn 2tr5", { entries: [thu(3_000_000), chi(500_000)] }],
  // senza separatore non si sa quale nota va con quale importo: si propone
  ["chi 200k rau 300k thịt", { suggestions: ["chi 200k rau", "chi 300k thịt"] }],
  ["200k rau, 300k thịt",
    { suggestions: ["thu 200k rau, 300k thịt", "chi 200k rau, 300k thịt"] }],
  ["thu 3tr chi 500", { suggestions: ["thu 3tr", "chi 500k"] }],
];

// ---- 6. Non sono soldi: null, e il router prosegue ---------------------------
const NOT_MONEY = [
  "", "   ", "?", "bạn ơi", "ban oi", "chị ơi cho em hỏi", "chi oi cho em hoi",
  "chỉ mình cách dùng với", "chi minh cach dung voi", "thử xem sao", "thu xem sao",
  "thủ tục đăng ký thế nào", "thu tuc dang ky the nao", "thứ 2", "chỉ 69k một tháng hả",
  "chi 69k mot thang ha", "thử 100k", "chào bạn", "xin chào", "hello", "cảm ơn bạn",
  "khai", "khai quý 1 thu 360tr", "khai quy 2 thu 360tr chi 90tr", "quý này", "quý", "sửa",
  "sổ", "menu", "english", "ABC123", "SUA123", "THU123", "7K2M9P", "1", "2", "ok", "có",
  "bán cà phê thì đóng thuế bao nhiêu?", "ban ca phe thi dong thue bao nhieu",
  "bán 500k có phải đóng thuế không?", "thu 500k hả", "thu 500k không", "thu 500k?",
  "chi bao nhiêu", "giá bao nhiêu một tháng", "gói 69k", "bạn là ai", "ban la ai",
  "chiều nay bán chậm", "3 người tới quán", "mưa quá", "mùa này 2tr", "bàn 5", "thu chi quý này",
  "doanh thu quý 1 360tr", "hôm nay lời 500k", "chưa thu 500k", "0912345678",
  "sửa thu 500k thành 600k", "xoá thu 500k", "bán 500k thì lời nhiêu",
];

// Tutte le righe sbagliate insieme: correggerne una alla volta nasconde le altre.
const same = (rows) => {
  const wrong = [];
  for (const [label, got, want] of rows) {
    try { assert.deepEqual(got, want); } catch { wrong.push(`${label}\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`); }
  }
  assert.equal(wrong.length, 0, `${wrong.length} righe:\n${wrong.join("\n")}`);
};

const TABLE = [...CLEAR, ...DATES, ...CONFIRM, ...ASK, ...MANY, ...NOT_MONEY.map((t) => [t, null])];

test(`tabella: ${TABLE.length} messaggi, risultato esatto`, () => {
  assert.ok(TABLE.length >= 90);
  same(TABLE.map(([raw, want]) => [JSON.stringify(raw), parse(raw), want]));
});

test("tabella: la tastiera che scrive in NFD dà lo stesso risultato", () => {
  same(TABLE.map(([raw, want]) => [JSON.stringify(raw), parse(raw.normalize("NFD")), want]));
});

test("tabella: TUTTO MAIUSCOLO non cambia tipo, importo né domanda", () => {
  const shape = (r) => r && { ...r, description: undefined, suggestions: undefined,
    entries: r.entries?.map((e) => ({ ...e, description: undefined })) };
  same(TABLE.map(([raw, want]) => [raw.toUpperCase(), shape(parse(raw.toUpperCase())), shape(want)]));
});

test("senza accenti: mai un importo o un tipo DIVERSO registrato in silenzio", () => {
  const rows = [];
  for (const [raw, want] of [...CLEAR, ...DATES]) {
    const got = parse(foldVietnamese(raw));
    if (got?.type && got.amount && !got.needsUnit) rows.push([foldVietnamese(raw), [got.type, got.amount], [want.type, want.amount]]);
  }
  assert.ok(rows.length > 90, "quasi tutte le righe si leggono anche senza accenti");
  same(rows);
});

test("nessuna voce certa sotto i 1.000đ, da nessuna riga e da nessun numero nudo", () => {
  const sure = (r) => r && !Object.keys(r).some((k) => k.startsWith("needs")) ? r.entries || [r] : [];
  for (let n = 0; n < 1000; n++) for (const t of [`thu ${n}`, `chi ${n}đ`, `mua ${n} rau`])
    assert.deepEqual(sure(parse(t)).filter((e) => e.amount), [], t);
});

test("date: l'ultima occorrenza non futura, a cavallo d'anno", () => {
  const cases = [
    ["2027-01-03", "chi 500k 31/12", "2026-12-31"],
    ["2027-01-03", "chi 500k ngày 2/1", "2027-01-02"],
    ["2027-01-03", "chi 500k 3/1", "2027-01-03"],
    ["2026-02-02", "chi 500k 1/2", "2026-02-01"],     // ieri: non è una frazione
    ["2027-01-01", "thu 3tr hôm qua", "2026-12-31"],
    ["2026-12-29", "chi 500k 5/12/26", "2026-12-05"],
  ];
  for (const [t, raw, date] of cases) assert.deepEqual(parse(raw, t), { type: raw.slice(0, 3), amount: raw.includes("3tr") ? 3_000_000 : 500_000, date }, raw);
});

// ---- parseAmount: anche il modulo web ----------------------------------------
test("parseAmount: forme accettate e forme ambigue", () => {
  const cases = [
    ["2tr4", 2_400_000], ["500k", 500_000], ["1,5tr", 1_500_000], ["2.400.000", 2_400_000],
    ["500 nghìn", 500_000], ["3 triệu rưỡi", 3_500_000], ["200.000đ", 200_000], ["2 triệu 4", 2_400_000],
    ["2tr45", 2_450_000], ["3 triệu tư", 3_400_000], ["1 triệu 50 ngàn", 1_050_000], ["200000", 200_000],
    ["5000", 5_000], [2400000, 2_400_000], ["200.000 VNĐ", 200_000], [" 500K ", 500_000], ["360tr", 360_000_000],
    ["1 tỷ 2", 1_200_000_000],
    ["2.5", null], ["500", null], ["2 5", null], ["1tr50", null], ["2 xị", null], ["", null], [null, null],
    ["abc", null], ["-500k", null], ["0", null], ["0912345678", null], ["2.400.00", null], ["500k rau", null],
    ["3-4tr", null], ["500k 300k", null],
  ];
  same(cases.map(([raw, want]) => [JSON.stringify(raw), parseAmount(raw), want]));
});

// ---- completeMoney: la risposta alla domanda del bot --------------------------
test("completeMoney: la seconda risposta chiude la domanda", () => {
  const cases = [
    // needsType
    ["25k", "thu", thu(25_000)],
    ["25k", "chi", chi(25_000)],
    ["25k", "Thu nhé", thu(25_000)],
    ["25k", "là chi", chi(25_000)],
    ["25k", "tiền bán", thu(25_000)],
    ["25k", "mua", chi(25_000)],
    ["25k", "chi tiền rau", chi(25_000, "tiền rau")],
    ["25k hôm qua", "thu", thu(25_000, "", YESTERDAY)],
    ["cà phê 500k", "thu", thu(500_000, "cà phê")],
    ["cà phê 500k", "thu 500k", thu(500_000, "cà phê")],
    ["500", "thu", askUnit("thu", 500, [500, 500_000])],
    // needsConfirm
    ["tiền rau 200k", "1", chi(200_000, "tiền rau")],
    ["tiền rau 200k", "có", chi(200_000, "tiền rau")],
    ["tiền rau 200k", "co", chi(200_000, "tiền rau")],
    ["tiền rau 200k", "OK", chi(200_000, "tiền rau")],
    ["tiền rau 200k", "đúng rồi", chi(200_000, "tiền rau")],
    ["tiền rau 200k", "ừ", chi(200_000, "tiền rau")],
    ["tiền rau 200k", "dạ có ạ", chi(200_000, "tiền rau")],
    ["tiền rau 200k", "chi", chi(200_000, "tiền rau")],
    ["khách trả 500k", "1", thu(500_000, "khách trả")],
    ["hôm nay khách trả 3 triệu", "1", thu(3_000_000, "khách trả", today)],
    // needsAmount
    ["thu", "500k", thu(500_000)],
    ["thu", "2 triệu 4", thu(2_400_000)],
    ["thu", "dạ 500k nhé", thu(500_000)],
    ["thu", "500k cà phê", thu(500_000, "cà phê")],
    ["thu", "500k hôm qua", thu(500_000, "", YESTERDAY)],
    ["thu", "500", askUnit("thu", 500, [500, 500_000])],
    ["thu", "2.5", askUnit("thu", 2.5, [2_500, 2_500_000])],
    ["chi", "tiền điện 450k", chi(450_000, "tiền điện")],
    ["chi tiền điện", "450k", chi(450_000, "tiền điện")],
    ["chi 2 chai nước", "30k", chi(30_000, "2 chai nước")],
    ["thu 2 xị", "200k", thu(200_000)],
    ["chi hôm qua", "500k", chi(500_000, "", YESTERDAY)],
    ["chi tiền điện tuần trước", "450k", askDate(chi(450_000, "tiền điện"))],
    // needsUnit
    ["thu 500", "500k", thu(500_000)],
    ["thu 500", "2", thu(500_000)],
    ["thu 500", "1", thu(500)],
    ["thu 500", "nghìn", thu(500_000)],
    ["thu 500", "ngàn", thu(500_000)],
    ["thu 500", "k", thu(500_000)],
    ["thu 2.5", "triệu", thu(2_500_000)],
    ["thu 2.5", "2", thu(2_500_000)],
    ["thu 1tr50", "1", thu(1_050_000)],
    ["chi 200 rau", "nghìn nhé", chi(200_000, "rau")],
    ["thu 2 triệu 4 cà phê", "1", thu(2_000_000, "4 cà phê")],
    ["thu 2 triệu 4 cà phê", "2", thu(2_400_000, "cà phê")],
    ["thu 3tr 2 ngày trước", "1", askDate(thu(3_000_000))],
    // un "1" che potrebbe essere un sì, e un importo enorme, si confermano
    ["chi 500k thứ 2", "1", confirm(chi(500_000, "", "2026-12-01"))],
    ["thu 500", "triệu", confirm(thu(500_000_000))],
    ["thu", "hôm qua", askAmount("thu", undefined, { date: YESTERDAY })],
    // needsDate
    ["chi 500k thứ 2", "22/12", chi(500_000, "", "2026-12-22")],
    ["chi 500k thứ 2", "ngày 22/12", chi(500_000, "", "2026-12-22")],
    ["chi 500k thứ 2", "22-12", chi(500_000, "", "2026-12-22")],
    ["chi 500k thứ 2", "22", chi(500_000, "", "2026-12-22")],
    ["chi 500k thứ 2", "hôm qua", chi(500_000, "", YESTERDAY)],
    ["chi 500k tiền rau thứ hai", "hôm nay ạ", chi(500_000, "tiền rau", today)],
    ["chi 500k thứ 2", "30/02", askDate(chi(500_000))],
    ["chi 500k thứ 2", "tuần trước", askDate(chi(500_000))],
  ];
  for (const [first] of cases) {
    const partial = parse(first);
    assert.ok(Object.keys(partial).some((k) => k.startsWith("needs")), first);
    // il parziale passa da un archivio JSON: niente undefined né oggetti speciali
    assert.deepEqual(JSON.parse(JSON.stringify(partial)), partial, first);
  }
  same(cases.map(([first, reply, want]) => [`${first} → ${reply}`, completeMoney(parse(first), reply, { today }), want]));
});

test("completeMoney: ciò che non è una risposta torna null e segue il router", () => {
  const firsts = ["25k", "tiền rau 200k", "thu", "thu 500", "chi 500k thứ 2"];
  const others = ["menu", "quý này", "sửa", "sổ", "khai quý 1 thu 360tr", "chi 300k thịt", "thu 2tr4 cà phê",
    "giá bao nhiêu?", "có phải đóng thuế không?", "chào bạn", "không", "thôi", "bạn ơi", "", "ABC123",
    "thu 3tr chi 500k"];
  same(firsts.flatMap((f) => others.map((o) => [`${f} → ${JSON.stringify(o)}`, completeMoney(parse(f), o, { today }), null])));
  for (const p of [null, undefined, {}, parse("thu 500k"), parse("thuu 500k")])
    assert.equal(completeMoney(p, "1", { today }), null);
  assert.equal(completeMoney(parse("25k"), "1", { today }), null, "1 non dice se è thu o chi");
  assert.equal(completeMoney(parse("tiền rau 200k"), "2", { today }), null);
});

test("sì e no detti a modo proprio", () => {
  const yes = ["1", "ok", "ok ạ", "dạ", "dạ vâng", "vâng ạ", "ừ", "đúng rồi", "đúng r", "dung r", "được", "có", "👍"];
  const no = ["không", "ko", "thôi", "thôi không ghi nữa", "không cần", "huỷ", "dạ không", "không đồng ý", "đừng xoá", "bỏ qua", "không ạ", "no"];
  const neither = ["ok không?", "không nhớ", "không biết nữa", "đúng là chưa hiểu", "1tr", "thu 500k", "không phải, 2 triệu", "có mất tiền không", "blah"];
  for (const t of yes) assert.deepEqual([saidYes(t), saidNo(t)], [true, false], t);
  for (const t of no) assert.deepEqual([saidYes(t), saidNo(t)], [false, true], t);
  for (const t of neither) assert.deepEqual([saidYes(t), saidNo(t)], [false, false], t);
});

test("riparazione: fatta o pagata? si chiede, non si perde", () => {
  for (const t of ["sửa xe 200k", "sua xe 200k", "sửa quạt 200k"]) assert.deepEqual([parse(t).needsType, parse(t).amount], [true, 200_000], t);
  for (const t of ["sửa 200k", "sửa thành 200k", "sửa lại 200k", "sửa giá 100k thành 200k"]) assert.equal(parse(t), null, t);
});
