// Orologio finto e finto Zalo, per provare le date che contano (gennaio, fine
// trimestre) e leggere cosa risponde davvero il bot.
//   nel server:  NODE_OPTIONS="--import ./test/clock.mjs" FAKE_NOW=2027-01-05T03:00:00Z
//   nel test:    setClock("2027-01-05T03:00:00Z")
// Con FAKE_ZALO=1 ogni messaggio inviato esce su stdout come "@@BOT {json}".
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
  let n = 0;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).startsWith("https://openapi.zalo.me")) return real(url, opts);
    const body = JSON.parse(opts?.body || "{}");
    console.log("@@BOT " + JSON.stringify({ to: body.recipient?.user_id, text: body.message?.text }));
    return new Response(JSON.stringify({ error: 0, data: { message_id: "b" + ++n } }), { status: 200 });
  };
}
