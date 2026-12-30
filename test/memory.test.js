// Memoria breve e pausa dell'assistente: chi scrive, chi risponde, quando.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBot } from "./bot.mjs";
import { timesSaid, needsAnswer, MEMORY_DAYS } from "../src/memory.js";

const Q = "Tỉ lệ tiền Sài sô";
const turns = (...a) => a.map((x) => ({ by: x.startsWith("bot:") ? "bot" : x.startsWith("yuri:") ? "yuri" : "user", text: x.replace(/^(bot|yuri):/, "") }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const AI = { ASSISTANT: "on", ANTHROPIC_API_KEY: "test", FAKE_AI: "1", OWNER_ZALO_ID: "yuri" };
const NOW = "2026-12-30T05:00:00Z";

test("timesSaid: solo le ripetizioni di fila, e dopo una risposta", () => {
  assert.equal(timesSaid(turns(Q)), 1);
  assert.equal(timesSaid(turns(Q, "bot:a", "ti le tien sai so.")), 2, "accenti e punteggiatura non contano");
  assert.equal(timesSaid(turns(Q, "bot:a", Q, "bot:b", Q)), 3);
  assert.equal(timesSaid(turns(Q, "bot:a", Q, "yuri:b", Q)), 1, "Yuri ha chiesto di riscrivere: si ricomincia");
  assert.equal(timesSaid(turns(Q, Q, Q)), 1, "nessuno le ha risposto: insiste, non ripete");
  assert.equal(timesSaid(turns(Q, "bot:a", "làm sao dùng", "bot:b", Q)), 1, "in mezzo ha parlato d'altro");
  assert.equal(timesSaid(turns("yuri:ciao", Q)), 1);
  for (const t of ["ok", "cảm ơn bạn nhé", "Xin chào shop", "alo", "1", "2", "👍", "dạ", "số 2", "2 nhé", "đúng rồi", "shop ơi", "hiểu rồi", "chưa", "hihi", "ok r", "okk", "à ok", "hiểu r", "cảm ơn chú", "cảm ơn bạn đã giúp", "tuyệt vời", "alo?"]) assert.equal(timesSaid(turns(t, "bot:a", t, "bot:b", t)), 1, t);
});

test("needsAnswer: ringraziare Yuri non è una domanda in sospeso", () => {
  for (const t of ["dạ cảm ơn anh nhé", "ok", "👍", "vâng ạ", "Dạ vâng ạ, cảm ơn shop nhiều", "mình hiểu rồi", "ok để mình thử nhé", "em chào anh", "cảm ơn anh Yuri", "ok r", "cảm ơn chú nhiều", "đã hiểu"]) assert.equal(needsAnswer(t), false, t);
  for (const t of ["2", "số 2", "không được", "chưa hiểu", "được không", "đúng không", "mình bán quần áo", "bán", "alo cho hỏi giá", "ok vậy giá sao", "được à?", "dùng luôn à", "ok chưa ạ", "ok không shop", "alo?", "??", "có không", "còn không", "chưa hiểu gì hết"]) assert.equal(needsAnswer(t), true, t);
});

test("i giorni promessi nei termini sono quelli del codice", () => {
  const html = readFileSync(new URL("../public/dieu-khoan.html", import.meta.url), "utf8");
  assert.ok(html.includes(`tối đa ${MEMORY_DAYS} ngày`) && html.includes(`for up to ${MEMORY_DAYS} days`));
});

describe("in chat", () => {
  let b;
  before(async () => { b = await startBot({ now: NOW, port: 3571, env: AI }); });
  after(() => b.stop());
  const last = () => b.asked.at(-1).map((m) => m.content);
  const chats = () => { try { return JSON.parse(readFileSync(join(b.dir, "chats.json"), "utf8")); } catch { return {}; } };

  test("la stessa frase: risposta, scelta 1-2-3, avviso a Yuri, poi silenzio", async () => {
    assert.match(await b.say("a", Q), /^R\d+[\s\S]*trợ lý AI/);
    assert.ok(!/3 lựa chọn/.test(last().at(-1)));
    assert.match(await b.say("a", Q), /^R\d+$/, "la presentazione non si ripete");
    assert.match(last().at(-1), /3 lựa chọn/);
    const n = b.asked.length, from = b.sent.length;
    assert.match(await b.say("a", Q), /chưa hiểu đúng ý câu này[\s\S]*đã báo cho Yuri/);
    assert.ok(b.sent.slice(from).some((s) => s.to === "yuri" && s.text.includes(Q)), "Yuri riceve la frase");
    assert.equal(await b.say("a", Q), "");
    assert.equal(b.asked.length, n, "dalla terza volta l'AI non si interpella più");
    assert.match(await b.say("a", "bán áo thì sao vậy"), /^R\d+$/, "un'altra domanda riceve risposta");
  });

  test("il numero scelto arriva all'assistente con la conversazione", async () => {
    await b.say("c", Q); await b.say("c", Q);
    assert.match(await b.say("c", "2"), /^R\d+$/);
    assert.equal(last().filter((x) => x === Q).length, 2);
  });

  test("dopo un messaggio di Yuri tace un'ora, poi risponde lui a chi aspetta, sapendo cosa ha detto", async () => {
    await b.say("d", "giá bao nhiêu");
    await b.yuri("d", "Chào bạn, mình là Yuri, bạn bán gì?");
    const n = b.asked.length;
    assert.equal(await b.say("d", "mình bán áo thì thuế sao"), "");
    assert.equal(b.asked.length, n);
    assert.match(await b.say("d", "menu"), /GHI SỔ/, "i comandi funzionano anche in pausa");
    const from = b.sent.length;
    await b.hour(); await wait(500);
    const got = b.sent.slice(from).filter((s) => s.to === "d");
    assert.equal(got.length, 1, "una risposta sola"); assert.match(got[0].text, /^R\d+[\s\S]*trợ lý AI/, "si presenta di nuovo");
    assert.ok(last().includes("[Yuri nhắn] Chào bạn, mình là Yuri, bạn bán gì?")); assert.ok(!last().at(-1).includes("bạn bán gì")); assert.match(last().at(-1), /6\d phút/);
    await wait(400);
    assert.equal(b.sent.slice(from).filter((s) => s.to === "d").length, 1);
  });

  test("se nel frattempo risponde Yuri, l'assistente non aggiunge niente", async () => {
    await b.yuri("e", "Chào bạn"); await b.say("e", "có mất phí không vậy"); await b.yuri("e", "Miễn phí nhé");
    const from = b.sent.length;
    await b.hour(); await wait(500);
    assert.deepEqual(b.sent.slice(from).filter((s) => s.to === "e"), []);
    // …neanche se Yuri scrive mentre l'assistente sta pensando
    const p = b.say("e", "ai:slow dùng sao"); await wait(250); await b.yuri("e", "Để mình trả lời"); 
    assert.equal(await p, "");
    await wait(500);
    assert.deepEqual(b.sent.slice(from).filter((s) => s.to === "e"), []);
  });

  test("la scheda di benvenuto di Zalo non è Yuri", async () => {
    await b.yuri("f", 'Chào Hoa! Bán được thì nhắn "thu 500k". Bạn đăng ký danh sách chờ trước rồi dùng thử luôn nhé 👇');
    await b.yuri("f", "Sổ Sạch — trợ lý ghi sổ cho hộ kinh doanh");
    assert.match(await b.say("f", "dùng sao vậy"), /^R\d+/);
    assert.ok(!/tự tay nhắn/.test(last().at(-1)));
  });

  test("due messaggi ravvicinati: due risposte, in ordine", async () => {
    const from = b.sent.length;
    await Promise.all([b.say("g", "uno mấy vậy"), wait(15).then(() => b.say("g", "due mấy vậy"))]); await wait(300);
    const texts = b.sent.slice(from).filter((s) => s.to === "g").map((s) => +/^R(\d+)/.exec(s.text)[1]);
    assert.equal(texts.length, 2); assert.ok(texts[0] < texts[1]);
    assert.deepEqual(last().slice(0, 1), ["uno mấy vậy"]); assert.equal(last().at(-2), "due mấy vậy");
  });

  test("assistente guasto: menu, e chi aspettava viene passato a Yuri", async () => {
    assert.ok((await b.say("h", "ai:500 gì vậy")).length > 20);
    await b.yuri("h", "Chào bạn"); await b.say("h", "ai:500 sao vậy");
    const from = b.sent.length;
    await b.hour(); await wait(500);
    assert.match(b.sent.slice(from).filter((s) => s.to === "h").map((s) => s.text).join(), /báo cho Yuri/);
  });

  test("«xoá dữ liệu» cancella anche la memoria", async () => {
    await b.say("w", "app này là gì");
    assert.equal(chats().w.turns.length, 2);
    await b.say("w", "xoá dữ liệu");
    assert.match(await b.say("w", "XOÁ HẾT"), /đã xoá/);
    assert.equal(chats().w, undefined);
    await b.say("w", "app này là gì");
    assert.equal(b.asked.at(-1).length, 2, "si ricomincia da zero");
  });

  test("ringraziare Yuri non fa scrivere l'assistente un'ora dopo; una domanda rimasta aperta sì", async () => {
    for (const [u, words] of [["t1", ["dạ cảm ơn anh nhé"]], ["t2", ["👍"]], ["t3", ["ok"]], ["t4", ["thuế thì sao vậy", "dạ"]], ["t5", ["2"]], ["t6", ["mình bán quần áo"]]]) {
      await b.yuri(u, "Miễn phí nhé bạn"); for (const w of words) assert.equal(await b.say(u, w), "", w);
    }
    const from = b.sent.length;
    await b.hour(); await wait(900);
    assert.deepEqual(b.sent.slice(from).map((s) => s.to).filter((u) => /^t\d/.test(u)).sort(), ["t4", "t5", "t6"]);
    assert.match(await b.say("t6", "bán áo"), /bao nhiêu/, "senza Yuri è di nuovo una vendita");
  });

  test("in pausa le voci del libro funzionano tutte, anche in gergo e a pezzi", async () => {
    await b.agree("i"); await b.yuri("i", "Chào bạn");
    for (const w of ["bán áo 2 xị", "ghi chi", "hôm nay thu"]) assert.notEqual(await b.say("i", w), "", w);
    await b.say("i", "chi"); await b.say("i", "mua rau");
    assert.match(await b.say("i", "50k"), /CHI 50\.000đ/);
  });

  test("un «ok» alla risposta in ritardo non accetta i termini chiesti prima", async () => {
    await b.yuri("ii", "Chào bạn"); await b.say("ii", "app này dùng sao vậy");
    assert.match(await b.say("ii", "thu 500k"), /ĐỒNG Ý/);
    const from = b.sent.length;
    await b.hour(); await wait(500);
    assert.equal(b.sent.slice(from).filter((s) => s.to === "ii").length, 1);
    assert.ok(!/Đã ghi/.test(await b.say("ii", "👍")));
    assert.match(await b.say("ii", "đồng ý"), /500\.000đ/, "«đồng ý» vale ancora");
  });

  test("la scelta 1-2-3 non arriva sotto una domanda 1/2 del libro", async () => {
    await b.agree("jj"); await b.say("jj", "ai:slow giá sao vậy");
    const from = b.sent.length, p = b.say("jj", "ai:slow giá sao vậy");
    await wait(200); await b.say("jj", "500k"); await p; await wait(500);
    const got = b.sent.slice(from).filter((s) => s.to === "jj").map((s) => s.text);
    assert.equal(got.length, 1); assert.match(got[0], /1[\s\S]*2/);
    assert.match(await b.say("jj", "2"), /CHI 500\.000đ/); await wait(900);
    assert.match(b.sent.filter((s) => s.to === "jj").at(-1).text, /^R\d+/, "la risposta arriva dopo");
  });

  test("Yuri che parla della lista d'attesa resta Yuri", async () => {
    await b.yuri("kk", "Bạn cứ đăng ký danh sách chờ trước rồi dùng thử nhé, có gì cứ hỏi mình.");
    assert.equal(await b.say("kk", "đăng ký rồi thì sao nữa anh"), "");
  });

  test("in ritardo l'assistente può decidere che non serve rispondere", async () => {
    await b.yuri("u", "Chào bạn"); await b.say("u", "ai:quiet để tối em xem");
    const from = b.sent.length;
    await b.hour(); await wait(500);
    assert.deepEqual(b.sent.slice(from).filter((s) => s.to === "u"), []);
  });

  test("la stessa frase quattro volte di fretta: una risposta sola, nessun avviso", async () => {
    const from = b.sent.length;
    await Promise.all([0, 1, 2, 3].map((i) => wait(i * 60).then(() => b.say("q", "ai:slow giá sao vậy")))); await wait(700);
    assert.deepEqual(b.sent.slice(from).map((s) => s.to), ["q"]);
  });

  test("Yuri risponde a due domande mentre l'assistente pensa alla prima: un'ora dopo non le riprende", async () => {
    const from = b.sent.length;
    const p = [b.say("r", "ai:slow giá sao vậy"), wait(80).then(() => b.say("r", "thuế thì sao vậy"))];
    await wait(250); await b.yuri("r", "Miễn phí nhé, còn thuế thì dưới 1 tỷ không phải nộp"); await Promise.all(p); await wait(600);
    await b.hour(); await wait(500);
    assert.deepEqual(b.sent.slice(from).filter((s) => s.to === "r"), []);
  });

  test("dopo la terza volta, se Yuri chiede di riscrivere la risposta arriva", async () => {
    for (let i = 0; i < 3; i++) await b.say("s", Q);
    await b.yuri("s", "Bạn nhắn lại giúp mình nhé"); await b.say("s", Q);
    const from = b.sent.length;
    await b.hour(); await wait(500);
    assert.match(b.sent.slice(from).filter((s) => s.to === "s").map((s) => s.text).join(), /^R\d+/);
  });

  test("la stessa domanda sul proprio libro, dopo nuove voci, è una domanda nuova", async () => {
    await b.agree("x");
    for (let i = 1; i <= 4; i++) {
      await b.say("x", `thu ${i}00k`);
      assert.match(await b.say("x", "tổng cộng mình lời sao rồi vậy"), /^R\d+/, `giorno ${i}`);
      assert.ok(!/3 lựa chọn/.test(last().at(-1)));
    }
  });

  test("con una domanda 1/2 del libro aperta non si offrono altre scelte numerate", async () => {
    await b.agree("y"); await b.say("y", "giá sao vậy");
    await b.yuri("y", "Chào bạn"); await b.say("y", "giá sao vậy");
    const n = b.asked.length;
    await b.hour();
    assert.match(await b.say("y", "500k"), /1[\s\S]*2/); await wait(400);
    // la risposta in ritardo può arrivare prima o dopo la domanda, mai in mezzo
    const late = b.asked.length > n;
    assert.match(await b.say("y", "1"), /500\.000đ/); await wait(500);
    assert.ok(late || b.asked.length > n, "chi aspettava riceve comunque la risposta");
  });

  test("terza volta: Yuri è avvisato anche se l'avviso precedente è di pochi minuti prima", async () => {
    await b.say("z", "ai:human cho mình gặp người thật với"); const from = b.sent.length;
    for (let i = 0; i < 3; i++) await b.say("z", Q);
    assert.ok(b.sent.slice(from).some((s) => s.to === "yuri" && s.text.includes(Q)));
  });

  test("una richiesta che l'AI rifiuta non blocca le domande dopo", async () => {
    await b.say("k", "ai:500 gì vậy");
    assert.match(await b.say("k", "giá sao vậy"), /^R\d+/);
    assert.ok(!last().some((x) => x.includes("ai:500")));
  });

  test("Yuri risponde con una foto: vale come risposta, ma solo se era già in chat", async () => {
    await b.yuri("m", "Chào bạn"); await b.say("m", "đăng ký ở đâu vậy"); await b.yuriPhoto("m"); await b.yuriPhoto("n");
    assert.match(await b.say("n", "dùng sao vậy"), /^R\d+/);
    const from = b.sent.length;
    await b.hour(); await wait(500);
    assert.deepEqual(b.sent.slice(from).filter((s) => s.to === "m"), []);
  });

  test("scegliere «2 tỉ lệ thuế» non è una spesa di due miliardi; chi scrive in inglese resta in inglese", async () => {
    await b.say("o", Q); await b.say("o", Q);
    for (const w of ["2 tỉ lệ thuế", "dạ số 2 ti le thue"]) assert.match(await b.say("o", w), /^R\d+$/, w);
    await b.say("p", "how much does it cost?"); await b.say("p", "how much does it cost?");
    assert.match(await b.say("p", "how much does it cost?"), /Sorry, I still[\s\S]*let Yuri/);
  });

  test("un'emoji sul taglio del testo non rovina la richiesta", async () => {
    await b.yuri("j", "a".repeat(1499) + "👋"); await b.hour();
    assert.match(await b.say("j", "dùng sao vậy"), /^R\d+/);
    assert.ok(last().every((x) => x.isWellFormed())); assert.ok(chats().j.turns.every((x) => x.text.isWellFormed()));
  });

  test("scollegare Zalo dal sito e poi cancellare l'account cancella anche la conversazione", async () => {
    const reg = (await b.api("/api/auth/register", { method: "POST", body: { phone: "0911000777", pin: "246810", name: "Cô Ba", acceptTerms: true } })).body;
    const { code } = (await b.api("/api/link/zalo-code", { method: "POST", token: reg.token, body: {} })).body;
    await b.say("l", code); await b.say("l", "app này là gì vậy");
    assert.ok(chats().l);
    assert.equal((await b.api("/api/link/zalo", { method: "DELETE", token: reg.token })).status, 200);
    assert.equal(chats().l, undefined);
    // un altro Zalo sullo stesso account: la conversazione del primo se ne va
    for (const u of ["l1", "l2"]) {
      await b.say(u, (await b.api("/api/link/zalo-code", { method: "POST", token: reg.token, body: {} })).body.code); await b.say(u, "app này là gì vậy");
    }
    assert.deepEqual([chats().l1, !!chats().l2], [undefined, true]);
    assert.equal((await b.api("/api/account/delete", { method: "POST", token: reg.token, body: { pin: "246810" } })).status, 200);
    assert.equal(chats().l2, undefined);
  });

  test("le voci e i comandi non entrano nella memoria", async () => {
    await b.say("v", "sổ"); await b.say("v", "thu 500k"); await b.say("v", "menu");
    assert.equal(chats().v, undefined);
  });
});

test("riavvio: la memoria resta, scade dopo i giorni promessi, e le pause di 12 ore della versione prima non contano", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sosach-memoria-")), file = (n) => join(dir, n), t = Date.parse(NOW), day = 864e5;
  try {
    writeFileSync(file("chats.json"), JSON.stringify({
      old: { turns: [{ by: "user", text: "vecchio", at: t - 3.1 * day }] },
      mix: { turns: [{ by: "user", text: "vecchio", at: t - 3.1 * day }, { by: "bot", text: "nuovo", at: t - day }] },
      wait: { waiting: true, turns: [{ by: "yuri", text: "Chào bạn", at: t - 2 * 36e5 }, { by: "user", text: "giá sao vậy", at: t - 1.5 * 36e5 }] },
      stale: { waiting: true, turns: [{ by: "user", text: "giá sao vậy", at: t - 20 * 36e5 }] },
    }));
    writeFileSync(file("settings.json"), JSON.stringify({ assistant_pause: { mix: t + 9 * 36e5, fresh: t + 11.9 * 36e5 } }));
    const b = await startBot({ now: NOW, port: 3572, env: { ...AI, DATA_DIR: dir } });
    try {
      await wait(700);
      assert.deepEqual(b.sent.map((s) => s.to), ["wait"], "risponde solo a chi aspetta da poco");
      const c = JSON.parse(readFileSync(file("chats.json"), "utf8"));
      assert.equal(c.old, undefined); assert.deepEqual(c.mix.turns.map((x) => x.text), ["nuovo"]); assert.equal(c.stale.waiting, undefined);
      assert.match(await b.say("mix", "còn gì nữa không vậy"), /^R\d+$/);
      assert.equal(await b.say("fresh", "giá sao vậy"), "", "Yuri ha scritto sei minuti prima dell'aggiornamento");
    } finally { await b.stop(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
