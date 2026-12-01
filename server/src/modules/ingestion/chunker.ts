export function chunkText(text: string, size = 800, overlap = 100): string[] {
  if (overlap >= size) throw new Error("overlap must be smaller than size");
  const clean = text.replace(/\r\n/g, "\n").replace(/\u0000/g, "").trim();
  if (!clean) return [];

  const chunks: string[] = [];
  const minCut = Math.floor(size * 0.5);
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      for (const sep of ["\n\n", ". ", "\n", " "]) {
        const i = window.lastIndexOf(sep);
        if (i >= minCut) { end = start + i + sep.length; break; }
      }
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}