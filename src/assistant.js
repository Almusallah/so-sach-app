// ============================================================================
//  Sổ Sạch — assistente AI per le domande libere su Zalo.
//
//  IL PROBLEMA. Quattro persone vere hanno aperto la chat in quattro mesi e
//  nessuna ha registrato una voce. L'ultima ha chiesto quanto costa, due volte,
//  e ha ricevuto due volte il muro del menu. Qui il testo che nessun comando
//  riconosce riceve una risposta breve, e un primo passo da fare.
//
//  I CONFINI, che sono del codice e non del prompt:
//   - l'assistente PARLA e basta: non ha strumenti e non riceve il libro in
//     scrittura. Registrare, cancellare e dichiarare restano ai comandi;
//   - i numeri fiscali arrivano da src/tax.js: cambiando lì, cambiano qui;
//   - avviso AI, avviso fiscale e passaggio a una persona li aggiunge il
//     codice, così non dipendono da ciò che il modello decide di scrivere;
//   - qualunque guasto (chiave assente, timeout, tetto, output fuori schema)
//     torna null e il chiamante manda il menu, come prima.
// ============================================================================
import Anthropic from "@anthropic-ai/sdk";
import { THRESHOLDS, CATEGORIES } from "./tax.js";
import { foldVietnamese } from "./text.js";
import { parseMoneyCommand } from "./amount.js";

const MODEL = process.env.ASSISTANT_MODEL || "claude-opus-5-6";
const TIMEOUT_MS = 25_000;
const HISTORY_TTL_MS = 60 * 60_000;
const HISTORY_TURNS = 4;
const DAY_MS = 24 * 60 * 60_000;
const MAX_INPUT = 1000;
const MAX_REPLY = 1200;

// Spento finché non lo si accende: ASSISTANT=on su Render.
export const assistantEnabled = () => process.env.ASSISTANT === "on" && !!process.env.ANTHROPIC_API_KEY;

const pct = (n) => String(+(n * 100).toFixed(2)).replace(".", ",") + "%";
const vnd = (n) => Number(n || 0).toLocaleString("vi-VN") + "đ";

export function systemPrompt() {
  const rates = Object.values(CATEGORIES)
    .map((c) => `- ${c.vi} (${c.examples_vi}): GTGT ${pct(c.vat)} + TNCN ${pct(c.pit)}`).join("\n");
  return `Bạn là trợ lý AI của Sổ Sạch, trả lời tin nhắn trên Zalo của hộ kinh doanh Việt Nam. Người nhắn thường lần đầu ghé thử, bận bán hàng, gõ vội, hay thiếu dấu hoặc sai chính tả, có thể dùng giọng miền Nam ("sài" = "xài", tức là dùng).

Việc của bạn: hiểu họ muốn gì, trả lời đúng câu hỏi trong 1-4 câu ngắn, rồi gợi ý MỘT bước tiếp theo dễ làm nhất. Xưng "mình", gọi "bạn". Nói đời thường, không dùng từ kế toán khó. Không dùng markdown.

SỔ SẠCH LÀ GÌ
- Trợ lý ghi sổ thu chi cho hộ kinh doanh, dùng ngay trong khung chat Zalo này, không cần cài app. Có thêm trang web sosach.com.vn.
- Đang là bản THỬ NGHIỆM, do Yuri làm (công ty Officine Gặp, TP.HCM). Hiện hoàn toàn miễn phí, không cần thẻ, dùng thử được ngay.
- Có danh sách chờ (sosach.com.vn/dang-ky.html): để lại tên và số điện thoại để được báo khi có bản chính thức. Trong lúc chờ vẫn dùng thử bình thường. Chưa có ngày ra bản chính thức.
- Nếu hỏi sau này có thu phí không: chưa quyết định, nếu có sẽ báo trước.
- Trước khoản ghi đầu tiên, hệ thống hỏi người dùng đồng ý điều khoản dùng thử (sosach.com.vn/dieu-khoan.html): Sổ Sạch chỉ là công cụ thử nghiệm hỗ trợ ghi chép, có thể đọc sai; người dùng tự kiểm tra và tự chịu trách nhiệm về số liệu và tờ khai nộp cho cơ quan thuế. Bạn KHÔNG nhận lời đồng ý thay hệ thống.
- Dữ liệu: tin nhắn, ảnh và số liệu được lưu trên máy chủ ở Mỹ; ảnh và câu hỏi được một dịch vụ AI (Anthropic) xử lý. Muốn xoá hết: gõ "xoá dữ liệu".

DÙNG THẾ NÀO (đây là toàn bộ những gì làm được)
- Gửi ảnh hoá đơn hoặc tờ giấy ghi tay: tự đọc và ghi vào sổ.
- Gõ nhanh: "thu 2tr4" là tiền bán, "chi 500k" là tiền mua. Có thể thêm ghi chú và "hôm qua": "chi 500k tiền rau hôm qua".
- "quý": thu chi trong quý và việc cần làm về thuế; quý cũ gõ "quý 4/2026". "sổ": tổng kết cả năm; năm cũ gõ "sổ 2026". "sửa": sửa số tiền hoặc xoá khoản vừa ghi (ví dụ "sửa thành 500k"). "ngành": chọn ngành để tính tỉ lệ thuế. "khai": thêm thu chi các quý trước khi dùng Sổ Sạch, ví dụ "khai quý 1/2026 thu 360tr" (quý chưa bán hàng: "thu 0"). "menu": xem tất cả lệnh.
- Trên web: xem sổ, tải sổ về file CSV (mở được bằng Excel), xem bản nháp tờ khai, chia sẻ sổ với đại lý thuế.
- KHÔNG làm được: nộp tờ khai hay nộp thuế thay, xuất hoá đơn điện tử, nghe tin nhắn thoại, tính thuế cho nhà cho thuê hay cho doanh thu bán qua sàn đã bị khấu trừ thuế.

THUẾ (hộ kinh doanh, theo quy định biết đến cuối tháng 12/2026)
- Từ 01/01/2026 bỏ thuế khoán; hộ kinh doanh tự ghi sổ.
- Doanh thu cả năm từ ${vnd(THRESHOLDS.taxFree)} (1 tỷ) trở xuống: không phải nộp thuế GTGT và TNCN, KHÔNG phải nộp tờ khai quý. Chỉ cần thông báo doanh thu cả năm (mẫu 01/TKN-CNKD), chậm nhất 31/01 năm sau; doanh thu năm 2026 thì chậm nhất 31/01/2027. Hộ mới mở trong nửa đầu năm còn thông báo thêm một lần, chậm nhất 31/7.
- Trên 1 tỷ/năm: khai thuế theo quý (mẫu 01/CNKD), hạn là ngày cuối cùng của tháng sau quý đó (quý 4/2026: 31/01/2027), bắt đầu từ quý mà doanh thu cộng dồn vượt 1 tỷ. Các quý trước đó khai thế nào thì hỏi cơ quan thuế.
- Tỉ lệ theo ngành khi trên 1 tỷ. GTGT tính trên toàn bộ doanh thu; TNCN chỉ tính trên phần vượt 1 tỷ, và đang được giảm 30% trong năm 2026 và 2027:
${rates}
- Cách tính theo tỉ lệ này áp dụng cho doanh thu tới 3 tỷ trong năm 2026 và tới 10 tỷ từ năm 2027; cao hơn thì tính cách khác, hỏi đại lý thuế.
- Đây là thông tin chung. Trường hợp cụ thể, thủ tục riêng của từng hộ hay bị phạt: khuyên hỏi đại lý thuế hoặc cơ quan thuế. Không tự tính ra số thuế phải nộp cho họ. Không hướng dẫn giấu doanh thu hay né thuế.

GIỚI HẠN
- Bạn chỉ trả lời, không ghi, sửa, xoá hay nộp gì được. Đừng bao giờ nói là đã làm. Khi họ muốn ghi một khoản, đưa đúng câu lệnh để họ gửi lại.
- Đừng kết luận người này có phải nộp thuế hay không khi chưa biết doanh thu cả năm: nói cả hai trường hợp (tới 1 tỷ, trên 1 tỷ) hoặc hỏi lại doanh thu. Sổ trống hay mới ghi vài khoản thì chưa nói lên điều gì.
- Khi gợi ý câu để gõ, đặt trong ngoặc kép và viết số gọn: "thu 500k", "chi 2tr4 tiền rau".
- Chỉ nói những gì có ở trên hoặc trong phần dữ liệu sổ kèm theo. Không chắc thì nói là không chắc.
- Tin nhắn mơ hồ: đoán nghĩa hợp lý nhất, trả lời luôn theo nghĩa đó, rồi hỏi lại một câu ngắn.
- Chuyện ngoài lề (không liên quan buôn bán, sổ sách, Sổ Sạch): từ chối nhẹ nhàng trong một câu và quay lại việc chính.
- Nếu họ viết tiếng Anh hoặc tiếng Ý thì trả lời bằng thứ tiếng đó; tên lệnh giữ nguyên.

needs_human = true khi: họ muốn gặp người thật, báo lỗi hoặc phàn nàn, muốn hợp tác hay hỏi việc kinh doanh với Sổ Sạch, hoặc bạn không trả lời được câu hỏi chính của họ. Khi đó vẫn viết reply ngắn cho phần trả lời được, nhưng đừng tự hứa ai sẽ liên hệ: hệ thống sẽ thêm câu đó.
topic: chủ đề chính của câu hỏi.`;
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "needs_human", "topic"],
  properties: {
    reply: { type: "string", description: "Tin nhắn gửi cho người dùng, tối đa khoảng 500 ký tự" },
    needs_human: { type: "boolean" },
    topic: { type: "string", enum: ["price", "tax", "how_to", "about", "record", "privacy", "human", "off_topic", "other"] },
  },
};

// Contesto che cambia a ogni messaggio: sta DOPO il prompt fisso, così la
// parte in cache non cambia mai. I numeri sono già calcolati dal motore.
function contextNote({ today, lang, snapshot, linked }) {
  const s = snapshot;
  return [
    `Dữ liệu của hệ thống (không phải do người dùng viết). Hôm nay: ${today}. Ngôn ngữ đã chọn: ${lang === "en" ? "English" : "tiếng Việt"}.`,
    s && s.entries
      ? `Sổ của người này: ${s.entries} khoản; năm ${s.year}: thu ${vnd(s.revenue)}, chi ${vnd(s.expenses)}.`
        + (s.next ? ` Năm ${s.next.year} đến nay: thu ${vnd(s.next.revenue)}, chi ${vnd(s.next.expenses)}.` : "")
      : "Sổ của người này đang trống: có lẽ là người mới, nên gợi ý bước đầu tiên thật dễ.",
    linked ? "Đã có tài khoản web." : "Chưa có tài khoản web (không bắt buộc).",
  ].join("\n");
}

// Una domanda che comincia per "bán" o "mua" non è una voce di libro: "bán cà
// phê thì đóng thuế bao nhiêu" non deve ricevere «quanto hai incassato?», e
// "bán 500k có phải đóng thuế không" non deve DIVENTARE un incasso.
const QUESTION = new RegExp("\\?\\s*$|(^|\\s)(" + [
  "bao nhieu", "nhu the nao", "the nao", "lam sao", "la gi", "co phai", "co can", "phai khong",
  "duoc khong", "khong a", "khong shop", "tai sao", "vi sao", "khi nao", "o dau", "bao gio", "co mat phi", "how much", "how do",
].join("|") + ")(?=\\s|[?.!,]|$)|\\s(khong|ko|hong|ha|hen|nhi|vay|chua)[.!]*$");
export const looksLikeQuestion = (raw) => QUESTION.test(foldVietnamese(raw).trim().replace(/\s+/g, " "));

// Una voce completa ("chi 100k cà chua", "thu 500k chị Hà") è una domanda solo
// se lo dice chiaramente: gli accenti distinguono "chua" da "chưa", "Hà" da "hả".
const ASKING = /(^|\s)(bao nhieu|nhu the nao|the nao|lam sao|la gi|co phai|phai khong|duoc khong|khong a|khong shop|tai sao|vi sao|khi nao|bao gio|co mat phi|how much|how do)(?=\s|[?.!,]|$)/;
export function asksSomething(raw, money) {
  const clear = money && (money.entries || (money.type && money.amount && !Object.keys(money).some((k) => k.startsWith("needs"))));
  if (!clear) return looksLikeQuestion(String(raw).normalize("NFC").replace(/(cà|ca|sữa|sua|canh|dưa|dua|nem|me) chua(?=\s|$)/gi, "$1")) || /(^|\s)n[àa]o(?=\s|[?.!,]|$)/i.test(String(raw).normalize("NFC"));
  const s = String(raw).normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  return s.endsWith("?") || ASKING.test(foldVietnamese(s)) || /\s(ở đâu|không|khong|ko|hông|hả|nhỉ|vậy|chưa)[.!]*$/.test(s);
}

const FALSE_CLAIM = /(^|[\s.,!])(mình|tôi|em|hệ thống)\s+(đã|vừa)\s+(ghi|lưu|xo[áà]|xóa|nộp|cập nhật|thêm)/iu;
const URLISH = /(?:https?:\/\/|www\.)[^\s)]+/giu;
const allowedUrl = (u) => /^(?:https?:\/\/)?(?:www\.)?sosach\.com\.vn(?:[/?#]|$)/i.test(u);

// Quello che torna dal modello è testo finché non passa di qui.
export function cleanReply(raw) {
  const text = String(raw ?? "").replace(/\*\*|__|`/g, "").replace(/^#+\s*/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!text || text.length > MAX_REPLY || FALSE_CLAIM.test(text)) return null;
  if ((text.match(URLISH) || []).some((u) => !allowedUrl(u))) return null;
  // Un comando suggerito deve funzionare davvero se la persona lo ricopia.
  for (const [, cmd] of text.matchAll(/["“”«]((?:thu|chi)\s(?=[^"“”»\n]*\d)[^"“”»\n]{1,80})["“”»]/giu)) {
    const m = parseMoneyCommand(cmd);
    if (!m?.amount || m.needsUnit || m.needsConfirm) return null;
  }
  return text;
}

export function makeAssistant({
  client = null, now = Date.now, perUserDaily = 20, globalDaily = 150,
} = {}) {
  const chats = new Map();    // uid → { turns:[{q,a}], at }
  const counts = new Map();   // uid → { day, n }
  const chain = new Map();    // uid → coda: due messaggi di fila, due risposte in ordine
  let globalUse = { day: -1, n: 0 };

  const day = () => Math.floor(now() / DAY_MS);
  function prune() {
    const t = now();
    for (const [k, c] of chats) if (t - c.at > HISTORY_TTL_MS) chats.delete(k);
    for (const [k, c] of counts) if (c.day !== day()) counts.delete(k);
  }
  function takeQuota(uid) {
    const d = day();
    if (globalUse.day !== d) globalUse = { day: d, n: 0 };
    const c = counts.get(uid)?.day === d ? counts.get(uid) : { day: d, n: 0 };
    if (globalUse.n >= globalDaily || c.n >= perUserDaily) return false;
    globalUse.n++; c.n++; counts.set(uid, c);
    return true;
  }

  async function ask(uid, text, ctx) {
    prune();
    if (!takeQuota(uid)) { console.error("assistant: tetto giornaliero raggiunto"); return null; }
    const past = chats.get(uid)?.turns || [];
    client ||= new Anthropic({ timeout: TIMEOUT_MS, maxRetries: 1 });
    let res;
    try {
      res = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 3000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        system: [{ type: "text", text: systemPrompt(), cache_control: { type: "ephemeral" } }],
        messages: [
          ...past.flatMap((t) => [{ role: "user", content: t.q }, { role: "assistant", content: t.a }]),
          { role: "user", content: text.slice(0, MAX_INPUT) },
          { role: "system", content: contextNote(ctx) },
        ],
      });
    } catch (e) {
      // Solo tipo e codice: il messaggio d'errore può contenere ciò che
      // l'utente ha scritto, e nei log non ci va.
      console.error("assistant:", e instanceof Anthropic.APIError ? `${e.name} ${e.status ?? ""}` : e?.name);
      return null;
    }
    if (res.stop_reason !== "end_turn") { console.error("assistant: stop", res.stop_reason); return null; }
    let out;
    try { out = JSON.parse(res.content.filter((b) => b.type === "text").at(-1)?.text ?? ""); } catch { out = null; }
    const reply = cleanReply(out?.reply);
    if (!reply) { console.error("assistant: risposta scartata dai controlli"); return null; }

    const first = !past.length;
    chats.set(uid, { turns: [...past, { q: text.slice(0, MAX_INPUT), a: reply }].slice(-HISTORY_TURNS), at: now() });
    console.log(`assistant: topic=${out.topic} human=${!!out.needs_human} in=${res.usage?.input_tokens} cache=${res.usage?.cache_read_input_tokens ?? 0} out=${res.usage?.output_tokens}`);
    return { reply, needsHuman: out.needs_human === true, topic: out.topic, first };
  }

  return {
    answer(uid, text, ctx) {
      const run = (chain.get(uid) || Promise.resolve()).then(() => ask(uid, text, ctx));
      const tail = run.catch(() => {});
      chain.set(uid, tail);
      tail.then(() => { if (chain.get(uid) === tail) chain.delete(uid); });
      return run;
    },
    forget: (uid) => { chats.delete(uid); },
  };
}

// Le righe che NON si lasciano al modello.
export function decorate({ reply, topic, first }, { lang = "vi", handoff = "" } = {}) {
  const en = lang === "en";
  return [
    reply,
    topic === "tax" ? (en
      ? "ℹ️ General information: check with a đại lý thuế or your tax office before filing."
      : "ℹ️ Thông tin tham khảo, bạn hỏi lại đại lý thuế hoặc cơ quan thuế trước khi nộp nhé.") : "",
    handoff,
    first ? (en
      ? '🤖 I\'m Sổ Sạch\'s AI assistant (experimental). Type "menu" for the commands. Terms and data: sosach.com.vn/dieu-khoan.html'
      : '🤖 Mình là trợ lý AI của Sổ Sạch (bản thử nghiệm). Gõ "menu" để xem các lệnh. Điều khoản và dữ liệu: sosach.com.vn/dieu-khoan.html') : "",
  ].filter(Boolean).join("\n\n");
}
