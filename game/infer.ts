// What a thief can work out from the nights so far.
//
// A layout is one post per wing: 16^4 = 65,536 possibilities. Each night's
// result ("first seen at step k", or never) rules some of them out. Counting
// the layouts that are still possible gives, for every cell, the chance that
// a guard is watching it. Nothing here needs the secret: only public paths
// and the results the thief decrypted for themselves.

import { firstSeenTables, readTable } from './heist.ts';
import { NEVER, POSTS_PER_WING, WINGS } from './museum.ts';

export type Observation = { path: readonly number[]; spotted: number };

export const LAYOUTS = POSTS_PER_WING ** WINGS;

/** Layout index to posts: 4 bits per wing. */
export function layoutPosts(layout: number): number[] {
  return [layout & 15, (layout >> 4) & 15, (layout >> 8) & 15, (layout >> 12) & 15];
}

export function layoutIndex(posts: readonly number[]): number {
  return (posts[0]! & 15) | ((posts[1]! & 15) << 4) | ((posts[2]! & 15) << 8) | ((posts[3]! & 15) << 12);
}

/** All layouts that agree with every observation. */
export function possibleLayouts(masks: readonly bigint[], seen: readonly Observation[]): Uint16Array {
  const tables = seen.map((o) => firstSeenTables(masks, o.path).map((t) => tableBytes(t)));
  const out: number[] = [];
  for (let layout = 0; layout < LAYOUTS; layout++) {
    let ok = true;
    for (let n = 0; n < seen.length && ok; n++) {
      const t = tables[n]!;
      let spotted = NEVER;
      for (let w = 0; w < WINGS; w++) {
        const v = t[w]![(layout >> (4 * w)) & 15]!;
        if (v < spotted) spotted = v;
      }
      ok = spotted === seen[n]!.spotted;
    }
    if (ok) out.push(layout);
  }
  return Uint16Array.from(out);
}

function tableBytes(table: bigint): Uint8Array {
  const b = new Uint8Array(16);
  for (let k = 0; k < 16; k++) b[k] = readTable(table, k);
  return b;
}

/** For each wing, the share of possible layouts with the guard on each post. */
export function postOdds(layouts: Uint16Array): number[][] {
  const odds = Array.from({ length: WINGS }, () => new Array<number>(16).fill(0));
  for (const layout of layouts) {
    for (let w = 0; w < WINGS; w++) odds[w]![(layout >> (4 * w)) & 15]!++;
  }
  const n = Math.max(1, layouts.length);
  return odds.map((row) => row.map((c) => c / n));
}

/**
 * For each cell, the chance that at least one guard sees it, over the
 * possible layouts. Cells that are not floor get 0.
 */
export function cellRisk(masks: readonly bigint[], layouts: Uint16Array): Float64Array {
  const cells = masks.length;
  const risk = new Float64Array(cells);
  if (layouts.length === 0) return risk;
  // Per cell and wing, the 16-bit set of posts that see the cell.
  const wingBits = new Uint16Array(cells * WINGS);
  for (let c = 0; c < cells; c++) {
    for (let w = 0; w < WINGS; w++) wingBits[c * WINGS + w] = Number((masks[c]! >> BigInt(16 * w)) & 0xffffn);
  }
  // Group layouts by guard bits so each cell is a few lookups, not 65k.
  const counts = new Float64Array(LAYOUTS);
  for (const layout of layouts) counts[layout]!++;
  for (let c = 0; c < cells; c++) {
    if (masks[c] === 0n) continue;
    let safe = 0;
    const b0 = wingBits[c * WINGS]!;
    const b1 = wingBits[c * WINGS + 1]!;
    const b2 = wingBits[c * WINGS + 2]!;
    const b3 = wingBits[c * WINGS + 3]!;
    for (const layout of layouts) {
      if ((b0 >> (layout & 15)) & 1) continue;
      if ((b1 >> ((layout >> 4) & 15)) & 1) continue;
      if ((b2 >> ((layout >> 8) & 15)) & 1) continue;
      if ((b3 >> ((layout >> 12) & 15)) & 1) continue;
      safe++;
    }
    risk[c] = 1 - safe / layouts.length;
  }
  return risk;
}

/** Chance that a whole path goes unseen, over the possible layouts. */
export function pathSafety(masks: readonly bigint[], layouts: Uint16Array, path: readonly number[]): number {
  if (layouts.length === 0) return 0;
  let seen = 0n;
  for (const c of path) seen |= masks[c]!;
  const bits = [0, 1, 2, 3].map((w) => Number((seen >> BigInt(16 * w)) & 0xffffn));
  let safe = 0;
  for (const layout of layouts) {
    if ((bits[0]! >> (layout & 15)) & 1) continue;
    if ((bits[1]! >> ((layout >> 4) & 15)) & 1) continue;
    if ((bits[2]! >> ((layout >> 8) & 15)) & 1) continue;
    if ((bits[3]! >> ((layout >> 12) & 15)) & 1) continue;
    safe++;
  }
  return safe / layouts.length;
}
