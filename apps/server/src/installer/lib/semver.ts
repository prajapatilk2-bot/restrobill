/** Tiny version compare for "1.2.3" and "1.2.3-beta.1" (a pre-release is older than the same release). */
export interface Version { major: number; minor: number; patch: number; pre: string }

export function parseVersion(v: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ?? '' };
}

/** -1 if a < b, 0 if equal, 1 if a > b. Throws on a version that cannot be read. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a); const y = parseVersion(b);
  if (!x) throw new Error(`Bad version: ${a}`);
  if (!y) throw new Error(`Bad version: ${b}`);
  for (const k of ['major', 'minor', 'patch'] as const) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  const px = x.pre.split('.'); const py = y.pre.split('.');
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    const a1 = px[i]; const b1 = py[i];
    if (a1 === undefined) return -1;
    if (b1 === undefined) return 1;
    const na = /^\d+$/.test(a1); const nb = /^\d+$/.test(b1);
    if (na && nb) { if (+a1 !== +b1) return +a1 < +b1 ? -1 : 1; }
    else if (na) return -1;
    else if (nb) return 1;
    else if (a1 !== b1) return a1 < b1 ? -1 : 1;
  }
  return 0;
}
