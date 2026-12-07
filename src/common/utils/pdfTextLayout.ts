// Shared by the browser PDF.js extractor and extraction regressions.
export const mortgagePdfPageText = (items: Array<unknown>): string => {
  const lines = new Map<number, Array<{ x: number; text: string }>>();
  for (const value of items) {
    const item = value as { str?: string; transform?: number[] };
    if (!item.str?.trim() || !item.transform || !Number.isFinite(item.transform[4]) || !Number.isFinite(item.transform[5])) continue;
    const y = Math.round(item.transform[5]);
    const line = lines.get(y) ?? [];
    line.push({ x: item.transform[4], text: item.str.trim() });
    lines.set(y, line);
  }
  return Array.from(lines.entries()).sort(([left], [right]) => right - left)
    .map(([, line]) => line.sort((left, right) => left.x - right.x).map(item => item.text).join(' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean).join('\n');
};
