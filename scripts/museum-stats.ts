// Prints how the museum plays: what each post sees, how risky each painting
// is before anything is known, and how a simple careful thief scores over
// random guard layouts. Used to tune the floor plan.
//
//   node scripts/museum-stats.ts [games]

import { BLACKOUT, MAX_STEPS, NEVER, NIGHTS, type Museum, isWalkable, postCell, watchMasks } from '../game/museum.ts';
import { lootOf, pathError, playNight, priorSafety } from '../game/heist.ts';
import { cellRisk, layoutPosts, pathSafety, possibleLayouts, type Observation, LAYOUTS } from '../game/infer.ts';
import { makeRng } from './rng.ts';

const m = BLACKOUT;
const masks = watchMasks(m);
const { width, height } = m.grid;

function bfsPath(m: Museum, from: number, to: number): number[] | null {
  const prev = new Int32Array(m.grid.cells.length).fill(-1);
  const queue = [from];
  prev[from] = from;
  while (queue.length) {
    const c = queue.shift()!;
    if (c === to) break;
    const x = c % width;
    for (const n of [c - width, c + width, x > 0 ? c - 1 : -1, x < width - 1 ? c + 1 : -1]) {
      if (n >= 0 && prev[n] === -1 && isWalkable(m, n)) {
        prev[n] = c;
        queue.push(n);
      }
    }
  }
  if (prev[to] === -1) return null;
  const path = [to];
  while (path[0] !== from) path.unshift(prev[path[0]!]!);
  return path;
}

console.log(`${m.name}: ${width} x ${height}`);
console.log(`entrance watched by ${popcount(masks[m.entrance]!)} posts (must be 0)`);

const seenPerPost: number[] = [];
for (let p = 0; p < 64; p++) {
  let n = 0;
  for (let c = 0; c < masks.length; c++) if ((masks[c]! >> BigInt(p)) & 1n) n++;
  seenPerPost.push(n);
}
console.log(`cells seen per post: min ${Math.min(...seenPerPost)} max ${Math.max(...seenPerPost)} mean ${(seenPerPost.reduce((a, b) => a + b, 0) / 64).toFixed(1)}`);

const prior = cellRisk(masks, Uint16Array.from({ length: LAYOUTS }, (_, i) => i));
const rows: string[] = [];
for (let y = 0; y < height; y++) {
  let row = '';
  for (let x = 0; x < width; x++) {
    const c = y * width + x;
    if (!isWalkable(m, c)) row += m.grid.cells[c] === 1 ? '#' : m.grid.cells[c] === 5 ? 'g' : 's';
    else if (c === m.entrance) row += 'E';
    else row += String(Math.min(9, Math.floor(prior[c]! * 10)));
  }
  rows.push(row);
}
console.log('prior risk per cell (tenths):');
console.log(rows.join('\n'));

const single = m.paintings.map((p, i) => {
  const path = bfsPath(m, m.entrance, p.cell)!;
  return { i, title: p.title, value: p.value, steps: path.length - 1, safe: priorSafety(masks, path), path };
});
console.log('\npainting  value  steps  prior-safe');
for (const s of single) console.log(`${String(s.i + 1).padStart(8)}  ${String(s.value).padStart(5)}  ${String(s.steps).padStart(5)}  ${(s.safe * 100).toFixed(0).padStart(9)}%`);

// Candidate nights: one painting, or two in a row.
type Plan = { path: number[]; mask: number };
const plans: Plan[] = single.map((s) => ({ path: s.path, mask: 1 << s.i }));
for (const a of single) {
  for (const b of single) {
    if (a.i === b.i) continue;
    const leg = bfsPath(m, a.path[a.path.length - 1]!, b.path[b.path.length - 1]!)!;
    const path = [...a.path, ...leg.slice(1)];
    if (path.length - 1 <= MAX_STEPS) plans.push({ path, mask: (1 << a.i) | (1 << b.i) });
  }
}
for (const p of plans) if (pathError(m, p.path)) throw new Error(pathError(m, p.path)!);

// A careful thief: each night, the plan with the best expected new loot.
const games = Number(process.argv[2] ?? 60);
const rng = makeRng(12345);
let total = 0;
let best = 0;
let zero = 0;
for (let g = 0; g < games; g++) {
  const posts = [0, 1, 2, 3].map(() => Math.floor(rng() * 16));
  const seen: Observation[] = [];
  let stolen = 0;
  for (let night = 0; night < NIGHTS; night++) {
    const layouts = possibleLayouts(masks, seen);
    let pick = plans[0]!;
    let pickScore = -1;
    for (const p of plans) {
      const gain = lootOf(m, p.mask & ~stolen);
      if (gain === 0) continue;
      const score = gain * pathSafety(masks, layouts, p.path);
      if (score > pickScore) {
        pickScore = score;
        pick = p;
      }
    }
    const r = playNight(m, masks, pick.path, posts);
    seen.push({ path: pick.path, spotted: r.spotted });
    if (r.spotted === NEVER) stolen |= r.taken;
  }
  const loot = lootOf(m, stolen);
  total += loot;
  best = Math.max(best, loot);
  if (loot === 0) zero++;
}
console.log(`\ncareful thief over ${games} random layouts: mean ${(total / games).toFixed(0)}, best ${best}, empty-handed ${zero}`);
console.log(`posts of wing 0: ${m.wingPosts[0]!.map((c) => `${c % width},${Math.floor(c / width)}`).join(' ')}`);
void postCell;
void layoutPosts;

function popcount(v: bigint): number {
  let n = 0;
  while (v) {
    v &= v - 1n;
    n++;
  }
  return n;
}
