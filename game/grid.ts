// Copied from the Sightlines project (same author, Apache-2.0): src/shared/grid.ts
// at commit 4e7cd7e. See README, "Prior work".

// The museum floor plan: a rectangular grid of cells.

export const Cell = {
  /** Outside the building. Never visible, never floor. */
  Void: 0,
  Wall: 1,
  Floor: 2,
  Pillar: 3,
  Statue: 4,
  /** Reserved for glass-wall days: not floor, does not block sight. */
  Glass: 5,
} as const;

export type CellType = (typeof Cell)[keyof typeof Cell];

export type Grid = {
  width: number;
  height: number;
  /** Row-major cell types, length width * height. */
  cells: Uint8Array;
};

/** Board size used by the daily generator (portrait, fits a phone). */
export const BOARD_WIDTH = 14;
export const BOARD_HEIGHT = 18;

export function createGrid(width: number, height: number, fill: CellType = Cell.Void): Grid {
  return { width, height, cells: new Uint8Array(width * height).fill(fill) };
}

export function cloneGrid(grid: Grid): Grid {
  return { width: grid.width, height: grid.height, cells: grid.cells.slice() };
}

export function blocksSight(type: number): boolean {
  return type === Cell.Wall || type === Cell.Pillar || type === Cell.Statue || type === Cell.Void;
}

export function isFloor(type: number): boolean {
  return type === Cell.Floor;
}

export function cellAt(grid: Grid, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) return Cell.Void;
  return grid.cells[y * grid.width + x] as number;
}

export function setCell(grid: Grid, x: number, y: number, type: CellType): void {
  grid.cells[y * grid.width + x] = type;
}

/**
 * A doorway is a floor cell that sits in a wall line: walls (or other
 * blockers) on both sides along one axis and floor on both sides along the
 * other. Only used for drawing and for generator rules.
 */
export function isDoorway(grid: Grid, x: number, y: number): boolean {
  if (cellAt(grid, x, y) !== Cell.Floor) return false;
  const wall = (t: number) => t === Cell.Wall;
  const l = cellAt(grid, x - 1, y);
  const r = cellAt(grid, x + 1, y);
  const u = cellAt(grid, x, y - 1);
  const d = cellAt(grid, x, y + 1);
  return (wall(l) && wall(r) && isFloor(u) && isFloor(d)) || (wall(u) && wall(d) && isFloor(l) && isFloor(r));
}

/** Indices (row-major) of every floor cell, in reading order. */
export function floorCells(grid: Grid): number[] {
  const out: number[] = [];
  for (let i = 0; i < grid.cells.length; i++) if (grid.cells[i] === Cell.Floor) out.push(i);
  return out;
}

/** True if every floor cell can reach every other through 4-connected floor. */
export function isFloorConnected(grid: Grid): boolean {
  const floors = floorCells(grid);
  if (floors.length === 0) return false;
  const seen = new Uint8Array(grid.cells.length);
  const stack = [floors[0] as number];
  seen[floors[0] as number] = 1;
  let count = 0;
  const { width, height } = grid;
  while (stack.length > 0) {
    const i = stack.pop() as number;
    count++;
    const x = i % width;
    const y = (i - x) / width;
    const visit = (nx: number, ny: number) => {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
      const j = ny * width + nx;
      if (seen[j] === 0 && grid.cells[j] === Cell.Floor) {
        seen[j] = 1;
        stack.push(j);
      }
    };
    visit(x + 1, y);
    visit(x - 1, y);
    visit(x, y + 1);
    visit(x, y - 1);
  }
  return count === floors.length;
}

// Compact text form, one character per cell. A 14 x 18 board is 252
// characters, well inside the 2 KB a Devvit post can carry.
const TO_CHAR: Record<number, string> = {
  [Cell.Void]: ' ',
  [Cell.Wall]: '#',
  [Cell.Floor]: '.',
  [Cell.Pillar]: 'o',
  [Cell.Statue]: 's',
  [Cell.Glass]: 'g',
};
const FROM_CHAR: Record<string, CellType> = {
  ' ': Cell.Void,
  '#': Cell.Wall,
  '.': Cell.Floor,
  o: Cell.Pillar,
  s: Cell.Statue,
  g: Cell.Glass,
};

export function encodeGrid(grid: Grid): string {
  let out = '';
  for (let i = 0; i < grid.cells.length; i++) out += TO_CHAR[grid.cells[i] as number] ?? ' ';
  return out;
}

export function decodeGrid(width: number, height: number, text: string): Grid {
  if (text.length !== width * height) {
    throw new Error(`Board text has ${text.length} cells, expected ${width * height}`);
  }
  const grid = createGrid(width, height);
  for (let i = 0; i < text.length; i++) {
    const type = FROM_CHAR[text[i] as string];
    if (type === undefined) throw new Error(`Unknown cell "${text[i]}" at ${i}`);
    grid.cells[i] = type;
  }
  return grid;
}

/** Builds a grid from rows of text, handy for tests and hand-made plans. */
export function gridFromRows(rows: readonly string[]): Grid {
  const height = rows.length;
  const width = Math.max(...rows.map((r) => r.length));
  return decodeGrid(width, height, rows.map((r) => r.padEnd(width, ' ')).join(''));
}

export function gridToRows(grid: Grid): string[] {
  const text = encodeGrid(grid);
  const rows: string[] = [];
  for (let y = 0; y < grid.height; y++) rows.push(text.slice(y * grid.width, (y + 1) * grid.width));
  return rows;
}
