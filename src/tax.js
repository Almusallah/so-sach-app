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

// La fotografia di un anno: cosa dice il libro, e cosa NON può dire.
//   status: "empty"     nessuna voce in quell'anno
//           "crossed"   ricavi REGISTRATI oltre la soglia: è un fatto
//           "mayCross"  a questo ritmo la supererebbe: è una stima
//           "partial"   il libro comincia ad anno iniziato: niente verdetto
//           "early"     primi giorni dell'anno: troppo presto
//           "under"     sotto soglia
export function yearPicture(entries, { year, now = new Date() } = {}) {
  const today = ymd(now), cur = +today.slice(0, 4);
  const Y = Number(year) || cur;
  const closed = Y < cur;
  const { revenue, expenses, net } = totals(entries, { year: Y });
  // Un'apertura dichiarata ("khai") copre il suo trimestre dall'inizio.
  let since = null;
  for (const e of entries) {
    const p = partsOf(e.date);
    if (!p || p.year !== Y) continue;
    const from = e.provenance === "declared"
      ? `${Y}-${String(Math.floor((p.month - 1) / 3) * 3 + 1).padStart(2, "0")}-01` : ymd(e.date);
    if (!since || from < since) since = from;
  }
  const base = { year: Y, closed, revenue, expenses, net, since, limit: THRESHOLDS.taxFree };
  if (!since) return { ...base, days: 0, partial: false, projection: 0, status: "empty" };

  const partial = since > `${Y}-01-31`;
  const days = daysBetween(partial ? since : `${Y}-01-01`, closed ? `${Y}-12-31` : today);
  const pace = closed && !partial ? revenue
    : days >= MIN_DAYS ? Math.round((revenue / days) * 365) : null;
  const status = revenue > THRESHOLDS.taxFree ? "crossed"
    : pace !== null && pace > THRESHOLDS.taxFree ? "mayCross"
    : partial ? "partial"
    : pace === null ? "early" : "under";
  return { ...base, days, partial, projection: pace ?? revenue, pace, status };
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
  if (!reached) return none;

  // Contano i ricavi REGISTRATI: una stima oltre il tetto è un avviso, non un
  // motivo per tacere l'imposta.
  const annual = pic.revenue, cap = revenueMethodMax(pic.year);
  if (annual > cap) return { ...none, known: false };

  const pitFull = Math.round((over(before + revenue) - over(before)) * cat.pit);
  const pitCut = Math.round(pitFull * pitCutRate(pic.year, annual));
  const vat = Math.round(revenue * cat.vat);
  return { ...none, vat, pit: pitFull - pitCut, pitCut, total: vat + pitFull - pitCut,
    crossedHere: q > 1 && over(before) === 0, mayPassCap: (pic.pace ?? 0) > cap ? cap : 0 };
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

export function nextDeadline(now = new Date()) {
  const { q, year } = duePeriod(now);
  return { quarter: `Q${q}/${year}`, deadline: quarterDeadline(year, q) };
}
