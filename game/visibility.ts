// Copied from the Sightlines project (same author, Apache-2.0): src/shared/visibility.ts
// at commit 4e7cd7e. See README, "Prior work".

// 360 degree sight on the grid.
//
// A guard standing on a floor cell sees another cell when the straight
// segment between the two cell centres crosses no cell that blocks sight
// (wall, pillar, statue, outside). The segment is walked exactly with
// integer arithmetic, so the result never depends on floating point.
//
// Corner rule: when the segment passes exactly through a grid corner, it is
// blocked only if both cells beside that corner block sight. Light can graze
// the corner of a single wall, but it cannot slip through a diagonal crack
// between two blockers. The rule is symmetric: if A sees B, B sees A.

import { blocksSight, type Grid } from './grid.ts';

export function lineOfSight(grid: Grid, from: number, to: number): boolean {
  const { width, cells } = grid;
  const ax = from % width;
  const ay = (from - ax) / width;
  const bx = to % width;
  const by = (to - bx) / width;
  const nx = Math.abs(bx - ax);
  const ny = Math.abs(by - ay);
  const sx = Math.sign(bx - ax);
  const sy = Math.sign(by - ay);
  let x = ax;
  let y = ay;
  let ix = 0;
  let iy = 0;
  while (ix < nx || iy < ny) {
    // The next vertical grid line is crossed at t = (0.5 + ix) / nx and the
    // next horizontal one at t = (0.5 + iy) / ny. Compare without dividing.
    const tx = (1 + 2 * ix) * ny;
    const ty = (1 + 2 * iy) * nx;
    if (tx === ty) {
      const side1 = cells[y * width + x + sx] as number;
      const side2 = cells[(y + sy) * width + x] as number;
      if (blocksSight(side1) && blocksSight(side2)) return false;
      x += sx;
      y += sy;
      ix++;
      iy++;
    } else if (tx < ty) {
      x += sx;
      ix++;
    } else {
      y += sy;
      iy++;
    }
    if (x === bx && y === by) return true;
    if (blocksSight(cells[y * width + x] as number)) return false;
  }
  return true;
}

/** Precomputed sight for one floor plan. Floor cells get ids 0..n-1. */
export type Sight = {
  grid: Grid;
  /** Number of floor cells. */
  n: number;
  /** 32-bit words per bitset row. */
  words: number;
  /** Floor id to grid index. */
  cellOf: Int32Array;
  /** Grid index to floor id, or -1 for any other cell. */
  idOf: Int32Array;
  /** Row i (words long) is the set of floor ids visible from floor id i. */
  bits: Uint32Array;
  /** Number of floor cells visible from each floor id. */
  counts: Uint16Array;
};

export function popcount32(v: number): number {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function buildSight(grid: Grid): Sight {
  const total = grid.cells.length;
  const idOf = new Int32Array(total).fill(-1);
  const cellList: number[] = [];
  for (let i = 0; i < total; i++) {
    if (grid.cells[i] === 2 /* Cell.Floor */) {
      idOf[i] = cellList.length;
      cellList.push(i);
    }
  }
  const n = cellList.length;
  const words = Math.max(1, Math.ceil(n / 32));
  const bits = new Uint32Array(n * words);
  const cellOf = Int32Array.from(cellList);

  for (let i = 0; i < n; i++) {
    bits[i * words + (i >>> 5)]! |= 1 << (i & 31);
    for (let j = i + 1; j < n; j++) {
      if (lineOfSight(grid, cellOf[i] as number, cellOf[j] as number)) {
        bits[i * words + (j >>> 5)]! |= 1 << (j & 31);
        bits[j * words + (i >>> 5)]! |= 1 << (i & 31);
      }
    }
  }

  const counts = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let w = 0; w < words; w++) c += popcount32(bits[i * words + w] as number);
    counts[i] = c;
  }

  return { grid, n, words, cellOf, idOf, bits, counts };
}

/** Union of the sight rows of the given floor ids. */
export function unionOf(sight: Sight, ids: readonly number[]): Uint32Array {
  const { words, bits } = sight;
  const out = new Uint32Array(words);
  for (const id of ids) {
    for (let w = 0; w < words; w++) out[w]! |= bits[id * words + w] as number;
  }
  return out;
}

/** Number of floor cells seen by at least one guard. */
export function coverageOf(sight: Sight, ids: readonly number[]): number {
  const u = unionOf(sight, ids);
  let c = 0;
  for (let w = 0; w < u.length; w++) c += popcount32(u[w] as number);
  return c;
}

/** Converts grid indices of guards to floor ids. Throws on a non-floor cell. */
export function idsOfCells(sight: Sight, cells: readonly number[]): number[] {
  return cells.map((cell) => {
    const id = sight.idOf[cell];
    if (id === undefined || id < 0) throw new Error(`Cell ${cell} is not floor`);
    return id;
  });
}

/**
 * For drawing: for every grid cell, how many of the guards see it
 * (0 for cells nobody sees and for anything that is not floor).
 */
export function watchersPerCell(sight: Sight, ids: readonly number[]): Uint8Array {
  const out = new Uint8Array(sight.grid.cells.length);
  const { words, bits, cellOf, n } = sight;
  for (const id of ids) {
    for (let j = 0; j < n; j++) {
      if (((bits[id * words + (j >>> 5)] as number) >>> (j & 31)) & 1) out[cellOf[j] as number]!++;
    }
  }
  return out;
}

/** Floor ids visible from one floor id, as a list. */
export function visibleIds(sight: Sight, id: number): number[] {
  const out: number[] = [];
  const { words, bits, n } = sight;
  for (let j = 0; j < n; j++) {
    if (((bits[id * words + (j >>> 5)] as number) >>> (j & 31)) & 1) out.push(j);
  }
  return out;
}
