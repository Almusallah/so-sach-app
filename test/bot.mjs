// Avvia il server vero con orologio e Zalo finti, e fa parlare un utente.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

export async function startBot({ now, port, env = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "sosach-chat-"));
  const srv = spawn(process.execPath, ["--import", "./test/clock.mjs", "server.js"], {
    cwd: new URL("..", import.meta.url), stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PORT: port, NODE_ENV: "test", SESSION_SECRET: "test-secret-chat", DATA_DIR: dir,
      DATABASE_URL: "", ANTHROPIC_API_KEY: "", ASSISTANT: "", ZALO_APP_ID: "", ZALO_APP_SECRET: "",
      ZALO_OA_REFRESH_TOKEN: "", ZALO_OA_ACCESS_TOKEN: "test-token", ZALO_OA_SECRET_KEY: "",
      FAKE_ZALO: "1", FAKE_NOW: now, ...env },
  });
  const sent = [], asked = [];
  let log = "", buf = "";
  srv.stdout.on("data", (d) => {
    buf += d; log += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
      if (buf.startsWith("@@BOT ")) sent.push(JSON.parse(buf.slice(6, i)));
      if (buf.startsWith("@@AI ")) asked.push(JSON.parse(buf.slice(5, i)));
    }
  });
  srv.stderr.on("data", (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + "/healthz")).ok) break; } catch {}
    if (i > 80 || srv.exitCode !== null) throw new Error("server non partito:\n" + log);
    await new Promise((r) => setTimeout(r, 100));
  }
  let n = 0;
  const api = async (path, { method = "GET", body, token } = {}) => {
    const r = await fetch(base + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) } });
    const isJson = r.headers.get("content-type")?.includes("json");
    return { status: r.status, body: isJson ? await r.json() : await r.text(), headers: r.headers };
  };
  const event = async (uid, event_name, message = {}) => {
    if (uid === env.FAKE_SEND_FAIL) writeFileSync(join(dir, "owner-wrote"), "");   // ha scritto: Zalo riapre la chat
    const from = sent.length;
    await api("/webhooks/zalo", { method: "POST", body: { event_name, sender: { id: uid },
      message: { msg_id: "c" + ++n, ...message }, timestamp: String(Date.now() + n) } });
    // L'ACK precede l'elaborazione: si aspetta la risposta, o si constata che non c'è.
    for (let i = 0; i < 60 && !sent.slice(from).some((s) => s.to === uid); i++) await new Promise((r) => setTimeout(r, 20));
    // Più messaggi di fila (voci in attesa, foto in coda): si aspetta il silenzio.
    for (let k = -1; k !== sent.length;) { k = sent.length; await new Promise((r) => setTimeout(r, 30)); }
    return sent.slice(from).filter((s) => s.to === uid).map((s) => s.text).join("\n---\n");
  };
  return {
    api, event, sent, asked, log: () => log, dir,
    // Yuri scrive a mano dalla chat OA; un'ora passa.
    yuri: (uid, text) => api("/webhooks/zalo", { method: "POST", body: { event_name: "oa_send_text", sender: { id: "764694199561771441" },
      recipient: { id: uid }, message: { msg_id: "y" + ++n, text }, timestamp: String(Date.now() + n) } }).then(() => new Promise((r) => setTimeout(r, 60))),
    yuriPhoto: (uid) => api("/webhooks/zalo", { method: "POST", body: { event_name: "oa_send_image", sender: { id: "764694199561771441" },
      recipient: { id: uid }, message: { msg_id: "y" + ++n }, timestamp: String(Date.now() + n) } }).then(() => new Promise((r) => setTimeout(r, 60))),
    hour: () => { srv.kill("SIGWINCH"); return new Promise((r) => setTimeout(r, 60)); },
    say: (uid, text) => event(uid, "user_send_text", { text }),
    // Il primo "đồng ý" fa vedere i termini, il secondo li accetta.
    agree: async (uid) => { await event(uid, "user_send_text", { text: "đồng ý" }); return event(uid, "user_send_text", { text: "đồng ý" }); },
    async stop() {
      if (srv.exitCode === null) { const gone = once(srv, "exit"); srv.kill(); await gone; }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
