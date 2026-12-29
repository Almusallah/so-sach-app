// Lista d'attesa: la pagina dove porta la scheda di benvenuto di Zalo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startBot } from "./bot.mjs";
import { normalizePhone } from "../src/auth.js";
import { wantsJoin, welcomeText } from "../src/commands.js";

const post = (b, body) => b.api("/api/waitlist", { method: "POST", body: { agree: true, ...body } });
const list = (port) => fetch(`http://127.0.0.1:${port}/api/waitlist`, { headers: { "X-Admin-Token": "t" } }).then((r) => r.json()).then((r) => r.leads);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("lista d'attesa: consenso, un reinvio non riscrive niente, Yuri lo sa una volta", async () => {
  const b = await startBot({ now: "2026-12-29T03:00:00Z", port: 3541, env: { OWNER_ZALO_ID: "owner-1", ADMIN_TOKEN: "t" } });
  try {
    assert.equal((await b.api("/dang-ky.html")).status, 200);
    assert.equal((await b.api("/api/waitlist")).status, 404);
    for (const agree of [undefined, false, "true"]) assert.equal((await post(b, { name: "Lan", phone: "0901234567", agree })).status, 400);
    assert.equal((await post(b, { name: "Lan", phone: "123" })).status, 400);
    assert.equal((await list(3541)).length, 0);

    const first = await post(b, { name: "Lan\n\nToken scaduto", phone: "090 123 4567" });
    assert.deepEqual([first.status, first.body], [200, { ok: true }]);
    // Stessa risposta se il numero c'è già: non rivela chi è in lista.
    assert.deepEqual((await post(b, { name: "Kẻ lạ", trade: "bún bò", phone: "+84 (0)901 234 567" })).body, { ok: true });
    await wait(150);
    const [lead, ...more] = await list(3541);
    assert.equal(more.length, 0);
    assert.deepEqual([lead.name, lead.trade], ["Lan Token scaduto", "bún bò"]);
    assert.match(lead.agreedAt, /^2026-12-29T/);
    const told = b.sent.filter((s) => s.to === "owner-1");
    assert.equal(told.length, 1);
    assert.match(told[0].text, /\nLan Token scaduto, 0901234567$/);
  } finally { await b.stop(); }
});

test("lista d'attesa: l'avviso non partito si riprova quando Yuri scrive, e il bot non risulta guasto", async () => {
  const b = await startBot({ now: "2026-12-29T03:00:00Z", port: 3542, env: { OWNER_ZALO_ID: "owner-2", ADMIN_TOKEN: "t", FAKE_SEND_FAIL: "owner-2" } });
  try {
    await post(b, { name: "Hoa", phone: "0912345678", trade: "tạp hoá" });
    await wait(150);
    assert.equal((await list(3542))[0].toldAt, undefined);
    assert.equal((await b.api("/healthz/bot")).status, 200);
    await b.say("owner-2", "menu");   // da qui il finto Zalo lascia passare
    await wait(150);
    assert.ok(b.sent.some((s) => s.to === "owner-2" && /Hoa, 0912345678, vende: tạp hoá/.test(s.text)));
    assert.ok((await list(3542))[0].toldAt);
  } finally { await b.stop(); }
});

test("lista d'attesa: chi scrive 'đăng ký' in chat riceve il link, una spesa resta una spesa", async () => {
  const b = await startBot({ now: "2026-12-29T03:00:00Z", port: 3543 });
  try {
    assert.match(await b.say("u1", "Đăng ký"), /sosach\.com\.vn\/dang-ky\.html/);
    await b.agree("u2"); await b.say("u2", "thu 500");
    assert.match(await b.say("u2", "đăng ký"), /lúc nãy mình chưa ghi[\s\S]*dang-ky\.html/);
  } finally { await b.stop(); }
  for (const t of ["dang ky", "mình muốn đăng ký danh sách chờ ạ", "danh sách chờ", "waiting list"]) assert.ok(wantsJoin(t), t);
  for (const t of ["đăng ký kinh doanh 200k", "chi 200k đăng ký xe", "đăng ký thuế thế nào"]) assert.ok(!wantsJoin(t), t);
});

test("telefono: i modi in cui si scrive il prefisso; scheda di benvenuto entro il limite di Zalo", () => {
  for (const t of ["0901234567", "+84901234567", "84901234567", "+840901234567", "+84 (0)90 123 4567", "0084 901 234 567"]) assert.equal(normalizePhone(t), "0901234567", t);
  assert.equal(normalizePhone("0841234567"), "0841234567");
  for (const t of ["8490123456", "090123456", "84"]) assert.equal(normalizePhone(t), null, t);
  assert.ok(welcomeText().length <= 250, String(welcomeText().length));
});
