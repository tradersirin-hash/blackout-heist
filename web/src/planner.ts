// Path helpers for planning a night.

import { MAX_STEPS, type Museum, isWalkable } from '../../game/museum.ts';

function neighbours(m: Museum, c: number): number[] {
  const w = m.grid.width;
  const x = c % w;
  const out: number[] = [];
  for (const n of [c - w, c + w, x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1]) if (isWalkable(m, n)) out.push(n);
  return out;
}

export function isNeighbour(m: Museum, a: number, b: number): boolean {
  return neighbours(m, a).includes(b);
}

/**
 * The route from `from` to `to` that keeps the chance of being seen low,
 * using each cell's risk as a cost. Cells already on the path cost only a
 * step: being seen there is already counted. Returns the cells after `from`,
 * or null if `to` cannot be reached.
 */
export function safestRoute(
  m: Museum,
  risk: Float64Array | null,
  from: number,
  to: number,
  alreadyOnPath: ReadonlySet<number>,
): number[] | null {
  if (!isWalkable(m, to)) return null;
  const n = m.grid.cells.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  dist[from] = 0;
  for (;;) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i]! < best) {
      best = dist[i]!;
      u = i;
    }
    if (u < 0 || u === to) break;
    done[u] = 1;
    for (const v of neighbours(m, u)) {
      const r = risk && !alreadyOnPath.has(v) ? Math.min(0.999, risk[v]!) : 0;
      const cost = 1 + 40 * -Math.log(1 - r);
      if (dist[u]! + cost < dist[v]!) {
        dist[v] = dist[u]! + cost;
        prev[v] = u;
      }
    }
  }
  if (!Number.isFinite(dist[to]!)) return null;
  const out: number[] = [];
  for (let c = to; c !== from; c = prev[c]!) out.unshift(c);
  return out;
}

export const STEP_LIMIT = MAX_STEPS;
