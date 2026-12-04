import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { BLACKOUT, NEVER, POSTS_PER_WING, WINGS, isWalkable, postCell, watchMasks } from '../museum.ts';
import { firstSeenTables, lootOf, pathError, paintingsOnPath, playNight, priorSafety, readTable } from '../heist.ts';
import { LAYOUTS, cellRisk, layoutIndex, layoutPosts, pathSafety, possibleLayouts } from '../infer.ts';

const m = BLACKOUT;
const masks = watchMasks(m);
const w = m.grid.width;
const at = (x: number, y: number) => y * w + x;

test('the museum is well formed', () => {
  assert.equal(m.grid.cells.length <= 256, true);
  assert.equal(m.wingPosts.length, WINGS);
  for (const posts of m.wingPosts) assert.equal(posts.length, POSTS_PER_WING);
  assert.equal(masks[m.entrance], 0n, 'nobody may watch the entrance');
  for (const p of m.paintings) assert.equal(isWalkable(m, p.cell), true);
  // A guard always sees the post it stands on.
  for (let p = 0; p < 64; p++) assert.equal((masks[postCell(m, p)]! >> BigInt(p)) & 1n, 1n);
});

test('paths must start at the entrance and move one cell at a time', () => {
  assert.equal(pathError(m, [m.entrance, m.entrance - w]), null);
  assert.notEqual(pathError(m, []), null);
  assert.notEqual(pathError(m, [m.entrance - w]), null);
  assert.notEqual(pathError(m, [m.entrance, m.entrance - 2 * w]), null);
  assert.notEqual(pathError(m, [m.entrance, m.entrance + 1]), null, 'walls are not floor');
  const long = [m.entrance];
  for (let i = 0; i < 64; i++) long.push(i % 2 ? m.entrance : m.entrance - w);
  assert.notEqual(pathError(m, long), null);
  assert.equal(pathError(m, long.slice(0, 64)), null);
});

test('first-seen tables record the earliest step for every post', () => {
  const path = [at(8, 13), at(8, 12), at(8, 11), at(7, 11), at(6, 11), at(5, 11)];
  const tables = firstSeenTables(masks, path);
  for (let post = 0; post < 64; post++) {
    const first = path.findIndex((c) => (masks[c]! >> BigInt(post)) & 1n);
    assert.equal(readTable(tables[post >> 4]!, post & 15), first < 0 ? NEVER : first);
  }
});

test('a night is caught at the earliest wing and keeps loot only when unseen', () => {
  const crown = m.paintings[8]!.cell;
  const path = [m.entrance];
  while (path[path.length - 1] !== at(8, 2)) path.push(path[path.length - 1]! - w);
  path.push(crown);
  assert.equal(paintingsOnPath(m, path), 1 << 8);
  // Find a layout that sees the crown and one that does not.
  let caught = -1;
  let free = -1;
  for (let layout = 0; layout < LAYOUTS && (caught < 0 || free < 0); layout++) {
    const r = playNight(m, masks, path, layoutPosts(layout));
    if (r.spotted === NEVER) free = layout;
    else caught = layout;
  }
  assert.ok(caught >= 0 && free >= 0);
  assert.equal(lootOf(m, 1 << 8), 1000);
});

test('inference keeps exactly the layouts that agree with what was seen', () => {
  const secret = [5, 2, 11, 7];
  const nights = [
    [at(8, 13), at(8, 12), at(8, 11), at(7, 11), at(6, 11), at(5, 11), at(4, 11), at(3, 11)],
    [at(8, 13), at(8, 12), at(8, 11), at(8, 10), at(8, 9), at(8, 8), at(9, 8), at(10, 8), at(11, 8), at(12, 8)],
  ];
  const seen = nights.map((path) => ({ path, spotted: playNight(m, masks, path, secret).spotted }));
  const left = possibleLayouts(masks, seen);
  assert.ok(left.includes(layoutIndex(secret)));
  for (const layout of left) {
    for (const o of seen) assert.equal(playNight(m, masks, o.path, layoutPosts(layout)).spotted, o.spotted);
  }
  // With no information, path safety matches the closed-form prior.
  const all = Uint16Array.from({ length: LAYOUTS }, (_, i) => i);
  const p = nights[1]!;
  assert.ok(Math.abs(pathSafety(masks, all, p) - priorSafety(masks, p)) < 1e-12);
  const risk = cellRisk(masks, all);
  assert.equal(risk[m.entrance], 0);
});
