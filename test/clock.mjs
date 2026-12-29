// Orologio finto e finto Zalo, per provare le date che contano (gennaio, fine
// trimestre) e leggere cosa risponde davvero il bot.
//   nel server:  NODE_OPTIONS="--import ./test/clock.mjs" FAKE_NOW=2027-01-05T03:00:00Z
//   nel test:    setClock("2027-01-05T03:00:00Z")
// Con FAKE_ZALO=1 ogni messaggio inviato esce su stdout come "@@BOT {json}".
import { existsSync } from "node:fs";
const RealDate = Date;

export function setClock(iso) {
  let shift = RealDate.parse(iso) - RealDate.now();
  // Un test che deve lasciar passare un'attesa la salta: kill("SIGUSR2") = +11 s.
  process.on("SIGUSR2", () => { shift += 11_000; });
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + shift); }
    static now() { return RealDate.now() + shift; }
  };
}
if (process.env.FAKE_NOW) setClock(process.env.FAKE_NOW);

if (process.env.FAKE_ZALO) {
  const real = globalThis.fetch;
  let n = 0, owner = false;
  globalThis.fetch = async (url, opts) => {
    // Foto finte: l'indirizzo contiene ciò che il lettore "vedrà".
    //   https://photo.test/{"type":"chi","amount":200000,"confidence":0.4}
    if (String(url).startsWith("https://photo.test/")) return new Response(decodeURIComponent(new URL(url).pathname.slice(1)), { headers: { "content-type": "image/jpeg" } });
    if (String(url).startsWith("https://api.anthropic.com/v1/models/")) return new Response("{}", { status: Number(process.env.FAKE_KEY || 200) });
    if (process.env.FAKE_PHOTO && String(url) === "https://api.anthropic.com/v1/messages") {
      const text = Buffer.from(JSON.parse(opts.body).messages[0].content[0].source.data, "base64").toString();
      return /^\d{3}:/.test(text) ? new Response(text.slice(4), { status: Number(text.slice(0, 3)) }) : Response.json({ content: [{ type: "text", text }] });
    }
    if (!String(url).startsWith("https://openapi.zalo.me")) return real(url, opts);
    const body = JSON.parse(opts?.body || "{}");
    // FAKE_SEND_FAIL=uid: Zalo rifiuta (-230) finché quella persona non scrive (test/bot.mjs lascia un file).
    if (process.env.FAKE_SEND_FAIL === body.recipient?.user_id && !(owner = owner || existsSync(process.env.DATA_DIR + "/owner-wrote"))) return Response.json({ error: -230 });
    console.log("@@BOT " + JSON.stringify({ to: body.recipient?.user_id, text: body.message?.text }));
    return new Response(JSON.stringify({ error: 0, data: { message_id: "b" + ++n } }), { status: 200 });
  };
}
