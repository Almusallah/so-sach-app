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
