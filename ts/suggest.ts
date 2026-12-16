/** "Did you mean" for names a recipe misspells: fields, ops, part kinds, params, functions. */

/** Edit distance with adjacent transpositions (optimal string alignment), case-insensitive. */
function distance(a: string, b: string): number {
  a = a.toLowerCase();
  b = b.toLowerCase();
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/**
 * The candidate closest to `name`, when it is close enough to be a typo: the same name in other
 * case, or at most 1 edit for names up to 4 characters, 2 up to 8 and 3 beyond. A tie between two
 * candidates gives none (no guess between `dx` and `dy`).
 */
export function suggestName(name: string, candidates: Iterable<string>): string | undefined {
  const limit = name.length <= 4 ? 1 : name.length <= 8 ? 2 : 3;
  let best: string | undefined;
  let bestDist = Infinity;
  let tie = false;
  for (const c of candidates) {
    if (c === name) continue;
    const dist = c.toLowerCase() === name.toLowerCase() ? 0 : distance(name, c);
    if (dist < bestDist) {
      best = c;
      bestDist = dist;
      tie = false;
    } else if (dist === bestDist && c !== best) {
      tie = true;
    }
  }
  return best !== undefined && bestDist <= limit && !tie ? best : undefined;
}

/** ` (did you mean "x"?)`, or "" without a close candidate. */
export function didYouMean(name: string, candidates: Iterable<string>): string {
  const s = suggestName(name, candidates);
  return s === undefined ? "" : ` (did you mean "${s}"?)`;
}

/**
 * Up to `max` candidates close to `name`, closest first: the limits of `suggestName` (case and
 * spaces ignored), but no tie-break: every candidate within the limit counts.
 */
export function closestNames(name: string, candidates: Iterable<string>, max = 3): string[] {
  const squeeze = (s: string) => s.replace(/\s+/g, "");
  const key = squeeze(name);
  const limit = key.length <= 4 ? 1 : key.length <= 8 ? 2 : 3;
  const scored: { c: string; d: number }[] = [];
  for (const c of candidates) {
    if (c === name) continue;
    const d = distance(key, squeeze(c));
    if (d <= limit) scored.push({ c, d });
  }
  scored.sort((a, b) => a.d - b.d);
  return [...new Set(scored.map((s) => s.c))].slice(0, max);
}
