// ============================================================================
//  Sổ Sạch — test unitari. `npm test`.
//  Coprono ciò che, sbagliato, produce una DICHIARAZIONE sbagliata: date,
//  importi, trimestri, aliquote. Non l'estetica.
// ============================================================================
import { test } from "node:test";
import assert from "node:assert/strict";

import { todayVN, realDate, normalizeReceiptDate, addDaysVN } from "../src/vndate.js";
import { validate, parseVndAmount } from "../src/extract.js";
import { parseMoneyCommand, parseAmount } from "../src/amount.js";
import { totals, quarterOf, quarterlyTax, projectAnnual, yearPicture, thresholdStatus, nextDeadline, duePeriod, CATEGORIES } from "../src/tax.js";
import { sosachScore } from "../src/score.js";

// ---- Fuso orario ------------------------------------------------------------
test("todayVN: mezzanotte e mezza a Saigon è ancora il giorno DOPO in UTC", () => {
  // 2026-01-01T17:30:00Z = 2026-01-02 00:30 ICT → per il quán è già il 2.
  assert.equal(todayVN(new Date("2026-01-01T17:30:00Z")), "2026-01-02");
  // Il caso che sposta di TRIMESTRE: 31/03 17:30Z = 01/04 ICT → Q2, non Q1.
  assert.equal(todayVN(new Date("2026-03-31T17:30:00Z")), "2026-04-01");
  // Mezzogiorno UTC non è ambiguo.
  assert.equal(todayVN(new Date("2026-08-19T05:46:00Z")), "2026-08-19");
});

test("realDate: rifiuta date che NON esistono (JS le fa scorrere in silenzio)", () => {
  assert.equal(realDate("2026-02-30"), null, "30 febbraio non esiste");
  assert.equal(realDate("2026-13-05"), null, "mese 13");
  assert.equal(realDate("2026-04-31"), null, "aprile ha 30 giorni");
  assert.equal(realDate("19/08/2026"), null, "non è ISO");
  assert.equal(realDate(""), null);
  assert.equal(realDate(null), null);
  assert.ok(realDate("2026-02-28"));
  assert.ok(realDate("2028-02-29"), "2028 è bisestile");
});

// ---- La data dello scontrino ------------------------------------------------
const TODAY = "2026-08-19";

test("normalizeReceiptDate: IL BUG JMART — 10/08 letto come 8 ottobre", () => {
  // Caso reale, primo scontrino vero (19/08/2026): il modello ha restituito
  // 2026-10-08 per uno scontrino stampato 10/08/2026.
  const r = normalizeReceiptDate("2026-10-08", TODAY);
  assert.equal(r.date, "2026-08-10");
  assert.equal(r.dateNote, "swapped");
});

test("normalizeReceiptDate: tabella", () => {
  const cases = [
    ["2026-08-19", "2026-08-19", null,      "oggi"],
    ["2026-08-01", "2026-08-01", null,      "passato recente"],
    ["2025-12-31", "2025-12-31", null,      "anno scorso, entro 2 anni"],
    ["2026-12-25", TODAY,        "guessed", "futuro non recuperabile (25 non è un mese)"],
    ["2026-09-01", "2026-01-09", "swapped", "futuro recuperabile scambiando"],
    ["2019-05-05", TODAY,        "guessed", "più vecchio di 2 anni"],
    ["not a date", TODAY,        "guessed", "spazzatura"],
    ["",           TODAY,        "guessed", "vuoto"],
    [null,         TODAY,        "guessed", "null"],
    ["2026-02-30", TODAY,        "guessed", "data inesistente"],
  ];
  for (const [raw, date, note, why] of cases) {
    const r = normalizeReceiptDate(raw, TODAY);
    assert.equal(r.date, date, `${why}: ${raw} → ${r.date}`);
    assert.equal(r.dateNote, note, `${why}: nota`);
  }
});

test("normalizeReceiptDate: non inventa MAI una data futura", () => {
  for (const raw of ["2027-01-01", "2026-10-08", "2099-12-31", "2026-12-25"]) {
    const { date } = normalizeReceiptDate(raw, TODAY);
    assert.ok(date <= TODAY, `${raw} → ${date} non deve essere futuro`);
  }
});

// ---- Validazione di ciò che torna dal modello --------------------------------
test("validate: una risposta buona passa e viene ripulita", () => {
  const v = validate({ type: "chi", amount: 30000, date: "2026-08-10",
    counterparty: "  JMART  ", description: " đậu phụ ", confidence: 0.91 }, TODAY);
  assert.deepEqual(v, { type: "chi", amount: 30000, date: "2026-08-10", dateNote: null,
    counterparty: "JMART", description: "đậu phụ", confidence: 0.91, engine: "claude" });
});

test("parseVndAmount: il punto in Việt Nam separa le MIGLIAIA, non i decimali", () => {
  const cases = [
    ["30.000",       30_000,    "il bug da 1000×: Number() darebbe 30"],
    ["1.234.567",    1_234_567, "gruppi multipli"],
    ["2.500.000đ",   2_500_000, "con simbolo di valuta"],
    ["30 000",       30_000,    "separato da spazio"],
    ["2500000 VND",  2_500_000, "con sigla"],
    ["30000.4",      30_000,    "i centesimi di đồng non esistono → scartati"],
    ["30.000,00",    30_000,    "decimale all'europea, scartato"],
    [30000,          30_000,    "già numero"],
    [30000.6,        30_001,    "numero arrotondato"],
  ];
  for (const [raw, want, why] of cases) {
    assert.equal(parseVndAmount(raw), want, `${why}: ${JSON.stringify(raw)}`);
  }
  for (const raw of ["", "abc", null, undefined, NaN]) {
    assert.ok(Number.isNaN(parseVndAmount(raw)), `${JSON.stringify(raw)} → NaN`);
  }
});

test("validate: importi impossibili FALLISCONO (niente voce inventata)", () => {
  for (const amount of [0, -5000, "abc", null, undefined, NaN, 1e11, Infinity, 30, 999]) {
    assert.throws(() => validate({ type: "chi", amount, date: TODAY }, TODAY),
      /bad amount/, `amount=${amount} deve lanciare`);
  }
});

test("validate: importi scritti come stringa vengono recuperati", () => {
  assert.equal(validate({ type: "chi", amount: "30.000", date: TODAY }, TODAY).amount, 30000);
  assert.equal(validate({ type: "thu", amount: "2500000đ", date: TODAY }, TODAY).amount, 2500000);
  assert.equal(validate({ type: "chi", amount: 30000.4, date: TODAY }, TODAY).amount, 30000);
});

test("validate: lo scontrino JMART VERO del 19/08/2026, end-to-end", () => {
  // Ciò che il modello ha davvero restituito quel giorno, data futura inclusa.
  const v = validate({ type: "chi", amount: 30000, date: "2026-10-08",
    counterparty: "HE THỐNG SIÊU THỊ JMART", description: "Mua đậu phụ", confidence: 0.9 }, TODAY);
  assert.equal(v.amount, 30_000);
  assert.equal(v.date, "2026-08-10", "la data futura va corretta, non accettata");
  assert.equal(v.dateNote, "swapped", "e l'utente deve vederselo dire");
});

test("validate: tipo mancante o inventato FALLISCE", () => {
  for (const type of [undefined, null, "", "spesa", "expense", "THU", 1]) {
    assert.throws(() => validate({ type, amount: 1000, date: TODAY }, TODAY), /bad type/);
  }
});

test("validate: confidence fuori scala viene riportata dentro [0,1]", () => {
  assert.equal(validate({ type: "chi", amount: 50_000, confidence: 5 }, TODAY).confidence, 1);
  assert.equal(validate({ type: "chi", amount: 50_000, confidence: -2 }, TODAY).confidence, 0);
  assert.equal(validate({ type: "chi", amount: 50_000 }, TODAY).confidence, 0.6);
});

test("validate: campi testuali troncati (nessun campo illimitato nel libro)", () => {
  const v = validate({ type: "chi", amount: 50_000, counterparty: "x".repeat(500), description: "y".repeat(500) }, TODAY);
  assert.equal(v.counterparty.length, 120);
  assert.equal(v.description.length, 200);
});

// ---- Comandi in denaro (il fatturato scritto a mano) -------------------------
test("parseMoneyCommand: forme vietnamite", () => {
  const cases = [
    ["thu 2tr4",        { type: "thu", amount: 2_400_000 }],
    ["chi 500k",        { type: "chi", amount: 500_000 }],
    ["thu 2.400.000",   { type: "thu", amount: 2_400_000 }],
    ["thu 500 nghìn",   { type: "thu", amount: 500_000 }],
    ["bán 1tr2",        { type: "thu", amount: 1_200_000 }],
    ["mua 350k",        { type: "chi", amount: 350_000 }],
  ];
  for (const [raw, want] of cases) {
    const got = parseMoneyCommand(raw);
    assert.equal(got?.type, want.type, raw);
    assert.equal(got?.amount, want.amount, raw);
  }
});

test("parseMoneyCommand: un numero NUDO non viene mai indovinato", () => {
  const r = parseMoneyCommand("500k");
  assert.equal(r.needsType, true, "deve chiedere thu o chi");
  assert.equal(r.amount, 500_000);
});

// ---- #3: coda libera → descrizione, parole-data, gergo -----------------------
test("addDaysVN: ieri e l'altro ieri attraversano mese, trimestre e anno", () => {
  assert.equal(addDaysVN("2026-08-19", -1), "2026-08-18");
  assert.equal(addDaysVN("2026-04-01", -1), "2026-03-31", "confine di TRIMESTRE");
  assert.equal(addDaysVN("2026-01-01", -2), "2025-12-30", "confine di anno");
  assert.equal(addDaysVN("2026-03-01", -1), "2026-02-28", "febbraio non bisestile");
  assert.equal(addDaysVN("boh", -1), null, "spazzatura → null, mai una data inventata");
});

test("parseMoneyCommand: la coda libera diventa la DESCRIZIONE della voce", () => {
  const cases = [
    ["thu 2tr4 cà phê",        { type: "thu", amount: 2_400_000, description: "cà phê" }],
    ["chi 500k tiền điện",     { type: "chi", amount: 500_000, description: "tiền điện" }],
    ["thu 2 triệu 4 bán sáng", { type: "thu", amount: 2_400_000, description: "bán sáng" }],
    ["thu 2.400.000 khách đặt tiệc", { type: "thu", amount: 2_400_000, description: "khách đặt tiệc" }],
    ["mua 350k rau",           { type: "chi", amount: 350_000, description: "rau" }],
  ];
  for (const [raw, want] of cases) {
    const got = parseMoneyCommand(raw);
    assert.equal(got?.type, want.type, raw);
    assert.equal(got?.amount, want.amount, raw);
    assert.equal(got?.description, want.description, raw);
  }
  // senza coda: nessuna descrizione nel risultato (il default lo mette il bot)
  assert.equal(parseMoneyCommand("thu 2tr4").description, undefined);
  // la descrizione è troncata a 200 come ogni campo del libro
  assert.equal(parseMoneyCommand("thu 500k " + "x".repeat(300)).description.length, 200);
});

test("parseMoneyCommand: hôm qua / hôm kia — ieri VIETNAMITA, non del server", () => {
  const today = "2026-04-01";   // il caso che sposta di TRIMESTRE
  const cases = [
    ["thu 2tr4 hôm qua",  { amount: 2_400_000, date: "2026-03-31" }],
    ["thu hôm qua 2tr4",  { amount: 2_400_000, date: "2026-03-31" }, "parola-data prima dell'importo"],
    ["chi 500k hôm kia",  { amount: 500_000, date: "2026-03-30" }],
    ["thu 2tr4 hom qua",  { amount: 2_400_000, date: "2026-03-31" }, "senza diacritici"],
    ["thu 2tr4 cà phê hôm qua", { amount: 2_400_000, date: "2026-03-31", description: "cà phê" }],
  ];
  for (const [raw, want, why] of cases) {
    const got = parseMoneyCommand(raw, { today });
    assert.equal(got?.amount, want.amount, `${why || ""} ${raw}`);
    assert.equal(got?.date, want.date, `${why || ""} ${raw}`);
    if (want.description) assert.equal(got?.description, want.description, raw);
  }
  // senza parola-data il campo date NON esiste: la sceglie il bot (todayVN)
  assert.equal(parseMoneyCommand("thu 2tr4", { today }).date, undefined);
});

test("parseAmount: gergo verificato — chai/củ = triệu, lít = trăm nghìn", () => {
  assert.equal(parseAmount("2 chai"), 2_000_000);
  assert.equal(parseAmount("2 củ"), 2_000_000);
  assert.equal(parseAmount("1 lít"), 100_000);
  assert.equal(parseAmount("2 lit"), 200_000, "senza diacritici");
  assert.equal(parseAmount("1,5 lít"), 150_000);
  // "xị" NON produce mai un importo: la conversione cambia per regione
  assert.equal(parseAmount("2 xị"), null);
  assert.equal(parseAmount("2 xi"), null);
});

test('parseMoneyCommand: "thu 2 chai" registra 2 triệu, gergo + data ok', () => {
  const got = parseMoneyCommand("thu 2 chai", { today: "2026-08-19" });
  assert.equal(got.type, "thu");
  assert.equal(got.amount, 2_000_000);
  const withDate = parseMoneyCommand("thu 2 chai hôm qua", { today: "2026-08-19" });
  assert.equal(withDate.amount, 2_000_000);
  assert.equal(withDate.date, "2026-08-18");
});

test('parseMoneyCommand: "xị" è ambiguo per regione → domanda, MAI una voce', () => {
  // Le fonti (fptshop, thuthuatphanmem, 22/08/2026) danno 1 xị = 10 nghìn ma
  // segnalano conversioni diverse per zona: in un registro fiscale non si
  // indovina — needsAmount + ambiguousUnit, il bot chiede il numero esatto.
  const got = parseMoneyCommand("thu 2 xị");
  assert.equal(got.type, "thu");
  assert.equal(got.needsAmount, true);
  assert.equal(got.ambiguousUnit, "xị");
  assert.equal(got.amount, undefined, "nessun importo indovinato");
});

test("parseMoneyCommand: gergo-CONTENITORE con merce dietro NON si registra", () => {
  // "chi 2 chai nước" = due bottiglie d'acqua, non 2 triệu; idem "2 lít xăng".
  // Meglio la domanda mirata di una voce da milioni inventata.
  for (const raw of ["chi 2 chai nước", "thu 2 chai bia", "chi 2 lít xăng", "chi 5 củ khoai"]) {
    const got = parseMoneyCommand(raw);
    assert.equal(got?.needsAmount, true, raw);
    assert.equal(got?.amount, undefined, raw);
  }
});

test("parseMoneyCommand: prefisso THU/CHI + importo illeggibile → needsAmount, mai null", () => {
  for (const raw of ["thu", "chi", "thu abc", "chi nhiều lắm", "thu 25 khách"]) {
    const got = parseMoneyCommand(raw);
    assert.equal(got?.needsAmount, true, raw);
  }
  assert.equal(parseMoneyCommand("thu").type, "thu");
  assert.equal(parseMoneyCommand("chi").type, "chi");
  // "chiều nay bán chậm" è conversazione, NON un comando chi ("chi" + "ều"):
  // il \b ASCII-only agganciava anche questo — il lookahead no.
  assert.equal(parseMoneyCommand("chiều nay bán chậm"), null);
  // e un numero nudo con coda libera resta fuori dal parser (va al router)
  assert.equal(parseMoneyCommand("3 người tới quán"), null);
});

// ---- Motore fiscale ---------------------------------------------------------
const q = (year, m, d) => `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

test("totals: filtra per anno e trimestre", () => {
  const es = [
    { type: "thu", amount: 100, date: q(2026, 1, 15) },  // Q1
    { type: "thu", amount: 200, date: q(2026, 4, 1) },   // Q2
    { type: "chi", amount:  50, date: q(2026, 4, 20) },  // Q2
    { type: "thu", amount: 999, date: q(2025, 4, 1) },   // altro anno
  ];
  assert.deepEqual(totals(es, { year: 2026 }), { revenue: 300, expenses: 50, net: 250 });
  assert.deepEqual(totals(es, { year: 2026, q: 2 }), { revenue: 200, expenses: 50, net: 150 });
  assert.deepEqual(totals(es, { year: 2026, q: 1 }), { revenue: 100, expenses: 0, net: 100 });
});

test("quarterOf: i confini di trimestre", () => {
  assert.equal(quarterOf(new Date("2026-03-31T12:00:00Z")).label, "Q1/2026");
  assert.equal(quarterOf(new Date("2026-04-01T12:00:00Z")).label, "Q2/2026");
  assert.equal(quarterOf(new Date("2026-12-31T12:00:00Z")).label, "Q4/2026");
});

// Un libro con lo stesso incasso ogni mese dell'anno.
const steady = (year, perMonth, months = 12) => Array.from({ length: months }, (_, i) => (
  { id: `s${year}-${i}`, type: "thu", amount: perMonth, date: q(year, i + 1, 15), provenance: "photo" }));
const JAN5 = new Date("2027-01-05T03:00:00Z");

test("quarterlyTax: aliquote per le tre categorie, sul trimestre oltre soglia", () => {
  const es = steady(2026, 200_000_000);              // 2,4 tỷ: nel Q4 si è già oltre 1 tỷ
  const of = (cat) => (({ vat, pit, pitCut, total }) => ({ vat, pit, pitCut, total }))(quarterlyTax(es, cat, { year: 2026, q: 4, now: JAN5 }));
  assert.deepEqual(of("distribution"), { vat: 6_000_000, pit: 2_100_000, pitCut: 900_000, total: 8_100_000 });      // 1% + 0,5% -30%
  assert.deepEqual(of("services_goods"), { vat: 18_000_000, pit: 6_300_000, pitCut: 2_700_000, total: 24_300_000 }); // 3% + 1,5% -30%
  assert.deepEqual(of("services"), { vat: 30_000_000, pit: 8_400_000, pitCut: 3_600_000, total: 38_400_000 });       // 5% + 2% -30%
});

test("quarterlyTax: la TNCN dell'anno è solo sulla parte oltre 1 tỷ", () => {
  // 1,5 tỷ: base TNCN 500 triệu × 1,5% = 7,5 triệu, meno il 30% = 5,25 triệu.
  const es = steady(2026, 125_000_000);
  const qs = [1, 2, 3, 4].map((n) => quarterlyTax(es, "services_goods", { year: 2026, q: n, now: JAN5 }));
  assert.equal(qs.reduce((a, x) => a + x.pit, 0), 5_250_000);
  assert.deepEqual(qs.map((x) => x.exempt), [true, true, false, false], "l'obbligo parte dal trimestre che supera la soglia");
  assert.deepEqual(qs.map((x) => x.crossedHere), [false, false, true, false]);
});

test("soglia: 1 tỷ esatto è ancora esente, un đồng in più no", () => {
  const one = (amount) => quarterlyTax([{ type: "thu", amount, date: "2026-02-01" }], "services", { year: 2026, q: 1, now: JAN5 });
  assert.equal(one(1_000_000_000).exempt, true);
  assert.equal(one(1_000_000_001).exempt, false);
  assert.equal(thresholdStatus(1_000_000_000).taxFree.crossed, false);
});

test("oltre il tetto del metodo a percentuale non si inventa un'imposta", () => {
  const t26 = quarterlyTax(steady(2026, 300_000_000), "services_goods", { year: 2026, q: 4, now: JAN5 });
  assert.deepEqual([t26.known, t26.total], [false, 0], "3,6 tỷ nel 2026");
  const t27 = quarterlyTax(steady(2027, 300_000_000), "services_goods", { year: 2027, q: 4, now: new Date("2028-01-05T03:00:00Z") });
  assert.equal(t27.known, true, "dal 2027 il tetto è 10 tỷ");
});

test("quarterlyTax: categoria sconosciuta ricade su ăn uống, non su zero", () => {
  for (const cat of ["inventata", undefined, "toString"])
    assert.equal(quarterlyTax([], cat, { year: 2026, q: 1, now: JAN5 }).rates.vat, CATEGORIES.services_goods.vat);
});

// ---- Capodanno: il giorno in cui un prodotto fiscale si rompe ---------------
test("yearPicture: il 1° gennaio un incasso NON supera la soglia", () => {
  const p = yearPicture([{ type: "thu", amount: 3_000_000, date: "2027-01-01" }], { now: new Date("2027-01-01T03:00:00Z") });
  assert.equal(p.status, "early");
  assert.ok(p.projection < 1_000_000_000);
});

test("yearPicture: un anno chiuso vale quello che ha, senza proiezioni", () => {
  const p = yearPicture(steady(2026, 39_000_000), { year: 2026, now: JAN5 });
  assert.deepEqual([p.status, p.projection, p.revenue], ["under", 468_000_000, 468_000_000]);
});

test("yearPicture: libro vuoto, iniziato tardi, oltre soglia, avviato a superarla", () => {
  const dec29 = new Date("2026-12-29T03:00:00Z"), aug = new Date("2026-08-19T03:00:00Z");
  assert.equal(yearPicture([], { now: dec29 }).status, "empty");
  assert.equal(yearPicture([{ type: "thu", amount: 145_000_000, date: "2026-12-01" }], { now: dec29 }).status, "partial");
  assert.equal(yearPicture([{ type: "thu", amount: 1_200_000_000, date: "2026-08-10" }], { now: aug }).status, "crossed");
  assert.equal(yearPicture(steady(2026, 100_000_000, 8), { now: aug }).status, "mayCross");
});

test("duePeriod: nel mese dopo la chiusura si guarda il trimestre chiuso", () => {
  const at = (d) => (({ year, q }) => `${q}/${year}`)(duePeriod(new Date(d + "T03:00:00Z")));
  assert.deepEqual(["2026-12-31", "2027-01-01", "2027-01-31", "2027-02-01", "2027-04-10", "2027-05-01"].map(at),
    ["4/2026", "4/2026", "4/2026", "1/2027", "1/2027", "2/2027"]);
  assert.equal(at("2026-12-31") === "4/2026" && duePeriod(new Date("2026-12-31T18:00:00Z")).year, 2026, "mezzanotte di Saigon");
});

test("projectAnnual + thresholdStatus: chi supera il miliardo viene visto", () => {
  const now = new Date("2026-07-02T00:00:00Z"); // ~metà anno
  const proj = projectAnnual(600_000_000, now);
  assert.ok(proj > 1_100_000_000 && proj < 1_300_000_000, `proiezione ${proj}`);
  assert.equal(thresholdStatus(proj).taxFree.crossed, true);
  assert.equal(thresholdStatus(proj).eInvoice.crossed, true);
});

test("nextDeadline: ultimo giorno del mese successivo al trimestre", () => {
  assert.deepEqual(nextDeadline(new Date("2026-08-19T00:00:00Z")),
    { quarter: "Q3/2026", deadline: "2026-10-31" });
  assert.deepEqual(nextDeadline(new Date("2027-01-15T00:00:00Z")),
    { quarter: "Q4/2026", deadline: "2027-01-31" });
  assert.deepEqual(nextDeadline(new Date("2026-02-10T00:00:00Z")),
    { quarter: "Q1/2026", deadline: "2026-04-30" });
});

// ---- Punteggio --------------------------------------------------------------
test("sosachScore: a Capodanno un anno di libro ben tenuto non torna a zero", () => {
  const es = steady(2026, 40_000_000);
  const book = { entries: es, profile: { category: "services_goods" } };
  const dec = sosachScore(book, new Date("2026-12-31T03:00:00Z")).score, jan = sosachScore(book, new Date("2027-01-01T03:00:00Z")).score;
  assert.ok(Math.abs(dec - jan) <= 3, `${dec} → ${jan}`);
});

test("sosachScore: un libro vuoto non prende un bel voto", () => {
  const s = sosachScore({ entries: [], profile: {} });
  assert.ok(s.score <= 25, `libro vuoto = ${s.score}`);
});

test("sosachScore: resta dentro 0-100 e ha una lettera", () => {
  const entries = [];
  for (let i = 0; i < 120; i++) {
    entries.push({ type: i % 4 ? "thu" : "chi", amount: 100_000 + i * 1000,
      date: new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10),
      description: "test" });
  }
  const s = sosachScore({ entries, profile: { category: "services_goods" } }, new Date("2026-08-19T00:00:00Z"));
  assert.ok(s.score >= 0 && s.score <= 100);
  assert.ok(["A", "B", "C", "D"].includes(s.grade));
});

// ---- Số dư đầu kỳ (chi arriva a metà anno) ----------------------------------
import { applyOpening, openingOf, openingDate, declaredRevenue, latestCorrectable } from "../src/opening.js";

const freshBook = () => ({ profile: { category: "services_goods" }, entries: [] });

test("openingDate: trimestri chiusi al loro ultimo giorno, quello in corso a oggi", () => {
  assert.equal(openingDate(2026, 1, TODAY), "2026-03-31");
  assert.equal(openingDate(2026, 2, TODAY), "2026-06-30");
  assert.equal(openingDate(2026, 3, TODAY), TODAY, "Q3 è in corso il 19/08 → oggi, non 30/09 (sarebbe futuro)");
  assert.equal(openingDate(2026, 4, TODAY), null, "Q4 non è ancora cominciato");
  assert.equal(openingDate(2025, 4, TODAY), "2025-12-31", "anno chiuso → fine trimestre");
});

test("applyOpening: IL BUG — chi si iscrive ad agosto non deve risultare esente", () => {
  // Quán da 120 triệu/mese = 1,44 tỷ l'anno: SOPRA la soglia del miliardo.
  const perMonth = 120_000_000;
  const b = freshBook();
  // Un mese di registrazioni vere, tutto il resto in bianco.
  for (let d = 0; d < 25; d++) {
    b.entries.push({ id: "e" + d, type: "thu", amount: Math.round(perMonth / 25),
      date: `2026-08-${String(d + 1).padStart(2, "0")}`, provenance: "photo" });
  }
  const now = new Date("2026-08-19T00:00:00Z");
  const before = projectAnnual(totals(b.entries, { year: 2026 }).revenue, now);
  assert.ok(before < 1_000_000_000, `senza apertura proietta ${before} → dice esente`);

  applyOpening(b, { year: 2026, quarters: {
    1: { revenue: perMonth * 3 }, 2: { revenue: perMonth * 3 }, 3: { revenue: perMonth } } }, TODAY);

  const after = projectAnnual(totals(b.entries, { year: 2026 }).revenue, now);
  assert.ok(after > 1_000_000_000, `con l'apertura proietta ${after} → correttamente NON esente`);
  assert.equal(thresholdStatus(after).taxFree.crossed, true);
});

test("applyOpening: le cifre finiscono nel trimestre giusto", () => {
  const b = freshBook();
  applyOpening(b, { year: 2026, quarters: { 1: { revenue: 100 }, 2: { revenue: 200 }, 3: { revenue: 300 } } }, TODAY);
  assert.equal(totals(b.entries, { year: 2026, q: 1 }).revenue, 100);
  assert.equal(totals(b.entries, { year: 2026, q: 2 }).revenue, 200);
  assert.equal(totals(b.entries, { year: 2026, q: 3 }).revenue, 300);
});

test("applyOpening: SOSTITUISCE, non accumula — e non tocca gli altri trimestri", () => {
  const b = freshBook();
  applyOpening(b, { year: 2026, quarters: { 1: { revenue: 100 }, 2: { revenue: 200 } } }, TODAY);
  applyOpening(b, { year: 2026, quarters: { 2: { revenue: 999 } } }, TODAY);
  assert.equal(totals(b.entries, { year: 2026, q: 2 }).revenue, 999, "Q2 corretto, non 200+999");
  assert.equal(totals(b.entries, { year: 2026, q: 1 }).revenue, 100, "Q1 dichiarato prima resta");
});

test("applyOpening: 0 su un trimestre passato vuol dire «non vendevo», vuoto non tocca niente", () => {
  const b = freshBook();
  applyOpening(b, { year: 2026, quarters: { 1: { revenue: 100, expenses: 50 } } }, TODAY);
  assert.equal(b.entries.length, 2);
  applyOpening(b, { year: 2026, quarters: { 1: { revenue: 0, expenses: 0 } } }, TODAY);
  assert.deepEqual(b.entries.map((e) => [e.type, e.amount]), [["thu", 0]]);
  assert.equal(openingOf(b, 2026)[1].noSales, true);
});

test("applyOpening: prima del 2026 valevano altre regole, si rifiuta", () => {
  const b = freshBook(), out = applyOpening(b, { year: 2025, quarters: { 1: { revenue: 90_000_000 } } }, TODAY);
  assert.deepEqual([out.old, b.entries.length], [true, 0]);
});

test("applyOpening: un trimestre futuro viene rifiutato E segnalato, mai ignorato", () => {
  const b = freshBook();
  const out = applyOpening(b, { year: 2026, quarters: { 4: { revenue: 500 } } }, TODAY);
  assert.equal(out.entries, 0);
  assert.deepEqual(out.skipped, [{ q: 4, why: "quarter is in the future" }]);
});

test("applyOpening: anno assurdo → errore, non un libro corrotto", () => {
  for (const year of [2030, 1999, "abc", null, 20.5]) {
    assert.ok(applyOpening(freshBook(), { year, quarters: { 1: { revenue: 1 } } }, TODAY).error, `year=${year}`);
  }
});

test("le aperture sono 'declared' e NON fanno punteggio", () => {
  const b = freshBook();
  applyOpening(b, { year: 2026, quarters: {
    1: { revenue: 500_000_000 }, 2: { revenue: 500_000_000 } } }, TODAY);
  assert.ok(b.entries.every((e) => e.provenance === "declared" && e.source === "opening"));
  const s = sosachScore(b, new Date("2026-08-19T00:00:00Z"));
  assert.ok(s.score <= 25, `un anno dichiarato non compra un punteggio: ${s.score}`);
});

test("il punteggio guarda solo le voci con prova", () => {
  const withProof = freshBook(), declaredOnly = freshBook();
  for (let d = 0; d < 60; d++) {
    const date = new Date(Date.UTC(2026, 5, 1) + d * 86400000).toISOString().slice(0, 10);
    withProof.entries.push({ id: "p" + d, type: d % 4 ? "thu" : "chi", amount: 500_000, date,
      counterparty: "Khách lẻ", description: "Bán hàng", provenance: "photo" });
  }
  applyOpening(declaredOnly, { year: 2026, quarters: { 1: { revenue: 1_000_000_000 } } }, TODAY);
  const now = new Date("2026-08-19T00:00:00Z");
  assert.ok(sosachScore(withProof, now).score > sosachScore(declaredOnly, now).score + 30,
    "chi documenta deve staccare nettamente chi dichiara");
});

test("openingOf: rilegge quello che c'è, per ri-mostrarlo nel form", () => {
  const b = freshBook();
  applyOpening(b, { year: 2026, quarters: { 1: { revenue: 100, expenses: 40 }, 2: { revenue: 200 } } }, TODAY);
  assert.deepEqual(openingOf(b, 2026), { 1: { revenue: 100, expenses: 40 }, 2: { revenue: 200, expenses: 0 } });
  assert.deepEqual(openingOf(b, 2025), {}, "un altro anno non si mescola");
});

test("declaredRevenue: la tờ khai sa dire quanta parte non ha una foto dietro", () => {
  const b = freshBook();
  applyOpening(b, { year: 2026, quarters: { 3: { revenue: 300 } } }, TODAY);
  b.entries.push({ id: "x", type: "thu", amount: 700, date: TODAY, provenance: "photo" });
  assert.equal(totals(b.entries, { year: 2026, q: 3 }).revenue, 1000);
  assert.equal(declaredRevenue(b.entries, { year: 2026, q: 3 }), 300);
});

// ---- Comandi del bot --------------------------------------------------------
import { readFileSync } from "node:fs";
import { TERMS_VERSION } from "../src/terms.js";
import { matchCommand, normalize, menuText, COMMANDS, parseKhaiCommand, parsePeriod } from "../src/commands.js";
import { buildDeclaration, deadlineFor, taxStatus } from "../src/declaration.js";
import { formatQuarterMessage, formatEntryMessage, vnDate } from "../src/zalo.js";

test("matchCommand: i vietnamiti scrivono spesso senza segni diacritici", () => {
  for (const t of ["sổ", "SỔ", "so", " Sô ", "Sổ Sạch", "tổng kết"]) assert.equal(matchCommand(t), "year", t);
  for (const t of ["quý", "QUY", "quy", "Quý này", "thuế"]) assert.equal(matchCommand(t), "quarter", t);
  for (const t of ["menu", "giúp", "GIUP", "help", "?", "hướng dẫn", "làm gì"]) assert.equal(matchCommand(t), "menu", t);
});

test("matchCommand: non intercetta ciò che non è un comando", () => {
  for (const t of ["thu 2tr4", "chi 500k", "xin chào", "", "  ", "A1B2C3", "500000"])
    assert.equal(matchCommand(t), null, JSON.stringify(t));
});

// ---- #2: i pulsanti del Thanh menu OA mandano l'ETICHETTA, emoji compresa --
test("matchCommand: le TRE etichette verbatim dei pulsanti OA instradano giuste", () => {
  // Etichette esatte configurate nell'OA Manager — il momento-star della demo
  // è un tap su uno di questi tre pulsanti.
  assert.equal(matchCommand("📊 Quý này"), "quarter", "pulsante quý");
  assert.equal(matchCommand("📒 Sổ năm nay"), "year", "pulsante sổ");
  assert.equal(matchCommand("📋 Hướng dẫn"), "menu", "pulsante hướng dẫn");
});

test("normalize: spoglia emoji e punteggiatura di contorno, mai l'interno", () => {
  assert.equal(normalize("📊 Quý này"), "quy nay");
  assert.equal(normalize("✏️ sửa"), "sua", "emoji con selettore di variante");
  assert.equal(normalize('"menu"'), "menu", "virgolette");
  assert.equal(normalize("quý?"), "quy", "punteggiatura in coda");
  assert.equal(normalize("sổ sách"), "so sach", "lo spazio interno resta");
  // e se lo strip svuoterebbe tutto, resta l'originale: "?" è un alias del menu
  assert.equal(normalize("?"), "?");
  assert.equal(matchCommand("?"), "menu");
  assert.equal(matchCommand("menu!"), "menu", "esclamativo in coda");
});

test("il menu elenca DAVVERO ogni comando esistente", () => {
  // La regressione da evitare: il testo di aiuto che promette qualcosa che il
  // router non fa (prometteva "tổng kết tháng" e restituiva l'anno).
  const txt = menuText();
  for (const c of COMMANDS) assert.ok(txt.includes(c.label_vi), `manca dal menu: ${c.key}`);
  assert.ok(txt.includes('"quý"') && txt.includes('"sổ"') && txt.includes('"menu"'));
  // I due comandi nati dai difetti di agosto 2026: "sửa" era promesso in ogni
  // conferma e assente dal menu, "khai" non esisteva affatto su Zalo.
  assert.ok(txt.includes('"sửa"'), "il menu deve promettere sửa");
  assert.ok(txt.includes('"khai"'), "il menu deve promettere khai");
});

test("nessun testo del bot promette più un totale MENSILE", () => {
  const entry = { type: "chi", amount: 30000, date: "2026-08-10", counterparty: "JMART", description: "x" };
  for (const t of [menuText(), formatEntryMessage(entry)]) {
    assert.ok(!/tổng kết tháng/i.test(t), "promette ancora il mese: " + t.slice(0, 60));
  }
});

test("vnDate: le date si mostrano all'italiana/vietnamita, non in ISO", () => {
  assert.equal(vnDate("2026-10-31"), "31/10/2026");
  assert.equal(vnDate("2026-01-05"), "05/01/2026");
  assert.equal(vnDate("boh"), "boh");
});

test("deadlineFor: ogni trimestre, non solo quello in corso", () => {
  assert.equal(deadlineFor(2026, 1), "2026-04-30");
  assert.equal(deadlineFor(2026, 2), "2026-07-31");
  assert.equal(deadlineFor(2026, 3), "2026-10-31");
  assert.equal(deadlineFor(2026, 4), "2027-01-31", "il Q4 scade a gennaio dell'anno dopo");
});

test('il comando "quý" risponde con quello che serve per depositare', () => {
  const book = { profile: { name: "Quán Cô Ba", category: "services_goods", categoryAt: "2026-07-01" }, entries: [] };
  for (let d = 0; d < 40; d++) {
    book.entries.push({ id: "e" + d, type: "thu", amount: 30_000_000,
      date: `2026-07-${String((d % 30) + 1).padStart(2, "0")}`, provenance: "photo" });
  }
  const msg = formatQuarterMessage(buildDeclaration(book, { now: new Date("2026-08-19T00:00:00Z") }));
  assert.match(msg, /Quý 3\/2026/);
  assert.match(msg, /Thu:/);
  assert.match(msg, /Thuế tạm tính/, "sopra soglia → deve mostrare l'imposta");
  assert.match(msg, /GTGT 3%/);
  assert.match(msg, /TNCN 1,5%/, "virgola decimale, non punto");
  assert.match(msg, /31\/10\/2026/, "la scadenza in formato vietnamita");
  assert.match(msg, /kiểm tra lại trước khi nộp/, "la responsabilità resta di chi deposita");
});

test('"quý" sotto soglia: niente tờ khai trimestrale, una comunicazione entro il 31/01', () => {
  const book = { profile: { name: "Quán nhỏ", category: "services_goods" }, entries: steady(2026, 30_000_000, 8) };
  const msg = formatQuarterMessage(buildDeclaration(book, { now: new Date("2026-08-19T00:00:00Z") }));
  assert.match(msg, /không phải nộp tờ khai quý/);
  assert.match(msg, /01\/TKN-CNKD/);
  assert.match(msg, /31\/01\/2027/);
  assert.ok(!/vẫn phải nộp tờ khai|đã vượt|Thuế tạm tính|Hạn nộp tờ khai/i.test(msg), msg);
});

test("mai «đã vượt» su una stima, in nessuna lingua", () => {
  const book = { profile: { category: "services_goods" }, entries: steady(2026, 100_000_000, 8) };
  const d = buildDeclaration(book, { now: new Date("2026-08-19T00:00:00Z") });
  assert.equal(d.kind, "notice");
  assert.match(d.notes[0].vi, /có thể vượt 1 tỷ/);
  assert.ok(!/đã vượt/.test(JSON.stringify(d)));
});

test("anno oltre soglia, trimestre prima del superamento: nessuna imposta, nessuna scadenza", () => {
  const book = { profile: { category: "services_goods" }, entries: steady(2026, 125_000_000) };
  const d = buildDeclaration(book, { year: 2026, q: 1, now: JAN5 });
  assert.deepEqual([d.kind, d.taxKnown, d.due, d.total], ["quarterly", false, false, 0]);
  assert.ok(!/Hạn nộp|Thuế tạm tính/.test(formatQuarterMessage(d)));
});

test("la versione dei termini è la stessa nella pagina e nel codice", () => {
  const html = readFileSync(new URL("../public/dieu-khoan.html", import.meta.url), "utf8");
  assert.equal(html.split(TERMS_VERSION).length - 1, 2, "una volta in vietnamita, una in inglese");
});

test("parsePeriod: a gennaio si chiede l'anno scorso", () => {
  const jan = { year: 2027, q: 1 }, sep = { year: 2026, q: 3 };
  const y = (r) => r && (r.cmd === "year" ? `Y${r.year}` : `Q${r.q}/${r.year}`);
  for (const [raw, cur, want] of [["quý 4", jan, "Q4/2026"], ["quý 1", jan, "Q1/2027"], ["quý 4/2026", jan, "Q4/2026"], ["quy4 2026", jan, "Q4/2026"],
    ["quý trước", jan, "Q4/2026"], ["quý trước", sep, "Q2/2026"], ["q3", sep, "Q3/2026"], ["quarter 2", sep, "Q2/2026"],
    ["sổ 2026", jan, "Y2026"], ["sổ năm 2026", jan, "Y2026"], ["năm ngoái", jan, "Y2026"], ["year 2025", sep, "Y2025"],
    ["quý 5", jan, null], ["sổ", jan, null], ["thu 2026", jan, null], ["2026", jan, null]])
    assert.equal(y(parsePeriod(raw, cur)), want, raw);
});

test('"quý" dichiara quanta parte del ricavo è solo autodichiarata', () => {
  const book = { profile: { category: "services_goods" }, entries: [] };
  applyOpening(book, { year: 2026, quarters: { 3: { revenue: 200_000_000 } } }, TODAY);
  book.entries.push({ id: "p", type: "thu", amount: 50_000_000, date: "2026-08-01", provenance: "photo" });
  const msg = formatQuarterMessage(buildDeclaration(book, { now: new Date("2026-08-19T00:00:00Z") }));
  assert.match(msg, /tự khai, chưa có chứng từ/);
});

test("buildDeclaration: la rotta HTTP e il bot calcolano la stessa cosa", () => {
  // Non è un test cosmetico: due implementazioni della stessa dichiarazione
  // fiscale divergono, e l'hộ deposita cifre diverse a seconda di dove guarda.
  const book = { profile: { name: "X", category: "distribution" }, entries: [
    { id: "0", type: "thu", amount: 600_000_000, date: "2026-02-05", provenance: "photo" },
    { id: "1", type: "thu", amount: 900_000_000, date: "2026-07-05", provenance: "photo" },
    { id: "2", type: "chi", amount: 100_000_000, date: "2026-08-05", provenance: "photo" }] };
  const d = buildDeclaration(book, { year: 2026, q: 3, now: new Date("2026-08-19T00:00:00Z") });
  assert.equal(d.revenue, 900_000_000);
  assert.equal(d.expenses, 100_000_000);
  assert.equal(d.rates.vat, 0.01);
  assert.equal(d.vat, 9_000_000);
  assert.equal(d.pit, 1_750_000, "500 triệu oltre soglia × 0,5% − 30%");
  assert.equal(d.total, 10_750_000);
  assert.equal(d.deadline, "2026-10-31");
  assert.match(d.form, /BẢN NHÁP/);
});

// ---- "sửa": il comando promesso in ogni conferma e mai instradato -----------
test('matchCommand: "sửa"/"xoá" in ogni grafia arrivano al comando fix', () => {
  for (const t of ["sửa", "sua", "SỬA", " Sửa ", "xoá", "xóa", "xoa", "XOÁ", "sửa lại"])
    assert.equal(matchCommand(t), "fix", t);
});

test('"sửa" non seleziona MAI una voce dichiarata (apertura)', () => {
  const b = freshBook();
  applyOpening(b, { year: 2026, quarters: { 1: { revenue: 500_000_000 } } }, TODAY);
  // le aperture hanno createdAt = ADESSO, più recente di entrambe le voci
  // vere: se la selezione guardasse solo createdAt cancellerebbe un trimestre
  // intero di fatturato dichiarato.
  b.entries.push({ id: "a", type: "thu", amount: 1, date: TODAY, provenance: "photo", createdAt: "2026-08-19T01:00:00Z" });
  b.entries.push({ id: "b", type: "chi", amount: 2, date: TODAY, provenance: "manual", createdAt: "2026-08-19T02:00:00Z" });
  assert.equal(b.entries[latestCorrectable(b.entries)].id, "b", "vince il createdAt più recente NON dichiarato");
});

test('"sửa": solo aperture nel libro → niente da correggere (-1)', () => {
  const b = freshBook();
  applyOpening(b, { year: 2026, quarters: { 1: { revenue: 100 }, 2: { revenue: 200 } } }, TODAY);
  assert.equal(latestCorrectable(b.entries), -1);
  assert.equal(latestCorrectable([]), -1, "libro vuoto");
});

test('"sửa": senza createdAt decide l\'ordine di arrivo nel libro', () => {
  const entries = [
    { id: "x", type: "thu", amount: 1, date: TODAY, provenance: "photo" },
    { id: "y", type: "thu", amount: 2, date: TODAY, provenance: "photo" },
  ];
  assert.equal(entries[latestCorrectable(entries)].id, "y");
});

// ---- "khai": l'apertura di metà anno, da Zalo -------------------------------
test('matchCommand: "khai" instradato, anche maiuscolo', () => {
  for (const t of ["khai", "KHAI", " Khai "]) assert.equal(matchCommand(t), "khai", t);
});

test("parseKhaiCommand: sintassi completa, con e senza diacritici", () => {
  assert.deepEqual(parseKhaiCommand("khai quý 3 thu 360tr chi 90tr"),
    { q: 3, revenue: 360_000_000, expenses: 90_000_000, hasChi: true });
  assert.deepEqual(parseKhaiCommand("khai quy 1 thu 360.000.000"),
    { q: 1, revenue: 360_000_000, expenses: 0, hasChi: false });
  assert.deepEqual(parseKhaiCommand("KHAI  QUÝ 2  thu 1tr2  chi 500k"),
    { q: 2, revenue: 1_200_000, expenses: 500_000, hasChi: true });
});

test("parseKhaiCommand: lo 0 esplicito passa — nelle aperture 0 = cancella", () => {
  assert.deepEqual(parseKhaiCommand("khai quý 2 thu 0"),
    { q: 2, revenue: 0, expenses: 0, hasChi: false });
  assert.deepEqual(parseKhaiCommand("khai quý 2 thu 0 chi 0"),
    { q: 2, revenue: 0, expenses: 0, hasChi: true });
});

test("parseKhaiCommand: l'anno si può scrivere, ed è quello che serve a gennaio", () => {
  assert.deepEqual(parseKhaiCommand("khai quý 4/2026 thu 300tr"), { q: 4, year: 2026, revenue: 300_000_000, expenses: 0, hasChi: false });
  assert.equal(parseKhaiCommand("khai quý 4 năm 2026 thu 300tr chi 50tr").year, 2026);
});

test('parseKhaiCommand: "khai" nudo o illeggibile → help, mai un importo indovinato', () => {
  assert.deepEqual(parseKhaiCommand("khai"), { help: true });
  assert.deepEqual(parseKhaiCommand("khai quý 1"), { help: true });
  assert.deepEqual(parseKhaiCommand("khai quý 1 thu abc"), { help: true });
});

test("parseKhaiCommand: ciò che non è khai passa oltre", () => {
  // NB: "khải hoàn" normalizza in "khai hoan" e quindi riceve l'help — con i
  // diacritici rimossi khai e khải sono indistinguibili, ed è il male minore.
  for (const t of ["thu 2tr4", "sổ", "", null, "SUA123", "hôm nay khai trương"])
    assert.equal(parseKhaiCommand(t), null, JSON.stringify(t));
});

test("khai: il parser dei soldi NON deve poter rubare il comando", () => {
  // in server.js il ramo khai gira prima di parseMoneyCommand; questo test
  // difende il prerequisito: il parser khai riconosce la frase con le cifre.
  assert.ok(parseKhaiCommand("khai quý 1 thu 360tr"), "khai deve riconoscerla");
  assert.equal(parseMoneyCommand("khai"), null, "un khai nudo non è un importo");
});

test("khai: quý futuro e quý 5 rifiutati con il motivo, mai ignorati", () => {
  const b = freshBook();
  const k4 = parseKhaiCommand("khai quý 4 thu 100tr");   // TODAY è in Q3/2026
  const r4 = applyOpening(b, { year: 2026, quarters: { [k4.q]: { revenue: k4.revenue, expenses: k4.expenses } } }, TODAY);
  assert.equal(r4.entries, 0);
  assert.match(r4.skipped[0].why, /future/);
  const k5 = parseKhaiCommand("khai quý 5 thu 100tr");
  const r5 = applyOpening(b, { year: 2026, quarters: { [k5.q]: { revenue: k5.revenue, expenses: k5.expenses } } }, TODAY);
  assert.equal(r5.entries, 0);
  assert.match(r5.skipped[0].why, /1-4/);
  assert.equal(b.entries.length, 0, "un rifiuto non deve sporcare il libro");
});

// ---- Fuzzy matching: il typo da telefono non deve ricevere il menu ----------
import { matchCommandFuzzy, matchLangCommand } from "../src/commands.js";
import { formatYearMessage, formatLowConfidenceMessage } from "../src/zalo.js";
import { makePendingStore } from "../src/pending.js";

test("matchCommandFuzzy: tabella — distanza di edit ≤ 1, SOLO comandi di consultazione", () => {
  const cases = [
    // [input, atteso, perché]
    ["quyy",     "quarter", "lettera doppia"],
    ["menuu",    "menu",    "lettera doppia"],
    ["menw",     "menu",    "sostituzione"],
    ["suaa",     null,      "typo di 'sửa' — fix è DISTRUTTIVO, mai via fuzzy"],
    ["undoo",    null,      "typo di 'undo' — idem"],
    ["yearr",    "year",    "alias inglese con typo"],
    ["boook",    "year",    "book con lettera doppia"],
    ["khaii",    null,      "typo di 'khai' — sintassi fiscale, mai via fuzzy"],
    ["taxx",     "quarter", "alias tax con typo"],
    ["quarterr", "quarter", "8 lettere, 1 edit"],
    ["menu",     "menu",    "l'esatto passa anche dal fuzzy (distanza 0)"],
    ["sua la",   null,      "sua lai monco di 1 — fix, mai via fuzzy"],
    ["sooo",     null,      "distanza 2 da 'so' — niente indovinelli"],
    ["hepl",     null,      "trasposizione = distanza 2, fuori di proposito"],
    ["xin chao", null,      "testo libero"],
  ];
  for (const [raw, want, why] of cases) {
    assert.equal(matchCommandFuzzy(raw), want, `${why}: ${JSON.stringify(raw)}`);
  }
});

test("matchCommandFuzzy: MAI verso comandi distruttivi o di stato (fix/khai/lingua)", () => {
  // L'audit #9: "sea", "six", "spa", "sun", "sum" distano 1 edit da sua/fix —
  // un negozio che scrive il proprio mestiere ("spa") NON deve vedersi
  // cancellare l'ultima voce fiscale. E nessun typo deve cambiare lingua.
  for (const w of ["spa", "sea", "six", "sun", "sum", "sia", "sub", "fox", "sha",
                   "suaa", "xoaa", "undoo", "deletee", "fixx", "khaii", "englsh"]) {
    const got = matchCommandFuzzy(w);
    assert.ok(got !== "fix" && got !== "khai", `${w} → ${got} (mai fix/khai)`);
  }
  // e il comando esatto resta instradato: la sicurezza non spegne "sửa" vero
  assert.equal(matchCommand("sửa"), "fix");
  assert.equal(matchCommand("undo"), "fix");
  assert.equal(matchCommand("khai"), "khai");
});

test("matchCommandFuzzy: 'soa' ora va su year — fix non è più raggiungibile dal fuzzy", () => {
  // Prima era un pareggio a tre ("sua"/"xoa"/"so" → nessun match); con fix
  // fuori dal fuzzy resta solo "so", e "soa" è un typo plausibile di "sổ".
  assert.equal(matchCommandFuzzy("soa"), "year");
});

test("matchCommandFuzzy: parole vietnamite VERE non diventano mai comandi", () => {
  // Ognuna dista ≤ 1 edit da un comando (o vi arriva via normalize) ma è una
  // parola di conversazione: "của" che diventasse "sửa" CANCELLEREBBE una
  // voce del libro; "hai" riceverebbe la sintassi del tự khai. Le tre
  // sentinelle del rilascio: "quà", "sư", "mua".
  const words = [
    "quà", "quá", "qua", "sư", "mua",                    // sentinelle
    "của", "cua", "bữa", "vừa", "dưa", "đùa", "dừa",     // → sua/xoa (fix)
    "hoa", "toà", "xưa", "xoay",
    "thưa", "thua", "thế", "tài",                        // → thue/tax (quarter)
    "khi", "khá", "hai", "hài", "chai",                  // → khai
    "sao",                                               // → so (year)
  ];
  for (const w of words) {
    assert.equal(matchCommand(w), null, `exact: ${w}`);
    assert.equal(matchCommandFuzzy(w), null, `fuzzy: ${w}`);
  }
  // …e i typo veri sui comandi di CONSULTAZIONE continuano a passare: la
  // stop-list non spegne il fuzzy (fix/khai invece sono fuori per scelta, #9).
  assert.equal(matchCommandFuzzy("quyy"), "quarter");
  assert.equal(matchCommandFuzzy("menuu"), "menu");
  assert.equal(matchCommandFuzzy("yearr"), "year");
});

test("matchCommandFuzzy: i guardrail — soldi, cifre, codici, input corti", () => {
  const cases = [
    ["thu",    "una parola-denaro nuda non è un comando (dista 1 da 'thue')"],
    ["chi",    "idem"],
    ["mua",    "idem"],
    ["ban",    "idem"],
    ["500k",   "un importo non si fuzza mai"],
    ["2tr4",   "un importo non si fuzza mai"],
    ["13",     "dista 1 da 'q3' ma è un numero — mai"],
    ["130",    "qualunque cifra nell'input spegne il fuzzy"],
    ["q33",    "idem, anche vicino a 'q3'"],
    ["ABC123", "forma da codice di collegamento (6 alfanumerici)"],
    ["summry", "6 alfanumerici = potenziale codice, anche se pare 'summary'"],
    ["qu",     "sotto 3 caratteri un edit cambia mezza parola"],
    ["so",     "idem (l'esatto 'so' passa da matchCommand, non da qui)"],
    ["khai quy 1 thu 360tr", "gli argomenti di khai non si fuzzano (cifre)"],
    ["",       "vuoto"],
  ];
  for (const [raw, why] of cases) {
    assert.equal(matchCommandFuzzy(raw), null, `${why}: ${JSON.stringify(raw)}`);
  }
});

// ---- Alias inglesi nel registro ---------------------------------------------
test("matchCommand: gli alias inglesi arrivano allo stesso ramo", () => {
  for (const t of ["quarter", "QUARTER", "tax"]) assert.equal(matchCommand(t), "quarter", t);
  for (const t of ["year", "book", "summary", "Book "]) assert.equal(matchCommand(t), "year", t);
  for (const t of ["undo", "delete", "fix", "UNDO"]) assert.equal(matchCommand(t), "fix", t);
  for (const t of ["commands", "start", "help"]) assert.equal(matchCommand(t), "menu", t);
});

test("khai resta SOLO vietnamita: nessun alias inglese, per scelta fiscale", () => {
  const khai = COMMANDS.find((c) => c.key === "khai");
  assert.deepEqual(khai.match, ["khai"]);
  for (const t of ["declare", "opening", "backfill"]) {
    assert.equal(matchCommand(t), null, t);
    assert.equal(matchCommandFuzzy(t), null, t);
  }
});

// ---- Cambio lingua: esatto dopo normalize, MAI fuzzy ------------------------
test("matchLangCommand: le tre forme esatte, in ogni grafia", () => {
  for (const t of ["english", "English", " ENGLISH "]) assert.equal(matchLangCommand(t), "en", t);
  for (const t of ["tiếng việt", "tieng viet", "TIENG VIET", "Tiếng  Việt"]) assert.equal(matchLangCommand(t), "vi", t);
});

test("matchLangCommand: niente fuzzy — un typo NON cambia lingua", () => {
  for (const t of ["englsh", "englishh", "en", "vietnamese", "tieng", "viet", "", null])
    assert.equal(matchLangCommand(t), null, JSON.stringify(t));
});

// ---- Menu e messaggi in inglese: parità di contenuto, termini fiscali VN ----
test("menuText EN: elenca ogni comando e tiene i termini fiscali vietnamiti", () => {
  const txt = menuText({ lang: "en" });
  for (const c of COMMANDS) {
    assert.ok(c.label_en && c.desc_en, `comando senza etichetta EN: ${c.key}`);
    assert.ok(txt.includes(c.label_en), `manca dal menu EN: ${c.key}`);
  }
  assert.ok(txt.includes("tờ khai"), "il termine fiscale resta vietnamita");
  assert.ok(txt.includes('"tiếng việt"'), "il menu EN dice come tornare al vietnamita");
  // e la variante vietnamita non è cambiata
  assert.ok(menuText().includes('Gõ "sổ"'));
});

test("formatEntryMessage EN: nota sulla data e piè di pagina, come in VN", () => {
  const entry = { type: "chi", amount: 30000, date: "2026-08-10", counterparty: "JMART",
    description: "đậu phụ", dateNote: "guessed" };
  const en = formatEntryMessage(entry, "en");
  assert.match(en, /Recorded/);
  assert.match(en, /30\.000/, "formato importo vietnamita anche in EN");
  assert.match(en, /I couldn't read the date/, "l'avviso data DEVE esserci anche in EN");
  assert.match(en, /"undo"/, "il piè di pagina EN promette i comandi EN");
  assert.match(en, /"menu"/);
  const swapped = formatEntryMessage({ ...entry, dateNote: "swapped" }, "en");
  assert.match(swapped, /swapped/);
  // la variante vietnamita non è cambiata
  assert.match(formatEntryMessage(entry), /trả lời "sửa"/);
});

test("formatQuarterMessage EN: GTGT/TNCN/tờ khai restano vietnamiti", () => {
  const book = { profile: { name: "Quán Cô Ba", category: "services_goods", categoryAt: "2026-07-01" }, entries: [] };
  for (let d = 0; d < 40; d++) {
    book.entries.push({ id: "e" + d, type: "thu", amount: 30_000_000,
      date: `2026-07-${String((d % 30) + 1).padStart(2, "0")}`, provenance: "photo" });
  }
  const msg = formatQuarterMessage(buildDeclaration(book, { now: new Date("2026-08-19T00:00:00Z") }), "en");
  assert.match(msg, /Provisional tax/);
  assert.match(msg, /GTGT/, "il nome fiscale resta");
  assert.match(msg, /TNCN/, "il nome fiscale resta");
  assert.match(msg, /Hạn nộp tờ khai/, "la scadenza col suo nome vero");
  assert.match(msg, /you check it before filing/);
  assert.match(msg, /31\/10\/2026/);
});

test("formatQuarterMessage EN: sotto soglia, la comunicazione annuale e basta", () => {
  const book = { profile: { category: "services_goods" }, entries: steady(2026, 30_000_000, 8) };
  const msg = formatQuarterMessage(buildDeclaration(book, { now: new Date("2026-08-19T00:00:00Z") }), "en");
  assert.match(msg, /no quarterly tờ khai/);
  assert.match(msg, /01\/TKN-CNKD/);
  assert.ok(!/Provisional tax|STILL/.test(msg));
});

test("formatYearMessage: conti, stato e, a gennaio, i primi numeri dell'anno nuovo", () => {
  const es = [...steady(2026, 125_000_000), { type: "thu", amount: 3_000_000, date: "2027-01-02" }];
  const pic = yearPicture(es, { year: 2026, now: JAN5 }), next = yearPicture(es, { year: 2027, now: JAN5 });
  const vi = formatYearMessage(pic, "vi", next);
  assert.match(vi, /📒 Sổ năm 2026/);
  assert.match(vi, /1\.500\.000\.000đ, trên 1 tỷ: phải khai thuế theo quý/);
  assert.match(vi, /Năm 2027 đến nay: thu 3\.000\.000đ/);
  const en = formatYearMessage(pic, "en", next);
  assert.match(en, /Book 2026/);
  assert.match(en, /2027 so far/);
});

// ---- Estrazione a bassa confidenza: la proposta e la sua attesa -------------
test("formatLowConfidenceMessage: mostra la voce letta e le tre opzioni", () => {
  const entry = { type: "chi", amount: 30000, counterparty: "JMART", description: "đậu phụ", date: "2026-08-10" };
  const vi = formatLowConfidenceMessage(entry);
  assert.match(vi, /CHI 30\.000đ/);
  assert.match(vi, /JMART/);
  assert.match(vi, /10\/08\/2026/, "data in formato vietnamita");
  assert.match(vi, /Trả lời "1"/);
  assert.match(vi, /thu 2tr4/, "l'opzione 3 insegna la sintassi");
  assert.match(vi, /10 phút/, "dice quanto dura l'attesa");
  const en = formatLowConfidenceMessage(entry, "en");
  assert.match(en, /Reply "1"/);
  assert.match(en, /chi 500k/);
  assert.match(en, /10 minutes/);
});

test("pendingStore: put/take — una volta sola, poi sparita", () => {
  let t = 1_000_000;
  const s = makePendingStore({ ttlMs: 1000, now: () => t });
  s.put("u1", { amount: 42 });
  assert.equal(s.size(), 1);
  assert.deepEqual(s.take("u1"), { amount: 42 });
  assert.equal(s.take("u1"), null, "take consuma: la seconda lettura è vuota");
  assert.equal(s.size(), 0);
});

test("pendingStore: il TTL — al limite vale, oltre no", () => {
  let t = 0;
  const s = makePendingStore({ ttlMs: 1000, now: () => t });
  s.put("u1", "a");
  t = 1000;                                  // esattamente al TTL: ancora valida
  assert.equal(s.take("u1"), "a");
  s.put("u1", "b");
  t = 2001;                                  // oltre il TTL: scaduta
  assert.equal(s.take("u1"), null, "scaduta → null");
  assert.equal(s.size(), 0, "e comunque rimossa");
});

test("pendingStore: una nuova proposta SOSTITUISCE la precedente", () => {
  let t = 0;
  const s = makePendingStore({ ttlMs: 1000, now: () => t });
  s.put("u1", "vecchia");
  s.put("u1", "nuova");
  assert.equal(s.size(), 1, "mai due proposte in coda per lo stesso uid");
  assert.equal(s.take("u1"), "nuova");
});

test("pendingStore: la potatura tiene pulita la mappa (foto abbandonate)", () => {
  let t = 0;
  const s = makePendingStore({ ttlMs: 1000, now: () => t });
  s.put("u1", "a");
  s.put("u2", "b");
  t = 5000;                                  // entrambe scadute da un pezzo
  s.put("u3", "c");                          // il put successivo le spazza
  assert.equal(s.size(), 1, "restano solo le proposte vive");
  assert.equal(s.take("u3"), "c");
});

test("pendingStore: gli uid non si mescolano", () => {
  let t = 0;
  const s = makePendingStore({ ttlMs: 1000, now: () => t });
  s.put("u1", "mia");
  s.put("u2", "sua");
  assert.equal(s.take("u1"), "mia");
  assert.equal(s.take("u2"), "sua");
});

// ---- Claim token: l'onboarding Zalo-first → account (ONBOARDING_SPEC) -------
import {
  mintClaimToken, verifyClaimToken, hashClaimToken,
  makeMemoryClaimRegistry, claimCtaLine, claimReminderLine, claimPromptFor,
  makeClaimLinkSource,
} from "../src/claim.js";

const SECRET = "claim-test-secret";
const NOW = Date.parse("2026-08-21T00:00:00Z");
const H72 = 72 * 60 * 60 * 1000;

test("claim: mint → verify, roundtrip pulito", () => {
  const tok = mintClaimToken("zalo-abc-123", { secret: SECRET, now: NOW });
  assert.deepEqual(verifyClaimToken(tok, { secret: SECRET, now: NOW }), { zaloId: "zalo-abc-123" });
  // forma: base64url(payload).base64url(hmac) — niente "+", "/", "=" (va in URL)
  assert.match(tok, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
});

test("claim: scade a 72 ore — al limite vale, oltre no", () => {
  const tok = mintClaimToken("z1", { secret: SECRET, now: NOW });
  assert.deepEqual(verifyClaimToken(tok, { secret: SECRET, now: NOW + H72 }), { zaloId: "z1" },
    "esattamente alla scadenza è ancora valido (come il TTL del pendingStore)");
  assert.deepEqual(verifyClaimToken(tok, { secret: SECRET, now: NOW + H72 + 1 }), { error: "expired" });
});

test("claim: un carattere cambiato = invalid, in QUALUNQUE punto del token", () => {
  const tok = mintClaimToken("z1", { secret: SECRET, now: NOW });
  const [payload, mac] = tok.split(".");
  const flip = (s, i) => s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1);
  // un byte nel payload, un byte nella firma, firma di un altro segreto
  assert.deepEqual(verifyClaimToken(flip(payload, 3) + "." + mac, { secret: SECRET, now: NOW }), { error: "invalid" });
  assert.deepEqual(verifyClaimToken(payload + "." + flip(mac, 3), { secret: SECRET, now: NOW }), { error: "invalid" });
  assert.deepEqual(verifyClaimToken(tok, { secret: "altro-segreto", now: NOW }), { error: "invalid" });
});

test("claim: spazzatura e forme monche → invalid, mai un'eccezione", () => {
  for (const raw of ["", null, undefined, "abc", "a.b.c", ".", "x.", ".y", "not-a-token"]) {
    assert.deepEqual(verifyClaimToken(raw, { secret: SECRET, now: NOW }), { error: "invalid" }, JSON.stringify(raw));
  }
});

test("claim: monouso — consumato una volta, la seconda è 'used'", () => {
  const reg = makeMemoryClaimRegistry();
  const tok = mintClaimToken("z1", { secret: SECRET, now: NOW, registry: reg });
  const v = verifyClaimToken(tok, { secret: SECRET, now: NOW, registry: reg });
  assert.deepEqual(v, { zaloId: "z1" });
  reg.markUsed("z1", hashClaimToken(tok));
  assert.deepEqual(verifyClaimToken(tok, { secret: SECRET, now: NOW, registry: reg }), { error: "used" });
});

test("claim: UN token per uid — il re-mint invalida il precedente", () => {
  const reg = makeMemoryClaimRegistry();
  const t1 = mintClaimToken("z1", { secret: SECRET, now: NOW, registry: reg });
  const t2 = mintClaimToken("z1", { secret: SECRET, now: NOW + 1000, registry: reg });
  assert.deepEqual(verifyClaimToken(t1, { secret: SECRET, now: NOW + 2000, registry: reg }), { error: "invalid" },
    "il token vecchio muore al re-mint");
  assert.deepEqual(verifyClaimToken(t2, { secret: SECRET, now: NOW + 2000, registry: reg }), { zaloId: "z1" },
    "quello nuovo vive");
  // …e il re-mint di un ALTRO uid non tocca nessuno dei due
  mintClaimToken("z2", { secret: SECRET, now: NOW, registry: reg });
  assert.deepEqual(verifyClaimToken(t2, { secret: SECRET, now: NOW + 2000, registry: reg }), { zaloId: "z1" });
});

// ---- #8: il link si RIUSA — ogni prompt non conia (e non uccide) più nulla --
test("claimLinkSource: due prompt → lo STESSO link, e il token resta valido", () => {
  const reg = makeMemoryClaimRegistry();
  const linkFor = makeClaimLinkSource({ secret: SECRET, registry: reg, origin: "https://x.vn", now: () => NOW });
  const l1 = linkFor("z1");
  const l2 = linkFor("z1");
  assert.equal(l1, l2, "il secondo prompt riusa il token, non lo rimonta");
  const tok = l1.split("/claim/")[1];
  assert.deepEqual(verifyClaimToken(tok, { secret: SECRET, now: NOW, registry: reg }), { zaloId: "z1" },
    "il link della CTA verifica ancora dopo il re-prompt — il bug dell'audit #8 era proprio questo");
  // uid diversi → link diversi, nessuna contaminazione di cache
  assert.notEqual(linkFor("z2"), l1);
});

test("claimLinkSource: scaduto → si conia un token NUOVO (e solo allora)", () => {
  const reg = makeMemoryClaimRegistry();
  let t = NOW;
  const linkFor = makeClaimLinkSource({ secret: SECRET, registry: reg, origin: "https://x.vn", now: () => t });
  const l1 = linkFor("z1");
  t = NOW + H72;                     // esattamente alla scadenza: ancora valido
  assert.equal(linkFor("z1"), l1, "al limite del TTL si riusa ancora");
  t = NOW + H72 + 1;                 // oltre: si rimonta
  const l2 = linkFor("z1");
  assert.notEqual(l2, l1, "scaduto → link nuovo");
  const tok2 = l2.split("/claim/")[1];
  assert.deepEqual(verifyClaimToken(tok2, { secret: SECRET, now: t, registry: reg }), { zaloId: "z1" });
});

test("claimLinkSource: un mint ESTERNO supera la cache — si segue il registro", () => {
  // Il gancio test-mint (e qualunque conio fuori dalla cache) ruota l'hash:
  // la sorgente se ne accorge alla verifica e conia di nuovo, mai un link morto.
  const reg = makeMemoryClaimRegistry();
  let t = NOW;
  const linkFor = makeClaimLinkSource({ secret: SECRET, registry: reg, origin: "https://x.vn", now: () => t });
  const l1 = linkFor("z1");
  mintClaimToken("z1", { secret: SECRET, now: NOW + 1000, registry: reg });   // supersessione esterna
  const tok1 = l1.split("/claim/")[1];
  assert.equal(verifyClaimToken(tok1, { secret: SECRET, now: NOW + 1500, registry: reg }).error, "invalid",
    "premessa: il mint esterno ha davvero superato il token in cache");
  t = NOW + 2000;                    // il clock avanza → il re-mint produce un token diverso
  const l2 = linkFor("z1");
  assert.notEqual(l2, l1, "la cache non deve mai servire un token superato");
  const tok2 = l2.split("/claim/")[1];
  assert.deepEqual(verifyClaimToken(tok2, { secret: SECRET, now: NOW + 3000, registry: reg }), { zaloId: "z1" },
    "il link nuovo verifica: mai un link morto in mano all'utente");
});

test("claim: la CTA esce UNA volta sola per libro (claimPromptedAt)", () => {
  const book = { profile: {}, entries: [] };
  const link = "https://sosach.com.vn/claim/tok123";
  const first = claimPromptFor(book, link);
  assert.ok(first.includes(link), "la prima volta porta il link");
  assert.ok(first.includes("Tạo tài khoản"), "e la copy della spec");
  assert.ok(book.claimPromptedAt, "il flag resta sul libro");
  assert.equal(claimPromptFor(book, link), "", "la seconda volta: niente");
  assert.equal(claimPromptFor(null, link), "", "senza libro: niente");
});

test("claim: copy VI-first con coppia EN, termini fiscali vietnamiti in EN", () => {
  const link = "https://sosach.com.vn/claim/x";
  assert.match(claimCtaLine(link), /Tạo tài khoản \(miễn phí\)/);
  assert.ok(claimCtaLine(link).includes(link));
  assert.match(claimCtaLine(link, "en"), /free account/);
  assert.match(claimCtaLine(link, "en"), /đại lý thuế/, "il termine fiscale resta vietnamita");
  // il reminder è UNA riga, in entrambe le lingue
  for (const lang of ["vi", "en"]) {
    const line = claimReminderLine(link, lang);
    assert.ok(!line.includes("\n"), "riga breve, senza a-capo: " + lang);
    assert.ok(line.includes(link), lang);
  }
  assert.match(claimReminderLine(link), /không mất sổ khi đổi điện thoại/);
});

// ---- Nudge CTV meinvoice (e-invoice) ----------------------------------------
// La riga referral esce SOLO sopra la soglia e-invoice E con MEINVOICE_REF_CODE
// impostata; senza codice l'output resta identico (default di produzione).
// La norma citata è il Nghị định 254/2026/NĐ-CP — il Decreto 70/2025 che lo
// precedeva è abrogato e NON deve comparire nel messaggio.
import { einvoiceNudge } from "../src/zalo.js";

const NUDGE_ABOVE = 1_200_000_000;   // sopra la soglia 1 tỷ
const NUDGE_BELOW = 400_000_000;     // sotto la soglia

test("einvoiceNudge: sotto soglia → stringa vuota, anche col codice", () => {
  assert.equal(einvoiceNudge(NUDGE_BELOW, "vi", "CTV123"), "");
  assert.equal(einvoiceNudge(NUDGE_BELOW, "en", "CTV123"), "");
  assert.equal(einvoiceNudge(NUDGE_BELOW, "vi", ""), "");
});

test("einvoiceNudge: sopra soglia SENZA codice → stringa vuota (default prod)", () => {
  assert.equal(einvoiceNudge(NUDGE_ABOVE, "vi", ""), "");
  assert.equal(einvoiceNudge(NUDGE_ABOVE, "en", ""), "");
  assert.equal(einvoiceNudge(NUDGE_ABOVE, "vi", undefined), "");
});

test("einvoiceNudge: sopra soglia col codice → UNA riga, VI e EN, cita NĐ 254/2026", () => {
  for (const lang of ["vi", "en"]) {
    const line = einvoiceNudge(NUDGE_ABOVE, lang, "CTV123");
    assert.ok(line.startsWith("🧾"), lang);
    assert.ok(!line.includes("\n"), "una riga sola: " + lang);
    assert.ok(line.includes("meinvoice.vn"), lang);
    assert.ok(line.includes("CTV123"), "il codice referral: " + lang);
    assert.match(line, /254\/2026/, "cita la norma vigente: " + lang);
    assert.ok(!line.includes("70/2025"), "il decreto abrogato non si cita da solo: " + lang);
  }
  assert.match(einvoiceNudge(NUDGE_ABOVE, "vi", "CTV123"), /mã giới thiệu CTV123/);
  assert.match(einvoiceNudge(NUDGE_ABOVE, "en", "CTV123"), /referral code CTV123/);
});

test('nudge cablato in "quý" e "sổ": appare solo con MEINVOICE_REF_CODE', () => {
  // Libro sopra soglia: ~1,2 tỷ proiettati (stesso setup del test "quý" sopra).
  const book = { profile: { name: "Quán Cô Ba", category: "services_goods" }, entries: [] };
  for (let d = 0; d < 40; d++) {
    book.entries.push({ id: "n" + d, type: "thu", amount: 30_000_000,
      date: `2026-07-${String((d % 30) + 1).padStart(2, "0")}`, provenance: "photo" });
  }
  const now = new Date("2026-08-19T00:00:00Z");
  const yearD = (rev) => yearPicture([{ type: "thu", amount: rev, date: "2026-07-01" }], { year: 2026, now });

  const saved = process.env.MEINVOICE_REF_CODE;
  try {
    delete process.env.MEINVOICE_REF_CODE;
    // Senza env: nessuna traccia del partner, in nessuna lingua.
    for (const lang of ["vi", "en"]) {
      assert.ok(!formatQuarterMessage(buildDeclaration(book, { now }), lang).includes("meinvoice"), lang);
      assert.ok(!formatYearMessage(yearD(NUDGE_ABOVE), lang).includes("meinvoice"), lang);
    }

    process.env.MEINVOICE_REF_CODE = "CTV123";
    for (const lang of ["vi", "en"]) {
      const q = formatQuarterMessage(buildDeclaration(book, { now }), lang);
      const y = formatYearMessage(yearD(NUDGE_ABOVE), lang);
      assert.ok(q.includes("meinvoice.vn") && q.includes("CTV123"), "quý: " + lang);
      assert.ok(y.includes("meinvoice.vn") && y.includes("CTV123"), "sổ: " + lang);
      assert.match(q, /254\/2026/, "quý cita la norma vigente: " + lang);
      assert.match(y, /254\/2026/, "sổ cita la norma vigente: " + lang);
    }
    // Sopra env ma SOTTO soglia: ancora niente.
    assert.ok(!formatYearMessage(yearD(NUDGE_BELOW), "vi").includes("meinvoice"));
  } finally {
    if (saved === undefined) delete process.env.MEINVOICE_REF_CODE;
    else process.env.MEINVOICE_REF_CODE = saved;
  }
});

// ---- Revisione di dicembre 2026: mai un verdetto con dei buchi ---------------------
import { parseKhaiList, parseQuarterTotal, totalOf, parseCorrection } from "../src/commands.js";
const DEC29 = new Date("2026-12-29T03:00:00Z");
const thu = (date, amount, extra = {}) => ({ id: date + amount, type: "thu", amount, date, provenance: "manual", ...extra });
// come openingDate(): il saldo di un trimestre passato è datato alla sua fine
const saldo = (q, amount, y = 2026) => thu(`${y}-${String(q * 3).padStart(2, "0")}-28`, amount, { provenance: "declared" });
const statusOf = (entries, now = DEC29, year) => yearPicture(entries, { now, year }).status;

test("yearPicture: una spesa di gennaio non copre l'anno", () => {
  const nov = [thu("2026-11-05", 60_000_000), thu("2026-12-05", 60_000_000)];
  assert.notEqual(statusOf(nov), "under");
  assert.equal(statusOf([...nov, { ...thu("2026-01-10", 200_000), type: "chi" }]), statusOf(nov));
});

test("yearPicture: trimestri vuoti = niente verdetto; «non vendevo» invece conta", () => {
  assert.deepEqual(yearPicture([saldo(1, 100_000_000)], { now: DEC29 }).missing, [2, 3, 4]);
  assert.equal(statusOf([saldo(1, 100_000_000)]), "partial");
  assert.equal(statusOf([saldo(1, 400_000_000), saldo(4, 400_000_000)], JAN5, 2026), "mayCross");
  assert.equal(statusOf([saldo(1, 0), saldo(2, 0), saldo(3, 100_000_000), saldo(4, 100_000_000)], JAN5, 2026), "under");
  // uno zero dichiarato in un trimestre con vendite vere non spezza il conto
  assert.equal(statusOf([saldo(1, 100_000_000), saldo(2, 0), thu("2026-04-02", 90_000_000), saldo(3, 90_000_000), saldo(4, 90_000_000)], JAN5, 2026), "under");
});

test("scadenza: chi supera a ottobre deve il Q4, mai il Q3", () => {
  const book = { profile: { category: "services_goods", categoryAt: "x" }, entries: [saldo(1, 300_000_000), saldo(2, 300_000_000), saldo(3, 350_000_000), thu("2026-10-05", 100_000_000)] };
  const q3 = buildDeclaration(book, { year: 2026, q: 3, now: new Date("2026-10-10T03:00:00Z") });
  assert.deepEqual([q3.due, q3.deadline], [false, null]);
  assert.deepEqual([q3.firstDue.q, q3.firstDue.deadline], [4, "2027-01-31"]);
});

test("aliquote: senza mestiere scelto si chiede, col mestiere si calcola", () => {
  const entries = [1, 2, 3, 4].map((q) => saldo(q, 600_000_000));
  const ask = formatQuarterMessage(buildDeclaration({ profile: { category: "services_goods" }, entries }, { now: DEC29 }));
  assert.match(ask, /Bạn kinh doanh gì\?/);
  assert.ok(!/Thuế tạm tính/.test(ask));
  const shop = formatQuarterMessage(buildDeclaration({ profile: { category: "distribution", categoryAt: "x" }, entries }, { now: DEC29 }));
  assert.match(shop, /Thuế tạm tính: 8\.100\.000đ/);
});

test("prima del 2026: nessun verdetto con le regole nuove", () => {
  const book = { profile: {}, entries: [1, 2, 3, 4].map((q) => saldo(q, 90_000_000, 2025)) };
  const d = buildDeclaration(book, { year: 2025, q: 4, now: DEC29 });
  assert.ok(!/01\/TKN-CNKD|không phải nộp thuế/.test(JSON.stringify(d.notes)));
});

test("khai: più trimestri, solo spese, importo senza unità", () => {
  const two = [{ q: 1, revenue: 1e8, expenses: 0, hasChi: false }, { q: 3, revenue: 2e8, expenses: 5e7, hasChi: true }];
  for (const t of ["khai quý 1 thu 100tr quý 3 thu 200tr chi 50tr", "khai quý 1 thu 100tr\nkhai quý 3 thu 200tr chi 50tr", "khai\nquý 1 thu 100tr\nquý 3 thu 200tr chi 50tr"])
    assert.deepEqual(parseKhaiList(t), two, t);
  assert.deepEqual(parseKhaiList("khai quý 2 chi 100tr"), [{ q: 2, revenue: null, expenses: 1e8, hasChi: true }]);
  assert.deepEqual(parseKhaiList("khai quý 3 thu 380"), { help: true, unit: "380" });
  assert.deepEqual(parseKhaiList("khai"), { help: true });
  assert.equal(parseKhaiList("khai trương thu 2tr")?.length, undefined);
  assert.equal(parseKhaiList("thu 500k"), null);
});

test("totali di un trimestre o di un mese non sono incassi di oggi", () => {
  assert.deepEqual(parseQuarterTotal("quý 1 thu 360tr"), { q: 1, revenue: 360_000_000, expenses: 0, hasChi: false });
  assert.deepEqual(parseQuarterTotal("quý 3/2026 bán được 200 triệu"), { q: 3, year: 2026, revenue: 200_000_000, expenses: 0, hasChi: false });
  for (const t of ["quý 1", "quý khách trả 500k", "thu 500k", "quý 7 thu 1tr"]) assert.equal(parseQuarterTotal(t), null, t);
  assert.deepEqual(["tháng 8 bán được 45tr", "cả năm bán 800tr", "thu 45tr tháng 8", "thu 500k"].map(totalOf), [8, "year", null, null]);
});

test("parseCorrection: corregge, o è una riparazione?", () => {
  for (const [t, want] of [
    ["sửa thành 500k", { amount: 500_000 }], ["sửa lại thu 500k", { amount: 500_000, type: "thu" }], ["sửa 500k", { amount: 500_000 }],
    ["sửa thu 500k thành 600k", { amount: 600_000, old: 500_000 }], ["sửa thành chi 500k", { amount: 500_000, type: "chi" }],
    ["xoá khoản 1tr", { del: true, old: 1_000_000 }], ["xoá khoản vừa ghi", { del: true }], ["huỷ 500k", { del: true, old: 500_000 }],
    ["sửa chi thành 500k", { amount: 500_000, side: "chi" }], ["sửa doanh thu thành 500k", { amount: 500_000, side: "thu" }],
    ["nhầm rồi, 500k mới đúng", { amount: 500_000 }], ["ghi nhầm", { del: true }], ["sửa lại giúp em cái đó với", { unclear: true }],
    ["sửa", null], ["xoá", null], ["sửa xe 200k", null], ["sửa quạt hỏng 150k", null], ["sửa chữa tủ lạnh 1tr", null], ["huỷ đơn 200k", null],
    ["xoá dữ liệu", null], ["thu 500k", null], ["chi 200k sửa xe", null], ["đổi gas 400k", null],
  ]) assert.deepEqual(parseCorrection(t), want, t);
});

test("oltre 1 tỷ con trimestri vuoti: «al più tardi», e mai «non ancora superato»", () => {
  const book = { profile: { category: "distribution", categoryAt: "x" }, entries: [thu("2026-07-10", 800_000_000), thu("2026-10-10", 900_000_000)] };
  const d = buildDeclaration(book, { year: 2026, q: 4, now: DEC29 }), q3 = buildDeclaration(book, { year: 2026, q: 3, now: DEC29 });
  assert.match(d.notes[0].vi, /muộn nhất là từ quý 4\. Sổ năm 2026 chưa có doanh thu quý 1/);
  assert.ok(!/chưa quá 1 tỷ/.test(JSON.stringify(q3.notes)));
  const full = buildDeclaration({ ...book, entries: [...book.entries, saldo(1, 0), saldo(2, 0)] }, { year: 2026, q: 4, now: DEC29 });
  assert.match(full.notes[0].vi, /\), từ quý 4\.$/);
});

test("lo zero nel trimestre in corso si salva, e il ritmo parte dalla prima vendita", () => {
  const book = { profile: {}, entries: [1, 2, 3].map((q) => saldo(q, 150_000_000)) };
  assert.equal(statusOf(book.entries), "partial");
  applyOpening(book, { year: 2026, quarters: { 4: { revenue: "0" } } }, "2026-12-29");
  assert.equal(statusOf(book.entries), "under");
  applyOpening(book, { year: 2026, quarters: { 4: { revenue: "" } } }, "2026-12-29");
  assert.equal(statusOf(book.entries), "partial", "il campo vuoto invece toglie la dichiarazione");
  // aperto a fine febbraio, 150 triệu in cinque settimane: la media non parte da gennaio
  assert.equal(statusOf([saldo(1, 0, 2027), thu("2027-02-25", 150_000_000)], new Date("2027-03-31T03:00:00Z")), "mayCross");
  assert.equal(statusOf([saldo(1, 0, 2027)], new Date("2027-03-20T03:00:00Z")), "empty", "un solo zero non è una stima");
});

test("uno zero detto a inizio trimestre non copre il trimestre intero", () => {
  const book = (q123, sale) => {
    const b = { profile: {}, entries: [] };
    applyOpening(b, { year: 2026, quarters: { 1: { revenue: q123 }, 2: { revenue: q123 }, 3: { revenue: q123 }, 4: { revenue: "0" } } }, "2026-10-02");
    if (sale) b.entries.push(thu(sale, 5_000_000));
    return b;
  };
  const says = (b, now) => taxStatus(yearPicture(b.entries, { year: 2026, now: new Date(now) })).vi;
  const quiet = book(320_000_000), late = book(300_000_000, "2026-12-20");
  assert.equal(yearPicture(quiet.entries, { now: new Date("2026-10-20T03:00:00Z") }).missing.length, 0, "detto da poco: vale");
  for (const now of ["2026-12-29T03:00:00Z", "2027-01-05T03:00:00Z"]) {
    assert.match(says(quiet, now), /^Sổ năm 2026 chưa có doanh thu quý 4\./, now);
    assert.match(says(late, now), /quý 4 mới có số liệu từ 20\/12\/2026\. Thiếu số/, now);
    for (const b of [quiet, late]) assert.ok(!/không phải nộp thuế/.test(says(b, now)), now);
  }
  // ridetto a gennaio copre tutto il trimestre: nessuno resta bloccato
  applyOpening(quiet, { year: 2026, quarters: { 4: { revenue: "0" } } }, "2027-01-05");
  assert.match(says(quiet, "2027-01-05T03:00:00Z"), /không phải nộp thuế/);
  // e chi apre davvero entro un mese dallo zero tiene il verdetto
  assert.ok(!yearPicture(book(150_000_000, "2026-10-25").entries, { now: DEC29 }).partial);
});

test("frasi vere tutto l'anno: gennaio con dei buchi, un negozio di dicembre, il 2025", () => {
  const jan = taxStatus(yearPicture([saldo(2, 330_000_000), saldo(3, 330_000_000), saldo(4, 330_000_000)], { year: 2026, now: JAN5 }));
  assert.ok(!/Dù trên hay dưới/.test(jan.vi)); assert.match(jan.vi, /vượt 1 tỷ từ quý trước đó thì hạn của quý đó sớm hơn/);
  const late = [saldo(1, 0), saldo(2, 0), saldo(3, 0), thu("2026-12-05", 5_000_000), thu("2026-12-20", 20_000_000)];
  assert.match(taxStatus(yearPicture(late, { now: DEC29 })).vi, /^Sổ mới có số liệu dưới 30 ngày/);
  const old = buildDeclaration({ profile: {}, entries: [thu("2025-11-05", 1_500_000_000)] }, { year: 2025, q: 4, now: DEC29 });
  assert.ok(!/trên lợi nhuận/.test(JSON.stringify(old.notes)));
});

test("foglio Google: niente 0 dove il bot dice che i dati non bastano", async () => {
  const { buildSheetsPayload } = await import("../src/sheets.js");
  const cell = (entries, profile = { category: "distribution", categoryAt: "x" }, now = DEC29) =>
    JSON.stringify(buildSheetsPayload({ profile, entries }, { now })).match(/Thuế tạm tính[^\]]*?,([^,\]]+)\]/)[1];
  assert.equal(cell([saldo(1, 2e8), saldo(3, 2e8), saldo(4, 2e8)]), '"chưa đủ số liệu"');
  assert.equal(cell([1, 2, 3, 4].map((q) => saldo(q, 2e8))), "0");
  assert.equal(cell([1, 2, 3, 4].map((q) => saldo(q, 6e8)), { category: "services_goods" }), '"chưa chọn ngành"');
  assert.equal(cell([1, 2, 3, 4].map((q) => saldo(q, 6e8))), "8100000");
  // conti di prima della data di scelta: un mestiere non di base è stato scelto
  assert.equal(cell([1, 2, 3, 4].map((q) => saldo(q, 6e8)), { category: "distribution" }), "8100000");
  // oltre 1 tỷ ad aprile con un buco a gennaio: il Q1 potrebbe già essere quello buono
  const apr = new Date("2027-04-20T03:00:00Z"), spring = [thu("2027-03-20", 4e8), thu("2027-04-20", 3e8)];
  assert.equal(cell([thu("2027-02-20", 4e8), ...spring], undefined, apr), '"chưa đủ số liệu"');
  assert.equal(cell([thu("2027-01-10", 4e8), ...spring], undefined, apr), "0");
});

// Una funzione delle pagine, col suo sorgente vero e il resto finto.
const pageFn = (file, from, to, name, stubs) => {
  const src = readFileSync(new URL("../public/" + file, import.meta.url), "utf8"), a = src.indexOf(from), z = src.indexOf(to, a);
  assert.ok(a >= 0 && z > a, `${file}: ${name} non trovata`);
  return new Function(...Object.keys(stubs), `${src.slice(a, z)}\nreturn ${name};`)(...Object.values(stubs));
};

test("bozza sul sito: senza mestiere scelto nessuna imposta, e si dice perché", async () => {
  const entries = [1, 2, 3, 4].map((q) => saldo(q, 600_000_000));
  const draft = async (profile) => {
    let html = "";
    await pageFn("app.js", "const pct =", "// ---- Số dư đầu kỳ", "openDeclaration", {
      api: async () => buildDeclaration({ profile, entries }, { now: DEC29, via: "web" }), Q: "?uid=x", LANG: "vi", T: (k) => `{${k}}`, L: (o) => o.vi,
      vnd: (n) => n + "đ", dmy: String, escHtml: String, fail: assert.fail, showModal: (h) => { html = h; }, closeModal() {}, window: {}, $: () => ({ addEventListener() {} }),
    })();
    return html;
  };
  const none = await draft({ category: "services_goods" });
  assert.match(none, /\{d_cat\}<\/td><td>\{cat_none\}[\s\S]*\{d_tax\}<\/td><td>\{d_tax_trade\}/);
  assert.ok(!/d_vat|d_pit|d_tot|24300000/.test(none), none);
  assert.match(await draft({ category: "distribution", categoryAt: "x" }), /\{d_tot\}<\/td><td>8100000đ/);
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  for (const k of ["d_tax_trade", "cat_none"]) assert.match(app, new RegExp(`  ${k}: \\{ vi: "[^"]+", en: "[^"]+" \\}`), k);
});

test("portando le prove nel conto si dice se un trimestre è contato due volte", async () => {
  const adopt = async (reply) => {
    let said = "";
    await pageFn("account.js", "const movedText", "// ---- Đại lý thuế: collegare", "adoptTrial", {
      t: (vi) => vi, confirmModal: async () => true, postJson: async () => reply, anonUid: "x", fail: assert.fail, toast: (s) => { said = s; }, refresh() {},
    })(1);
    return said;
  };
  assert.match(await adopt({ ok: true, moved: 1, kept: [], both: ["quý 4/2026"] }), /⚠️ quý 4\/2026 vừa có số tự khai vừa có khoản đã ghi/);
  assert.ok(!/⚠️/.test(await adopt({ ok: true, moved: 1, kept: [], both: [] })));
});

test("i codici di collegamento hanno sempre una cifra e una lettera", async () => {
  const { createLinkCode } = await import("../src/auth.js");
  for (let i = 0; i < 300; i++) assert.match(createLinkCode("0900000000"), /^(?=.*\d)(?=.*[A-Z])[A-Z0-9]{6}$/);
});
