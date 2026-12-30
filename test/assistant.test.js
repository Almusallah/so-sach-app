import { test } from "node:test";
import assert from "node:assert/strict";
import { makeAssistant, cleanReply, looksLikeQuestion, asksSomething, decorate, systemPrompt, assistantEnabled } from "../src/assistant.js";
import { sentByBot, sendText } from "../src/zalo.js";

const ctx = { today: "2026-12-29", lang: "vi", linked: false, snapshot: null };
const answer = (o, stop = "end_turn") => ({ stop_reason: stop, usage: {}, content: [{ type: "text", text: JSON.stringify(o) }] });
const fake = (fn) => { const calls = []; return { calls, beta: { messages: { create: async (p) => { calls.push(p); return fn(p, calls.length); } } } }; };
const good = { reply: "Hiện miễn phí bạn nhé.", needs_human: false, topic: "price" };

test("domande che cominciano come un importo sono DOMANDE, le voci restano voci", () => {
  for (const q of ["bán cà phê thì đóng thuế bao nhiêu", "mua gói bao nhiêu tiền", "thu 500k co phai dong thue khong",
    "bán 500k có phải đóng thuế không?", "chi phí nào được trừ?", "dùng làm sao vậy shop"]) assert.equal(looksLikeQuestion(q), true, q);
  for (const e of ["thu 2tr4", "chi 500k tiền rau hôm qua", "bán được 3 triệu hôm nay", "chi 200k không hoá đơn",
    "thu 500k", "chi 1tr mua gia vị", "mua cà phê 120k"]) assert.equal(looksLikeQuestion(e), false, e);
});

test("la richiesta: prompt fisso, contesto dopo il messaggio, nessuno strumento", async () => {
  const c = fake(() => answer(good));
  const out = await makeAssistant({ client: c }).answer("u1", "gia bao nhieu", ctx);
  assert.deepEqual(out, { reply: good.reply, needsHuman: false, topic: "price", first: true });
  const p = c.calls[0];
  assert.equal(p.tools, undefined);
  assert.equal(p.system[0].text, systemPrompt());
  assert.ok(!p.system[0].text.includes("2026-12-29"), "la data non deve entrare nella parte in cache");
  assert.deepEqual(p.messages.map((m) => m.role), ["user", "system"]);
  assert.equal(p.messages[0].content, "gia bao nhieu");
});

const said = (by, text) => ({ by, text });
test("la conversazione passata: ruoli, chi ha scritto cosa, presentazione quando subentra a Yuri", async () => {
  const c = fake(() => answer(good)), a = makeAssistant({ client: c });
  const r1 = await a.answer("u", "due", ctx, [said("user", "uno"), said("bot", "R1")]);
  assert.deepEqual(c.calls[0].messages.map((m) => m.role), ["user", "assistant", "user", "system"]);
  assert.deepEqual(c.calls[0].messages.map((m) => m.content).slice(0, 3), ["uno", "R1", "due"]);
  assert.ok(!c.calls[0].messages.at(-1).content.includes("tự tay nhắn"));
  // Comincia Yuri: per l'API il primo messaggio resta della persona, e la nota dice chi ha scritto.
  const r2 = await a.answer("u", "2", ctx, [said("yuri", "Chào bạn, mình là Yuri")]);
  assert.deepEqual(c.calls[1].messages.map((m) => m.role), ["user", "assistant", "user", "system"]);
  assert.equal(c.calls[1].messages[1].content, "[Yuri nhắn] Chào bạn, mình là Yuri");
  assert.match(c.calls[1].messages.at(-1).content, /tự tay nhắn/); assert.ok(!c.calls[1].messages.at(-1).content.includes("Chào bạn"), "il testo non entra nel messaggio di sistema");
  const r3 = await a.answer("u", "x", ctx, [said("user", "a"), said("bot", "b"), said("yuri", "c")]);
  assert.deepEqual([r1.first, r2.first, r3.first], [false, true, true]);
});

test("frase ripetuta e risposta in ritardo arrivano al modello come istruzioni, mai il testo dell'utente", async () => {
  const c = fake(() => answer(good)), a = makeAssistant({ client: c });
  await a.answer("u", "SEGRETO", { ...ctx, repeated: true, lateMinutes: 61 }, [said("user", "SEGRETO"), said("bot", "R")]);
  const note = c.calls[0].messages.at(-1);
  assert.equal(note.role, "system");
  assert.match(note.content, /3 lựa chọn/); assert.match(note.content, /61 phút/); assert.ok(!note.content.includes("SEGRETO"));
  await a.answer("u", "x", ctx);
  assert.ok(!/3 lựa chọn|phút/.test(c.calls[1].messages.at(-1).content));
});

test("ogni guasto torna null: il chiamante manda il menu", async () => {
  const cases = [
    () => { throw new Error("rete"); },
    () => answer(good, "refusal"), () => answer(good, "max_tokens"), () => answer(good, "schema_enforcement_failed"),
    () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "{rotto" }] }),
    () => ({ stop_reason: "end_turn", content: [] }),
    () => answer({ ...good, reply: "Mình đã ghi 500k vào sổ rồi nhé." }),
    () => answer({ ...good, reply: "Xem ở https://evil.example/abc" }),
  ];
  for (const f of cases) assert.equal(await makeAssistant({ client: fake(f) }).answer("u", "x", ctx), null);
});

test("i tetti giornalieri fermano la spesa, e il giorno dopo ripartono", async () => {
  let t = Date.UTC(2026, 11, 29);
  const c = fake(() => answer(good));
  const a = makeAssistant({ client: c, now: () => t, perUserDaily: 2, globalDaily: 3 });
  assert.ok(await a.answer("a", "1", ctx)); assert.ok(await a.answer("a", "2", ctx));
  assert.equal(await a.answer("a", "3", ctx), null);
  assert.ok(await a.answer("b", "1", ctx));
  assert.equal(await a.answer("c", "1", ctx), null);
  assert.equal(c.calls.length, 3);
  t += 864e5;
  assert.ok(await a.answer("a", "4", ctx));
});

test("cleanReply: niente markdown, link solo al nostro sito", () => {
  assert.equal(cleanReply("**Chào** bạn"), "Chào bạn");
  assert.ok(cleanReply("Vào https://sosach.com.vn/ nhé"));
  assert.equal(cleanReply("https://sosach.com.vn.evil.com"), null);
  assert.equal(cleanReply("x".repeat(5000)), null);
});

test("avvisi aggiunti dal codice: AI alla prima risposta, fisco quando si parla di tasse", () => {
  const s = decorate({ reply: "R", topic: "tax", first: true }, { handoff: "👤 H" });
  assert.match(s, /đại lý thuế/); assert.match(s, /trợ lý AI.*thử nghiệm/); assert.match(s, /👤 H/);
  assert.equal(decorate({ reply: "R", topic: "price", first: false }), "R");
});

test("spento se manca ASSISTANT=on o la chiave", () => {
  const old = { a: process.env.ASSISTANT, k: process.env.ANTHROPIC_API_KEY };
  process.env.ASSISTANT = "on"; delete process.env.ANTHROPIC_API_KEY;
  assert.equal(assistantEnabled(), false);
  process.env.ANTHROPIC_API_KEY = "x"; assert.equal(assistantEnabled(), true);
  process.env.ASSISTANT = "off"; assert.equal(assistantEnabled(), false);
  for (const [n, v] of [["ASSISTANT", old.a], ["ANTHROPIC_API_KEY", old.k]]) v === undefined ? delete process.env[n] : process.env[n] = v;
});

test("un messaggio scritto a mano da Yuri si distingue da quelli del bot", async () => {
  await sendText("uX", "Xin chào\nbạn");           // senza token: non parte, ma resta annotato
  assert.equal(sentByBot("uX", { text: "Xin chào bạn" }), true);
  assert.equal(sentByBot("uX", { text: "Chào, mình là Yuri" }), false);
  assert.equal(sentByBot("uY", { text: "Xin chào bạn" }), false);
});

test("un comando suggerito che il parser non legge non arriva a nessuno", () => {
  assert.ok(cleanReply('Bạn gõ "thu 500k" nhé.'));
  assert.ok(cleanReply('Sổ ghi "thu chi" giúp bạn.'), "senza cifre non è un comando");
  assert.equal(cleanReply('Bạn gõ "thu 12xyz" nhé.'), null);
});

test("il prompt dice la legge verificata, non quella vecchia", () => {
  const p = systemPrompt();
  assert.match(p, /01\/TKN-CNKD/);
  assert.match(p, /31\/01\/2027/);
  assert.match(p, /KHÔNG phải nộp tờ khai quý/);
  assert.match(p, /TNCN chỉ tính trên phần vượt 1 tỷ/);
  assert.ok(!/vẫn phải nộp tờ khai/i.test(p));
});

test("una voce completa non è una domanda per colpa di «cà chua» o «chị Hà»", async () => {
  const { parseMoneyCommand } = await import("../src/amount.js");
  const ask = (t) => asksSomething(t, parseMoneyCommand(t, { today: "2026-12-29" }));
  for (const t of ["chi 100k cà chua", "chi 20k sữa chua", "thu 500k chị Hà", "chi 1tr trả nợ vay", "chi 300k mua váy", "chi 150k quạt hỏng", "thu 2tr\nchi 200k rau\nchi 100k cà chua", "thu 500k"])
    assert.equal(ask(t), false, t);
  for (const t of ["bán 500k có phải đóng thuế không", "thu 500k được không", "thu 500k chưa", "thu 500k?", "chi phí nào được trừ", "giá bao nhiêu", "bán 500k thì thuế bao nhiêu"])
    assert.equal(ask(t), true, t);
});

test("isAgreement: «đồng ý» con le cortesie, mai una domanda o un rifiuto", async () => {
  const { isAgreement } = await import("../src/terms.js");
  for (const t of ["đồng ý", "ĐỒNG Ý", "đồng ý.", "Tôi đồng ý nhé", "ok đồng ý", "dạ em đồng ý ạ", "đồng ý luôn", "dong y", "I agree"]) assert.equal(isAgreement(t), true, t);
  for (const t of ["không đồng ý", "đồng ý là sao", "đồng ý cái gì", "chưa đồng ý", "đồng ý?", "ok", "I disagree"]) assert.equal(isAgreement(t), false, t);
});
