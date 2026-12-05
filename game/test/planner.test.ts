import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { BLACKOUT, NEVER, WINGS, isWalkable, watchMasks } from '../museum.ts';
import { lootOf, pathError, paintingsOnPath, playNight } from '../heist.ts';
import { LAYOUTS, cellRisk, layoutPosts, pathSafety, possibleLayouts, postOdds } from '../infer.ts';
import { isNeighbour, safestRoute } from '../planner.ts';

const m = BLACKOUT;
const masks = watchMasks(m);
const ALL = Uint16Array.from({ length: LAYOUTS }, (_, i) => i);

/** A small seeded generator so failures can be replayed. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Steps from the entrance to every cell, by breadth-first search. */
function distances(from: number): Int32Array {
  const d = new Int32Array(m.grid.cells.length).fill(-1);
  d[from] = 0;
  const queue = [from];
  while (queue.length) {
    const c = queue.shift()!;
    for (let n = 0; n < d.length; n++) {
      if (d[n] === -1 && isNeighbour(m, c, n)) {
        d[n] = d[c]! + 1;
        queue.push(n);
      }
    }
  }
  return d;
}

test('without danger, the planner walks a shortest legal route to every painting', () => {
  const d = distances(m.entrance);
  for (const p of m.paintings) {
    const leg = safestRoute(m, null, m.entrance, p.cell, new Set([m.entrance]));
    assert.ok(leg, `no route to ${p.title}`);
    assert.equal(pathError(m, [m.entrance, ...leg]), null);
    assert.equal(leg[leg.length - 1], p.cell);
    assert.equal(leg.length, d[p.cell]);
  }
  assert.equal(safestRoute(m, null, m.entrance, 0, new Set()), null, 'a wall cannot be reached');
});

test('with danger, the planner never takes a riskier route than the shortest one', () => {
  // Learn something first, so the danger map is not flat.
  const secret = [3, 9, 14, 6];
  const crown = m.paintings[8]!.cell;
  const first = safestRoute(m, null, m.entrance, crown, new Set([m.entrance]))!;
  const night = [m.entrance, ...first];
  const seen = [{ path: night, spotted: playNight(m, masks, night, secret).spotted }];
  const layouts = possibleLayouts(masks, seen);
  const risk = cellRisk(masks, layouts);
  for (const p of m.paintings) {
    const shortest = [m.entrance, ...safestRoute(m, null, m.entrance, p.cell, new Set([m.entrance]))!];
    const careful = [m.entrance, ...safestRoute(m, risk, m.entrance, p.cell, new Set([m.entrance]))!];
    assert.equal(pathError(m, careful), null);
    // The planner minimises a per-cell cost, so allow a hair of slack against the exact path odds.
    assert.ok(pathSafety(masks, layouts, careful) >= pathSafety(masks, layouts, shortest) - 0.02, p.title);
  }
});

test('the fast danger map agrees with counting layouts one by one', () => {
  const next = rng(7);
  const sample = Uint16Array.from({ length: 400 }, () => Math.floor(next() * LAYOUTS));
  const fast = cellRisk(masks, sample);
  for (let c = 0; c < masks.length; c++) {
    let seen = 0;
    for (const layout of sample) {
      const posts = layoutPosts(layout);
      let hit = false;
      for (let w = 0; w < WINGS && !hit; w++) hit = ((masks[c]! >> BigInt(w * 16 + posts[w]!)) & 1n) === 1n;
      if (hit) seen++;
    }
    assert.ok(Math.abs(fast[c]! - seen / sample.length) < 1e-12, `cell ${c}`);
  }
});

test('post odds are a distribution over each wing', () => {
  for (const layouts of [ALL, Uint16Array.from([0, 17, 300, 65535])]) {
    for (const row of postOdds(layouts)) {
      assert.equal(row.length, 16);
      assert.ok(Math.abs(row.reduce((a, b) => a + b, 0) - 1) < 1e-12);
    }
  }
});

test('three random nights: loot is the paintings of the unseen nights, and the secret always stays possible', () => {
  const next = rng(42);
  for (let game = 0; game < 20; game++) {
    const secret = [0, 1, 2, 3].map(() => Math.floor(next() * 16));
    const seen: { path: number[]; spotted: number }[] = [];
    let stolen = 0;
    for (let n = 0; n < 3; n++) {
      // A random walk from the entrance, as a careless thief would draw it.
      const path = [m.entrance];
      const length = 1 + Math.floor(next() * 40);
      while (path.length <= length) {
        const end = path[path.length - 1]!;
        const options = [end - m.grid.width, end + m.grid.width, end - 1, end + 1].filter((c) => isNeighbour(m, end, c));
        path.push(options[Math.floor(next() * options.length)]!);
      }
      assert.equal(pathError(m, path), null);
      const r = playNight(m, masks, path, secret);
      if (r.spotted === NEVER) stolen |= paintingsOnPath(m, path);
      else assert.ok(r.spotted < path.length);
      seen.push({ path, spotted: r.spotted });
    }
    const left = possibleLayouts(masks, seen);
    const secretIndex = secret[0]! | (secret[1]! << 4) | (secret[2]! << 8) | (secret[3]! << 12);
    assert.ok(left.includes(secretIndex), `game ${game}`);
    assert.ok(lootOf(m, stolen) <= 3000);
  }
});
