// Conversazioni vere col server, orologio e Zalo finti: si leggono le RISPOSTE.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBot } from "./bot.mjs";

const register = (b, phone, extra = {}) => b.api("/api/auth/register", { method: "POST",
  body: { phone, pin: "246810", name: "Quán Test", acceptTerms: true, ...extra } });

describe("dicembre: una persona nuova", () => {
  let b;
  before(async () => { b = await startBot({ now: "2026-12-29T03:00:00Z", port: 3534 }); });
  after(() => b.stop());

  test("il primo messaggio riceve UN esempio, non il muro del menu", async () => {
    for (const t of ["So", "xin chào", "Tỉ lệ tiền Sài sô", "huỷ"]) {
      const r = await b.say("nuovo-" + t, t);
      assert.match(r, /Thử ghi một khoản/, t);
      assert.match(r, /thử nghiệm và miễn phí/);
      assert.ok(r.length < 330, `${t}: ${r.length} caratteri`);
      assert.ok(!r.includes("/claim/"), "nessun link account prima di una voce");
    }
    assert.match(await b.say("nuovo-Tỉ lệ tiền Sài sô", "Tỉ lệ tiền Sài sô"), /Mình chưa hiểu tin này/, "la seconda volta non si ripete il muro");
  });

  test("nessuna voce prima di ĐỒNG Ý, e dopo si registra quella in attesa", async () => {
    const ask = await b.say("t1", "thu 500k");
    assert.match(ask, /THỬ NGHIỆM/);
    assert.match(ask, /Bạn chịu trách nhiệm về số liệu và về tờ khai/);
    assert.match(ask, /dieu-khoan\.html/);
    assert.match(ask, /500\.000đ/);
    assert.match(await b.say("t1", "sổ"), /Còn chờ bạn trả lời ĐỒNG Ý/);
    const ok = await b.say("t1", "Đồng ý");
    assert.match(ok, /✅ Đã ghi/);
    assert.match(ok, /500\.000đ · Bán hàng · 29\/12\/2026/);
    assert.match(await b.say("t1", "chi 200k rau"), /✅ Đã ghi/, "la seconda volta non si chiede più");
  });

  test("anche khai e la foto aspettano i termini", async () => {
    assert.match(await b.say("t2", "khai quý 3 thu 360tr"), /ĐỒNG Ý/);
    assert.match(await b.say("t2", "đồng ý"), /Đã ghi số tự khai\n📥 Quý 3\/2026: thu 360\.000\.000đ/);
    const photo = await b.event("t3", "user_send_image", { attachments: [{ payload: { url: "http://127.0.0.1:1/x.jpg" } }] });
    assert.match(photo, /ĐỒNG Ý/);
    assert.match(photo, /ảnh hoá đơn/);
  });

  test("un guasto nostro non diventa colpa della foto", async () => {
    await b.agree("t4");
    const r = await b.event("t4", "user_send_image", { attachments: [{ payload: { url: "http://127.0.0.1:1/x.jpg" } }] });
    assert.match(r, /không phải do ảnh của bạn/);
    const h = await b.api("/healthz"), bot = await b.api("/healthz/bot");
    assert.deepEqual([h.status, h.body.problems], [200, ["photo_reader"]], "Render non deve riavviare per questo");
    assert.deepEqual([bot.status, bot.body.problems], [503, ["photo_reader"]]);
  });

  test("sửa: có cancella, không lo dice, il silenzio non cancella", async () => {
    await b.agree("t5"); await b.say("t5", "chi 20k trà"); await b.say("t5", "chi 30k đá");
    await b.say("t5", "sửa");
    assert.match(await b.say("t5", "không"), /chưa xoá gì/);
    await b.say("t5", "xoá");
    assert.match(await b.say("t5", "có"), /Đã xoá:[\s\S]*30\.000đ/);
    assert.match(await b.say("t5", "sổ"), /Chi: 20\.000đ/);
  });

  test("xoá dữ liệu: serve XOÁ HẾT, e poi non resta niente", async () => {
    await b.agree("t6"); await b.say("t6", "thu 100k");
    await b.say("t6", "xoá dữ liệu");
    await b.say("t6", "1");
    assert.match(await b.say("t6", "sổ"), /Thu: 100\.000đ/);
    await b.say("t6", "xoá dữ liệu");
    assert.match(await b.say("t6", "xoá hết"), /đã xoá toàn bộ/);
    assert.match(await b.say("t6", "thu 100k"), /ĐỒNG Ý/, "anche l'accettazione è sparita");
  });

  test("un numero di telefono è una richiesta di contatto, non un importo", async () => {
    for (const t of ["0901234567", "0901 234 567", "+84 901 234 567"]) {
      const r = await b.say("tel", t);
      assert.match(r, /Yuri/, t);
      assert.ok(!/thu|chi|đ là/i.test(r.replace(/trả lời/g, "")), r);
    }
  });

  test("web: senza termini non si scrive, con i termini sì, e l'importo si legge come nel bot", async () => {
    const q = "?uid=wchat1";
    const no = await b.api("/api/ledger" + q, { method: "POST", body: { type: "thu", amountText: "2tr4", date: "2026-12-29" } });
    assert.deepEqual([no.status, no.body.code], [403, "terms_required"]);
    assert.equal((await b.api("/api/terms/accept" + q, { method: "POST", body: { version: "vecchia" } })).status, 400);
    const { version } = (await b.api("/api/config")).body.terms;
    assert.equal((await b.api("/api/terms/accept" + q, { method: "POST", body: { version } })).status, 200);
    assert.equal((await b.api("/api/ledger" + q, { method: "POST", body: { type: "thu", amountText: "2tr4", date: "2026-12-29" } })).status, 200);
    const led = (await b.api("/api/ledger" + q)).body;
    assert.equal(led.entries[0].amount, 2_400_000);
    assert.equal(led.terms.accepted, true);

    // registrandosi, ciò che si è provato da anonimi viene con sé
    assert.equal((await register(b, "0911000001", { acceptTerms: false })).body.code, "terms_required");
    const reg = await register(b, "0911000001", { anonUid: "wchat1" });
    assert.equal(reg.body.moved, 1);
    assert.equal((await b.api("/api/ledger", { token: reg.body.token })).body.entries.length, 1);
    assert.equal((await b.api("/api/ledger" + q)).body.entries.length, 0);
  });

  test("al login le voci di prova entrano solo se la persona lo chiede", async () => {
    const q = "?uid=wchat2", { version } = (await b.api("/api/config")).body.terms;
    await register(b, "0911000005");
    await b.api("/api/terms/accept" + q, { method: "POST", body: { version } });
    await b.api("/api/ledger" + q, { method: "POST", body: { type: "chi", amountText: "50k", date: "2026-12-29" } });
    const log = await b.api("/api/auth/login", { method: "POST", body: { phone: "0911000005", pin: "246810", anonUid: "wchat2" } });
    assert.deepEqual([log.body.moved, log.body.anonEntries], [0, 1]);
    const { token } = log.body;
    assert.equal((await b.api("/api/ledger", { token })).body.entries.length, 0);
    assert.equal((await b.api("/api/auth/adopt", { method: "POST", token, body: { anonUid: "wchat2" } })).body.moved, 1);
    assert.equal((await b.api("/api/ledger", { token })).body.entries.length, 1);
    assert.equal((await b.api("/api/auth/adopt", { method: "POST", token, body: { anonUid: "u:0911000001" } })).body.moved, 0, "mai il libro di un altro");
  });

  test("sessione scaduta: 401, mai il libro anonimo", async () => {
    const r = await b.api("/api/ledger", { method: "POST", token: "x.y", body: { type: "thu", amount: 5000, date: "2026-12-29" } });
    assert.deepEqual([r.status, r.body.code], [401, "login_required"]);
  });

  test("đại lý: prima il nome, poi la conferma; e si può scollegare", async () => {
    const ag = await register(b, "0911000002", { role: "agent", name: "Đại Lý Tín" });
    const { token } = (await register(b, "0911000003")).body;
    const code = ag.body.account.agentCode;
    const ask = await b.api("/api/link-agent", { method: "POST", token, body: { code } });
    assert.deepEqual(ask.body, { ok: true, pending: true, agent: { name: "Đại Lý Tín" } });
    const seen = async () => (await b.api("/api/agent/clients", { token: ag.body.token })).body.clients.length;
    assert.equal(await seen(), 0);
    await b.api("/api/link-agent", { method: "POST", token, body: { code, confirm: true } });
    assert.equal(await seen(), 1);
    assert.equal((await b.api("/api/link-agent", { method: "DELETE", token })).status, 200);
    assert.equal(await seen(), 0);
  });

  test("cancellare l'account cancella anche il libro", async () => {
    const { token } = (await register(b, "0911000004")).body;
    await b.api("/api/ledger", { method: "POST", token, body: { type: "thu", amount: 5000, date: "2026-12-29" } });
    assert.equal((await b.api("/api/account/delete", { method: "POST", token, body: { pin: "000000" } })).status, 400);
    assert.equal((await b.api("/api/account/delete", { method: "POST", token, body: { pin: "246810" } })).status, 200);
    assert.equal((await b.api("/api/ledger", { token })).status, 401);
    const again = await register(b, "0911000004");
    assert.equal((await b.api("/api/ledger", { token: again.body.token })).body.entries.length, 0);
  });

  test("una richiesta malformata riceve 400 e il server resta in piedi", async () => {
    const r = await fetch("http://127.0.0.1:3534/api/ledger", { method: "POST", headers: { "content-type": "application/json" }, body: "{rotto" });
    assert.equal(r.status, 400);
    assert.ok(!/at |node_modules/.test(await r.text()), "nessuna traccia tecnica");
    const h = await b.api("/healthz");
    assert.equal(h.body.ok, true);
    assert.match(h.headers.get("content-security-policy"), /script-src 'self'/);
    assert.equal((await b.api("/zalo/oa-callback?code=x")).status, 404);
    assert.equal((await b.api("/dieu-khoan.html")).status, 200);
  });
});

describe("5 gennaio 2027", () => {
  let b;
  before(async () => { b = await startBot({ now: "2027-01-05T03:00:00Z", port: 3535 }); await b.agree("g"); });
  after(() => b.stop());

  test("un incasso di gennaio non fa scattare la soglia", async () => {
    await b.say("g", "thu 9tr");
    for (const t of ["sổ", "quý"]) {
      const r = await b.say("g", t);
      assert.match(r, /Mới đầu năm 2027/);
      assert.ok(!/vượt|phải nộp thuế|Thuế tạm tính/.test(r), r);
    }
  });

  test("«khai quý 4» è il 2026, e da lì «sổ» e «quý» mostrano l'anno da chiudere", async () => {
    assert.match(await b.say("g", "khai quý 4 thu 120tr"), /Quý 4\/2026/);
    for (const k of [1, 2, 3]) await b.say("g", `khai quý ${k}/2026 thu 115tr`);
    const year = await b.say("g", "sổ");
    assert.match(year, /Sổ năm 2026[\s\S]*465\.000\.000đ/);
    assert.match(year, /01\/TKN-CNKD\), chậm nhất 31\/01\/2027/);
    assert.match(year, /Năm 2027 đến nay: thu 9\.000\.000đ/);
    const quarter = await b.say("g", "quý");
    assert.match(quarter, /Quý 4\/2026/);
    assert.match(quarter, /quý 1\/2027/);
    assert.match(await b.say("g", "quý 1/2027"), /Quý 1\/2027[\s\S]*9\.000\.000đ/);
  });

  test("in attesa dei termini il totale di un trimestre comprende ciò che già aspettava", async () => {
    for (const t of ["thu 100tr ngày 28/12", "quý 4 thu 240tr", "1", "khai quý 1 thu 250tr quý 2 thu 250tr quý 3 thu 250tr"]) await b.say("held", t);
    const r = await b.say("held", "đồng ý");
    assert.match(r, /Quý 4\/2026: thu 140\.000\.000đ \(cộng với 100\.000\.000đ đã ghi trong sổ, cả quý là 240\.000\.000đ\)/);
    assert.match(r, /không phải nộp thuế, không phải nộp tờ khai quý/);
    assert.ok(!/trên 1 tỷ: phải khai/.test(r), r);
    assert.match(await b.say("held", "sổ"), /Sổ năm 2026[\s\S]*Thu: 990\.000\.000đ/);
  });

  test("il sito mostra lo stesso anno e le stesse parole", async () => {
    const { token } = (await register(b, "0911000009")).body;
    for (const quarter of [1, 2, 3, 4]) await b.api("/api/opening", { method: "POST", token, body: { year: 2026, quarters: { [quarter]: { revenue: 115_000_000 } } } });
    const led = (await b.api("/api/ledger", { token })).body;
    assert.deepEqual([led.year.label, led.year.revenue, led.filing.kind, led.filing.deadline], ["2026", 460_000_000, "notice", "2027-01-31"]);
    assert.match(led.taxStatus.vi, /không phải nộp tờ khai quý/);
    const d = (await b.api("/api/declaration", { token })).body;
    assert.deepEqual([d.kind, d.year, d.total, d.periods[0].label], ["notice", 2026, 0, "Q1/2027"]);
  });
});

describe("revisione: consenso, domande e correzioni", () => {
  let b;
  const pic = (o) => ({ attachments: [{ payload: { url: "https://photo.test/" + encodeURIComponent(typeof o === "string" ? o : JSON.stringify(o)) } }] });
  const receipt = (amount, confidence = 0.95) => pic({ type: "chi", amount, date: "2026-12-29", counterparty: "Chợ", description: "rau", confidence });
  const talk = async (uid, ...msgs) => { let r; for (const m of msgs) r = typeof m === "string" ? await b.say(uid, m) : await b.event(uid, "user_send_image", m); return r; };
  before(async () => { b = await startBot({ now: "2026-12-29T03:00:00Z", port: 3536, env: { FAKE_PHOTO: "1", ANTHROPIC_API_KEY: "test" } }); });
  after(() => b.stop());

  test("dopo un no, un «ok» non accetta i termini e non registra", async () => {
    for (const [i, no] of ["không", "huỷ", "thôi không ghi nữa", "không đồng ý"].entries()) {
      assert.match(await talk("no" + i, "thu 5tr", no), /không ghi gì/, no);
      assert.ok(!/Đã ghi/.test(await talk("no" + i, "ok")), no);
      assert.match(await talk("no" + i, "thu 1tr"), /ĐỒNG Ý/, "i termini non risultano accettati");
    }
  });

  test("un «1» a un'altra domanda non è un sì ai termini", async () => {
    assert.match(await talk("one", "tiền rau 200k", "1"), /Trả lời ĐỒNG Ý/);
    assert.match(await talk("one", "đồng ý là sao"), /Còn chờ|chưa hiểu/);
    assert.match(await talk("one", "dạ em đồng ý ạ"), /Đã ghi[\s\S]*200\.000đ/);
  });

  test("tutto ciò che aspettava i termini si registra: voci, saldi e ogni foto", async () => {
    const r = await talk("all", "thu 500k", receipt(111_000), "khai quý 3 thu 90tr", receipt(222_000), "ok đồng ý");
    for (const x of [/500\.000đ/, /111\.000đ/, /222\.000đ/, /Quý 3\/2026: thu 90\.000\.000đ/]) assert.match(r, x);
    const many = await talk("many", Array.from({ length: 25 }, (_, i) => `thu ${i + 1}00k`).join("\n"));
    assert.match(many, /còn 5 khoản/, "oltre il limite lo dice");
  });

  test("mentre aspetta i termini si può correggere", async () => {
    assert.match(await talk("held", "thu 5tr", "sửa thành 500k", "đồng ý"), /THU 500\.000đ/);
    assert.match(await talk("held", "sổ"), /Thu: 500\.000đ/);
  });

  test("«sửa thành» cambia la voce, non ne aggiunge una", async () => {
    await b.agree("fix"); await talk("fix", "thu 5tr");
    assert.match(await talk("fix", "sửa thành 500k"), /Sửa khoản này\?/);
    assert.match(await talk("fix", "sổ"), /Thu: 5\.000\.000đ/, "senza un sì non cambia niente");
    await talk("fix", "sửa thành 500k", "1");
    assert.match(await talk("fix", "sổ"), /Thu: 500\.000đ/);
    await talk("fix", "sửa", "thu 700k", "1");
    assert.match(await talk("fix", "sổ"), /Thu: 700\.000đ/);
    await talk("fix", "sửa", "thu 100k", "2");
    assert.match(await talk("fix", "sổ"), /Thu: 800\.000đ/, "2 = è una voce nuova");
    assert.match(await talk("fix", "xoá khoản 700k", "1"), /Đã xoá/);
    assert.match(await talk("fix", "sổ"), /Thu: 100\.000đ/);
  });

  test("una risposta che non si capisce non perde l'importo", async () => {
    await b.agree("ans");
    assert.match(await talk("ans", "200k", "không nhớ"), /chưa ghi gì[\s\S]*200\.000đ/);
    assert.match(await talk("ans", "2"), /CHI 200\.000đ/);
    assert.match(await talk("ans", "300k", "tiền điện"), /CHI 300\.000đ · tiền điện/);
    assert.match(await talk("ans", "tiền rau 200k", "không phải, 2 triệu", "đúng r"), /Đã ghi[\s\S]*CHI 2\.000\.000đ/);
  });

  test("foto poco leggibili: una domanda alla volta, nessuna si perde", async () => {
    await b.agree("ph"); await talk("ph", receipt(100_000, 0.4), receipt(200_000, 0.4), receipt(300_000, 0.4), receipt(999_000));
    const first = await talk("ph", "1");
    assert.match(first, /Đã ghi[\s\S]*100\.000đ[\s\S]*chưa chắc[\s\S]*200\.000đ/);
    await talk("ph", "không"); await talk("ph", "1");
    assert.match(await talk("ph", "sổ"), /Chi: 1\.399\.000đ/);
  });

  test("foto rotta e credito finito non sono la stessa cosa", async () => {
    await b.agree("bad");
    assert.match(await talk("bad", pic('400:{"error":{"message":"Could not process image"}}')), /chưa đọc được hoá đơn/);
    assert.match(await talk("bad", pic('400:{"error":{"message":"Your credit balance is too low"}}')), /không phải do ảnh của bạn/);
  });

  test("il mestiere si chiede, e l'imposta usa quello", async () => {
    await b.agree("trade"); await talk("trade", "khai quý 1 thu 600tr quý 2 thu 600tr quý 3 thu 600tr", "khai quý 4 thu 600tr");
    assert.match(await talk("trade", "quý"), /Bạn kinh doanh gì\?/);
    assert.match(await talk("trade", "1"), /Thuế tạm tính: 8\.100\.000đ/);
  });

  test("quý 1 thu 360tr è un saldo, tháng 8 non è oggi, 2025 e il futuro no", async () => {
    await b.agree("tot");
    assert.match(await talk("tot", "quý 1 thu 360tr"), /tổng cả quý 1\/2026: thu 360/);
    assert.match(await talk("tot", "1"), /Quý 1\/2026: thu 360\.000\.000đ/);
    for (const t of ["tháng 8 bán được 45tr", "cả năm bán được 850tr"]) assert.match(await talk("tot", t), /Mình chưa ghi/, t);
    assert.match(await talk("tot", "khai quý 1/2027 thu 10tr"), /chưa tới/);
    assert.match(await talk("tot", "khai quý 4/2025 thu 10tr"), /quy định cũ/);
    await talk("tot", "khai quý 2 thu 300tr chi 100tr", "khai quý 2 thu 320tr");
    assert.match(await talk("tot", "quý 2"), /Thu: 320\.000\.000đ\nChi: 100\.000\.000đ/, "il chi non sparisce");
  });

  test("codice sbagliato o con spazi, e cancellazione con parole diverse", async () => {
    assert.match(await talk("cod", "mã 3CW PUH"), /không đúng hoặc đã hết hạn/);
    await b.agree("cod"); await talk("cod", "thu 1tr", "tôi muốn xoá dữ liệu");
    assert.match(await talk("cod", "không"), /giữ nguyên sổ/);
    assert.match(await talk("cod", "xoá hết", "xoá hết đi"), /đã xoá toàn bộ/);
  });

  const linkCode = async (token) => (await b.api("/api/link/zalo-code", { method: "POST", token })).body.code;
  test("collegando i due libri lo stesso trimestre non si conta due volte", async () => {
    const { token } = (await register(b, "0911000031")).body;
    await b.api("/api/opening", { method: "POST", token, body: { year: 2026, quarters: { 1: { revenue: 200_000_000 }, 2: { revenue: 200_000_000 } } } });
    await b.agree("lk"); await talk("lk", "khai quý 1 thu 200tr", "khai quý 2 thu 190tr", "thu 1tr");
    const code = await linkCode(token);
    assert.match(await talk("lk", code.slice(0, 3).toLowerCase() + " " + code.slice(3)), /chuyển 1 khoản[\s\S]*quý 2\/2026 giữ theo sổ trên web/);
    assert.equal((await b.api("/api/ledger", { token })).body.year.revenue, 401_000_000);
    // un altro account: il numero Zalo si sposta, non resta su tutti e due
    const other = (await register(b, "0911000032")).body.token;
    assert.match(await talk("lk", await linkCode(other)), /không còn nối với tài khoản/);
    await talk("lk", "thu 777k");
    assert.equal((await b.api("/api/ledger", { token: other })).body.year.revenue, 777_000);
    assert.equal((await b.api("/api/ledger", { token })).body.year.revenue, 401_000_000);
  });

  test("la voce in attesa entra quando i termini sono già accettati sul sito", async () => {
    await talk("w8", "thu 500k");
    const { token } = (await register(b, "0911000033")).body;
    assert.match(await talk("w8", await linkCode(token)), /Đã kết nối[\s\S]*Đã ghi[\s\S]*500\.000đ/);
  });

  test("un totale in attesa dei termini: spese, collegamento, voci già oltre il totale e voci scritte dopo", async () => {
    assert.match(await talk("wt1", "chi 20tr hàng", "quý 4 thu 240tr chi 50tr", "1", "đồng ý"), /chi 30\.000\.000đ \(cộng với 20\.000\.000đ đã ghi trong sổ, cả quý là 50\.000\.000đ\)/);
    assert.match(await talk("wt1", "sổ"), /Thu: 240\.000\.000đ\nChi: 50\.000\.000đ/);
    await talk("wt2", "thu 100tr", "quý 4 thu 240tr", "1");
    const { token } = (await register(b, "0911000039")).body;
    await talk("wt2", await linkCode(token));
    assert.equal((await b.api("/api/ledger", { token })).body.year.revenue, 240_000_000);
    assert.match(await talk("wt3", "thu 300tr", "quý 4 thu 240tr", "1", "đồng ý"), /chưa ghi gì thêm: sổ quý 4\/2026 đã có thu 300\.000\.000đ/);
    await talk("wt4", "quý 4 thu 240tr", "1", "thu 5tr", "đồng ý");
    assert.match(await talk("wt4", "sổ"), /Thu: 245\.000\.000đ/, "una vendita scritta dopo il totale si aggiunge");
  });

  test("web: le prove anonime non raddoppiano i saldi, il link usato non torna buono", async () => {
    const { version } = (await b.api("/api/config")).body.terms, q = "?uid=wchat9", opening = { year: 2026, quarters: { 1: { revenue: 200_000_000 } } };
    const { token } = (await register(b, "0911000034")).body;
    await b.api("/api/opening", { method: "POST", token, body: opening });
    await b.api("/api/terms/accept" + q, { method: "POST", body: { version } });
    await b.api("/api/opening" + q, { method: "POST", body: opening });
    assert.equal((await b.api("/api/auth/adopt", { method: "POST", token, body: { anonUid: "wchat9" } })).body.moved, 0);
    assert.equal((await b.api("/api/ledger", { token })).body.year.revenue, 200_000_000);

    await b.agree("cl");
    const link = /claim\/(\S+)/.exec(await talk("cl", "thu 1tr"))[1];
    const claim = (phone) => b.api("/api/claim", { method: "POST", body: { token: link, claimToken: link, phone, pin: "246810", acceptTerms: true } });
    const first = await claim("0911000035");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    await b.api("/api/link/zalo", { method: "DELETE", token: first.body.token });
    assert.notEqual((await claim("0911000036")).status, 200);
  });

  test("web: account rifatto con lo stesso numero, il vecchio accesso non vale", async () => {
    const { token } = (await register(b, "0911000037")).body;
    await b.api("/api/account/delete", { method: "POST", token, body: { pin: "246810" } });
    await new Promise((r) => setTimeout(r, 5));
    await register(b, "0911000037");
    assert.equal((await b.api("/api/ledger", { token })).status, 401);
  });

  test("web: date impossibili, foto non valida, nome senza termini, libri fantasma", async () => {
    const { token } = (await register(b, "0911000038")).body;
    for (const date of ["0026-12-29", "2062-12-29"])
      assert.equal((await b.api("/api/ledger", { method: "POST", token, body: { type: "thu", amount: 5000, date } })).status, 400, date);
    assert.equal((await b.api("/api/extract", { method: "POST", token, body: { image: { a: 1 } } })).status, 400);
    assert.equal((await b.api("/api/profile?uid=wchatN", { method: "POST", body: { name: "Quán X" } })).status, 403);
    assert.deepEqual((await b.api("/api/demo-seed?uid=wchatZ", { method: "DELETE" })).body, { ok: true, removed: 0 });
  });

  test("il sì ai termini conta solo dopo averli letti, e un sì a un'altra domanda resta di quella", async () => {
    assert.match(await talk("cold", "đồng ý"), /THỬ NGHIỆM[\s\S]*Trả lời ĐỒNG Ý/);
    assert.match(await talk("cold", "đồng ý"), /Cảm ơn bạn đã đồng ý/);
    assert.match(await talk("agr", "tiền rau 200k", "đồng ý"), /THỬ NGHIỆM[\s\S]*200\.000đ/);
    assert.match(await talk("agr", "đồng ý"), /Đã ghi[\s\S]*200\.000đ/);
    assert.match(await talk("agw", "thu 5tr", "xoá dữ liệu", "đồng ý"), /XOÁ HẾT/);
    assert.ok(!/Đã ghi/.test(await talk("agw", "không")));
  });

  test("«tiền bán cà phê» è un incasso, «tiền cọc» si richiede", async () => {
    await b.agree("lead");
    assert.match(await talk("lead", "200k", "tiền bán cà phê"), /THU 200\.000đ/);
    assert.match(await talk("lead", "210k", "tiền khách sạn"), /CHI 210\.000đ/);
    assert.match(await talk("lead", "220k", "tiền cọc của khách"), /tiền bán hay tiền mua/);
    assert.match(await talk("lead", "1"), /THU 220\.000đ/);
  });

  test("in attesa dei termini una correzione non tocca la voce sbagliata", async () => {
    await talk("h2", "thu 500k", "chi 200k rau");
    assert.match(await talk("h2", "xoá khoản 300k"), /chưa đổi gì[\s\S]*500\.000đ[\s\S]*200\.000đ/);
    assert.match(await talk("h2", "sửa 500k thành 550k"), /550\.000đ[\s\S]*200\.000đ/);
    assert.match(await talk("h2", "xoá khoản 200k"), /Mình bỏ: [\s\S]*200\.000đ[\s\S]*chờ[\s\S]*550\.000đ/);
    const r = await talk("h3", "thu 500k", receipt(90_000), "sửa thành 600k", "đồng ý");
    assert.match(r, /THU 600\.000đ/); assert.match(r, /90\.000đ/);
  });

  test("«sai rồi» a una domanda aperta riguarda quella, non una voce vecchia", async () => {
    await b.agree("op"); await talk("op", "thu 5tr");
    assert.match(await talk("op", "tiền rau 200k", "sai rồi"), /không ghi/);
    assert.match(await talk("op", "tiền rau 200k", "sửa thành 300k"), /CHI 300\.000đ[\s\S]*trả lời 1/);
    assert.match(await talk("op", "1"), /Đã ghi[\s\S]*CHI 300\.000đ/);
    assert.match(await talk("op", "quý 1 thu 360tr", "nhầm, 380tr"), /thu 380\.000\.000đ\?/);
    assert.match(await talk("op", "1"), /Quý 1\/2026: thu 380\.000\.000đ/);
    assert.match(await talk("op", receipt(150_000, 0.4), "sửa thành 170k", "1"), /CHI 170\.000đ/);
    assert.match(await talk("op", "quý 4"), /Thu: 5\.000\.000đ\nChi: 470\.000đ/);
  });

  test("le foto in fila non spariscono con un altro messaggio", async () => {
    await b.agree("q"); await talk("q", receipt(150_000, 0.4), receipt(250_000, 0.4));
    assert.match(await talk("q", "chi 180k"), /CHI 180\.000đ[\s\S]*chưa chắc[\s\S]*250\.000đ/, "la terza opzione vale per la prima foto");
    assert.match(await talk("q", "300k"), /tiền bán hay tiền mua/);
    assert.match(await talk("q", "2"), /CHI 300\.000đ[\s\S]*chưa chắc[\s\S]*250\.000đ/, "dopo l'altra domanda si torna alla foto");
    assert.match(await talk("q", "ok lưu đi"), /Đã ghi[\s\S]*250\.000đ/);
    await talk("q", receipt(350_000, 0.4));
    await talk("q", "sổ"); await talk("q", "sổ");
    assert.match(await talk("q", "sổ"), /Ảnh lúc nãy mình chưa ghi/, "non si insiste all'infinito");
    assert.match(await talk("q", "sổ"), /Chi: 730\.000đ/);
  });

  test("modi comuni di correggersi", async () => {
    await b.agree("sorry"); await talk("sorry", "thu 5tr");
    for (const t of ["à nhầm 500k", "ủa nhầm, 500k", "ý lộn 500k", "dạ sửa thành 500k", "dạ em nhầm, 500k thôi"]) {
      assert.match(await talk("sorry", t), /Sửa khoản này\?[\s\S]*5\.000\.000đ[\s\S]*→[\s\S]* 500\.000đ/, t);
      await talk("sorry", "không");
    }
  });

  test("il totale di un trimestre non si somma a ciò che il libro ha già", async () => {
    await b.agree("sum"); await talk("sum", "khai quý 1 thu 250tr", "khai quý 2 thu 250tr", "khai quý 3 thu 250tr", "thu 120tr ngày 10/11", "thu 100tr hôm qua");
    assert.match(await talk("sum", "quý 4 thu 240tr"), /Trong sổ đã có thu 220\.000\.000đ[\s\S]*ghi thêm thu 20\.000\.000đ/);
    const r = await talk("sum", "1");
    assert.match(r, /cả quý là 240\.000\.000đ/); assert.ok(!/trên 1 tỷ:/.test(r), r);
    assert.match(await talk("sum", "sổ"), /Thu: 990\.000\.000đ/);
    assert.match(await talk("sum", "quý 4 thu 240tr"), /chưa ghi gì thêm/);
    assert.match(await talk("sum", "sửa quý 1 thu 200tr", "1"), /Quý 1\/2026: thu 200\.000\.000đ/);
    assert.match(await talk("sum", "quý 2 thu 300tr chi 100tr", "1"), /Quý 2\/2026: thu 300\.000\.000đ, chi 100\.000\.000đ/);
    assert.match(await talk("sum", "quý trước bán 200tr nha"), /quý 3\/2026: thu 200\.000\.000đ\?/);
    assert.match(await talk("sum", "1", "tháng 8 thu 45tr chi 20tr"), /Mình chưa ghi/);
    assert.match(await talk("sum", "sổ"), /Thu: 940\.000\.000đ\nChi: 100\.000\.000đ/);
  });

  test("«khai quý 4 thu 0» resta nel libro e fa uscire dal giro", async () => {
    await b.agree("zero"); await talk("zero", "khai quý 1 thu 150tr", "khai quý 2 thu 150tr", "khai quý 3 thu 150tr");
    const r = await talk("zero", "khai quý 4 thu 0");
    assert.match(r, /Quý 4\/2026: thu 0đ/); assert.match(r, /dưới 1 tỷ/); assert.ok(!/chưa có doanh thu quý 4/.test(r), r);
  });

  test("sopra 1 tỷ si dicono comunque i trimestri che mancano", async () => {
    await b.agree("gap"); await talk("gap", "thu 700tr ngày 10/8", "1", "thu 700tr ngày 10/11", "1");
    assert.match(await talk("gap", "sổ"), /muộn nhất là từ quý 4\. Sổ năm 2026 chưa có doanh thu quý 1/);
    assert.ok(!/chưa quá 1 tỷ/.test(await talk("gap", "quý 3")));
  });

  test("un importo non confermato non sparisce in silenzio", async () => {
    await b.agree("lost");
    assert.match(await talk("lost", "200k", "sổ"), /200\.000đ lúc nãy mình chưa ghi/);
    assert.match(await talk("lost", "200k", receipt(90_000)), /200\.000đ lúc nãy mình chưa ghi[\s\S]*90\.000đ/);
    await talk("lost", "sửa", "thu 500k");
    assert.match(await talk("lost", "khoản mới"), /Đã ghi[\s\S]*THU 500\.000đ/);
  });

  test("la correzione di un totale tocca il lato che nomina", async () => {
    await b.agree("side");
    for (const t of ["nhầm, chi 100tr", "sửa chi thành 100tr", "sửa chi phí thành 100tr"])
      assert.match(await talk("side", "quý 2 thu 300tr chi 90tr", t), /thu 300\.000\.000đ, chi 100\.000\.000đ\?/, t);
    assert.match(await talk("side", "nhầm, 310tr"), /thu 310\.000\.000đ, chi 100\.000\.000đ\?/, "senza lato vale il thu");
    assert.match(await talk("side", "quý 2 thu 300tr", "nhầm, chi 300tr"), /quý 2\/2026: chi 300\.000\.000đ\?/, "un lato solo: si sostituisce");
    assert.match(await talk("side", "quý 2 chi 90tr", "nhầm, thu 90tr"), /quý 2\/2026: thu 90\.000\.000đ\?/);
    assert.match(await talk("side", "1"), /Quý 2\/2026: thu 90\.000\.000đ\n/);
  });

  test("chi riscrive per intero ciò che il bot chiedeva non si sente dire «chưa ghi»", async () => {
    await b.agree("again");
    for (const [ask, full] of [["thu", "thu 500k"], ["chi", "chi 200k rau"], ["bán hàng", "bán hàng 500k"], ["thu 2", "thu 2tr"], ["thu 500", "thu 500k"], ["chi 5 xị", "chi 50k"], ["tju 500k", "thu 500k"], ["chi", receipt(90_000)]]) {
      const r = await talk("again", ask, full);
      assert.match(r, /^✅ Đã ghi/, ask); assert.ok(!/chưa ghi/.test(r), r);
    }
    const r = await talk("again", "thu 2", "chi 5tr");
    assert.match(r, /lúc nãy mình chưa ghi[\s\S]*Đã ghi/, "un'altra voce invece sì"); assert.ok(!/ 2đ/.test(r), r);
    assert.match(await talk("again", "tju 500k", "chi 9k"), /lúc nãy mình chưa ghi/);
    assert.match(await talk("again", "chi 5 xị rau", "thu 1tr"), /lúc nãy mình chưa ghi[\s\S]*Đã ghi/);
  });

  test("la foto scartata si riscrive a mano senza perdere la seguente, e chi ne chiude un'altra lo legge", async () => {
    for (const [uid, no] of [["re3", "3"], ["re2", "2"]]) {
      await b.agree(uid); await talk(uid, receipt(150_000, 0.4), receipt(250_000, 0.4), no);
      assert.match(await talk(uid, "chi 180k"), /CHI 180\.000đ[\s\S]*chưa chắc[\s\S]*250\.000đ/, no);
      await talk(uid, "1");
      assert.match(await talk(uid, "sổ"), /Chi: 430\.000đ/);
    }
    await b.agree("rent"); await talk("rent", receipt(150_000, 0.4), receipt(250_000, 0.4));
    assert.match(await talk("rent", "chi 2tr tiền nhà"), /bỏ ảnh 150\.000đ[\s\S]*"chi 150k"[\s\S]*Đã ghi/);
    assert.match(await talk("rent", "chi 3tr tiền điện"), /bỏ ảnh 250\.000đ[\s\S]*"chi 250k"[\s\S]*Đã ghi/);
    assert.match(await talk("rent", receipt(350_000, 0.4), "chi 500k có phải đóng thuế không?"), /chưa chắc[\s\S]*350\.000đ/, "una domanda non chiude la foto");
  });

  test("una vendita letta come spesa: riscritta con lo stesso importo, la foto è chiusa", async () => {
    await b.agree("flip");
    const r = await talk("flip", receipt(500_000, 0.4), "thu 500k");
    assert.match(r, /THU 500\.000đ/); assert.ok(!/ảnh/.test(r), r);
    await talk("flip", "1");
    assert.match(await talk("flip", "sổ"), /Thu: 500\.000đ\nChi: 0đ/);
  });

  test("un totale più basso del libro: si dice ciò che resta com'è", async () => {
    await b.agree("low"); await talk("low", "thu 220tr hôm qua");
    assert.match(await talk("low", "quý 4 thu 200tr chi 50tr"), /Trong sổ đã có thu 220\.000\.000đ, chi 0đ\. Đúng thì trả lời 1, mình ghi thêm chi 50\.000\.000đ là/);
    assert.match(await talk("low", "1"), /Quý 4\/2026: chi 50\.000\.000đ\nTrong sổ đã có thu 220\.000\.000đ, nhiều hơn số bạn gõ: mình giữ nguyên/);
    assert.match(await talk("low", "sổ"), /Thu: 220\.000\.000đ\nChi: 50\.000\.000đ/);
    await b.agree("low2"); await talk("low2", "chi 5tr");
    assert.match(await talk("low2", "quý 4 thu 100tr chi 3tr"), /Trong sổ đã có thu 0đ, chi 5\.000\.000đ[\s\S]*ghi thêm thu 100\.000\.000đ là/);
  });

  test("anche il totale di un trimestre, se non confermato, non sparisce in silenzio", async () => {
    await b.agree("lostq"); await talk("lostq", "thu 5tr hôm qua");
    const gone = /cả quý 1\/2026 lúc nãy mình chưa ghi[\s\S]*"quý 1\/2026 thu 200\.000\.000đ"/;
    for (const next of ["quý 2 thu 210tr", "chi 200k rau", "sổ", "ngành", receipt(90_000)])
      assert.match(await talk("lostq", "quý 1 thu 200tr", next), gone, String(next));
    for (const same of ["quý 1 thu 210tr", "khai quý 1 thu 210tr"]) assert.ok(!/chưa ghi/.test(await talk("lostq", "quý 1 thu 200tr", same)), same);
    // la frase proposta, ricopiata, resta un totale e non si somma
    const text = /gõ "(quý 4[^"]+)"/.exec(await talk("lostq", "quý 4 thu 200tr", "sổ"))[1];
    assert.match(await talk("lostq", text, "1"), /cả quý là 200\.000\.000đ/);
    assert.match(await talk("lostq", "sửa", "thu 500k", receipt(80_000)), /500\.000đ lúc nãy mình chưa ghi/);
    for (const next of ["ngành", "khai quý 1 thu 10tr"]) assert.match(await talk("lostq", "200k", next), /200\.000đ lúc nãy mình chưa ghi/, next);
  });

  test("lasciando la fila di foto si dice quali non sono nel libro", async () => {
    await b.agree("line"); await talk("line", ...[150_000, 250_000, 350_000].map((n) => receipt(n, 0.4)));
    assert.match(await talk("line", "thu 500k", "thu 300k", "thu 200k"), /chưa ghi: 150\.000đ, 250\.000đ, 350\.000đ\./);
  });

  test("spese che cominciano con sửa o khai, e i pomodori", async () => {
    await b.agree("rep"); await talk("rep", "thu 5tr");
    for (const t of ["sửa tủ lạnh 500k", "sửa bàn ghế 300k", "sửa cái quạt 200k", "khai trương quán 5tr", "50k cà chua"])
      assert.match(await talk("rep", t), /tiền bán hay tiền mua|Mình hiểu là/, t);
  });

  test("in inglese si risponde anche «out» e «money in»", async () => {
    await b.agree("en"); await talk("en", "english");
    assert.match(await talk("en", "200k", "out"), /OUT 200\.000đ|CHI 200\.000đ/);
    assert.match(await talk("en", "300k", "money in"), /IN 300\.000đ|THU 300\.000đ/);
  });

  const claimLink = (r) => /\/claim\/([\w.\-%]+)/.exec(r)?.[1];
  const claim = (token, phone, extra = {}) => b.api("/api/claim", { method: "POST", body: { token, phone, pin: "246810", acceptTerms: true, ...extra } });
  test("claim: un secondo Zalo non scollega il primo, e i saldi tenuti si dicono", async () => {
    const acc = (await register(b, "0911000041")).body.token;
    await b.api("/api/opening", { method: "POST", token: acc, body: { year: 2026, quarters: { 1: { revenue: 200_000_000 }, 4: { revenue: 240_000_000 } } } });
    await b.agree("m2"); const link = claimLink(await talk("m2", "khai quý 1 thu 300tr", "thu 2tr"));
    const r = await claim(link, "0911000041");
    assert.deepEqual([r.status, r.body.moved, r.body.kept, r.body.both], [200, 1, ["quý 1/2026"], ["quý 4/2026"]]);
    await b.agree("m3"); const second = claimLink(await talk("m3", "thu 400k"));
    const no = await claim(second, "0911000041");
    assert.deepEqual([no.status, no.body.code], [409, "other_zalo"]);
    assert.match(await talk("m2", "sổ"), /Sổ năm 2026/, "il primo resta collegato");
    assert.equal((await claim(second, "0911000042")).status, 200, "il link vale ancora");
  });

  test("prove del browser in un conto: niente sparisce o si raddoppia in silenzio", async () => {
    const trial = async (uid, q3) => {
      const q = "?uid=" + uid, post = (path, body) => b.api(path + q, { method: "POST", body });
      await post("/api/terms/accept", { version: (await b.api("/api/config")).body.terms.version });
      if (q3) await post("/api/opening", { year: 2026, quarters: { 3: { revenue: q3 } } });
      assert.equal((await post("/api/ledger", { type: "thu", amount: 90_000_000, date: "2026-11-10" })).status, 200);
    };
    await b.agree("tr"); await trial("wtrial1", 200_000_000);
    const fresh = await claim(claimLink(await talk("tr", "khai quý 3/2026 thu 300tr", "khai quý 4/2026 thu 240tr", "menu")), "0911000044", { anonUid: "wtrial1" });
    assert.deepEqual([fresh.status, fresh.body.moved, fresh.body.kept, fresh.body.both], [200, 3, ["quý 3/2026"], ["quý 4/2026"]]);
    const token = (await register(b, "0911000045")).body.token;
    await b.api("/api/opening", { method: "POST", token, body: { year: 2026, quarters: { 4: { revenue: 240_000_000 } } } });
    await trial("wtrial2");
    const adopt = () => b.api("/api/auth/adopt", { method: "POST", token, body: { anonUid: "wtrial2" } });
    assert.deepEqual((await adopt()).body, { ok: true, moved: 1, kept: [], both: ["quý 4/2026"] });
    assert.deepEqual((await adopt()).body, { ok: true, moved: 0, kept: [], both: [] });
  });

  test("collegando un conto in inglese, il trimestre contato due volte si dice anche lì", async () => {
    for (const [lang, phone, want] of [["en", "0911000046", /⚠️ quý 4\/2026 has both a declared total and recorded entries/], ["vi", "0911000047", /⚠️ quý 4\/2026 vừa có số tự khai vừa có khoản đã ghi/]]) {
      const token = (await register(b, phone)).body.token;
      await b.api("/api/profile", { method: "POST", token, body: { lang } });
      await b.api("/api/opening", { method: "POST", token, body: { year: 2026, quarters: { 4: { revenue: 240_000_000 } } } });
      await b.agree("dbl" + lang); await talk("dbl" + lang, "thu 90tr ngày 10/11");
      assert.match(await talk("dbl" + lang, (await b.api("/api/link/zalo-code", { method: "POST", token })).body.code), want);
    }
  });

  test("khai con incassi e spese già nel libro: ogni totale sta accanto alla sua cifra", async () => {
    await b.agree("side"); await talk("side", "thu 90tr ngày 10/11", "chi 30tr tiền hàng ngày 11/11", "khai quý 4/2026 thu 150tr chi 50tr");
    assert.match(await talk("side", "khai quý 4/2026 chi 40tr"), /thu 150\.000\.000đ \(cộng với 90\.000\.000đ đã ghi trong sổ, cả quý là 240\.000\.000đ\), chi 40\.000\.000đ \(cộng với 30\.000\.000đ đã ghi trong sổ, cả quý là 70\.000\.000đ\)/);
  });

  test("il campione non cambia il mestiere scelto, e il nome di prova segue nell'account", async () => {
    const q = "?uid=wchat10", post = (path, body) => b.api(path + q, { method: "POST", body });
    await post("/api/terms/accept", { version: (await b.api("/api/config")).body.terms.version });
    assert.equal((await post("/api/profile", { category: "distribution" })).status, 200);
    await post("/api/demo-seed"); await b.api("/api/demo-seed" + q, { method: "DELETE" });
    assert.equal((await b.api("/api/ledger" + q)).body.profile.category, "distribution");
    await post("/api/profile", { name: "Quán Cô Ba" });
    await post("/api/ledger", { type: "thu", amount: 700_000, date: "2026-12-29" });
    const { token } = (await register(b, "0911000043", { name: "", anonUid: "wchat10" })).body;
    const led = (await b.api("/api/ledger", { token })).body;
    assert.deepEqual([led.profile.name, led.profile.category, led.year.revenue], ["Quán Cô Ba", "distribution", 700_000]);
  });
});

// Il commercialista del cliente, e la riga che vede nell'elenco.
const agentOf = async (b, client, phone) => {
  const token = (await register(b, phone, { role: "agent" })).body.token;
  const code = (await b.api("/api/auth/me", { token })).body.account.agentCode;
  await b.api("/api/link-agent", { method: "POST", token: client, body: { code, confirm: true } });
  return token;
};
const rowOf = async (b, token) => (await b.api("/api/agent/clients", { token })).body.clients[0];

test("lo stesso libro da ottobre a gennaio: lo zero scade, il mestiere di prima resta", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sosach-anno-")), file = join(dir, "ledger.json");
  const at = async (now, port, talk) => { const b = await startBot({ now, port, env: { DATA_DIR: dir } }); try { await talk(b); } finally { await b.stop(); } };
  try {
    await at("2026-10-02T03:00:00Z", 3538, async (b) => {
      await b.agree("z"); await b.agree("late");
      for (const u of ["z", "late"]) for (const t of ["khai quý 1 thu 300tr quý 2 thu 300tr quý 3 thu 300tr", "khai quý 4/2026 thu 0"]) await b.say(u, t);
      const owner = (await register(b, "0911000051")).body.token;
      await b.api("/api/profile", { method: "POST", token: owner, body: { category: "distribution" } });
      await agentOf(b, owner, "0911000052");
    });
    // un conto di quando la data della scelta non c'era ancora
    const books = JSON.parse(readFileSync(file, "utf8"));
    assert.ok(books["u:0911000051"].profile.categoryAt); delete books["u:0911000051"].profile.categoryAt;
    writeFileSync(file, JSON.stringify(books));
    await at("2027-01-05T03:00:00Z", 3539, async (b) => {
      const r = await b.say("z", "sổ");
      assert.match(r, /Sổ năm 2026 chưa có doanh thu quý 4/); assert.ok(!/không phải nộp thuế/.test(r), r);
      // correggere le spese non rinnova lo zero, ridirlo sì
      assert.match(await b.say("z", "khai quý 4/2026 chi 40tr"), /chưa có doanh thu quý 4/);
      assert.match(await b.say("z", "khai quý 4/2026 thu 0"), /không phải nộp thuế/);
      await b.say("late", "thu 5tr ngày 20/12/2026");
      assert.match(await b.say("late", "sổ"), /quý 4 mới có số liệu từ 20\/12\/2026/);

      const [owner, agent] = await Promise.all(["0911000051", "0911000052"].map(async (phone) => (await b.api("/api/auth/login", { method: "POST", body: { phone, pin: "246810" } })).body.token));
      await b.api("/api/opening", { method: "POST", token: owner, body: { year: 2026, quarters: Object.fromEntries([1, 2, 3, 4].map((q) => [q, { revenue: 600_000_000 }])) } });
      const row = await rowOf(b, agent);
      assert.deepEqual([row.taxKnown, row.quarterTax], [true, 8_100_000]);
      const led = (await b.api("/api/ledger", { token: owner })).body;
      assert.deepEqual([led.categoryChosen, led.tax.known], [true, true]);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("oltre 1 tỷ con un buco prima: il commercialista non legge «nessuna imposta»", async () => {
  const b = await startBot({ now: "2027-04-20T03:00:00Z", port: 3538 });
  try {
    for (const [phone, first, want] of [["0911000053", "2027-02-20", [false, false]], ["0911000055", "2027-01-10", [true, true]]]) {
      const token = (await register(b, phone)).body.token;
      await b.api("/api/profile", { method: "POST", token, body: { category: "distribution" } });
      for (const [date, amount] of [[first, 4e8], ["2027-03-20", 4e8], ["2027-04-20", 3e8]]) await b.api("/api/ledger", { method: "POST", token, body: { type: "thu", amount, date } });
      const row = await rowOf(b, await agentOf(b, token, phone.replace(/.$/, (d) => +d + 1)));
      assert.deepEqual([row.yearStatus, row.exempt, row.taxKnown], ["crossed", ...want], first);
    }
  } finally { await b.stop(); }
});

test("una chiave AI revocata si vede dallo stato, senza aspettare una foto", async () => {
  const b = await startBot({ now: "2026-12-29T03:00:00Z", port: 3537, env: { ANTHROPIC_API_KEY: "test", FAKE_KEY: "401" } });
  try {
    const h = await b.api("/healthz"), bot = await b.api("/healthz/bot");
    assert.deepEqual([h.status, h.body.problems, h.body.aiKey], [200, ["ai_key"], "anthropic 401"]);
    assert.equal(bot.status, 503);
  } finally { await b.stop(); }
});
