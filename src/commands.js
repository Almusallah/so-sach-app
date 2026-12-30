// ============================================================================
//  Sổ Sạch — i comandi del bot, dichiarati UNA volta.
//
//  Perché un file solo per questo: il testo di aiuto prometteva «"sổ" để xem
//  tổng kết THÁNG» mentre il comando restituiva l'ANNO, ed è finito in ogni
//  singola risposta che il bot abbia mai inviato. Router e menu scritti in due
//  posti diversi divergono sempre. Qui la lista è il router E il menu: se un
//  comando cambia, il testo cambia con lui.
// ============================================================================
import { parseAmount } from "./amount.js";
import { foldVietnamese, withinOneEdit, nearWord } from "./text.js";

// I vietnamiti scrivono spessissimo senza segni diacritici (tastiera, fretta,
// telefono di qualcun altro): "sổ", "so", "SỔ" e "sô" devono valere uguale.
//
// E i pulsanti del Thanh menu OA mandano la loro ETICHETTA con l'emoji dentro:
// "📊 Quý này" deve instradare come "quý này", non cadere sul menu generico
// proprio nel momento-star della demo. Quindi si spogliano emoji, selettori di
// variante e punteggiatura di contorno — SOLO in testa e in coda, mai dentro
// la frase. Se lo strip svuota tutto (l'utente ha scritto solo "?" o solo un
// emoji) si tiene l'originale: "?" è un alias del menu e deve restare tale.
// \uFE00-\uFE0F = selettori di variante, \u200D = zero-width joiner,
// \u20E3 = combining keycap: i pezzi «invisibili» degli emoji composti.
const EDGE_NOISE =
  /^[\p{Extended_Pictographic}\p{P}\p{S}\uFE00-\uFE0F\u200D\u20E3\s]+|[\p{Extended_Pictographic}\p{P}\p{S}\uFE00-\uFE0F\u200D\u20E3\s]+$/gu;

export function normalize(s) {
  const base = foldVietnamese(s).trim().replace(/\s+/g, " ");
  const stripped = base.replace(EDGE_NOISE, "");
  return stripped || base;
}

// Ogni comando porta anche gli alias INGLESI nella stessa lista `match`: un
// utente che ha messo il bot in inglese digita "quarter" o "undo" e deve
// arrivare allo stesso ramo. Eccezione voluta: "khai" resta SOLO vietnamita —
// è terminologia fiscale (tự khai) e tradurla creerebbe un comando che
// l'ufficio delle imposte non riconosce.
export const COMMANDS = [
  {
    key: "photo", pattern: true, icon: "📸",
    label_vi: "Gửi ảnh hoá đơn",
    desc_vi: "mình đọc và ghi vào sổ giúp bạn",
    label_en: "Send a receipt photo",
    desc_en: "I read it and write it into your book",
  },
  {
    key: "paper", pattern: true, icon: "📝",
    label_vi: "Chụp tờ giấy ghi tay cuối ngày",
    desc_vi: "cũng gửi vào đây được",
    label_en: "Snap your end-of-day handwritten sheet",
    desc_en: "works exactly the same way",
  },
  {
    key: "money", pattern: true, icon: "⌨️",
    label_vi: 'Gõ nhanh: "thu 2tr4" · "chi 500k"',
    desc_vi: "thu = tiền bán, chi = tiền mua",
    label_en: 'Quick type: "thu 2tr4" · "chi 500k"',
    desc_en: "thu = money in, chi = money out",
  },
  // `pattern` E `match` insieme: stanno nella sezione GHI SỔ del menu (sono
  // azioni sul libro, non consultazioni) ma restano instradabili come parola
  // esatta. "sửa" è PROMESSO in ogni conferma di registrazione da mesi: un
  // comando promesso e non instradato è il bug che questo file esiste per
  // impedire. Le forme sono POST-normalize (niente diacritici, đ→d).
  {
    key: "fix", pattern: true, match: ["sua", "xoa", "sua lai", "undo", "delete", "fix"], icon: "✏️",
    label_vi: 'Gõ "sửa"',
    desc_vi: "sửa số tiền hoặc xoá khoản vừa ghi",
    label_en: 'Type "undo"',
    desc_en: "change or delete the last entry",
  },
  {
    key: "khai", pattern: true, match: ["khai"], icon: "📥",
    label_vi: 'Gõ "khai"',
    desc_vi: "mới dùng giữa năm? khai thu chi các quý trước",
    label_en: 'Type "khai"',
    desc_en: "started mid-year? declare past quarters (Vietnamese syntax)",
  },
  {
    key: "quarter", match: ["quy", "quy nay", "thue", "quarter", "tax"], icon: "📊",
    label_vi: 'Gõ "quý"',
    desc_vi: "thu chi trong quý và việc cần làm về thuế (quý cũ: gõ \"quý 4/2026\")",
    label_en: 'Type "quarter"',
    desc_en: "the quarter's totals, provisional tax or yearly notice, tờ khai deadline (older: \"quarter 4/2026\")",
  },
  {
    // "so nam nay": l'etichetta del pulsante OA "📒 Sổ năm nay" post-normalize
    // — il Thanh menu manda il testo dell'etichetta, e deve instradare qui.
    key: "year", match: ["so", "so sach", "so nam nay", "tong ket", "year", "book", "summary"], icon: "📒",
    label_vi: 'Gõ "sổ"',
    desc_vi: "tổng kết cả năm (năm cũ: gõ \"sổ 2026\")",
    label_en: 'Type "year"',
    desc_en: "full-year summary (older: \"year 2026\")",
  },
  {
    key: "menu", match: ["menu", "giup", "help", "?", "huong dan", "lam gi", "commands", "start"], icon: "📋",
    label_vi: 'Gõ "menu"',
    desc_vi: "xem lại bảng này bất cứ lúc nào",
    label_en: 'Type "menu"',
    desc_en: "see this table again any time",
  },
];

// Comando esatto digitato dall'utente, o null.
export function matchCommand(raw) {
  const n = normalize(raw);
  if (!n) return null;
  for (const c of COMMANDS) {
    if (c.match && c.match.includes(n)) return c.key;
  }
  return null;
}

// ---- Fuzzy matching (distanza di edit ≤ 1) ---------------------------------
// «quyy», «menuu», «suaa»: sul telefono, di fretta, la lettera doppia o quella
// accanto capita di continuo — e la risposta era il menu generico, che suona
// come «non ti ho capito». Il fuzzy vale SOLO per le parole-comando: mai per
// importi, mai per codici di collegamento, mai per gli argomenti di "khai".
//
// true se a e b distano al più 1 edit (inserimento/cancellazione/sostituzione).
// Niente matrice di Levenshtein: con soglia 1 basta una scansione, e le
// trasposizioni ("mneu") restano fuori di proposito — distanza 2.
// Parole-denaro: sono l'INIZIO di un comando importo ("thu 2tr4"), non un
// comando. "thu" nudo dista 1 da "thue" e senza questa lista un utente che ha
// dimenticato l'importo riceverebbe il riepilogo del trimestre.
const MONEY_WORDS = new Set(["thu", "chi", "mua", "ban", "dt", "cp"]);

// Parole vietnamite VERE a distanza di edit ≤ 1 da un comando: "của", "vừa",
// "hoa", "đùa", "hai"… scritte da sole sono conversazione, non un typo.
// Da quando il fuzzy instrada solo verso menu/quarter/year (FUZZY_SAFE, sotto)
// i collisori di "sua"/"xoa"/"khai" non sono più pericolosi — restano in lista
// come seconda cintura di sicurezza, non costano niente. Forme POST-normalize,
// verificate una a una contro withinOneEdit. I collisori del solo "menu"
// ("giữ", "mến") non servono qui: il testo sconosciuto riceve comunque il menu.
const VN_STOP_WORDS = new Set(["huy", 
  "qua",                                                    // quà/quá/qua → "quy" (oggi salvato dal pareggio con "sua"; qui per robustezza)
  "cua", "bua", "vua", "dua", "hoa", "toa", "xua", "xoay",  // của/bữa/vừa/dưa·đùa/hoa/toà/xưa/xoay → "sua"/"xoa" (fix: CANCELLA)
  "thua", "the", "tai",                                     // thưa/thua/thế/tài·tai → "thue"/"tax" (quarter)
  "khi", "kha", "hai", "chai",                              // khi/khá/hai·hài/chai → "khai"
  "sao",                                                    // sao → "so" (year)
]);

// Comando riconosciuto a distanza di edit ≤ 1, o null. Guardrail, in ordine:
//   • input < 3 caratteri: troppo corto, un edit cambierebbe metà parola;
//   • qualunque cifra nell'input: potrebbe essere un importo ("13" dista 1 da
//     "q3") — i soldi non si indovinano MAI;
//   • forma da codice di collegamento (6 alfanumerici): il controllo codici
//     gira prima in server.js, e un codice sbagliato di una lettera deve
//     restare un codice sbagliato, non diventare un comando;
//   • parola-denaro nuda ("thu", "chi"…): vedi sopra;
//   • parola vietnamita vera nella stop-list ("của", "hai"…): vedi sopra;
//   • pareggio fra DUE comandi diversi: nessun match — indovinare a metà è
//     peggio che richiedere.
//
// E il guardrail più importante: il fuzzy instrada SOLO verso comandi di
// CONSULTAZIONE (menu/quarter/year). Mai verso "fix" — «spa», «sea», «six»
// distano 1 edit da sua/fix e un negozio che scrive il proprio mestiere non
// deve vedersi cancellare l'ultima voce del registro; mai verso "khai"
// (sintassi fiscale); il cambio lingua non passa comunque di qui. Un typo su
// "sửa" riceve il menu: fastidioso, ma reversibile — l'opposto non lo è.
const FUZZY_SAFE = new Set(["menu", "quarter", "year"]);

export function matchCommandFuzzy(raw) {
  const n = normalize(raw);
  if (n.length < 3) return null;
  if (/\d/.test(n)) return null;
  if (/^[a-z0-9]{6}$/.test(n)) return null;
  if (MONEY_WORDS.has(n)) return null;
  if (VN_STOP_WORDS.has(n)) return null;
  const keys = new Set();
  for (const c of COMMANDS) {
    if (!c.match || !FUZZY_SAFE.has(c.key)) continue;
    if (c.match.some((m) => withinOneEdit(n, m))) keys.add(c.key);
  }
  return keys.size === 1 ? [...keys][0] : null;
}

// ---- Cambio lingua ----------------------------------------------------------
// ESATTO dopo normalize, MAI fuzzy: cambiare lingua per un typo sarebbe il
// peggior falso positivo possibile (l'utente non capirebbe più le risposte).
// normalize toglie i diacritici, quindi "tiếng việt" e "tieng viet" collassano.
export function matchLangCommand(raw) {
  const n = normalize(raw).replace(/\s+/g, " ");
  if (n === "english") return "en";
  if (n === "tieng viet") return "vi";
  return null;
}

// "khai" con argomenti NON può passare da matchCommand (che confronta parole
// esatte): serve un parser. Vive qui e non in server.js perché è testabile da
// solo, e perché in server.js DEVE girare PRIMA di parseMoneyCommand — "khai
// quý 1 thu 360tr" contiene cifre e il parser dei soldi se lo mangerebbe.
// Torna:
//   null                             non è un comando khai
//   { help: true }                   "khai" nudo o sintassi illeggibile →
//                                    meglio rispiegare che indovinare un importo
//   { q, revenue, expenses, hasChi } pronto per applyOpening; lo 0 è AMMESSO
//                                    (nella semantica delle aperture 0 = cancella,
//                                    per questo non basta parseAmount, che rifiuta 0)
export function parseKhaiCommand(raw) {
  const n = normalize(raw).replace(/\s+/g, " ");
  if ((n !== "khai" && !n.startsWith("khai ")) || n.startsWith("khai truong")) return null;
  if (n === "khai") return { help: true };
  const m = /^khai quy ?(\d+)(?:[ /.-]+(?:nam )?(20\d\d))? (?:thu (.+?)(?: chi (.+))?|chi (.+))$/.exec(n);
  if (!m) return { help: true };
  // dopo normalize "0đ" è "0d": lo 0 esplicito si riconosce prima di parseAmount
  const amt = (s) => (/^0+ ?(d|vnd)?$/.test(s) ? 0 : parseAmount(s));
  const at = { q: Number(m[1]), ...(m[2] ? { year: Number(m[2]) } : {}) };
  const spent = m[4] ?? m[5], hasChi = spent !== undefined;
  // revenue null = non detto: resta quello che c'era ("khai quý 2 chi 100tr")
  const revenue = m[3] === undefined ? null : amt(m[3]);
  const expenses = hasChi ? amt(spent) : 0;
  if ((m[3] !== undefined && revenue === null) || expenses === null) {
    const bare = [m[3], spent].find((x) => /^[1-9]\d{0,2}$/.test(x || ""));
    return { help: true, ...(bare ? { unit: bare } : {}) };       // "380": triệu o nghìn?
  }
  return { ...at, revenue, expenses, hasChi };
}

// Più trimestri in un messaggio, a capo o in fila: null, { help } o una lista.
export function parseKhaiList(raw) {
  const text = String(raw ?? "").normalize("NFC").trim();
  if (!/^khai(\s|$)/i.test(text) || normalize(text).startsWith("khai truong")) return parseKhaiCommand(raw);
  const pieces = text.replace(/(^|\s)khai(?=\s|$)/gi, "$1").trim().split(/\s*[\n;]+\s*|[,.]?\s+(?=qu[yý]\s?\d)/i).filter(Boolean);
  if (pieces.length < 2) { const k = parseKhaiCommand(raw); return k?.help ? k : k && [k]; }
  const list = pieces.map((x) => parseKhaiCommand("khai " + x));
  return list.find((k) => k.help) || list;
}

// "quý 1 thu 360tr", scritto senza "khai": è il totale di un trimestre, non un
// incasso di oggi. Il chiamante chiede conferma.
export function parseQuarterTotal(raw, cur) {
  const n = normalize(raw).replace(/( (nha|nhe|a|nhe ban))+$/, "");
  const h = /^(sua (?:lai )?)?(?:doanh thu )?(?:(?:quy|q) ?([1-4])(?:[ /.-]*(?:nam )?(20\d\d))?|quy truoc)[ ,:]+(.+)$/.exec(n);
  if (!h || (!h[2] && !cur)) return null;
  const body = h[1] ? h[4].replace(/^(?:(?:thanh|la) )*(?!thu |chi |ban )/, "thu ").replace(/^(?:thanh|la) /, "") : h[4];
  const m = /^(?:(?:(?:thu|ban|duoc|dc|doanh|ve|toi|minh|em|quan|tiem|shop|la) )+(.+?))?(?:(?:^|[ ,]+)chi (.+))?$/.exec(body);
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  const revenue = m[1] === undefined ? null : parseAmount(m[1]), expenses = m[2] === undefined ? 0 : parseAmount(m[2]);
  if ((m[1] !== undefined && !revenue) || expenses === null) return null;
  const at = h[2] ? { q: Number(h[2]), ...(h[3] ? { year: Number(h[3]) } : {}) } : cur.q === 1 ? { q: 4, year: cur.year - 1 } : { q: cur.q - 1, year: cur.year };
  return { ...at, revenue, expenses, hasChi: m[2] !== undefined };
}
// La risposta a "thu o chi?" quando comincia con "tiền": "tiền bán cà phê" è un
// incasso, "tiền điện" una spesa. "tiền cọc", "tiền lãi" non si sa: null.
export function moneyLead(raw) {
  const s = String(raw).normalize("NFC").trim().toLowerCase(), n = normalize(raw).replace("khach san", "");
  if (/^tiền (bán|khách (trả|đưa|chuyển|ck))(?=\s|$)/.test(s)) return "thu";
  if (!n.startsWith("tien ") || (!s.startsWith("tiền bàn ") && /(^| )(ban|khach|thu|coc|lai|loi|no|tip)( |$)/.test(n))) return null;
  return "chi";
}
// "tháng 8 bán được 45tr", "cả năm bán 800tr": torna il mese, o "year".
export function totalOf(raw) {
  const m = /^(?:doanh thu )?(?:thang ?(\d{1,2})|(ca nam|nam nay))(?= )/.exec(normalize(raw));
  return m ? (m[2] ? "year" : Number(m[1])) : null;
}

// "sửa thành 500k", "sửa thu 500k thành 600k", "xoá khoản 1tr", "nhầm rồi".
//   { amount, type?, old?, side? }  il numero giusto (old = la voce da correggere)
//   { old? , del: true }     via una voce, l'ultima o quella di quell'importo
//   { unclear: true }        vuole correggere, ma non si legge come
// "sửa xe 200k" è una riparazione: null.
const FIX_FILLER = /^(?:(?:lại|lai|giúp|giup|dùm|dum|giùm|gium|mình|minh|em|cho|khoản|khoan|cái|số|so|tiền|tien|vừa rồi|vua roi|vừa ghi|vua ghi|vừa nhập|vừa|cuối|cuoi|này|nay|đó|do|là|phải|phai|rồi|roi|từ|tu|mới|moi|thành|thanh)(?:[\s,:.]+|$))+/i;
const FIX_TAIL = /[\s,.!]*(?:mới đúng|moi dung|thôi|thoi|nhé|nhe|nha|ạ|đi|rồi|giúp mình|giup minh)?[\s.!]*$/i;
function amountInside(text) {
  const w = text.split(/\s+/);
  for (let n = Math.min(4, w.length); n; n--) for (let i = 0; i + n <= w.length; i++) {
    const v = parseAmount(w.slice(i, i + n).join(" "));
    if (v) return v;
  }
  return null;
}
export function parseCorrection(raw) {
  const s = String(raw ?? "").normalize("NFC").trim().replace(/\s+/g, " ").replace(/^(?:(?:à|a|ủa|ua|ý|ấy|ơ|ớ|ui|dạ|da|em|mình)[\s,.!]+)+(?=\S)/i, "");
  const m = /^(?:(sửa|sua|đổi|doi|chỉnh|chinh)|(xoá|xóa|xoa|huỷ|hủy|huy|bỏ)|((?:ghi |gõ |nhập |mình |em )*(?:nhầm|nham|lộn|sai)))(?=[\s,.:!]|$)[\s,.:!]*/i.exec(s);
  if (!m) return null;
  const rest = s.slice(m[0].length).replace(FIX_TAIL, "");
  const read = (x) => {
    const t = /^(?:(thu|bán|ban)|(chi|mua))\s+(.+)$/i.exec(x.trim().replace(FIX_FILLER, ""));
    const amount = parseAmount(t ? t[3].replace(FIX_FILLER, "") : x.trim().replace(FIX_FILLER, ""));
    return amount ? { amount, ...(t ? { type: t[1] ? "thu" : "chi" } : {}) } : null;
  };
  const bare = !rest.replace(FIX_FILLER, "").trim();
  if (m[2]) {
    if (bare) return rest ? { del: true } : null;          // "xoá" da solo è già un comando
    const old = read(rest)?.amount || (/^(khoản|khoan|cái)\s/i.test(rest) && amountInside(rest));
    return old ? { del: true, old } : null;
  }
  const cut = /^(.*?)\s*(?:(?:^|\s)(?:thành|thanh|sang)\s|->|→|=>)\s*(.+)$/i.exec(rest);
  if (cut) {
    const now = read(cut[2]), old = amountInside(cut[1]);
    // "sửa chi thành 100tr": il lato è prima di "thành". Conta solo per un totale (server.js).
    const side = /^(?:(doanh thu|thu|bán|ban)|(chi phí|chi phi|chi|mua))(?: hàng| hang)?$/i.exec(cut[1].replace(FIX_FILLER, "").trim());
    return now ? { ...now, ...(old ? { old } : {}), ...(side ? { side: side[1] ? "thu" : "chi" } : {}) } : { unclear: true };
  }
  if (bare) return m[3] ? { del: true } : null;
  return read(rest) || (/^(lại|lai)\s/i.test(rest) || m[3] && /\d/.test(rest) ? { unclear: true } : null);
}

// "quý 4", "quý 4/2026", "quý trước", "sổ 2026", "năm ngoái": un periodo
// preciso. A gennaio è ciò che serve: l'anno da chiudere è quello finito.
export function parsePeriod(raw, { year, q }) {
  const n = normalize(raw);
  if (/^(quy|ky) truoc$|^last quarter$/.test(n)) return q === 1 ? { cmd: "quarter", year: year - 1, q: 4 } : { cmd: "quarter", year, q: q - 1 };
  if (/^((so|tong ket) )?(nam (ngoai|truoc))$|^last year$/.test(n)) return { cmd: "year", year: year - 1 };
  let m = /^(?:quy|q|quarter) ?([1-4])(?:[ /.-]*(?:nam )?(20\d\d))?$/.exec(n);
  if (m) {
    const Q = Number(m[1]);
    // un trimestre che deve ancora arrivare è quello dell'anno scorso
    return { cmd: "quarter", q: Q, year: m[2] ? Number(m[2]) : Q > q ? year - 1 : year };
  }
  m = /^(?:so|nam|so nam|tong ket|tong ket nam|year|book) ?(20\d\d)$/.exec(n);
  return m ? { cmd: "year", year: Number(m[1]) } : null;
}

// Il primo contatto: chi ha il libro vuoto non ha bisogno di otto comandi e di
// un riepilogo di zeri, ma di UN esempio da copiare.
export function firstStepText(lang = "vi", { ask = true } = {}) {
  return lang === "en"
    ? "📒 Your book is still empty. Try one now:\n\n" +
      "• type \"thu 500k\" for a sale\n• type \"chi 200k rau\" for a purchase\n• or send a photo of a receipt\n\n" +
      "Sổ Sạch is an experiment and it's free. Type \"menu\" to see everything" + (ask ? ", or just ask me." : ".")
    : "📒 Sổ của bạn còn trống. Thử ghi một khoản nhé:\n\n" +
      "• gõ \"thu 500k\" khi bán được hàng\n• gõ \"chi 200k rau\" khi mua hàng\n• hoặc gửi ảnh hoá đơn\n\n" +
      "Sổ Sạch đang thử nghiệm và miễn phí. Gõ \"menu\" để xem hết" + (ask ? ", hoặc cứ hỏi mình." : ".");
}

// Il menu nella lingua del profilo. I comandi vietnamiti restano validi anche
// in inglese (e viceversa): la lingua cambia le ETICHETTE, mai il router.
export function menuText({ linked = false, lang = "vi" } = {}) {
  const en = lang === "en";
  const line = (c) => en
    ? `${c.icon} ${c.label_en} — ${c.desc_en}`
    : `${c.icon} ${c.label_vi} — ${c.desc_vi}`;
  const doing = COMMANDS.filter((c) => c.pattern).map(line).join("\n");
  const asking = COMMANDS.filter((c) => !c.pattern).map(line).join("\n");
  if (en) {
    return (
      "📋 What Sổ Sạch can do (experimental, free)\n\n" +
      "RECORD\n" + doing + "\n\n" +
      "REVIEW\n" + asking +
      "\n\n🌐 Gõ \"tiếng việt\" để dùng tiếng Việt." +
      (linked ? "" :
        "\n\n💡 Have a web account? Go to Tài khoản → \"Lấy mã kết nối Zalo\", " +
        "then send the 6-character code here to merge your books and share them with your đại lý thuế.")
    );
  }
  return (
    "📋 Sổ Sạch làm được gì (đang thử nghiệm, miễn phí)\n\n" +
    "GHI SỔ\n" + doing + "\n\n" +
    "XEM LẠI\n" + asking +
    "\n\n🌐 Type \"english\" for English." +
    (linked ? "" :
      "\n\n💡 Bạn có tài khoản trên web? Vào Tài khoản → \"Lấy mã kết nối Zalo\", " +
      "rồi gửi mã 6 ký tự vào đây để gộp sổ và cho đại lý thuế xem giúp.")
  );
}

// ⚠️ NON più inviato dal codice. Il benvenuto vive nell'OA Manager
// (Thiết lập tương tác → Tin nhắn chào mừng), dove arriva come scheda ricca e
// non dipende dal nostro webhook. Questo testo resta come SORGENTE di quella
// configurazione: se si riscrive il messaggio su Zalo, si riscrive qui, così
// fra sei mesi si sa ancora cosa dice il primo messaggio che riceve un hộ.
// Titolo della scheda: "Sổ Sạch — trợ lý ghi sổ cho hộ kinh doanh". NON va
// cambiato da solo, e nemmeno la prima frase del testo: server.js li usa per
// riconoscere la scheda (oa_send_text) e non scambiarla per Yuri.
// Bottoni: "Đăng ký danh sách chờ" → /dang-ky.html · "Xem cách hoạt động" → /#how.
// Massimo 250 caratteri.
export function welcomeText() {
  return (
    "Chào {{display_name}}! Bán được thì nhắn \"thu 500k\", mua hàng thì \"chi 200k\" hoặc gửi ảnh hoá đơn. " +
    "Sổ Sạch ghi sổ, soạn nháp giấy tờ thuế để bạn kiểm tra rồi tự nộp. Bản thử nghiệm, miễn phí. " +
    "Bạn đăng ký danh sách chờ trước rồi dùng thử luôn nhé 👇"
  );
}

// La scheda di benvenuto dice di iscriversi alla lista d'attesa: chi lo scrive
// in chat invece di premere il bottone deve ricevere il link. Solo la frase
// intera: "đăng ký kinh doanh 200k" è una spesa.
const JOIN = /^((toi|minh|em|anh|chi|cho (toi|minh|em)) )?(muon )?((dang ky|ghi danh)( (vao )?danh sach cho)?|danh sach cho)( (nhe|nha|a|di|voi))*$|^(join|register|sign up|(join )?(the )?(waitlist|waiting list))$/;
export const wantsJoin = (raw) => JOIN.test(normalize(raw));

// Suggestions never execute commands. A user must resend the exact command;
// "sửa" then follows the existing second-step deletion confirmation.
export function suggestCommands(raw, lang = "vi") {
  const n = normalize(raw);
  if (n.length < 3 || n.length > 40 || /\d/.test(n) || /^[a-z0-9]{6}$/.test(n)
      || MONEY_WORDS.has(n) || VN_STOP_WORDS.has(n)
      || ["spa", "sea", "six", "sun", "sum", "sia", "sub", "fox", "sha"].includes(n)) return [];
  if (matchCommand(n) || matchLangCommand(n)) return [];
  const labels = lang === "en"
    ? { menu: "help", quarter: "quarter", year: "year", fix: "undo", khai: "khai" }
    : { menu: "menu", quarter: "quý", year: "sổ", fix: "sửa", khai: "khai" };
  return COMMANDS.filter(c => c.match?.some(alias => nearWord(n, alias)))
    .map(c => labels[c.key]).slice(0, 3);
}

export function suggestionText(suggestions, lang = "vi") {
  const choices = suggestions.map(s => `• ${s}`).join("\n");
  return lang === "en"
    ? `Did you mean:\n${choices}\n\nNothing was recorded or changed. Send the intended command again exactly as shown.`
    : `Có phải bạn muốn nhập:\n${choices}\n\nChưa ghi hay thay đổi gì trong sổ. Bạn gửi lại đúng lệnh muốn dùng như trên nhé.`;
}
