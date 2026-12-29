// ============================================================================
//  Sổ Sạch — motore fiscale per hộ kinh doanh (regime 2026, post-khoán).
//  ATTENZIONE PROTOTIPO: aliquote e soglie codificate dalle norme citate nel
//  README (aliquote %: Luật GTGT 48/2024 + Luật TNCN 109/2025, regime NĐ
//  68/2026 mod. da 141/2026 — la vecchia Circ. 40/2021 è superata dal
//  01/01/2026 ma i VALORI restano identici; per l'e-invoice il vecchio
//  Decreto 70/2025 è stato abrogato e sostituito dal Nghị định 254/2026/NĐ-CP,
//  in vigore dal 01/07/2026, che oggi regge la soglia). Vanno validate con un
//  đại lý thuế prima dell'uso reale.
// ============================================================================
import { todayVN } from "./vndate.js";

// Soglie 2026 (VND / anno) — configurabili via env per aggiornamenti rapidi.
export const THRESHOLDS = {
  // Sotto questa soglia di ricavi annui: esente VAT/PIT. Innalzata da 500M a
  // 1 miliardo dal 01/01/2026 (Decreto 141/2026/NĐ-CP, modifica il 68/2026).
  // Da validare con un đại lý thuế; override rapido via TAX_FREE_THRESHOLD.
  taxFree: Number(process.env.TAX_FREE_THRESHOLD || 1_000_000_000),
  // Da questa soglia: obbligo e-invoice da registratore di cassa — introdotto
  // dal Decreto 70/2025, oggi abrogato e sostituito dal Nghị định 254/2026/NĐ-CP
  // (in vigore dal 01/07/2026), che è la norma da citare.
  eInvoice: Number(process.env.EINVOICE_THRESHOLD || 1_000_000_000),
};

// Categorie di attività con aliquote presuntive (VAT% + PIT% sui ricavi)
// Valori invariati dalla vecchia Circ. 40/2021, oggi fondati su Luật GTGT
// 48/2024 (1%/3%/5%) e Luật TNCN 109/2025 (0,5%/1,5%/2%), regime NĐ 68/2026.
export const CATEGORIES = {
  distribution: {
    vi: "Phân phối, cung cấp hàng hoá",
    en: "Distribution & supply of goods",
    vat: 0.01, pit: 0.005,
    examples_vi: "tạp hoá, bán lẻ, chợ",
    examples_en: "grocery, retail, market stall",
  },
  services_goods: {
    vi: "Dịch vụ có gắn với hàng hoá, ăn uống, sản xuất, vận tải",
    en: "Services bundled with goods, F&B, production, transport",
    vat: 0.03, pit: 0.015,
    examples_vi: "quán ăn, cà phê, sửa xe, may đo",
    examples_en: "food stall, café, repair shop, tailoring",
  },
  services: {
    vi: "Dịch vụ thuần tuý, xây dựng không bao thầu NVL",
    en: "Pure services, construction without materials",
    vat: 0.05, pit: 0.02,
    examples_vi: "cắt tóc, giặt ủi, cho thuê, tư vấn",
    examples_en: "hair salon, laundry, rentals, consulting",
  },
};

// "2026-04-01" è una DATA DI CALENDARIO, non un istante: non ha fuso orario.
// `new Date("2026-04-01").getMonth()` la interpreta come mezzanotte UTC e poi
// la rilegge nel fuso del processo — a ovest di Greenwich diventa il 31 marzo,
// cioè il trimestre PRECEDENTE, e il 1° gennaio scivola nell'ANNO precedente.
// Su un prodotto che compila la 01/CNKD è una dichiarazione sbagliata, quindi
// i campi si leggono dalla stringa e basta.
const ymd = (v) => {
  if (v instanceof Date) return todayVN(v);            // un istante → giorno vietnamita
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ""));
  return m ? m[0] : null;
};
export const partsOf = (v) => {
  const d = ymd(v);
  return d ? { year: +d.slice(0, 4), month: +d.slice(5, 7), day: +d.slice(8, 10) } : null;
};

// Trimestre corrente da una data (Date = adesso, oppure "YYYY-MM-DD").
export function quarterOf(date = new Date()) {
  const p = partsOf(date) || partsOf(new Date());
  const q = Math.floor((p.month - 1) / 3) + 1;
  return { q, year: p.year, label: `Q${q}/${p.year}` };
}

// Aggregati di un elenco voci {type:'thu'|'chi', amount, date}.
export function totals(entries, { year, q } = {}) {
  let revenue = 0, expenses = 0;
  for (const e of entries) {
    const p = partsOf(e.date);
    if (!p) continue;
    if (year && p.year !== year) continue;
    if (q && Math.floor((p.month - 1) / 3) + 1 !== q) continue;
    if (e.type === "thu") revenue += e.amount;
    else expenses += e.amount;
  }
  return { revenue, expenses, net: revenue - expenses };
}

// Proiezione annua grezza: ricavi da inizio anno per giorni trascorsi. NON è un
// verdetto: per dire a qualcuno se deve pagare si usa yearPicture().
export function projectAnnual(revenueYTD, now = new Date()) {
  const today = ymd(now);
  const daysElapsed = daysBetween(`${today.slice(0, 4)}-01-01`, today);
  return Math.round((revenueYTD / daysElapsed) * 365);
}
const daysBetween = (a, b) => Math.max(1, Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1);

// ---- Regole che cambiano con l'anno ------------------------------------------
// Fonti in docs/LEGAL_BASELINE.md. Fino al tetto si può pagare in percentuale
// sui ricavi; oltre, il calcolo è sull'utile e questo prodotto non lo fa.
const revenueMethodMax = (year) => (year >= 2027 ? 10_000_000_000 : 3_000_000_000);
// NĐ 398/2026: -30% TNCN per 2026 e 2027, ricavi annui fino a 10 tỷ.
const pitCutRate = (year, annual) => ((year === 2026 || year === 2027) && annual <= 10_000_000_000 ? 0.3 : 0);

// Sotto questo numero di giorni coperti una media non vuol dire niente: il 1°
// gennaio un solo incasso da 3 milioni "proiettava" 1,1 tỷ e il bot gridava
// alla soglia superata.
const MIN_DAYS = 30;
// Prima del 2026 valevano altre regole (thuế khoán): si mostrano i conti e basta.
export const FIRST_TAX_YEAR = 2026;

const qOf = (month) => Math.floor((month - 1) / 3) + 1;
const qStart = (year, q) => `${year}-${String(q * 3 - 2).padStart(2, "0")}-01`;
const qEnd = (year, q) => new Date(Date.UTC(year, q * 3, 0)).toISOString().slice(0, 10);

// Di quali trimestri il libro sa qualcosa. Contano SOLO gli incassi e i saldi
// dichiarati con "khai" (anche zero: "in quel trimestre non vendevo"): una
// spesa di gennaio non dice niente sulle vendite di gennaio.
//   missing  trimestri passati senza un incasso né un saldo
//   late     il libro comincia a trimestre inoltrato: { q, from }
//   run      l'ultimo tratto continuo, da cui si misura il ritmo
function coverage(entries, Y, today) {
  const cur = +today.slice(0, 4), closed = Y < cur;
  const last = closed ? 4 : Y === cur ? qOf(+today.slice(5, 7)) : 0;
  const live = {}, declared = {}, zeroOn = {};
  for (const e of entries) {
    const p = partsOf(e.date);
    if (!p || p.year !== Y || e.type !== "thu") continue;
    const q = qOf(p.month), d = ymd(e.date);
    if (e.provenance === "declared") { declared[q] = (declared[q] || 0) + e.amount; if (!e.amount) zeroOn[q] = d; }
    else if (!live[q] || d < live[q]) live[q] = d;
  }
  // Uno zero vale fino al giorno in cui è stato detto (la data della voce): dopo
  // un mese senza notizie di quel trimestre non si sa più niente.
  for (const q in zeroOn) if (declared[q] === 0 && daysBetween(zeroOn[q], live[q] || (!closed && +q === last ? today : qEnd(Y, +q))) > 31) delete declared[q];
  const known = (q) => !!live[q] || declared[q] !== undefined;
  const noSales = (q) => declared[q] === 0 && !live[q];      // "in quel trimestre non vendevo"
  const elapsed = [1, 2, 3, 4].slice(0, last);
  if (!elapsed.some(known)) return { none: true, missing: [], late: null, run: null, since: null };

  // il trimestre in corso manca solo se è già andato avanti un mese
  const over = (q, day) => daysBetween(qStart(Y, q), day) > 31;
  const missing = elapsed.filter((q) => !known(q) && (closed || q < last || over(q, today)));
  const opens = elapsed.find((q) => live[q]);
  const late = opens && declared[opens] === undefined && over(opens, live[opens]) && !noSales(opens - 1)
    ? { q: opens, from: live[opens] } : null;

  let end = last;
  while (!known(end)) end--;
  let start = end;
  while (start > 1 && known(start - 1) && !noSales(start - 1) && late?.q !== start) start--;
  const whole = declared[start] === 0 && live[start] ? false : declared[start] !== undefined || (start === 1 ? !late : known(start - 1) && !noSales(start - 1));
  const from = whole ? qStart(Y, start) : live[start];
  const to = end === last && !closed ? today : qEnd(Y, end);
  let revenue = 0;
  for (let q = start; q <= end; q++) revenue += totals(entries, { year: Y, q }).revenue;
  const first = elapsed.find(known);
  return {
    missing, late, run: { days: daysBetween(from, to), revenue },
    since: declared[first] !== undefined ? qStart(Y, first) : live[first],
  };
}

// La fotografia di un anno: cosa dice il libro, e cosa NON può dire.
//   status: "old"       prima del 2026: altre regole, niente verdetto
//           "empty"     nessun incasso in quell'anno
//           "crossed"   ricavi REGISTRATI oltre la soglia: è un fatto
//           "mayCross"  a questo ritmo la supererebbe: è una stima
//           "partial"   mancano mesi o trimestri: niente verdetto
//           "early"     primi giorni dell'anno: troppo presto
//           "under"     sotto soglia
//   projection: null quando non c'è ancora abbastanza per stimare.
export function yearPicture(entries, { year, now = new Date() } = {}) {
  const today = ymd(now), cur = +today.slice(0, 4);
  const Y = Number(year) || cur, closed = Y < cur;
  const { revenue, expenses, net } = totals(entries, { year: Y });
  const c = coverage(entries, Y, today);
  const partial = !!c.late || c.missing.length > 0;
  // il trimestre in cui il cumulato supera la soglia: da lì si dichiara
  let sum = 0, crossQ = 0;
  for (let q = 1; q <= 4 && !crossQ; q++) if ((sum += totals(entries, { year: Y, q }).revenue) > THRESHOLDS.taxFree) crossQ = q;
  const base = { year: Y, closed, revenue, expenses, net, crossQ, since: c.since, missing: c.missing, late: c.late, partial, today, limit: THRESHOLDS.taxFree };
  if (Y < FIRST_TAX_YEAR) return { ...base, projection: null, status: "old" };
  if (c.none || (!revenue && !closed)) return { ...base, projection: null, status: "empty" };

  const rate = c.run.days >= MIN_DAYS ? c.run.revenue / c.run.days : null;
  const left = Math.max(0, 365 - daysBetween(`${Y}-01-01`, today));
  const pace = closed && !partial ? revenue
    : rate === null ? null
    // con dei mesi mancanti si suppone che si vendesse anche lì: è un avviso
    : Math.round(partial ? Math.max(revenue, rate * 365) : revenue + rate * left);
  const status = revenue > THRESHOLDS.taxFree ? "crossed"
    : pace !== null && pace > THRESHOLDS.taxFree ? "mayCross"
    : partial ? "partial"
    : pace === null ? "early" : "under";
  return { ...base, projection: pace, status };
}

// Imposte di UN trimestre, metodo percentuale sui ricavi.
//   GTGT: su tutti i ricavi del trimestre.
//   TNCN: solo sulla parte dell'anno che supera la soglia (Luật 109/2025, điều
//         7), quindi serve sapere quanto si era incassato prima.
//   L'obbligo comincia dal trimestre in cui il ricavo cumulato supera la soglia
//   (NĐ 68/2026, điều 8): prima di quello `reached` è false e l'imposta è zero.
export function quarterlyTax(entries, categoryKey, { year, q, now = new Date() } = {}) {
  const cat = Object.hasOwn(CATEGORIES, categoryKey || "") ? CATEGORIES[categoryKey] : CATEGORIES.services_goods;
  const pic = yearPicture(entries, { year, now });
  const rates = { vat: cat.vat, pit: cat.pit };
  let before = 0;
  for (let i = 1; i < q; i++) before += totals(entries, { year: pic.year, q: i }).revenue;
  const revenue = totals(entries, { year: pic.year, q }).revenue;
  const over = (n) => Math.max(0, n - THRESHOLDS.taxFree);
  const reached = over(before + revenue) > 0;
  const none = { vat: 0, pit: 0, pitCut: 0, total: 0, exempt: !reached, rates, known: true, crossedHere: false, pic };
  if (!reached || pic.status === "old") return { ...none, known: pic.status !== "old" };

  // Contano i ricavi REGISTRATI: una stima oltre il tetto è un avviso, non un
  // motivo per tacere l'imposta.
  const annual = pic.revenue, cap = revenueMethodMax(pic.year);
  if (annual > cap) return { ...none, known: false };

  const pitFull = Math.round((over(before + revenue) - over(before)) * cat.pit);
  const pitCut = Math.round(pitFull * pitCutRate(pic.year, annual));
  const vat = Math.round(revenue * cat.vat);
  return { ...none, vat, pit: pitFull - pitCut, pitCut, total: vat + pitFull - pitCut,
    crossedHere: q > 1 && over(before) === 0, mayPassCap: (pic.projection ?? 0) > cap ? cap : 0 };
}

// Stato soglie per la dashboard ("ti stai avvicinando a…").
export function thresholdStatus(annual) {
  const bar = (limit) => ({ limit, pct: Math.min(1, annual / limit), crossed: annual > limit });
  return { projection: annual, taxFree: bar(THRESHOLDS.taxFree), eInvoice: bar(THRESHOLDS.eInvoice) };
}

// ---- Scadenze -------------------------------------------------------------------
// Ultimo giorno del mese dopo il trimestre (giorno 0 = ultimo del mese prima).
export const quarterDeadline = (year, q) => new Date(Date.UTC(year, q * 3 + 1, 0)).toISOString().slice(0, 10);
// Sotto soglia non c'è dichiarazione trimestrale: una comunicazione dei ricavi
// dell'anno, entro il 31 gennaio seguente.
export const noticeDeadline = (year) => `${Number(year) + 1}-01-31`;

// Il trimestre di cui OGGI ci si deve occupare: nel mese dopo la chiusura è
// quello chiuso, perché è quello in scadenza. A gennaio il Q4 dell'anno prima,
// non un Q1 vuoto.
export function duePeriod(now = new Date()) {
  const { year, month } = partsOf(now);
  const q = Math.floor((month - 1) / 3) + 1;
  if ((month - 1) % 3 !== 0) return { year, q };
  return q === 1 ? { year: year - 1, q: 4 } : { year, q: q - 1 };
}

// Il periodo da mostrare: quello in scadenza se il libro ne sa qualcosa,
// altrimenti quello corrente. A gennaio basta UNA voce dell'anno chiuso, anche
// senza Q4: la comunicazione o la dichiarazione è di quell'anno.
export function viewPeriod(entries, now = new Date()) {
  const due = duePeriod(now), { q, year } = quarterOf(now);
  const has = (y, k) => entries.some((e) => { const p = partsOf(e.date); return p && p.year === y && (!k || qOf(p.month) === k); });
  const old = due.year < year ? has(due.year) : has(due.year, due.q);
  return old || !has(year, q) ? due : { year, q };
}

export function nextDeadline(now = new Date()) {
  const { q, year } = duePeriod(now);
  return { quarter: `Q${q}/${year}`, deadline: quarterDeadline(year, q) };
}
