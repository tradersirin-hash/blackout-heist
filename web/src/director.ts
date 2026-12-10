// Development only: the demo's director (`npm run demo -- --director`). It plays a
// short heist for a screen recording, one step each time N (or Page Down) is
// pressed, so the person recording only reads and confirms in the demo wallet.
//
//   N1  open Play                         N6  plan the last night of a heist
//   N2  start a solo heist                    prepared earlier (two nights played)
//       (wallet: Connect, Confirm)        N7  sneak in (wallet: Confirm)
//   N3  plan a greedy night 1             N8  turn the lights on (wallet: Confirm)
//   N4  sneak in (wallet: Confirm, Sign)  N9  close the results, replay the nights
//   N5  open the prepared heist           N10 open the on-chain record
//
// Night 1 is planned to be seen (planGreedy), so every take shows what a thief
// learns from a caught night; the last night is planned the careful way. Planning
// a night also closes the rules card that a private window shows on its first heist.
// Without a prepared heist, nights 2 and 3 of the new heist take two presses each
// (plan, sneak) in place of N5 to N7, and every later step comes one press later.
//
// The director also keeps the take's timeline for the video's captions: when each N
// was pressed, when each wallet question opened and closed, and when each result
// showed. The dev server saves it to video/takes/ after every mark (demo-wallet.ts),
// so a take that stops early still has one.

import type { Address } from 'viem';
import { lootOf, paintingsOnPath } from '../../game/heist.ts';
import { pathSafety } from '../../game/infer.ts';
import { MAX_STEPS, type Museum } from '../../game/museum.ts';
import { safestRoute } from '../../game/planner.ts';
import type { Stage } from './backend.ts';
import { readMyGames } from './chain.ts';

type Hooks = {
  gameId: bigint | null;
  ready: () => boolean;
  stage: () => Stage;
  knowledge: () => { museum: Museum; masks: bigint[]; risk: Float64Array; layouts: Uint16Array; stolen: number };
  setPath: (path: number[]) => void;
  sneak: () => Promise<void>;
  reveal: () => Promise<void>;
  replay: () => Promise<void>;
  openRecord: () => void;
};

const hooks = () => (window as unknown as { __heistDirector?: Hooks }).__heistDirector;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
let step = 0;

const started = Date.now();
const t0 = performance.now();
const marks: { at: number; what: string }[] = [];
let prepared: bigint | undefined;
let saving: Promise<void> = Promise.resolve();

/** Notes what just happened, in seconds since the director started, and saves the timeline. */
function mark(what: string): void {
  const at = Math.round(performance.now() - t0) / 1000;
  marks.push({ at, what });
  console.info(`Director: ${what} at ${at.toFixed(1)} s`);
  const log = { started, prepared: prepared?.toString() ?? null, marks: [...marks] };
  saving = saving.then(() =>
    fetch('/__demo-wallet', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-demo-wallet': '1' },
      body: JSON.stringify({ role: null, method: 'director_log', params: [log] }),
    }).then(
      () => undefined,
      () => console.warn('Director: could not save the timeline.'),
    ),
  );
}

/** Waits for N or Page Down. */
function next(): Promise<void> {
  return new Promise((ok) => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'n' && e.key !== 'N' && e.key !== 'PageDown') return;
      e.preventDefault();
      window.removeEventListener('keydown', onKey);
      step++;
      mark(`step ${step}`);
      ok();
    };
    window.addEventListener('keydown', onKey);
  });
}

async function until(test: () => boolean, what: string): Promise<void> {
  for (let waited = 0; !test(); waited += 250) {
    if (waited === 300_000) console.warn(`Director: still waiting for ${what}`);
    await sleep(250);
  }
}

/** The game screen once it is ready to plan, for the heist `which` accepts. */
async function game(which: (id: bigint | null) => boolean): Promise<Hooks> {
  await until(() => !!hooks()?.ready() && which(hooks()!.gameId), 'a night to plan');
  return hooks()!;
}

/** Plans what a careful thief would: the painting with the most expected loot. */
function planBest(h: Hooks): void {
  const { museum: m, masks, risk, layouts, stolen } = h.knowledge();
  let best: number[] | null = null;
  let bestScore = -1;
  for (const [i, painting] of m.paintings.entries()) {
    if ((stolen >> i) & 1) continue;
    const leg = safestRoute(m, risk, m.entrance, painting.cell, new Set([m.entrance]));
    if (!leg || leg.length > MAX_STEPS) continue;
    const route = [m.entrance, ...leg];
    const score = pathSafety(masks, layouts, route) * lootOf(m, paintingsOnPath(m, route) & ~stolen);
    if (score > bestScore) [best, bestScore] = [route, score];
  }
  if (best) h.setPath(best);
}

/**
 * Plans a greedy night: three paintings, the crown among them, on the route the
 * guards are surest to see (on a fresh heist, every guard layout sees it). The
 * video needs one caught night: "a flashlight caught you at step k" is the answer
 * only the thief can decrypt, and it is what rules guard layouts out.
 */
function planGreedy(h: Hooks): void {
  const { museum: m, masks, risk, layouts } = h.knowledge();
  const crown = m.paintings.reduce((top, p, i) => (p.value > m.paintings[top]!.value ? i : top), 0);
  const routes: number[][] = [];
  const extend = (route: number[], taken: number[]): void => {
    if (taken.length === 3) {
      if (taken.includes(crown)) routes.push(route);
      return;
    }
    for (const [i, painting] of m.paintings.entries()) {
      if (taken.includes(i)) continue;
      const leg = safestRoute(m, risk, route[route.length - 1]!, painting.cell, new Set(route));
      if (leg && route.length - 1 + leg.length <= MAX_STEPS) extend([...route, ...leg], [...taken, i]);
    }
  };
  extend([m.entrance], []);
  // Least likely to go unseen first, then the shortest.
  const [riskiest] = routes
    .map((route) => ({ route, safety: pathSafety(masks, layouts, route) }))
    .sort((a, b) => a.safety - b.safety || a.route.length - b.route.length);
  if (riskiest) h.setPath(riskiest.route);
  else planBest(h);
}

/** Closes the "How to steal in the dark" card that a fresh private window shows on its first heist. */
function closeIntro(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.overlay button')) if (b.textContent === 'Got it') b.click();
}

async function night(which: (id: bigint | null) => boolean, plan: (h: Hooks) => void = planBest): Promise<void> {
  await next();
  const h = await game(which);
  closeIntro();
  plan(h);
  await next();
  await hooks()?.sneak();
  mark('night shown');
}

export async function runDirector(account: Address): Promise<void> {
  window.addEventListener('demo-wallet', (e) => {
    const { phase, ok } = (e as CustomEvent<{ phase: string; ok: string }>).detail;
    mark(`wallet ${phase} ${ok}`);
  });
  const mine = await readMyGames(account).catch(() => []);
  // The oldest prepared heist first, so that retakes use the spare heists in the order they were prepared.
  prepared = mine
    .filter((g) => g.mode === 'solo' && g.role === 'thief' && g.stage === 'playing' && g.nights === 2)
    .sort((a, b) => (a.gameId < b.gameId ? -1 : 1))[0]?.gameId;
  console.info(prepared ? `Director: ready; the prepared heist is #${prepared}.` : 'Director: ready; no prepared heist, all three nights will be played.');
  mark('ready');

  await next();
  location.hash = '#/play';

  await next();
  await until(() => !!document.querySelector('.card button.btn.primary.big'), 'the Play page');
  document.querySelector<HTMLButtonElement>('.card button.btn.primary.big')!.click();
  const isNew = (id: bigint | null) => id !== null && id !== prepared;
  await game(isNew);

  await night(isNew, planGreedy);

  if (prepared) {
    await next();
    location.hash = `#/game/${prepared}`;
    await night((id) => id === prepared);
  } else {
    await night(isNew);
    await night(isNew);
  }

  await next();
  await until(() => hooks()?.stage() === 'ended', 'the third night');
  await hooks()!.reveal();
  mark('lights on');

  await next();
  for (const b of document.querySelectorAll<HTMLButtonElement>('button')) if (b.textContent === 'Close') b.click();
  await hooks()?.replay();
  mark('replayed');

  await next();
  hooks()?.openRecord();
  mark('done');
}
