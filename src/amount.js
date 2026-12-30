// ============================================================================
//  Sổ Sạch — lettura degli importi scritti a mano in chat.
//
//  Serve perché il bot PROMETTEVA già "hoặc gõ số tiền để mình ghi tay" in due
//  messaggi diversi e poi non gestiva niente: chi ci provava riceveva il saluto
//  generico. Ed è la via principale per il FATTURATO di un quán: nessuno
//  fotografa 200 caffè, ma tutti sanno scrivere il totale di fine giornata.
//
//  I vietnamiti scrivono i soldi in molti modi e vanno accettati tutti:
//    2.400.000  2,400,000  2400000     ← punto/virgola = separatore migliaia
//    2tr4   2 triệu 4   2tr   2.4tr    ← triệu = milione; le cifre dopo "tr"
//                                        sono centinaia di migliaia (2tr4 = 2,4M)
//    500k   500 nghìn   500 ngàn       ← k = mille
//    2 chai   2 củ                     ← gergo: chai (Sud) e củ (Nord) = triệu
//    2 lít                             ← gergo: lít = trăm nghìn (100.000đ)
//
//  GERGO — verificato il 22/08/2026 (fptshop.com.vn/tin-tuc/danh-gia/1-lit-la-
//  bao-nhieu-tien-167587 e thuthuatphanmem.vn/1-xi-1-chai-1-lit-1-ve-la-bao-
//  nhieu-tien): "chai" = 1 triệu e "lít" = 100 nghìn sono coerenti in tutte le
//  fonti. "xị" invece NO: le fonti lo danno a 10 nghìn ma segnalano che la
//  conversione cambia da zona a zona (altrove vale 100 nghìn). In un registro
//  fiscale un importo ambiguo non si indovina MAI: "xị" viene riconosciuto ma
//  torna { needsAmount, ambiguousUnit } — il bot fa una domanda esplicita
//  invece di registrare a caso.
//
//  ⚠️ chai/củ/lít sono anche NOMI DI CONTENITORI: "chi 2 chai nước" sono due
//  bottiglie d'acqua, non 2 triệu. Il gergo si accetta quindi SOLO quando
//  chiude la frase (al più seguito da hôm qua/hôm kia): se dopo l'unità c'è
//  altro testo, meglio la domanda mirata di una voce da 2 triệu inventata.
//
//  Dal 22/08 il comando accetta anche una coda libera → descrizione della voce
//  ("thu 2tr4 cà phê") e le parole-data hôm qua / hôm kia (ieri / l'altro
//  ieri, aritmetica su todayVN — mai sul fuso del server).
//
//  Dal 29/12 il testo si legge a parole (lex in text.js) e non più con una
//  regex: "thu 3 triệu rưỡi", "chi 1 triệu 5 bao xi măng" (cinque sacchi, non
//  1,5 milioni), date dd/mm, più voci in un messaggio. La regola è una sola:
//    una lettura sola e direzione detta      → { type, amount } o { entries }
//    direzione dedotta, stima, data lontana  → { needsConfirm }
//    due letture ("2 triệu 4 cà phê", "500") → { needsUnit, options }
//    manca un pezzo                          → needsType / needsAmount / needsDate
//  completeMoney unisce la risposta alla domanda appena fatta. Gli accenti si
//  tolgono solo a chi scrive senza: "chị", "chỉ", "thử", "bạn" non sono soldi.
//
//  ⚠️ Un numero NUDO non viene indovinato. Per un quán "2tr" è quasi sempre
//  incasso, ma "quasi sempre" scritto in un registro fiscale è una voce
//  sbagliata con l'aria di essere giusta — lo stesso guasto del media_type,
//  dove l'estrazione ripiegava su demo invece di fallire. Meglio una domanda.
// ============================================================================
import { todayVN, addDaysVN, realDate } from "./vndate.js";
import { foldVietnamese, nearWord, vocab, isWord, lex } from "./text.js";

// ---- Vocabolari ("!x" = solo scritta con quei segni, vedi vocab in text.js) --
// Parole che contano COSE: "1 triệu 5 bao xi măng" = un milione, cinque sacchi.
const COUNTED = vocab("cái|con|bao|thùng|lon|hộp|gói|bịch|!túi|kg|ký|kí|!cân|!lạng|gram|gam|tấn|!tạ|!yến|mét|m|g|l|lít|chai|ly|!cốc|!tô|!bát|dĩa|đĩa|phần|suất|cây|!bó|trái|!quả|!củ|!bình|!két|!vỉ|cuộn|cuốn|quyển|!tờ|!tấm|miếng|viên|!hũ|!lọ|!bộ|!đôi|!cặp|chiếc|xe|!chuyến|ngày|giờ|tháng|tuần|đêm|buổi|!lần|!bàn|!món|!ổ|!ống|!sợi|!thẻ|!vé|!phòng|!đơn|xấp|cục|!hạt|chục|!trứng");
const PEOPLE = vocab("khách|người");
// Dopo "2 triệu 4" queste parole aprono la nota: il 4 resta parte dell'importo.
const SAFE = vocab("tiền|!bán|mua|!trả|!cho|!của|!từ|!tại|!ở|bằng|!sáng|trưa|chiều|!tối|!về|!do|!vì|!chuyển|ck|bên|khoản");
// Un numero dopo queste parole è un'etichetta, non un importo.
const LABEL = vocab("tháng|quý|năm|số|!lần|!bàn|phòng|!đơn|mã|size|lớp|tầng|ngày|!thứ|quận|!lô|ca|kho|khu|hẻm|ngõ|!nhà|lúc|xe|!sđt");
const ADDRESS = vocab("đường|số|hẻm|ngõ|ngách|kiệt|!nhà|!lô|khu|lễ|dịp|tết|size|!thưởng|mừng");
const NUMBER_WORD = vocab("một|hai|ba|bốn|năm|sáu|bảy|bẩy|tám|chín|mười|mươi|mấy|vài|hàng|bạc|trăm|chục|vạn");
const APPROX = vocab("khoảng|!tầm|!cỡ|!gần|!hơn|!chừng|!độ");
const FILLER = vocab("được|dc|đc|hết|mất|!là|la|tổng|cộng");
const FILLER_LEAD = vocab("!về|!vào|!ra|thêm|!là|la");
// Un secondo importo dopo queste parole è un dettaglio, non un'altra voce.
const DETAIL = vocab("!lời|!lãi|!lỗ|nợ|!còn|!dư|!thiếu|!thừa|!cọc|!giảm|!bớt|!thối|!thói|trong|tổng|!giá|mỗi|!vốn|gồm|!trừ|!hoàn|!chưa|không");
// Con queste parole la frase parla di soldi ma non registra un movimento.
const NOT_ENTRY = vocab("!lời|!lãi|!lỗ|!vốn|!giá|!gói|!phí|nợ|!nếu|!thì|phải|muốn|!cần|!định|!sẽ|!chưa|không|!hỏi|!thử|!chỉ|!thôi|app|mình|em|bạn|tôi|shop|!này|!lợi|được|giúp|miễn|mỗi|một");
const HEDGE = vocab("dưới|trên|vượt|ngưỡng|thì|!sai|nhầm|!nếu|!muốn|!cần|!định|!sẽ|kiến|!chưa|không|!phải|!giá|mỗi|!hỏi");
const CREDIT = vocab("chịu|!thiếu|hộ|giùm|dùm|!cọc");
const PART = vocab("sáng|trưa|chiều|tối|đêm|khuya");
const VOCATIVE = vocab("bạn|em|shop|ad|anh|chị|mình|cô|chú|nha|nhé");
const SELF = vocab("mình|em|tôi|tui|quán|tiệm|shop");
const JUST = vocab("vừa|mới|đã");
const PAY = vocab("trả|!đóng|nộp|nhập|!sắm|thuê|thuế|!đổ|nạp|lương|mua|hoàn");
const GUEST_GIVES = vocab("đưa|chuyển|gửi|đặt|!bo|tip|ck");
const VAGUE_MONEY = vocab("mặt|!cọc|hàng|lại|!lãi|!lời|thừa|!nợ|tip|!thối");
const YES = vocab("có|ok|oke|okay|okie|okê|oki|đúng|ừ|uh|uhm|ừm|ờ|dạ|vâng|yes|y|yep|chuẩn|phải");
const YES_TAIL = vocab("rồi|!r|đi|luôn|đó|ghi|giúp|dùm|giùm|vào|sổ|cho|nhé|nha|ạ|a|em|bạn|shop|anh|chị|mình|vậy");
const QUESTION_END = vocab("hả|hở|hử|không|ko|!hông|!chưa|gì|nào|sao|!đâu|nhỉ|!nhiêu");
const QUESTION_ANY = / (bao nhieu|the nao|lam sao|la gi|cai gi|tai sao|vi sao|khi nao|o dau|bao gio|co phai|phai khong|duoc khong|co can|cach dung|cho (?:\S+ )?hoi) /;
const WEEKDAY = vocab("hai|ba|tư|năm|sáu|bảy|bẩy");
const ORDINAL = vocab("lần|đợt|cái|kỳ|người|ca|xe|con|chuyến|vụ|mẻ|số");

const MULT = { tr: 1e6, k: 1e3, ty: 1e9 };
const SLANG = { chai: 1e6, cu: 1e6, lit: 1e5 };
const MAX_VND = 100_000_000_000;   // come src/extract.js
const DIGIT = { "mốt": 1, "hai": 2, "ba": 3, "tư": 4, "bốn": 4, "năm": 5, "lăm": 5, "nhăm": 5, "sáu": 6, "bảy": 7, "bẩy": 7, "tám": 8, "chín": 9 };
const DIGIT_PLAIN = { mot: 1, tu: 4, bon: 4, nam: 5, lam: 5, sau: 6, bay: 7, tam: 8, chin: 9 };

const digitWord = (t) => t?.t === "w" ? DIGIT[t.raw] ?? DIGIT_PLAIN[t.raw] : undefined;
const isHalf = (t) => t?.t === "w" && t.f === "ruoi" && t.raw !== "ruồi";
const isDirection = (t) => t?.t === "w" && (t.raw === "thu" || t.raw === "chi");
const isP = (t, chars) => t?.t === "p" && chars.includes(t.raw);

function unitOf(tok, next) {
  if (tok?.t !== "w") return null;
  const { raw, f } = tok;
  if (f === "tr" || f === "trieu" || (f === "trd" && tok.glued)) return "tr";
  if (f === "k" || f === "nghin" || (raw === "ngan" && next?.f !== "hang") || raw === "ngàn" || (f === "kd" && tok.glued)) return "k";
  if (raw === "tỷ" || raw === "tỉ" || raw === "ty" || (raw === "ti" && next?.f !== "vi")) return "ty";
  if (raw === "trăm" || raw === "tram") return "tram";
  if (raw === "chục" || raw === "chuc") return "chuc";
  if (raw === "chai") return "chai";
  if (raw === "củ" || raw === "cu") return "cu";
  if (raw === "lít" || raw === "lit") return "lit";
  if (f === "xi" && next?.f !== "mang") return "xi";
  return null;
}

// đ, vnđ, đồng. "dong" senza segni è anche "đóng": "chi 200k dong thue".
function isDong(t, next) {
  if (t?.t !== "w") return false;
  if (["đ", "vnd", "vnđ", "đồng"].includes(t.raw)) return true;
  if (t.raw === "d") return t.glued || !next || next.t !== "w";
  return t.raw === "dong" && !["thue", "tien", "phi", "hoc", "bao", "gop", "hang", "goi"].includes(next?.f);
}

// "bao bì" (imballaggi) e "buổi sáng" non contano niente
const isCounted = (toks, j) => isWord(toks[j], COUNTED)
  && !(toks[j].f === "bao" && toks[j + 1]?.f === "bi") && !(toks[j].f === "buoi" && isWord(toks[j + 1], PART));
// L'importo finisce qui: fine frase, punteggiatura, una data tolta, un'altra voce.
const isEnd = (t) => !t || t.t === "b" || (t.t === "p" && !"/%*".includes(t.raw))
  || isDirection(t) || (t.t === "w" && (t.raw === "và" || t.raw === "rồi"));

// In Việt Nam il punto separa le migliaia: 3 cifre dopo = gruppo, 1-2 = decimali.
function literal(raw) {
  if (/^(0|[1-9]\d*)$/.test(raw)) return { v: Number(raw), form: "plain" };
  if (/^[1-9]\d{0,2}(?:(?:\.\d{3})+|(?:,\d{3})+)$/.test(raw)) return { v: Number(raw.replace(/[.,]/g, "")), form: "grouped" };
  if (/^(?:0|[1-9]\d{0,2})[.,]\d{1,2}$|^0[.,]\d{3}$/.test(raw)) return { v: Number(raw.replace(",", ".")), form: "decimal" };
  return null;
}

// Le due letture di un numero senza unità. Sotto i 100 "đồng" non esiste.
const readings = (v) => v < 100 || !Number.isInteger(v)
  ? [Math.round(v * 1e3), Math.round(v * 1e6)] : [v, v * 1e3];

// La coda dopo triệu/tỷ/nghìn: "2tr4", "2 triệu 4", "3 triệu rưỡi", "3 triệu tư",
// "1 triệu 50 ngàn". Torna { value | options | bad, j, soft? }.
function tailAt(toks, j, base, M) {
  const none = { value: base, j };
  const t = toks[j], next = toks[j + 1], labelled = isWord(next, LABEL) && toks[j + 2]?.t === "n";
  if (!t) return none;
  if (isHalf(t)) return { value: base + M / 2, j: j + 1 };
  if (M === 1e3) {
    if (t.t === "n" && !t.glued && /^[1-9]$/.test(t.raw) && isEnd(next)) return { options: [base, base + Number(t.raw) * 100], j: j + 1 };   // "25 nghìn 5"
    if (t.t !== "n" || !t.glued) return none;
    if (/^\d$/.test(t.raw)) return { value: base + Number(t.raw) * 100, j: j + 1 };
    return /^\d{3}$/.test(t.raw) ? { value: base + Number(t.raw), j: j + 1 } : { bad: true, j: j + 1 };
  }
  if (t.t === "n") {
    const sub = amountAt(toks, j);
    if (sub.kind === "money" && sub.unit && !sub.slang && sub.value < M) {
      // "1tr5k": 1.005.000 alla lettera, 1.500.000 per chi abbrevia
      if (t.glued && /^\d$/.test(t.raw) && MULT[unitOf(next)] === 1e3) return { options: [base + sub.value, base + Number(t.raw) * M / 10], j: sub.j };
      return { value: base + sub.value, soft: sub.soft, per: sub.per, j: sub.j };
    }
    if (sub.hundreds) return { value: base + sub.v * M / 1e3, j: sub.j };
    if (!/^\d{1,3}$/.test(t.raw) || next?.glued) return t.glued ? { bad: true, j: j + 1 } : none;
    const full = base + Number(t.raw.padEnd(3, "0")) * M / 1e3;
    // "1tr50": 1.050.000 (così si dice) o 1.500.000 (come 2tr45)? Si chiede.
    const both = /^[1-9]0$/.test(t.raw) ? { options: [base + Number(t.raw) * M / 1e3, full], j: j + 1 } : null;
    if (t.glued) return both || { value: full, j: j + 1 };
    if (t.either) return { options: [base, full], j: j + 1 };
    // "4 bàn 3": il nome ha già il suo numero. "4 khách": clienti o 400 nghìn?
    if (labelled || (isWord(next, PEOPLE) && t.raw.length === 1)) return { options: [base, full], j };
    if (isCounted(toks, j + 1) || isWord(next, PEOPLE) || unitOf(next, toks[j + 2]) || isP(next, "/%*")) return none;
    if (isEnd(next) || isDong(next, toks[j + 2]) || isWord(next, SAFE)) return both || { value: full, j: j + 1 };
    return { options: [base, full], j };       // "2 triệu 4 cà phê": quattro caffè o 2,4 milioni?
  }
  const d = digitWord(t);
  if (!d || (d === 5 && (next?.t === "n" || ["nay", "ngoai", "truoc", "sau"].includes(next?.f)))) return none;
  const u = unitOf(next, toks[j + 2]), full = base + d * M / 10;
  if (u === "tram") {
    let k = j + 2;
    if (unitOf(toks[k], toks[k + 1]) === (M === 1e6 ? "k" : "tr")) k++;
    else if (digitWord(toks[k]) || isHalf(toks[k]) || isWord(toks[k], NUMBER_WORD)) return { bad: true, j: k + 1 };
    return { value: full, j: k };
  }
  if (next?.f === "muoi" || u === "chuc") return { bad: true, j: j + 2 };
  if (MULT[u] && MULT[u] < M) return { value: base + d * MULT[u], j: j + 2 };
  // "tư" con i segni non conta mai cose (si dice "bốn bao"): è sempre la coda
  const things = !!u || isCounted(toks, j + 1);
  if (t.raw === "tư" && (things || isWord(next, PEOPLE))) return { value: full, j: j + 1 };
  if (things && !labelled && t.raw !== "tu") return none;
  if (isEnd(next) || isDong(next, toks[j + 2]) || (t.raw !== t.f && isWord(next, SAFE))) return { value: full, j: j + 1 };
  return { options: [base, full], j };       // "3 trieu tu khach": tư o từ?
}

// Il numero in posizione i. kind:
//   money { value, unit }   importo leggibile (unit = con unità o separatori)
//   options { options }     due importi plausibili
//   small { v }             numero senza unità, troppo piccolo per essere đồng
//   qty | label             conta merce / etichetta (bàn 5, 1/2, 10%)
//   xi | bad                xị ambiguo / importo scritto ma illeggibile
function amountAt(toks, i) {
  let j = i + 1, lit = literal(toks[i].raw);
  if (lit?.form === "plain" && toks[i].raw.length <= 3 && lit.v) {     // "2 400 000"
    let k = j;
    while (toks[k]?.t === "n" && !toks[k].glued && /^\d{3}$/.test(toks[k].raw)) k++;
    if ((k - j >= 2 || (k - j === 1 && toks[j].raw === "000")) && !MULT[unitOf(toks[k], toks[k + 1])] && (!toks[k]?.glued || isDong(toks[k]))) {
      lit = { v: Number(toks.slice(i, k).map((t) => t.raw).join("")), form: "grouped" };
      j = k;
    }
  }
  const end = (kind, extra) => ({ kind, i, j, ...extra });
  const close = (value, extra) => {
    if (isDong(toks[j], toks[j + 1])) j++;
    if (toks[j]?.glued || value >= MAX_VND) return end("bad");
    if (value < 1000) return end("small", { v: value });
    return end("money", { value, unit: true, per: isP(toks[j], "/") && toks[j + 1]?.t === "w" && toks[j + 1].start === toks[j].end, ...extra });
  };
  if (lit && !lit.v) return end("label");
  const u = unitOf(toks[j], toks[j + 1]);
  if (!lit) { if (MULT[u]) { j++; return end("bad"); } return end("label"); }

  if (MULT[u]) {
    const M = MULT[u]; j++;
    if (lit.form === "grouped" && u !== "k") {      // "2.450tr": 2,45 triệu o 2.450 triệu?
      if (!/^\d+[.,]\d{3}$/.test(toks[i].raw) || lit.v * M >= MAX_VND) return end("bad");
      return end("options", { options: [lit.v * M / 1e3, lit.v * M] });
    }
    // "200.000k": duecentomila scritto due volte, o 200 milioni?
    if (lit.form === "grouped" && /[.,]000$/.test(toks[i].raw)) return lit.v * M >= MAX_VND ? end("bad") : end("options", { options: [lit.v, lit.v * M] });
    const base = Math.round(lit.v * M);
    const r = lit.form === "plain" ? tailAt(toks, j, base, M) : { value: base, j };
    j = r.j;
    if (r.bad) return end("bad");
    if (r.options) { if (isDong(toks[j], toks[j + 1])) j++; return toks[j]?.glued ? end("bad") : end("options", { options: r.options }); }
    return close(r.value, { ...(r.soft ? { soft: true } : {}), ...(r.per ? { per: true } : {}) });
  }
  if (u === "tram") {                                // 5 trăm nghìn, 1 trăm rưỡi
    j++;
    if (lit.form !== "plain" || lit.v > 99 || digitWord(toks[j])) return end("bad");
    let h = lit.v * 100;
    if (isHalf(toks[j])) { h += 50; j++; }
    else if (toks[j]?.t === "n" && /^\d{2}$/.test(toks[j].raw) && MULT[unitOf(toks[j + 1])]) h += Number(toks[j++].raw);
    const m = MULT[unitOf(toks[j], toks[j + 1])];
    if (m) { j++; return close(h * m); }
    return isCounted(toks, j) ? end("qty") : end("small", { v: h, hundreds: true });
  }
  if (u === "chuc") {
    const m = MULT[unitOf(toks[j + 1], toks[j + 2])];
    j += m ? 2 : 1;
    return m ? close(lit.v * 10 * m) : end("qty");
  }
  if (SLANG[u]) {
    // ⚠️ solo se chiude la frase: "2 chai nước" sono due bottiglie
    let k = j + 1, v = lit.v * SLANG[u];
    if (isHalf(toks[k])) { v += SLANG[u] / 2; k++; }
    else if (toks[k]?.t === "n" && /^(\d|\d[1-9]|\d{3})$/.test(toks[k].raw) && isEnd(toks[k + 1])) v += Number(toks[k++].raw.padEnd(3, "0")) * SLANG[u] / 1e3;
    if (isEnd(toks[k]) && lit.form !== "grouped") { j = k; return close(Math.round(v), { slang: true }); }
    j++;
    return end("qty", { goods: true });
  }
  if (u === "xi") { j++; return end("xi"); }
  if (isHalf(toks[j]) && lit.form === "plain") { j++; return end("small", { v: lit.v + 0.5 }); }
  if (isDong(toks[j], toks[j + 1])) {
    if (lit.form === "decimal") { j++; return end("small", { v: lit.v }); }
    return close(lit.v);
  }

  const next = toks[j];
  if (next?.glued) {
    if (next.raw === "x" && toks[j + 1]?.t === "n") { j += 2; return end("bad"); }     // 5x20k
    j++;
    return end("qty");
  }
  if (isWord(toks[i - 1], LABEL)) return end("label");
  if (isP(next, "/") && toks[j + 1]?.t === "n") {
    while (isP(toks[j], "/") && toks[j + 1]?.t === "n") j += 2;
    return end("label");
  }
  if (isP(next, "%")) { j++; return end("label"); }
  const counted = isCounted(toks, j), people = isWord(next, PEOPLE);
  if (lit.form === "decimal") return end(counted ? "qty" : "small", { v: lit.v });
  if (lit.v < 10_000 && (counted || (people && lit.form === "plain"))) return end("qty");
  if (lit.form === "plain" && lit.v < 10_000) {
    if (lit.v > 2000 && lit.v < 2100 && lit.v % 100) return end("label");                // un anno
    return end("small", { v: lit.v });
  }
  return close(lit.v, { unit: lit.form === "grouped", ...(counted && lit.form === "plain" ? { soft: true } : {}) });
}

// Unità senza cifre: "triệu rưỡi", "nửa triệu" si leggono; "hai triệu",
// "vài trăm" no, ma vanno viste — altrimenti finirebbero mute nella nota.
function wordAmount(toks, i) {
  const t = toks[i], next = toks[i + 1], prev = toks[i - 1];
  const mk = (value, j) => ({ kind: "money", i, j, value, unit: true });
  if (t.raw === "nửa" || t.raw === "nua") {
    const u = unitOf(next, toks[i + 2]);
    return u === "tr" || u === "ty" ? mk(MULT[u] / 2, i + 2) : null;
  }
  const u = unitOf(t, next);
  if (!["tr", "k", "ty", "tram"].includes(u) || t.f === "k" || t.f === "tr") return null;
  if (isWord(prev, NUMBER_WORD)) return { kind: "bad", i: i - 1, j: i + 1 };
  if (prev && prev.t === "w" && !isDirection(prev)) return null;
  if (t.raw === "triệu" || t.raw === "trieu" || t.raw === "tỷ") {
    const r = tailAt(toks, i + 1, MULT[u], MULT[u]);
    if (r.options) return { kind: "options", i, j: r.j, options: r.options };
    if (!r.bad && r.j > i + 1) return { ...mk(r.value, r.j), ...(r.soft ? { soft: true } : {}) };
  }
  return t.raw === "tram" || t.raw === "ngan" || t.raw === "ty" ? null : { kind: "bad", i, j: i + 1 };
}

const NUMERIC = new Set(["money", "options", "small", "bad"]);
const RANGE = vocab("x|đến|tới|hoặc|hay");
function scan(toks) {
  const out = [];
  for (let i = 0; i < toks.length;) {
    const t = toks[i];
    const a = t.t === "n" && !t.glued ? amountAt(toks, i) : t.t === "w" ? wordAmount(toks, i) : null;
    if (!a) { i++; continue; }
    // valuta estera: il libro è in đồng, il cambio non si indovina
    if (["usd", "đô", "euro", "eur", "$", "€"].some((x) => x === toks[a.j]?.raw || (x.length === 1 && x === toks[a.i - 1]?.raw))) { a.kind = "bad"; a.j++; }
    const prev = out.at(-1), gap = prev && a.i - prev.j === 1 ? toks[prev.j] : null;
    if (gap && (isP(gap, "-–—~*×") || isWord(gap, RANGE)) && NUMERIC.has(prev.kind) && NUMERIC.has(a.kind)) {
      Object.assign(prev, { kind: "bad", j: a.j });          // "3-4tr", "500k x 2"
    } else {
      if (prev?.goods && prev.j === a.i) a.soft = true;       // "2 chai 500k"
      const one = toks[a.j]?.raw === "1" || toks[a.j]?.raw === "một" || toks[a.j]?.raw === "mỗi";
      if (["giá", "mỗi", "@"].includes(toks[a.i - 1]?.raw)
        || (one && isCounted(toks, a.j + 1) && out.some((x) => x.kind === "qty"))) a.per = true;   // "5 bao 90k 1 bao"
      out.push(a);
    }
    i = a.j;
  }
  return out;
}

// "chi 500", "chi 500 rau" sì; "chi 3 bánh 90k" no: lì il 3 conta i dolci
const isBareEntry = (toks, a) => a.kind === "small" && isDirection(toks[a.i - 1]) && (a.v >= 100 || isEnd(toks[a.j]));

// Gli importi che contano come voci. Se ce n'è uno con l'unità, un numero nudo
// accanto è un codice o una quantità.
function mains(toks, amounts) {
  let main = amounts.filter((a) => (a.kind === "money" || a.kind === "options") && !a.per);
  if (main.some((a) => a.unit || a.options)) main = main.filter((a) => a.unit || a.options);
  if (!main.length) return main;
  // "thu 3tr chi 500": il 500 dopo un'altra direzione è una seconda voce
  return amounts.filter((a) => main.includes(a) || isBareEntry(toks, a));
}

// ---- Date --------------------------------------------------------------------
// "ask" = c'è una data ma non si può (o non esiste): si chiede, mai si inventa.
const daysAgo = (iso, today) => (realDate(today) - realDate(iso)) / 86_400_000;
const pad = (n) => String(n).padStart(2, "0");

function pickDate(d, m, y, today, { loose }) {
  if (d < 1 || m < 1 || d > 31 || m > 31) return loose ? "ask" : null;
  if (m > 12) return loose || y || d <= 12 ? "ask" : null;
  if (y) {
    const iso = `${y < 100 ? 2000 + y : y}-${pad(m)}-${pad(d)}`;
    return realDate(iso) && iso <= today && daysAgo(iso, today) <= 730 ? iso : "ask";
  }
  const year = Number(today.slice(0, 4));
  for (const yy of [year, year - 1]) {
    const iso = `${yy}-${pad(m)}-${pad(d)}`;
    if (!realDate(iso) || iso > today) continue;
    // "1/2", "3/4" senza "ngày": data solo se recente, altrimenti può essere una metà
    return !loose && d < m && m <= 4 && daysAgo(iso, today) > 45 ? "ask" : iso;
  }
  return "ask";
}

function numericDate(toks, i, today, { marked = false, answer = false } = {}) {
  const loose = marked || answer, t = toks[i], a = toks[i + 1], b = toks[i + 2];
  if (t.glued) return null;
  const two = (x) => x?.t === "n" && /^\d{1,2}$/.test(x.raw);
  const ret = (len, d, m, y, opt = { loose }) => {
    const date = pickDate(Number(d), Number(m), Number(y || 0), today, opt);
    return date && { len, date };
  };
  if (/^20\d\d$/.test(t.raw) && isP(a, "-") && two(b) && isP(toks[i + 3], "-") && two(toks[i + 4])) return ret(5, toks[i + 4].raw, b.raw, t.raw);
  if (loose && !unitOf(a)) {
    const dot = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/.exec(t.raw);
    if (dot) return ret(1, dot[1], dot[2], dot[3]);
  }
  if (!two(t)) return null;
  if (a?.t === "p" && a.start === t.end && b?.start === a.end && two(b) && (a.raw === "/" || (loose && a.raw === "-"))) {
    const y = toks[i + 4];
    if (toks[i + 3]?.raw === a.raw && y?.t === "n" && /^(\d\d|20\d\d)$/.test(y.raw)) return ret(5, t.raw, b.raw, y.raw);
    // "22/12 tháng 12" ripete il mese; "1/2 tháng" è mezzo mese
    const again = toks[i + 3]?.f === "thang" && Number(toks[i + 4]?.raw) === Number(b.raw);
    if (!loose && (isWord(toks[i - 1], ADDRESS) || (isCounted(toks, i + 3) && !again) || toks[i + 3]?.glued || unitOf(toks[i + 3]) || isP(toks[i + 3], "/"))) return null;
    return ret(again ? 5 : 3, t.raw, b.raw);
  }
  if (isP(toks[i - 1], "/")) return null;       // il secondo numero di una frazione
  if (a?.raw === "tháng" || a?.raw === "thang") {
    if (!two(b) || unitOf(toks[i + 3]) || toks[i + 3]?.glued) return null;
    const year = toks[i + 3]?.f === "nam" && /^20\d\d$/.test(toks[i + 4]?.raw);
    return ret(year ? 5 : 3, t.raw, b.raw, year && toks[i + 4].raw, { loose: true });
  }
  if (!loose || unitOf(a) || a?.glued) return null;
  // solo il giorno: "ngày 20" = questo mese; se deve ancora venire si chiede
  const d = Number(t.raw), [y, m] = today.split("-").map(Number);
  if (d >= 1 && d <= Number(today.slice(8))) return { len: 1, date: `${today.slice(0, 8)}${pad(d)}` };
  const last = `${m === 1 ? y - 1 : y}-${pad(m === 1 ? 12 : m - 1)}-${pad(d)}`;
  return { len: 1, date: answer && realDate(last) ? last : "ask" };
}

function dateAt(toks, i, today, answer) {
  const t = toks[i], prev = toks[i - 1];
  const f = (k) => toks[i + k]?.t === "w" ? toks[i + k].f : "";
  const raw = (k) => toks[i + k]?.raw || "";
  const day = (len, delta) => ({ len, date: addDaysVN(today, delta) });
  const ask = (len) => ({ len, date: "ask" });
  const isHom = (x) => x?.t === "w" && (x.f === "hom" || x.raw === "bữa" || x.raw === "bua");
  const isDay = (k) => isHom(toks[i + k]) || raw(k) === "ngày" || raw(k) === "ngay";

  // il 4 di "2 triệu 4 hôm trước": coda dell'importo o quattro giorni fa?
  const afterUnit = (k) => { const u = unitOf(toks[k]); return u === "tr" || u === "ty"; };

  if (t.t === "n") {
    if (/^[1-9]\d?$/.test(t.raw) && !t.glued && !afterUnit(i - 1) && isDay(1) && f(2) === "truoc") return day(3, -Number(t.raw));
    if (t.raw.length === 1 && afterUnit(i - 1) && f(1) === "thang") return null;
    return numericDate(toks, i, today, { answer, marked: i === 0 && isP(toks[1], "-") && startsMove(toks.slice(3)) });
  }
  if (t.t !== "w") return null;
  if (isHom(t)) {
    if (f(1) === "nay") return day(2, 0);
    if (f(1) === "qua") return day(2, -1);
    if (f(1) === "kia") return raw(1) === "kìa" ? ask(2) : day(2, -2);
    if (["truoc", "roi", "hom"].includes(f(1)) || raw(1) === "nọ" || raw(1) === "bữa") return { ...ask(2), either: prev?.t === "n" && !prev.glued && f(1) === "truoc" };
  }
  if (raw(0) === "nay" && (i === 0 || isWord(prev, PART))) return day(1, 0);
  if (raw(0) === "qua" && isWord(prev, PART)) return day(1, -1);
  if (t.src === "mai" && (isWord(prev, PART) || (i === 0 && startsMove(toks.slice(1))))) return ask(1);
  // "đêm 24", "tối 22": un giorno del mese detto a metà
  if (isWord(t, PART) && /^([12]\d|3[01])$/.test(raw(1)) && isEnd(toks[i + 2])) return ask(2);
  if ((t.f === "may" || t.f === "vai") && isDay(1) && ["truoc", "nay", "qua", "roi"].includes(f(2))) return ask(3);
  if (t.f === "cach" && f(1) === "day" && /^[1-9]\d?$/.test(raw(2)) && isDay(3)) return day(f(4) === "truoc" ? 5 : 4, -Number(raw(2)));
  if (isDay(0)) {
    if (!isHom(t)) {
      if (isHom(toks[i + 1])) { const d = dateAt(toks, i + 1, today, answer); return d && { ...d, len: d.len + 1 }; }
      if (["mai", "kia", "truoc"].includes(f(1))) return { ...ask(2), either: prev?.t === "n" && !prev.glued && f(1) === "truoc" };
    }
    const d = toks[i + 1]?.t === "n" ? numericDate(toks, i + 1, today, { marked: true, answer }) : null;
    // "3 ngày 5tr": contati, non datati
    const counted = (prev?.t === "n" && !prev.glued && !afterUnit(i - 2)) || isWord(prev, vocab("mỗi|một|hàng|từng|cả"));
    return d && !(d.len === 1 && counted) ? { ...d, len: d.len + 1 } : null;
  }
  const week = isWord(t, vocab("tuần|tháng")), past = ["truoc", "roi"].includes(f(1)) || ["qua", "sau", "tới"].includes(raw(1));
  if (week && past) return ask(f(2) === "nua" ? 3 : 2);
  if (["dau", "cuoi", "giua"].includes(t.f) && ["tuan", "thang", "nam"].includes(f(1))) return ask(["truoc", "nay", "roi", "sau"].includes(f(2)) ? 3 : 2);
  const more = (len) => len + (f(len) === "tuan" && ["truoc", "nay", "roi", "qua"].includes(f(len + 1)) ? 2 : 0);
  if (t.raw === "thứ" || (t.raw === "thu" && toks.slice(0, i).some((x) => x.t === "n"))) {
    const n = toks[i + 1];
    const named = n?.t === "n" ? /^[2-7]$/.test(n.raw) && !unitOf(toks[i + 2]) && !toks[i + 2]?.glued && !isP(toks[i + 2], "/")
      : isWord(n, WEEKDAY) && (t.raw === "thứ" || isEnd(toks[i + 2]));
    if (named && !isWord(prev, ORDINAL)) return ask(more(2));
  }
  if (t.f === "chu" && f(1) === "nhat") return ask(more(2));
  if (t.raw === "cn") return ask(more(1));
  if ((t.raw === "mùng" || t.raw === "mồng" || t.raw === "mung") && toks[i + 1]?.t === "n") return ask(2);
  if (t.raw === "t" && toks[i + 1]?.glued && /^[2-7]$/.test(raw(1)) && (i === 0 || toks[i + 2]?.t !== "w")) return ask(2);
  return null;
}

const GAP = Object.freeze({ t: "b", raw: "", f: "" });      // al posto di una data tolta
function extractDate(toks, today, answer = false) {
  const out = [], found = new Set();
  for (let i = 0; i < toks.length;) {
    const d = dateAt(toks, i, today, answer);
    if (d) {
      if (d.either) out.push({ ...out.pop(), either: true });     // sul numero: il vuoto in coda viene tolto
      found.add(d.date); out.push(GAP); i += d.len;
    } else out.push(toks[i++]);
  }
  const only = found.size === 1 ? [...found][0] : null;
  return { toks: out, any: found.size > 0, date: only && only !== "ask" ? only : undefined, ask: found.size > 0 && (!only || only === "ask") };
}

// ---- Pulizia ai bordi e note ---------------------------------------------------
const textOf = (toks) => toks.filter((t) => t.t !== "b").map((t, k, all) => {
  const prev = all[k - 1];
  return (prev && (t.idx !== prev.idx + 1 || t.start > prev.end) ? " " : "") + t.src;
}).join("");

function describe(toks, part) {
  let s = [part, textOf(toks)].filter(Boolean).join(" ")
    .replace(/^[\s,.;:!=+/|–—-]+|[\s,.;:!=+/|–—-]+$/g, "");
  const inner = /^\(([^()]*)\)?$/.exec(s);
  if (inner) s = inner[1].trim();
  if (/^(roi|luon|do|day|thoi|nhe|nha|a|dong|d|vnd)$/.test(foldVietnamese(s))) return "";
  return s.slice(0, 200).trim();
}

function isParticle(t, prev, ctx) {
  if (t?.t !== "w") return false;
  if (["nhé", "nhe", "nhá", "ạ", "nghen", "nhen", "hen"].includes(t.raw)) return true;
  const afterMoney = !prev || prev.t !== "w" || !!unitOf(prev) || isDong(prev);
  // "tien nha" = tiền nhà: resta nella nota
  if (t.raw === "nha") return ctx.accents || afterMoney || !/^(tien|thue|sua|mua|xay|don|do|ve|o|coc|dien|cua|trong|san|chu)$/.test(prev.f);
  return t.raw === "a" && (t.src === "a" || (ctx.shout && afterMoney));   // "nhóm A" resta
}

// Toglie punteggiatura e particelle di cortesia in coda. `doubt` = "à?"
function trimEnd(toks, ctx) {
  const out = [...toks];
  let doubt = false;
  for (;;) {
    const last = out.at(-1), prev = out.at(-2);
    if (!last) break;
    if (last.t === "b" || (last.t === "p" && !(last.raw === ")" && out.some((t) => t.raw === "(")))) out.pop();
    else if (last.raw === "à") { doubt = true; out.pop(); }
    else if (isParticle(last, prev, ctx)) out.pop();
    else if (isWord(last, VOCATIVE) && prev && (isParticle(prev, out.at(-3), ctx) || prev.raw === "ơn")) out.pop();
    else if (last.f === "on" && prev?.f === "cam") out.splice(-2);
    else break;
  }
  return { toks: out, doubt };
}

const REAL = { thu: "thu", chi: "chi", ban: "bán", mua: "mua" };
const SIDE = { thu: "thu", ban: "thu", chi: "chi", mua: "chi" };
// Parole vere che senza segni diventano thu/chi/bán/mua.
const OTHER = {
  thu: ["thử", "thứ", "thủ", "thư", "thù", "thụ", "thự"], chi: ["chị", "chỉ", "chì"],
  ban: ["bạn", "bàn", "bản", "bận", "bẩn", "bắn", "bần"], mua: ["mưa", "múa", "mùa"],
};
const isOther = (t) => t?.t === "w" && !!OTHER[t.f]?.includes(t.raw);
const clearAt = (toks, i) => toks[i]?.t === "n" && ((a) => a.kind === "money" && a.unit)(amountAt(toks, i));

function leadOf(toks) {
  const [a, b] = toks;
  if (a?.t !== "w") return null;
  if (a.f === "doanh" && b?.f === "thu") return { type: "thu", len: 2, strong: true, word: "thu" };
  if (a.raw === "dt") return { type: "thu", len: 1, strong: true, word: "thu" };
  if (a.raw === "cp") return { type: "chi", len: 1, strong: true, word: "chi" };
  if (a.f === "chi" && b?.f === "phi" && (a.raw === "chi" || clearAt(toks, 2))) return { type: "chi", len: 2, strong: true, word: "chi" };
  if (!SIDE[a.f]) return null;
  // segno "sbagliato" ("thú 2 triều 4"): passa solo se segue subito un importo chiaro
  if (a.raw !== a.f && a.raw !== REAL[a.f] && (isOther(a) || !clearAt(toks, 1))) return null;
  return { type: SIDE[a.f], len: 1, strong: a.f === "thu" || a.f === "chi", word: a.f };
}

const startsMove = (toks) => !!leadOf(toks) || isWord(toks[0], PAY);

// Toglie ciò che precede il comando: saluti, elenchi, "ghi giúp mình", "tổng".
function openers(input) {
  let toks = [...input], doubt = false, part = "";
  for (let guard = 0; guard < 12 && toks.length; guard++) {
    const [a, b, c] = toks;
    if (a.t === "b" || a.t === "p") { toks.shift(); continue; }
    if (a.t === "n" && /^\d{1,2}$/.test(a.raw) && isP(b, ".)/") && b.start === a.end && c?.t === "w") { toks = toks.slice(2); continue; }
    if (a.t !== "w") break;
    const call = [1, 2].find((k) => toks[k]?.raw === "ơi" || toks[k]?.raw === "oi");
    if (call && !toks.slice(0, call).some((t) => t.t !== "w")) { toks = toks.slice(call + 1); doubt = true; continue; }
    if (toks.length > 1 && ["dạ", "alo", "chào", "hi", "hello"].includes(a.raw)) { toks = toks.slice(isWord(b, VOCATIVE) ? 2 : 1); continue; }
    if (a.f === "tong") {
      const k = b?.f === "cong" ? 2 : 1;
      if (leadOf(toks.slice(k)) || toks[k]?.t === "b") { toks = toks.slice(k); continue; }
    }
    const ask = /^(?:(?:cho|nho) (?:minh|em|toi|anh|chi|ban) )?(?:ghi|luu|note)(?: (?:so|giup|dum|gium|ho|nhan|lai|cho|vao|minh|em|toi|anh|them|khoan))* /
      .exec(toks.map((t) => (t.t === "w" ? t.f : "|")).join(" ") + " ");
    if (ask && toks.length > ask[0].trim().split(" ").length) { toks = toks.slice(ask[0].trim().split(" ").length); continue; }
    const k = isWord(a, SELF) ? 1 : 0, just = isWord(toks[k], JUST) ? 1 : 0;
    if (k + just && startsMove(toks.slice(k + just))) { toks = toks.slice(k + just); if (k) doubt = true; continue; }
    if (a.f === "tien" && isDirection(b)) { toks.shift(); doubt = true; continue; }
    if (isWord(a, PART) && (b?.t === "b" || leadOf(toks.slice(1)))) { part = a.src; toks.shift(); continue; }
    break;
  }
  return { toks, doubt, part };
}

function isQuestion(toks) {
  let k = toks.length;
  while (k && toks[k - 1].t === "p") if (toks[--k].raw === "?") return true;
  const words = toks.slice(0, k).filter((t) => t.t === "w");
  if (QUESTION_ANY.test(` ${words.map((t) => t.f).join(" ")} `) || words.some((t) => t.raw === "hỏi")) return true;
  while (words.length > 1 && (["ạ", "vậy", "a", "thế"].includes(words.at(-1).raw) || (isWord(words.at(-1), VOCATIVE) && isWord(words.at(-2), QUESTION_END)))) words.pop();
  return isWord(words.at(-1), QUESTION_END) && toks[k - 1].t === "w";
}

// ---- Dal testo al risultato ----------------------------------------------------
// Un solo posto decide la forma della risposta: prima ciò che manca, poi la
// conferma, e solo alla fine la voce che si registra senza chiedere.
function build(r, today) {
  const more = { ...(r.date && !r.ask ? { date: r.date } : {}), ...(r.description ? { description: r.description } : {}) };
  // la data irrisolta non si perde mentre si chiede altro: la riprende completeMoney
  const open = { ...more, ...(r.ask ? { dateUnclear: true } : {}) };
  if (r.amount === undefined && !r.options) return r.type ? { type: r.type, needsAmount: true, ...(r.ambiguousUnit ? { ambiguousUnit: r.ambiguousUnit } : {}), ...open } : null;
  if (!r.type) return { needsType: true, amount: r.amount ?? r.options[0], ...(r.options ? { options: r.options } : {}), ...open };
  if (r.options) return { needsUnit: true, type: r.type, amount: r.amount ?? r.options[0], options: r.options, ...open };
  if (r.amount < 1000 && !r.agreed) return { needsUnit: true, type: r.type, amount: r.amount, options: readings(r.amount), ...open };
  if (r.ask) return { needsDate: true, type: r.type, amount: r.amount, ...(r.description ? { description: r.description } : {}) };
  // un miliardo in un colpo solo è più spesso una frase sulla soglia che un incasso
  const check = r.confirm || r.amount >= 1e9 || (r.date && daysAgo(r.date, today) > 180) || LEFTOVER.test(foldVietnamese(r.description));
  return { ...(check && !r.agreed ? { needsConfirm: true } : {}), type: r.type, amount: r.amount, ...more };
}

// Rete finale: una nota che contiene ancora soldi non si registra in silenzio.
const LEFTOVER = /\d\s?(?:tr|trieu|k|nghin|ngan|ty|d|vnd|dong)(?![a-z])/;

const isClear = (r) => !!r?.type && r.amount > 0 && !Object.keys(r).some((k) => k.startsWith("needs"));

// Periodi interi: il fatturato di un trimestre non è una voce di oggi ("khai"
// esiste per quello); quello di un mese chiede il giorno. Dopo un nome ("tiền
// nhà tháng 12") è solo parte della nota.
function periodIn(body) {
  const nameBefore = (i) => body.slice(0, i).some((x) => x.t === "w" && !unitOf(x) && !isWord(x, FILLER) && x.f !== "cua");
  for (let i = 0; i < body.length; i++) {
    const t = body[i], n = body[i + 1];
    if (t.t !== "w") continue;
    const num = n?.t === "n" && /^\d{1,2}$/.test(n.raw) && !unitOf(body[i + 2]) && !body[i + 2]?.glued;
    const big = t.raw === "quý" || t.raw === "quy" || t.raw === "năm" || t.raw === "nam";
    const old = ["truoc", "ngoai", "roi"].includes(n?.f);
    let kind = null;
    if (big && (old || n?.f === "nay" || (t.f === "quy" && num) || /^20\d\d$/.test(n?.raw))) kind = "big";
    if (isWord(t, vocab("tháng|tuần")) && (n?.f === "nay" || (t.f === "thang" && num))) kind = "month";
    // "cả năm", "1 tháng", "mỗi ngày": un totale o una media, non la voce di oggi
    const p = body[i - 1];
    if (!kind && (["1", "một", "mỗi"].includes(p?.raw) || isWord(p, vocab("cả|nguyên|hàng")))) {
      const whole = big ? "big" : isWord(t, vocab("tháng|tuần")) ? "month" : (t.raw === "ngày" || t.raw === "ngay") && p.f !== "ca" ? "rate" : null;
      if (whole) return { kind: whole, old: false, i: i - 1, j: i + 1, named: nameBefore(i - 1) };
    }
    if (kind) return { kind, old, i, j: i + 2, named: nameBefore(i) };
  }
  return null;
}

// "thu"/"chi" a metà frase, ma non "thu nhập" o "chi nhánh"
const isMove = (toks, i) => isDirection(toks[i]) && !isWord(toks[i + 1], COMPOUND[toks[i].raw]);

// Chi paga chi, quando non c'è "thu"/"chi" in testa. null = non si sa.
function inferSide(toks, money, ctx) {
  const guest = toks.findIndex((t) => t.f === "khach");
  let isThu = false, isChi = false, unsure = false;
  toks.forEach((t, i) => {
    if (t.t !== "w" || (i >= money.i && i < money.j)) return;
    const next = toks[i + 1], prev = toks[i - 1], fromGuest = guest >= 0 && guest < i;
    if ((t.raw === "thu" && isMove(toks, i)) || (t.f === "doanh" && next?.f === "so")) isThu = true;
    else if (t.raw === "chi") { if (isMove(toks, i) && (ctx.accents || i + 1 === money.i || i === money.j || ["tien", "phi", "mua", "tra"].includes(next?.f))) isChi = true; }
    else if (t.raw === "bán" || (t.raw === "ban" && ["duoc", "dc", "hang"].includes(next?.f))) isThu = true;
    else if (["duoc", "dc"].includes(t.f) && i + 1 === money.i && prev?.f !== "mua") isThu = true;
    else if (t.f === "nhan" && (i + 1 === money.i || next?.f === "tien")) isThu = true;
    else if (isWord(t, PAY) || (t.f === "thanh" && next?.f === "toan") || (t.raw === "do" && next?.f === "xang") || (t.raw === "dong" && ["tien", "thue", "phi"].includes(next?.f))) {
      if (fromGuest) isThu = true;
      else if (t.f === "tra" && prev?.t === "w") unsure = true;         // "chị Lan trả": a chi?
      else isChi = true;
    } else if (fromGuest && isWord(t, GUEST_GIVES)) isThu = true;
    else if (t.raw === "tiền" || t.raw === "tien") {
      if (next?.raw === "bán" || next?.f === "khach") isThu = true;
      else if (next?.t === "w" && !isWord(next, VAGUE_MONEY) && guest < 0) isChi = true;
    }
  });
  return unsure || isThu === isChi ? null : isThu ? "thu" : "chi";
}

// Unità scritte male ("500 nghim", "2 treiu"): proposte, mai una voce.
function unitTypo(body, small, type, date, today) {
  const n = body[small.i], w = body[small.i + 1];
  if (small.j !== small.i + 1 || w?.t !== "w" || w.f.length < 3 || unitOf(w)) return null;
  if (w.raw !== w.f || ["ngay", "nhan", "nghe", "nghi", "ngang", "ngoai"].includes(w.f)) return null;
  const units = ["trieu", "nghin", "ngan"].filter((u) => nearWord(w.f, u));
  if (!units.length) return null;
  const rest = textOf(body.slice(small.i + 2)), before = textOf(body.slice(0, small.i));
  const when = !date ? "" : date === today ? "hom nay" : date === addDaysVN(today, -1) ? "hom qua" : date === addDaysVN(today, -2) ? "hom kia" : dmy(date);
  return { suggestions: units.map((u) => [type, before, n.raw, u, rest, when].filter(Boolean).join(" ")) };
}
const dmy = (iso) => iso.split("-").reverse().join("/");

// "chi" senza segni davanti a queste parole di solito è chỉ/chị, "ban" è bạn…
const LOOKALIKE = {
  thu: /^(tuc|xem|di|nghiem)$/, chi: /^(oi|em|minh|can|co|la|con|cach|giup|dum|gium|hoi|muon|biet|duoc|moi|nen)$/,
  ban: /^(oi|co|la|giup|nao|biet|muon|lam|dang|ay|cho|can|hoi|than|be|minh|nen|noi|khoe|ten|o)$/, mua: /^$/,
};
const COMPOUND = { thu: vocab("nhập|!ngân|hồi|gọn|!âm|hút|mua|!đổi"), chi: vocab("tiết|nhánh|cục|!bộ|!hội|đoàn"), ban: vocab("!thân"), mua: vocab("!bán") };

// Una voce (al più un importo). `ctx.inherit`: la direzione della voce prima,
// per gli elenchi ("thu 500k tiền mặt, 300k chuyển khoản").
function single(input, ctx) {
  const d = extractDate(input, ctx.today);
  const tail = trimEnd(d.toks, ctx), open = openers(tail.toks);
  const { toks, part } = open;
  if (!toks.length) return null;
  const date = d.any ? d.date : ctx.date, ask = d.any ? d.ask : !!ctx.ask;
  const out = (r) => build({ date, ask, ...r }, ctx.today);
  let doubt = open.doubt || tail.doubt;

  let lead = leadOf(toks);
  if (!lead && ctx.inherit) lead = { type: ctx.inherit, len: 0, strong: true, word: "", inherited: true };
  if (!lead) return implicit(toks, { ...ctx, part, doubt: tail.doubt }, out);

  let type = lead.type, body = toks.slice(lead.len);
  if (lead.word && body[0]?.raw === "chi" && type === "thu") { type = null; body = body.slice(1); }     // "thu chi …"
  if (isP(body[0], "-") && body[1]?.t === "n" && body[1].start === body[0].end && body[0].start > toks[lead.len - 1]?.end) doubt = true;
  while (body[0]?.t === "b" || (body[0]?.t === "p" && !"$€".includes(body[0].raw))) body = body.slice(1);

  const amounts = scan(body);
  let main = mains(body, amounts);
  const period = periodIn(body);
  let late = ask;
  if (period?.kind === "rate") doubt = true;
  else if (period && !period.named) {
    if (period.kind === "big") return null;
    late = true;
  } else if (period?.old) late = true;
  const dropPeriod = (from, to) => period && !period.named && period.kind !== "rate" ? body.map((t, k) => (k >= period.i && k < period.j ? GAP : t)).slice(from, to) : body.slice(from, to);
  const answer = (r) => out({ ask: late, type, ...r });

  // "thu nhập", "thu mua", "chi nhánh": la prima sillaba non è la direzione
  const compound = !!lead.word && isWord(body[0], COMPOUND[lead.word]);
  const strange = compound || (!ctx.accents && !!lead.word && body[0]?.t === "w" && LOOKALIKE[lead.word].test(body[0].f));

  // solo prezzi unitari: "5 bao 90k/bao" non dice il totale
  if (!main.length) {
    const price = amounts.find((a) => a.per && a.kind === "money");
    if (price && !amounts.some((a) => a.kind === "qty" && a.i < price.i)) { main = [price]; doubt = true; }
  }
  if (amounts.some((a) => a.kind === "bad") || main.length > 1) return answer({});

  if (!main.length) {
    if (!type) return null;
    const xi = amounts.find((a) => a.kind === "xi");
    if (xi) return answer({ ambiguousUnit: "xị", description: describe([...body.slice(0, xi.i), GAP, ...body.slice(xi.j)], part) });
    const small = amounts.filter((a) => a.kind === "small");
    if (small.length === 1) {
      const [a] = small, typo = unitTypo(body, a, type, date, ctx.today);
      if (typo) return typo;
      if (a.v >= 100 || isEnd(body[a.j]) || isWord(body[a.j], SAFE)) {
        const rest = noteAround(body, a, part, dropPeriod);
        return answer({ amount: a.v, options: readings(a.v), description: rest.note });
      }
    }
    if (!body.some((t) => t.t === "n")) {
      if (strange || (lead.word === "ban" && toks[0].raw === "ban")) return null;
      if (!lead.strong && (body.length > 4 || body.some((t) => isWord(t, vocab("!chậm|!ế|!đắt|!ít|quá|lắm|!đông|!vắng"))))) return null;
    }
    if (lead.inherited) return null;
    return answer({ description: describe(trimFillers(dropPeriod(0)), part) });
  }

  const [a] = main;
  if (compound && a.value && body[0].f !== "nhap") {
    return answer({ type: inferSide(body, a, ctx), amount: a.value, confirm: true, description: describe([...toks.slice(0, lead.len), ...dropPeriod(0, a.i), GAP, ...dropPeriod(a.j)], part) });
  }
  const { note, before, approx } = noteAround(body, a, part, dropPeriod);
  const adjacent = !before.length;
  // "mua 2 lít", "thu bia 2 chai": merce, non gergo
  if (a.slang && ((lead.word === "mua" || (lead.word === "ban" && adjacent && a.i === 0)) || !adjacent)) return answer({ description: describe(dropPeriod(0), part) });
  if (a.options) return answer({ options: a.options, description: note });

  if (lead.inherited) {
    const side = inferSide(toks, a, ctx);
    if (side && side !== type) return answer({ type: side, amount: a.value, confirm: true, description: note });
  }
  const others = amounts.filter((x) => x !== a);
  // "mua rau 200k", "bán hàng 2tr": verbo in testa e un solo numero, chiaro
  // come "mua 200k rau". Si registra: "sửa" lo toglie.
  const plain = ["mua", "bán"].includes(toks[0].raw) && !others.length && before.length <= 4 && a.value < 1e8
    && !before.some((t) => t.t === "n" || isWord(t, CREDIT) || ["mua", "bán"].includes(t.raw));
  const trade = !lead.strong && a.i > 0 && !ctx.list && !plain;
  // "chi Lan tra 500k" senza segni: chị Lan ha pagato, non una spesa
  const person = !ctx.accents && lead.word === "chi" && before.slice(1).some((t) => /^(tra|dua|chuyen|gui|mua|dat)$/.test(t.f));
  const confirm = doubt || trade || strange || person || approx || a.soft || a.per
    || others.some((x) => x.per || (x.kind === "small" && x.v >= 100) || (x.kind === "money"))
    || body.some((t, k) => (k < a.i || k >= a.j) && isWord(t, HEDGE));
  const full = lead.word && !lead.strong && before[0]?.f === "hang" ? describe([toks[0], ...before, GAP, ...body.slice(a.j)], part) : note;
  return answer({ amount: a.value, confirm, description: full });
}

function trimFillers(toks) {
  let k = 0;
  while (k < toks.length && (toks[k].t === "p" || toks[k].t === "b" || isWord(toks[k], FILLER) || isWord(toks[k], FILLER_LEAD))) k++;
  return toks.slice(k);
}

// Il testo intorno all'importo, senza le parole di servizio che lo toccano.
function noteAround(body, a, part, slice) {
  let k = a.i, approx = false;
  while (k > 0 && (isWord(body[k - 1], FILLER) || isWord(body[k - 1], APPROX) || (k === 1 && isWord(body[0], FILLER_LEAD)) || body[k - 1].t === "b" || (body[k - 1].t === "p" && !"%)".includes(body[k - 1].raw)))) {
    if (isWord(body[k - 1], APPROX)) approx = true;
    k--;
  }
  const before = slice(0, k), after = slice(a.j);
  while (after.length && (after[0].t === "p" ? !"(/".includes(after[0].raw) : isDong(after[0], after[1]) || after[0].raw === "là" || isWord(after[0], vocab("nhé|ạ")))) after.shift();
  const words = before.filter((t) => t.t === "w" || t.t === "n");
  return { note: describe([...before, GAP, ...after], part), before: words, approx };
}

// Nessun "thu"/"chi" in testa: solo cifre, o una frase da cui si deduce.
const NOT_REPAIR = vocab("lại|khoản|cái|số|giá|tiền|đơn|giùm|giúp|dùm|mình|em|cho|thu|chi|mua|bán|vừa|cuối|từ|là");
function implicit(toks, ctx, out) {
  const first = toks[0], amounts = scan(toks), main = mains(toks, amounts);
  if (first.t === "w" && first.raw === first.f && /^[a-z]{3,5}$/.test(first.f) && toks.length > 1
      && !["khai", "thue", "qua", "khi", "hai", "chai"].includes(first.f) && !SIDE[first.f] && (first.f !== "cho" || toks[1].t === "n")) {
    // typo sulla direzione: si propone l'intero messaggio, non si decide
    const tail = textOf(ctx.all ? ctx.all.slice(ctx.all.indexOf(first) + 1) : toks.slice(1));
    const suggestions = ["thu", "chi"].filter((w) => nearWord(first.f, w)).map((w) => `${w} ${tail}`)
      .filter((s) => isClear(parseMoneyCommand(s, { today: ctx.today })));
    if (suggestions.length) return { suggestions };
  }
  if (amounts.some((a) => a.kind === "bad") || main.length > 1) return null;
  // corregge, non registra; "sửa xe 200k" invece è una riparazione (fatta o pagata: si chiede)
  const repair = first.f === "sua" && toks[1]?.t === "w" && !toks.some((t) => ["thanh", "sang"].includes(t.f))
    && (!isWord(toks[1], NOT_REPAIR) || (toks[1].f === "cai" && toks[2]?.t === "w" && toks[2].idx < toks.at(-1).idx && !isWord(toks[2], vocab("đó|này|vừa|cuối|số"))));
  if (!repair && ["sửa", "sua", "xoá", "xóa", "xoa", "huỷ", "hủy", "huy", "bỏ"].includes(first.raw)) return null;
  if (!main.length) {
    const [a] = amounts;
    return toks.length && a?.kind === "small" && a.i === 0 && a.j === toks.length && a.v >= 100 ? out({ amount: a.v }) : null;
  }
  const [a] = main, value = a.options ? { options: a.options } : { amount: a.value };
  const rest = toks.filter((t, k) => (k < a.i || k >= a.j) && t.t !== "b" && t.t !== "p");
  if (!rest.length) return a.per ? null : out(value);
  if (ctx.doubt || a.per || !(a.unit || a.options) || (isOther(first) && first.raw !== "chị" && first.raw !== "bàn")) return null;
  const said = (t, k) => ["duoc", "dc"].includes(t?.f) && k + 1 === a.i;
  if (toks.some((t, k) => (k < a.i || k >= a.j) && isWord(t, NOT_ENTRY) && !said(t, k)
    && !(t.f === "no" && ["tra", "thu"].includes(toks[k - 1]?.f)))) return null;
  if (a.slang && !said(toks[a.i - 1], a.i - 1)) return null;
  const type = inferSide(toks, a, ctx);
  let kept = toks.map((t, k) => (k >= a.i && k < a.j) || isMove(toks, k) || (t.f === "doanh" && toks[k + 1]?.f === "thu") || said(t, k) ? GAP : t);
  const words = kept.filter((t) => t.t === "w");
  if (words[0]?.f === "tra" && words[1]?.f === "tien") kept = kept.map((t) => (t === words[0] ? GAP : t));
  if (!type && (rest.length > 5 || amounts.some((x) => x !== a && (x.per || x.kind === "money")))) return null;
  return out({ ...value, type, confirm: true, description: describe(kept, ctx.part) });
}

// ---- Più voci in un messaggio ----------------------------------------------------
const count = (toks, ctx) => { const d = extractDate(toks, ctx.today).toks; return mains(d, scan(d)).length; };
// Lo stesso su un pezzo di frase, dove "chi 500" da solo vale già una voce.
const weigh = (toks, ctx) => {
  const d = extractDate(toks, ctx.today).toks;
  return count(toks, ctx) || scan(d).filter((a) => isBareEntry(d, a)).length;
};

// Una voce riscritta in modo che, rimandata, si registri senza altre domande.
function canonical(r, today) {
  const v = r.options ? r.options.at(-1) : r.amount;
  const short = v % 1e3 ? null : v < 1e6 ? `${v / 1e3}k` : v % 1e5 ? null : `${Math.floor(v / 1e6)}tr${(v % 1e6) / 1e5 || ""}`;
  const tail = [r.description, r.date && r.date !== today ? dmy(r.date) : ""].filter(Boolean).join(" ");
  for (const m of [short, v.toLocaleString("vi-VN") + "đ"]) {
    const s = m && `${r.type} ${m} ${tail}`.trim(), back = s && parseMoneyCommand(s, { today });
    if (isClear(back) && back.amount === v && back.type === r.type) return s;
  }
  return null;
}
function propose(list, today) {
  const suggestions = list.map((r) => r?.suggestions?.[0] || (r?.type && r.amount && !r.needsDate && !r.dateUnclear ? canonical(r, today) : null));
  return suggestions.every(Boolean) ? { suggestions: [...new Set(suggestions)] } : null;
}
// Importi leggibili ma nessuna direzione: le due versioni intere da rimandare.
function proposeBoth(text, today) {
  const suggestions = ["thu", "chi"].map((w) => `${w} ${text}`).filter((s) => parseMoneyCommand(s, { today })?.entries);
  return suggestions.length ? { suggestions } : null;
}

function split(toks, ctx) {
  const segs = [[]];
  let unsure = false;
  toks.forEach((t, i) => {
    const prev = toks[i - 1], next = toks[i + 1];
    const slash = isP(t, "/") && prev && next && t.start > prev.end && next.start > t.end;
    const sep = isP(t, ",&|+(.") || slash || (t.t === "w" && (t.raw === "và" || t.raw === "rồi"));
    const own = isDirection(t) || (t.f === "doanh" && next?.f === "thu");
    const trade = t.t === "w" && (t.raw === "bán" || t.raw === "mua");
    const cur = segs.at(-1), fresh = cur.every((x) => x.t !== "n" && x.t !== "w");
    if (!fresh && (sep || ((own || trade) && !(t.raw === "thu" && prev?.f === "doanh") && weigh(cur, ctx)))) {
      if (trade && !sep) unsure = true;
      // "thu 500k chi Lan 200k" senza segni può essere chị Lan
      if (t.raw === "chi" && !ctx.accents && next?.t === "w" && !["tien", "mua", "tra", "phi", "cho"].includes(next.f)) unsure = true;
      segs.push(sep && t.t === "w" ? [] : [t]);
    } else cur.push(t);
  });
  // un pezzo senza importo è nota: del precedente, o del primo che segue
  const merged = [];
  for (const s of segs) {
    const n = weigh(s, ctx), last = merged.at(-1);
    if (last && (!n || !last.n)) { last.toks.push(...s); last.n = weigh(last.toks, ctx); } else merged.push({ toks: s, n });
  }
  return { segs: merged, unsure };
}

// Dove sta la nota rispetto all'importo. La direzione passa alla voce dopo solo
// se le due hanno la stessa forma: in "thu 3tr, rau 200k" il rau è una spesa.
function shapeOf(toks, ctx) {
  const clean = openers(extractDate(toks, ctx.today).toks).toks, from = leadOf(clean)?.len || 0;
  const a = mains(clean, scan(clean))[0], words = (list) => list.some((t) => t.t === "w" && !isWord(t, FILLER));
  return !a ? "" : words(clean.slice(from, a.i)) ? "before" : words(clean.slice(a.j)) ? "after" : "bare";
}
const hasLead = (toks, ctx) => !!leadOf(openers(extractDate(toks, ctx.today).toks).toks);
const isDetail = (toks, ctx) => !hasLead(toks, ctx) && toks.some((t) => isWord(t, DETAIL));

function multi(input, ctx) {
  let toks = input, lead = null;
  for (let k = 0; k < 2 && !lead; k++) {
    while (toks[0]?.t === "p") toks = toks.slice(1);
    const at = k && isWord(toks[0], PART) ? 1 : 0, d = toks[at] && dateAt(toks, at, ctx.today);
    if (d) { lead = d; toks = toks.slice(at + d.len); }
  }
  const base = { ...ctx, ...(lead ? { date: lead.date === "ask" ? undefined : lead.date, ask: lead.date === "ask" } : {}) };
  const { segs, unsure } = split(toks, ctx);
  const rs = [];
  const fallback = (type) => (type ? build({ type, ask: [head, ...rs].some((r) => r?.needsDate || r?.dateUnclear) }, ctx.today) : null);
  const head = single(segs[0].toks, base);

  const crowded = segs.find((s) => s.n > 1);
  if (crowded) {
    const { toks: clean } = openers(extractDate(crowded.toks, ctx.today).toks), found = mains(clean, scan(clean));
    const type = leadOf(clean)?.type || ctx.inherit, from = leadOf(clean)?.len || 0;
    if (!type || segs.length > 1 || found.length < 2) return fallback(type || head?.type);
    // "chi 500k còn nợ 200k": il secondo importo è un dettaglio della prima voce
    if (clean.slice(found[0].j, found[1].i).some((t) => isWord(t, DETAIL))) {
      const one = single(clean.slice(0, found[0].j), base);
      if (one?.type && one.amount && !one.options) return { ...one, ...(one.needsDate ? {} : { needsConfirm: true }), description: describe([...clean.slice(from, found[0].i), GAP, ...clean.slice(found[0].j)]) };
    }
    // importo-nota importo-nota, oppure nota-importo nota-importo
    const cuts = found[0].i <= from ? found.slice(1).map((a) => a.i) : found.slice(0, -1).map((a) => a.j);
    const parts = [0, ...cuts].map((c, k) => clean.slice(c, cuts[k] ?? clean.length));
    const list = parts.map((p) => single(p, { ...base, inherit: type }));
    return (list.every((r) => isClear(r) && r.description) && propose(list, ctx.today)) || fallback(type);
  }

  let type = ctx.inherit, detail = -1, guessed = false;
  for (const [k, s] of segs.entries()) {
    if (k && (s.toks[0].raw === "(" || isDetail(s.toks, ctx))) { detail = k; break; }
    if (k && !hasLead(s.toks, ctx) && shapeOf(s.toks, ctx) !== shapeOf(segs[k - 1].toks, ctx)) guessed = true;
    const r = k ? single(s.toks, { ...base, inherit: type }) : head;
    rs.push(r);
    if (r?.type) type = r.type;
  }
  if (detail >= 0) {
    const one = rs[0];
    if (rs.length > 1 || !one?.type || !one.amount || one.options) return fallback(type);
    const rest = describe(segs.slice(1).flatMap((s) => s.toks));
    return { ...one, ...(one.needsDate ? {} : { needsConfirm: true }), description: [one.description, rest].filter(Boolean).join(", ") };
  }
  if (rs.every(isClear) && !unsure && !guessed) {
    const dated = rs.filter((r) => r.date).length;
    const list = segs.slice(1).every((s) => !hasLead(s.toks, ctx));
    if (!dated || dated === rs.length) return { entries: rs };
    // un elenco solo con la data in fondo: vale per tutto l'elenco
    if (dated === 1 && rs.at(-1).date && list) return { entries: rs.map((r) => ({ ...r, date: rs.at(-1).date })) };
  }
  if (rs[0]?.needsType && !ctx.inherit) return proposeBoth(textOf(input), ctx.today);
  return propose(rs, ctx.today) || fallback(type);
}

const context = (toks, today) => {
  const words = toks.filter((t) => t.t === "w");
  return { today, accents: words.some((t) => t.raw !== t.f), shout: words.some((t) => t.src !== t.raw) && words.every((t) => t.src === t.src.toUpperCase()), all: toks };
};
// "chi500k", "chi điện450k": la parola attaccata all'importo. "2tr400k" no:
// lì la parola è già l'unità del numero prima.
const unglue = (toks) => toks.map((t, i) => {
  const prev = toks[i - 1];
  if (t.t !== "n" || !t.glued || (prev.glued && toks[i - 2]?.t === "n")) return t;
  return ["thu", "chi", "ban", "bán", "mua"].includes(prev.raw) || MULT[unitOf(toks[i + 1])] ? { ...t, glued: false } : t;
});

function readLine(toks, ctx) {
  return count(toks, ctx) > 1 ? multi(toks, ctx) : single(toks, ctx);
}

function readLines(lines, today) {
  const rows = lines.map((s) => { const toks = unglue(lex(s).toks); return { toks, ctx: context(toks, today) }; });
  for (const r of rows) r.n = count(r.toks, r.ctx);
  if (rows.filter((r) => r.n).length < 2) return readMessage(lines.join(" "), today);
  let type = null, date, ask = false, unsure = false, header = false, last = null;
  const got = [];
  for (const { toks, ctx, n } of rows) {
    if (!n) {      // intestazione: "22/12", "chi:", "chi hôm qua:", "bạn ơi"
      const d = extractDate(toks, today);
      const rest = trimEnd(d.toks, ctx).toks.filter((t) => t.t !== "p" && t.t !== "b");
      const lead = leadOf(rest);
      if (d.any) { date = d.date; ask = d.ask; }
      if (lead && rest.length === lead.len) { type = lead.type; header = true; }
      else if (rest.length && !d.any && !rest.some((t) => t.raw === "ơi" || t.f === "chao")) unsure = unsure || got.length > 0;
      continue;
    }
    if (got.length && isDetail(toks, ctx)) {      // "tổng 500k", "lời 2tr3", "còn 2tr5": conti, non voci
      const sum = (k) => got.reduce((s, r) => s + (r?.type === k ? r.amount || 0 : 0), 0), [i, o] = [sum("thu"), sum("chi")];
      if (![i + o, i, o, i - o].includes(mains(toks, scan(toks))[0]?.value)) unsure = true;
      continue;
    }
    const own = hasLead(toks, ctx), shape = shapeOf(toks, ctx);
    if (own) header = false;
    else if (type && !header && last && shape !== last) unsure = true;
    last = shape;
    const r = readLine(toks, { ...ctx, inherit: type, date, ask, list: true });
    got.push(...(r?.entries || [r]));
    type = got.at(-1)?.type || type;
  }
  if (got.every(isClear) && !unsure) return got.length > 1 ? { entries: got } : got[0];
  if (got[0]?.needsType && !type) return unsure ? null : proposeBoth(lines.join(", "), today);
  return propose(got, today) || (type ? build({ type, ask: got.some((r) => r?.needsDate || r?.dateUnclear) }, today) : null);
}

function readMessage(line, today) {
  const { s, toks: raw } = lex(line);
  const toks = unglue(raw);
  if (!toks.length || isQuestion(toks) || toks.some((t, i) => t.f === "khai" && ((i === 0 && toks[1]?.f !== "truong") || toks[i + 1]?.f === "quy"))) return null;
  // forma da codice di collegamento ("SUA123", "ABC12K"): mai un importo
  if (/^[a-z][a-z0-9]{5}$/i.test(s) && /\d/.test(s) && !(leadOf(toks) && clearAt(toks, leadOf(toks).len))) return null;
  return readLine(toks, context(toks, today));
}

// Il contratto delle forme restituite:
//   { type, amount, date?, description? }        chiaro: si registra subito
//   { entries: [...] }                           più voci chiare
//   { needsConfirm, type, amount, ... }          direzione o importo dedotti
//   { needsType, amount, ... }                   importo senza direzione
//   { needsAmount, type, ambiguousUnit?, ... }   direzione senza importo
//   { needsUnit, type, amount, options, ... }    due letture dello stesso numero
//   { needsDate, type, amount, ... }             data relativa o inesistente
//   { suggestions }                              frasi da rimandare: niente si scrive
//   null                                         non è un messaggio di soldi
// `dateUnclear` / `options` su needsType: ciò che resta da chiedere dopo.
// "2 tỉ lệ thuế" risponde a una scelta 1-2-3: la 2, l'aliquota. Non due miliardi.
// Senza accenti solo se segue l'aliquota: "1 ty le van a" è un miliardo del signor Lê.
const RATE_CHOICE = /^(?:(?:dạ|da|vâng|vang|ok|oke|câu|cau|ý|mục|muc|số|so|cái|cai|chọn|chon)\s+)*\d+[.)]?\s*t[iyỉỷ]\s*(?:lệ(?=\s|$)|le(?=\s*(?:$|(?:thu[eế]|phan tram|bao nhieu|nha|nhe|a|di)(?:\s|$))))/i;
export function parseMoneyCommand(raw, { today = todayVN() } = {}) {
  const lines = String(raw ?? "").normalize("NFC").split(/[\r\n;]+/).map((x) => x.trim()).filter(Boolean);
  if (!lines.length || RATE_CHOICE.test(lines[0])) return null;
  if (lines.length === 1) return readMessage(lines[0], today);
  if (lines.some((l) => { const { toks } = lex(l); return isQuestion(toks) || toks[0]?.f === "khai"; })) return null;
  return readLines(lines, today);
}

// Un importo e nient'altro: usato anche dal modulo web e da "khai".
// null = illeggibile, ambiguo ("1tr50") o sotto i 1.000đ senza unità.
export function parseAmount(input) {
  const { toks } = lex(input);
  while (isP(toks.at(-1), ".,!")) toks.pop();
  if (!toks.length) return null;
  const a = toks[0].t === "n" ? amountAt(toks, 0) : toks[0].t === "w" ? wordAmount(toks, 0) : null;
  if (!a || a.j !== toks.length) return null;
  if (a.kind === "money") return a.value;
  return a.kind === "small" && Number.isInteger(a.v) && a.v >= 1000 ? a.v : null;
}

// ---- La risposta alla domanda del bot ----------------------------------------------
// noteFor: scelto 2,4 milioni, il 4 di "4 cà phê" era dell'importo e non della nota.
// partial = uno dei needs* qui sopra, raw = il messaggio dopo. Torna la stessa
// famiglia di risultati, o null se il messaggio non risponde alla domanda.
const noteFor = (partial, v) => {
  const digits = /^(\d{1,3}) /.exec(partial.description || "")?.[1];
  const spent = digits && partial.options && [1e3, 1e6].some((k) => partial.options[0] + Number(digits.padEnd(3, "0")) * k === v);
  return spent ? partial.description.slice(digits.length + 1) : partial.description;
};
// "Dạ vâng ạ", "ok bạn", "dung r": un sì detto a modo suo. E un no.
const ALSO_YES = vocab("được|!dc|!đc");
const NO_WORD = vocab("không|ko|k|!hông|!khỏi|huỷ|hủy|thôi|no|!đừng|!bỏ|cancel");
const NO_TAIL = vocab("ghi|!lưu|xoá|xóa|!nữa|!cần|!muốn|!đồng|!ý|qua|đi|nhé|nha|ạ|a|em|bạn|shop|anh|chị|mình|!đâu|vậy|khoản|!này|!đó|!phải|!cảm|!ơn|!dạ");
const words = (raw) => lex(raw).toks.filter((t) => t.t !== "p");
export function saidYes(raw) {
  const w = words(raw), yes = (t) => isWord(t, YES) || isWord(t, ALSO_YES);
  if (!w.length) return String(raw ?? "").includes("👍");
  return !/\?/.test(raw) && (yes(w[0]) || w[0].raw === "1") && w.slice(1).every((t) => yes(t) || isWord(t, YES_TAIL));
}
export function saidNo(raw) {
  const w = words(raw).filter((t, i) => i || t.f !== "da");
  if (/\?/.test(raw) || !w.length) return false;
  return /^(khong|ko|k) (dong y|xoa|ghi|can|luu)$|^(dung (xoa|ghi)|bo qua)$/.test(w.map((t) => t.f).join(" "))
    || (isWord(w[0], NO_WORD) && w.slice(1).every((t) => isWord(t, NO_WORD) || isWord(t, NO_TAIL)));
}

export function completeMoney(partial, raw, { today = todayVN() } = {}) {
  if (!partial || !["needsType", "needsConfirm", "needsAmount", "needsUnit", "needsDate"].some((k) => partial[k])) return null;
  const line = String(raw ?? "").trim();
  const { toks: all } = lex(line);
  if (!all.length || /[\r\n;]/.test(line) || isQuestion(all)) return null;
  const ctx = context(all, today);
  const known = { type: partial.type, date: partial.date, description: partial.description, ask: partial.needsDate || partial.dateUnclear };
  const finish = (r) => build({ ...known, ...r }, today);

  if (partial.needsConfirm && all[0].raw === "👍" && all.every((t) => t.t === "p")) return finish({ amount: partial.amount, agreed: true });
  let toks = trimEnd(all, ctx).toks;
  while (toks[0]?.t === "p" && toks.length > 1) toks = toks.slice(1);
  const plain = toks;
  while (toks.length > 1 && isWord(toks[0], vocab("dạ|ừ|!là|la|khoản"))) toks = toks.slice(1);
  if (!toks.length) return null;

  // la stessa voce ripetuta per intero: si tiene la nota che aveva già
  const again = parseMoneyCommand(line, { today });
  if (isClear(again) && (partial.description || partial.date) && !again.description && !again.date
      && (partial.type || again.type) === again.type && (partial.options || [partial.amount]).includes(again.amount)) return finish({ type: again.type, amount: again.amount, options: undefined });

  // "thu", "là tiền bán hàng", "khoản chi": la direzione e basta
  const said = !toks.some((t) => isOther(t) || t.t === "n") && toks.filter((t) => t.t === "w").map((t) => t.f).join(" ");
  const side = !said ? null
    : /^(?:(?:khoan|tien) )*(?:thu|thu vao|thu tien|vao|ban|ban hang|doanh thu)$/.test(said) ? "thu"
      : /^(?:(?:khoan|tien) )*(?:chi|chi ra|chi tien|chi tieu|chi phi|ra|mua|mua hang|tra)$/.test(said) ? "chi" : null;

  if (partial.needsConfirm) {
    const yes = (isWord(plain[0], YES) && plain.slice(1).every((t) => t.t === "p" || isWord(t, YES) || isWord(t, YES_TAIL)))
      || (plain.length === 1 && ["1", "ghi"].includes(plain[0].raw)) || (plain[0].raw === "ghi" && plain.length === 2 && isWord(plain[1], YES_TAIL));
    if (yes || side) return finish({ type: side || partial.type, amount: partial.amount, agreed: true });
    const d = extractDate(toks, today, false);
    return d.any && !d.ask && d.toks.every((t) => t.t === "b") ? { ...partial, date: d.date } : null;
  }

  if (partial.needsType) {
    const amount = partial.options ? {} : { amount: partial.amount };
    if (side) return finish({ type: side, ...amount, options: partial.options });
    // "chi tiền rau", "thu hôm qua": direzione più nota o data
    if (again?.needsAmount && !again.ambiguousUnit && !all.some((t) => t.t === "n" && !again.date)) {
      return finish({
        type: again.type, ...amount, options: partial.options, date: again.date || known.date,
        ask: again.dateUnclear || (known.ask && !again.date), description: partial.description || again.description,
      });
    }
    return null;
  }

  if (partial.needsDate) {
    const d = extractDate(toks, today, true);
    if (!d.any || d.toks.some((t) => t.t !== "b" && !isWord(t, vocab("là|vào|hồi|mới|sáng|trưa|chiều|tối|đêm")))) return null;
    // "1" da solo: il primo del mese, o un "sì"? Si conferma
    return d.ask ? { ...partial } : finish({ amount: partial.amount, date: d.date, ask: false, agreed: partial.amount < 1000, confirm: /^\d$/.test(line) });
  }

  // needsAmount e needsUnit: si aspetta un numero
  if (partial.needsUnit) {
    const pick = toks.length === 1 || (toks.length === 2 && isWord(toks[0], vocab("số|cái|câu"))) ? toks.at(-1) : null;
    if (pick?.t === "n" && /^[1-9]$/.test(pick.raw)) {
      const v = partial.options?.[Number(pick.raw) - 1];
      return v ? finish({ amount: v, agreed: true, description: noteFor(partial, v) }) : { ...partial };
    }
    // l'unità da sola: "nghìn", "triệu", "đồng"
    const v = Number(partial.amount), m = toks.length === 1 && (MULT[unitOf(toks[0])] || (isDong(toks[0]) ? 1 : 0));
    if (m) {
      if (!partial.options?.includes(Math.round(v * 1e3))) return null;
      const value = Math.round(v * m);
      if ((m === 1 && value !== v) || value >= MAX_VND) return null;
      return finish(value >= 1e8 ? { amount: value, confirm: true } : { amount: value, agreed: true });
    }
  }
  if (leadOf(toks) || /^[a-z]+\d+$/i.test(line)) return null;         // un comando nuovo
  const d = extractDate(toks, today), body = d.toks;
  const found = scan(body), main = mains(body, found);
  if (main.length > 1 || found.some((a) => a.kind === "bad" || a.per)) return null;
  if (d.any && !d.ask && body.every((t) => t.t === "b")) {      // solo il giorno: manca ancora l'importo
    const { dateUnclear, ...rest } = partial;
    return { ...rest, date: d.date };
  }
  const a = main[0] || (found.length === 1 && ["small", "xi"].includes(found[0].kind) ? found[0] : null);
  if (!a) return null;
  if (a.kind === "xi") return { ...partial };
  const rest = body.filter((t, k) => (k < a.i || k >= a.j) && t.t === "w");
  if (rest.length) {
    if (!again || a.kind === "small" || a.slang || rest.length > 6 || rest.some((t) => isWord(t, NOT_ENTRY)) || isOther(rest[0])) return null;
    const inferred = inferSide(body, a, ctx);
    if (inferred && inferred !== partial.type) return null;
  }
  const { note } = noteAround(body, a, "", (x, y) => body.slice(x, y)), had = noteFor(partial, a.value) || "";
  return finish({
    amount: a.kind === "small" ? a.v : a.value, options: a.options || (a.kind === "small" ? readings(a.v) : undefined),
    ...(d.any ? { date: d.date, ask: d.ask } : {}), description: note.includes(had) ? note : had.includes(note) ? had : `${had}, ${note}`,
  });
}
