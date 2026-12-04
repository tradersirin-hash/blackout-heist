// The rules of a night, in plain numbers. The contract runs the same steps,
// except that the guard posts stay encrypted there.
//
// A night is a path: the entrance first, then one step at a time to a
// neighbouring floor cell. The thief leaves the way they came, so the cells of
// the path are all a guard can ever catch them on.
//
// For each wing the contract builds a public 128-bit table: byte k is the
// first step at which a guard on post k of that wing would see the thief
// (NEVER if never). With the guard's post encrypted, one encrypted shift
// reads the right byte, and the earliest of the four wings is the moment the
// alarm goes off.

import { MAX_STEPS, NEVER, type Museum, WINGS, isWalkable } from './museum.ts';

export type NightResult = {
  /** Step at which the thief was first seen, or NEVER. */
  spotted: number;
  /** Paintings on the path (bit i = painting i). Kept only if not spotted. */
  taken: number;
};

/** Why a path is not a legal night, or null if it is. */
export function pathError(m: Museum, path: readonly number[]): string | null {
  if (path.length === 0) return 'The path is empty.';
  if (path[0] !== m.entrance) return 'A night starts at the entrance.';
  if (path.length - 1 > MAX_STEPS) return `A night is at most ${MAX_STEPS} steps.`;
  const w = m.grid.width;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    if (!isWalkable(m, b)) return `Step ${i} is not on the floor.`;
    const ax = a % w;
    const bx = b % w;
    const ay = (a - ax) / w;
    const by = (b - bx) / w;
    if (Math.abs(ax - bx) + Math.abs(ay - by) !== 1) return `Step ${i} is not next to step ${i - 1}.`;
  }
  return null;
}

/** First-seen tables, one 128-bit number per wing. */
export function firstSeenTables(masks: readonly bigint[], path: readonly number[]): bigint[] {
  const tables = new Array<bigint>(WINGS).fill((1n << 128n) - 1n);
  let found = 0n;
  for (let step = 0; step < path.length; step++) {
    let fresh = masks[path[step]!]! & ~found;
    found |= fresh;
    while (fresh !== 0n) {
      const low = fresh & -fresh;
      const post = bitIndex(low);
      fresh ^= low;
      const wing = post >> 4;
      const shift = BigInt((post & 15) * 8);
      tables[wing] = (tables[wing]! & ~(0xffn << shift)) | (BigInt(step) << shift);
    }
  }
  return tables;
}

function bitIndex(single: bigint): number {
  let i = 0;
  while (single > 1n) {
    single >>= 1n;
    i++;
  }
  return i;
}

export function readTable(table: bigint, post: number): number {
  return Number((table >> BigInt(post * 8)) & 0xffn);
}

/** Bit mask of the paintings on the path. */
export function paintingsOnPath(m: Museum, path: readonly number[]): number {
  let mask = 0;
  for (const cell of path) {
    const i = m.paintings.findIndex((p) => p.cell === cell);
    if (i >= 0) mask |= 1 << i;
  }
  return mask;
}

/** One night against a known layout (posts[w] in 0..15). */
export function playNight(
  m: Museum,
  masks: readonly bigint[],
  path: readonly number[],
  posts: readonly number[],
): NightResult {
  const tables = firstSeenTables(masks, path);
  let spotted = NEVER;
  for (let w = 0; w < WINGS; w++) spotted = Math.min(spotted, readTable(tables[w]!, posts[w]!));
  return { spotted, taken: paintingsOnPath(m, path) };
}

export function lootOf(m: Museum, stolen: number): number {
  let total = 0;
  m.paintings.forEach((p, i) => {
    if (stolen & (1 << i)) total += p.value;
  });
  return total;
}

/** Posts (0..63) whose guard would see any cell of the path. */
export function postsSeeingPath(masks: readonly bigint[], path: readonly number[]): bigint {
  let seen = 0n;
  for (const c of path) seen |= masks[c]!;
  return seen;
}

/** Chance a path is never seen, before anything is known about the guards. */
export function priorSafety(masks: readonly bigint[], path: readonly number[]): number {
  const seen = postsSeeingPath(masks, path);
  let p = 1;
  for (let w = 0; w < WINGS; w++) {
    let n = 0;
    for (let k = 0; k < 16; k++) if ((seen >> BigInt(w * 16 + k)) & 1n) n++;
    p *= 1 - n / 16;
  }
  return p;
}
