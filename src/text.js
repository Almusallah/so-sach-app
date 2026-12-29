// Vietnamese keyboard normalization: keep originals for stored descriptions.
export const foldVietnamese = (value) => String(value ?? "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

// One insertion, deletion or substitution; amounts never pass through this.
export function withinOneEdit(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) [a, b] = [b, a];
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length === b.length) { i++; j++; } else { j++; }
  }
  return edits + b.length - j + a.length - i <= 1;
}

// Adjacent transpositions are suggestions, not automatic state changes.
export function nearWord(a, b) {
  if (withinOneEdit(a, b)) return true;
  if (a.length !== b.length) return false;
  const changed = [...a].map((c, i) => c === b[i] ? -1 : i).filter(i => i >= 0);
  return changed.length === 2 && changed[1] === changed[0] + 1
    && a[changed[0]] === b[changed[1]] && a[changed[1]] === b[changed[0]];
}

// ---- Parole con e senza segni ------------------------------------------------
// foldVietnamese da solo confonde "chi" (spesa) con "chỉ" (solo) e "chị"
// (signora). La regola: chi scrive SENZA segni vale per tutte le parole che si
// piegano lì; chi i segni li ha messi intendeva proprio quella parola.
// "!parola" = vale solo scritta esatta, perché senza segni è troppo ambigua.
export function vocab(list) {
  const exact = new Set(), plain = new Set();
  for (const item of list.split("|")) {
    const word = item.replace("!", "").normalize("NFC");
    exact.add(word);
    if (!item.startsWith("!")) plain.add(foldVietnamese(word));
  }
  return { exact, plain };
}
export const isWord = (tok, set) => tok?.t === "w"
  && (set.exact.has(tok.raw) || (tok.raw === tok.f && set.plain.has(tok.f)));

// Spezza un messaggio in numeri (n), parole (w) e segni (p), con la posizione
// nel testo normalizzato: le note si ritagliano da lì, coi segni originali.
// `glued` = attaccato alla parola o al numero prima ("2tr4", "500k").
export function lex(input) {
  const s = String(input ?? "").normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF\uFE0E\uFE0F\u20E3]/g, "").replace(/\s+/g, " ").trim();
  const toks = [];
  for (const m of s.matchAll(/\d+(?:[.,]\d+)*|[\p{L}\p{M}]+|[^\s]/gu)) {
    const src = m[0], raw = src.toLowerCase(), prev = toks.at(-1);
    const t = /^\d/.test(raw) ? "n" : /^\p{L}/u.test(raw) ? "w" : "p";
    toks.push({
      t, raw, src, f: foldVietnamese(raw), idx: toks.length, start: m.index, end: m.index + src.length,
      glued: !!prev && prev.end === m.index && prev.t !== "p" && t !== "p",
    });
  }
  return { s, toks };
}
