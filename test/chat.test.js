// Conversazioni vere col server, orologio e Zalo finti: si leggono le RISPOSTE.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startBot } from "./bot.mjs";

const register = (b, phone, extra = {}) => b.api("/api/auth/register", { method: "POST",
  body: { phone, pin: "246810", name: "Quán Test", acceptTerms: true, ...extra } });

describe("dicembre: una persona nuova", () => {
  let b;
  before(async () => { b = await startBot({ now: "2026-12-29T03:00:00Z", port: 3534 }); });
  after(() => b.stop());

  test("il primo messaggio riceve UN esempio, non il muro del menu", async () => {
    for (const t of ["So", "xin chào", "Tỉ lệ tiền Sài sô", "huỷ"]) {
      const r = await b.say("nuovo", t);
      assert.match(r, /Thử ghi một khoản/, t);
      assert.match(r, /thử nghiệm và miễn phí/);
      assert.ok(r.length < 330, `${t}: ${r.length} caratteri`);
      assert.ok(!r.includes("/claim/"), "nessun link account prima di una voce");
    }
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
    assert.match(await b.say("t2", "đồng ý"), /Đã ghi số tự khai cho Quý 3\/2026/);
    const photo = await b.event("t3", "user_send_image", { attachments: [{ payload: { url: "http://127.0.0.1:1/x.jpg" } }] });
    assert.match(photo, /ĐỒNG Ý/);
    assert.match(photo, /ảnh hoá đơn/);
  });

  test("un guasto nostro non diventa colpa della foto", async () => {
    await b.say("t4", "đồng ý");
    const r = await b.event("t4", "user_send_image", { attachments: [{ payload: { url: "http://127.0.0.1:1/x.jpg" } }] });
    assert.match(r, /không phải do ảnh của bạn/);
    const h = await b.api("/healthz"), bot = await b.api("/healthz/bot");
    assert.deepEqual([h.status, h.body.problems], [200, ["photo_reader"]], "Render non deve riavviare per questo");
    assert.deepEqual([bot.status, bot.body.problems], [503, ["photo_reader"]]);
  });

  test("sửa: có cancella, không lo dice, il silenzio non cancella", async () => {
    await b.say("t5", "đồng ý"); await b.say("t5", "chi 20k trà"); await b.say("t5", "chi 30k đá");
    await b.say("t5", "sửa");
    assert.match(await b.say("t5", "không"), /chưa xoá gì/);
    await b.say("t5", "xoá");
    assert.match(await b.say("t5", "có"), /Đã xoá:[\s\S]*30\.000đ/);
    assert.match(await b.say("t5", "sổ"), /Chi: 20\.000đ/);
  });

  test("xoá dữ liệu: serve XOÁ HẾT, e poi non resta niente", async () => {
    await b.say("t6", "đồng ý"); await b.say("t6", "thu 100k");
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
  before(async () => { b = await startBot({ now: "2027-01-05T03:00:00Z", port: 3535 }); await b.say("g", "đồng ý"); });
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
