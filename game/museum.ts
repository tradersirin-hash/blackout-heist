// The museum: a floor plan, four wings of guard posts, the paintings and the
// way in. Everything here is public. Only where the guards stand is secret.
//
// A map is written as rows of text, one character per cell:
//   #  wall            s  statue (blocks sight and feet)
//   .  floor           g  glass case (blocks feet, not sight)
//   E  entrance        1-9  painting (floor; step on it to take it)
//   a b c d  a guard post in wing 0, 1, 2 or 3 (floor)
// Each wing has exactly POSTS_PER_WING posts and exactly one guard, who
// stands on one of them.

import { Cell, type Grid, createGrid, floorCells } from './grid.ts';
import { lineOfSight } from './visibility.ts';

export const WINGS = 4;
export const POSTS_PER_WING = 16;
export const POSTS = WINGS * POSTS_PER_WING;
export const NIGHTS = 3;
/** Longest path a thief may walk in one night (cells after the entrance). */
export const MAX_STEPS = 63;
/** 'Never seen' in the first-seen tables and in a night's result. */
export const NEVER = 255;

export type Painting = { cell: number; value: number; title: string };

export type Museum = {
  name: string;
  grid: Grid;
  entrance: number;
  /** wingPosts[w][k] is the cell of post k in wing w. */
  wingPosts: number[][];
  paintings: Painting[];
  wingNames: string[];
  /** A guard sees a cell only within this squared distance (flashlight reach). */
  reach2: number;
};

const PAINTING_CHARS = '123456789';
const WING_CHARS = 'abcd';

export function parseMuseum(
  name: string,
  rows: readonly string[],
  paintings: readonly { value: number; title: string }[],
  wingNames: readonly string[],
  reach2: number,
): Museum {
  const height = rows.length;
  const width = rows[0]!.length;
  if (rows.some((r) => r.length !== width)) throw new Error('All rows must have the same width');
  if (width * height > 256) throw new Error('A museum has at most 256 cells (one byte per cell)');
  const grid = createGrid(width, height, Cell.Void);
  let entrance = -1;
  const wingPosts: number[][] = [[], [], [], []];
  const found: Painting[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = rows[y]![x]!;
      const i = y * width + x;
      let type: number = Cell.Floor;
      if (ch === '#') type = Cell.Wall;
      else if (ch === 's') type = Cell.Statue;
      else if (ch === 'g') type = Cell.Glass;
      else if (ch === ' ') type = Cell.Void;
      else if (ch === 'E') entrance = i;
      else if (WING_CHARS.includes(ch)) wingPosts[WING_CHARS.indexOf(ch)]!.push(i);
      else if (PAINTING_CHARS.includes(ch)) {
        const n = PAINTING_CHARS.indexOf(ch);
        const meta = paintings[n];
        if (!meta) throw new Error(`Painting ${ch} has no value`);
        found[n] = { cell: i, value: meta.value, title: meta.title };
      } else if (ch !== '.') throw new Error(`Unknown map character '${ch}'`);
      grid.cells[i] = type;
    }
  }
  if (entrance < 0) throw new Error('No entrance');
  for (let w = 0; w < WINGS; w++) {
    if (wingPosts[w]!.length !== POSTS_PER_WING) {
      throw new Error(`Wing ${w} has ${wingPosts[w]!.length} posts, expected ${POSTS_PER_WING}`);
    }
  }
  if (found.length !== paintings.length || found.some((p) => !p)) throw new Error('Painting missing on the map');
  return { name, grid, entrance, wingPosts, paintings: found, wingNames: [...wingNames], reach2 };
}

/** Post id (0..63) to its cell. */
export function postCell(m: Museum, post: number): number {
  return m.wingPosts[post >> 4]![post & 15]!;
}

export function isWalkable(m: Museum, cell: number): boolean {
  return cell >= 0 && cell < m.grid.cells.length && m.grid.cells[cell] === Cell.Floor;
}

/**
 * For every cell, the set of posts whose guard would see someone standing
 * there, as a 64-bit mask (bit p = post p). Sight is symmetric, so this is
 * also 'the posts this cell can see'. Only floor cells get a mask.
 */
export function watchMasks(m: Museum): bigint[] {
  const masks = new Array<bigint>(m.grid.cells.length).fill(0n);
  const floors = floorCells(m.grid);
  const w = m.grid.width;
  for (let p = 0; p < POSTS; p++) {
    const from = postCell(m, p);
    const fx = from % w;
    const fy = (from - fx) / w;
    for (const c of floors) {
      const cx = c % w;
      const cy = (c - cx) / w;
      if ((cx - fx) ** 2 + (cy - fy) ** 2 > m.reach2) continue;
      if (c === from || lineOfSight(m.grid, from, c)) masks[c]! |= 1n << BigInt(p);
    }
  }
  return masks;
}

// The museum used by the game. 17 x 15 = 255 cells.
// Four wings (one per corner), two rooms each, around a central gallery that
// runs from the entrance up to the crown. The guard of a wing stands in one
// of its two rooms. The two north wings share the long hall at the top, so
// either north guard may be standing next to the crown.
export const BLACKOUT_MUSEUM_ROWS = [
  '#################',
  '#1.a.aga9dgd.d.5#',
  '#aas...a.d...sdd#',
  '#aa..aga.dgd..dd#',
  '#######...#######',
  '#aaa..#...#..ddd#',
  '#2aaa.......ddd6#',
  '#######...#######',
  '#3bbbb.....cccc7#',
  '#bbbb.#...#.cccc#',
  '#######...#######',
  '#bbbb.......cccc#',
  '#bbs..#...#..scc#',
  '#4bb..##E##..cc8#',
  '#################',
];

export const BLACKOUT_PAINTINGS = [
  { value: 300, title: 'Harbour at Dusk' },
  { value: 200, title: 'The Card Players' },
  { value: 200, title: 'Girl with a Lantern' },
  { value: 300, title: 'Wheat Field at Noon' },
  { value: 300, title: 'Still Life with Keys' },
  { value: 200, title: 'The Quiet Canal' },
  { value: 200, title: 'Portrait of a Clockmaker' },
  { value: 300, title: 'Storm over the Lighthouse' },
  { value: 1000, title: 'The Midnight Crown' },
];

export const BLACKOUT_WINGS = ['North-west wing', 'South-west wing', 'South-east wing', 'North-east wing'];

/** Flashlight reach, squared: a guard sees up to 3 cells away in a line. */
export const BLACKOUT_REACH2 = 9;

export const BLACKOUT = parseMuseum('Blackout Museum', BLACKOUT_MUSEUM_ROWS, BLACKOUT_PAINTINGS, BLACKOUT_WINGS, BLACKOUT_REACH2);
