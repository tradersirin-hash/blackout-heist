import './styles.css';
import { lootOf, paintingsOnPath, playNight } from '../../game/heist.ts';
import { LAYOUTS, cellRisk, pathSafety, possibleLayouts, postOdds } from '../../game/infer.ts';
import { BLACKOUT, MAX_STEPS, NEVER, NIGHTS, POSTS_PER_WING, isWalkable, postCell, watchMasks } from '../../game/museum.ts';
import { type Backend, PracticeBackend, type Snapshot } from './backend.ts';
import { Board, WING_COLORS } from './board.ts';
import { ChainBackend, type ChainEvent, EXPLORER, type GameRow, Wallet, heistAddress, readHistory, readLeaderboard, readMyGames, readRecentGames, shortAddress } from './chain.ts';
import { el, fmtPct, plural } from './dom.ts';
import { isNeighbour, safestRoute } from '../../game/planner.ts';

const m = BLACKOUT;
const masks = watchMasks(m);
const ALL_LAYOUTS: Uint16Array = Uint16Array.from({ length: LAYOUTS }, (_, i) => i);
const PRIOR_RISK = cellRisk(masks, ALL_LAYOUTS);
const REPO_URL = 'https://github.com/tradersirin-hash/blackout-heist';
const FAUCET_URL = 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia';
const DISCLAIMER ='This project is not audited, endorsed or operated by Zama. Use at your own risk.';
const POST_OF_CELL = new Map<number, number>();
for (let p = 0; p < 64; p++) POST_OF_CELL.set(postCell(m, p), p);

let wallet: Wallet | null = null;
let screenCleanup: (() => void) | null = null;
const root = document.getElementById('app')!;

// ------------------------------------------------------------------ shell

function topbar(active: string): HTMLElement {
  const link = (href: string, label: string, key: string) => el('a', { href, class: active === key ? 'on' : '' }, label);
  const walletBtn = wallet
    ? el('span', { class: 'badge gold', title: wallet.account }, `● ${shortAddress(wallet.account)}`)
    : el('button', { class: 'btn small', onclick: () => connect().then(route) }, 'Connect wallet');
  return el(
    'header',
    { class: 'topbar' },
    el('a', { class: 'brand', href: '#/' }, logo(), el('b', {}, 'Blackout Heist')),
    el(
      'nav',
      { class: 'nav' },
      link('#/play', 'Play', 'play'),
      link('#/practice', 'Practice', 'practice'),
      link('#/duel', 'Duel', 'duel'),
      link('#/leaderboard', 'Leaderboard', 'leaderboard'),
      walletBtn,
    ),
  );
}

function footer(): HTMLElement {
  const address = heistAddress();
  return el(
    'footer',
    { class: 'disclaimer' },
    el('span', {}, DISCLAIMER),
    el(
      'span',
      {},
      address ? el('a', { href: `${EXPLORER}/address/${address}`, target: '_blank', rel: 'noopener' }, 'Contract') : '',
      address ? ' · ' : '',
      el('a', { href: REPO_URL, target: '_blank', rel: 'noopener' }, 'Source'),
    ),
  );
}

function logo(): SVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.innerHTML =
    '<rect width="64" height="64" rx="14" fill="#151b28"/><path d="M14 44V22l10 10 8-14 8 14 10-10v22z" fill="#f2c94c"/><circle cx="32" cy="38" r="3.5" fill="#c0392b"/>';
  return svg;
}

function page(active: string, ...content: (Node | string)[]): void {
  screenCleanup?.();
  screenCleanup = null;
  root.replaceChildren(el('div', { class: 'app' }, topbar(active), ...content, footer()));
}

async function connect(): Promise<Wallet | null> {
  try {
    wallet = await Wallet.connect();
    return wallet;
  } catch (e) {
    alert(errorText(e));
    return null;
  }
}

function errorText(e: unknown): string {
  const any = e as { shortMessage?: string; message?: string; code?: number };
  if (any?.code === 4001 || /user rejected|denied/i.test(any?.message ?? '')) return 'You cancelled the request in your wallet.';
  if (/insufficient funds|exceeds the balance/i.test(any?.message ?? '')) {
    return `Your wallet needs a little Sepolia ETH for gas. Any Sepolia faucet will do (for example ${FAUCET_URL}); gas costs next to nothing.`;
  }
  return any?.shortMessage ?? any?.message ?? String(e);
}

// ------------------------------------------------------------------ routes

function route(): void {
  const hash = location.hash.replace(/^#/, '') || '/';
  const parts = hash.split('/').filter(Boolean);
  if (parts[0] === 'practice') return gameScreen(new PracticeBackend());
  if (parts[0] === 'play') return playScreen();
  if (parts[0] === 'duel') return duelScreen();
  if (parts[0] === 'leaderboard') return leaderboardScreen();
  if (parts[0] === 'game' && parts[1] && /^\d+$/.test(parts[1])) return void loadGame(BigInt(parts[1]));
  return homeScreen();
}

window.addEventListener('hashchange', route);

// Waiting on the chain takes a block and a decryption: show how long it has been.
setInterval(() => {
  for (const e of document.querySelectorAll<HTMLElement>('.elapsed[data-since]')) {
    const s = Math.floor((Date.now() - Number(e.dataset.since)) / 1000);
    e.textContent = s >= 2 ? `${s} s` : '';
  }
}, 500);

if (import.meta.env.DEV) void import('./devwallet.ts').then((d) => d.installDevWallet()).finally(route);
else route();

// ------------------------------------------------------------------ home

function homeScreen(): void {
  const art = el('div', { class: 'hero-art' });
  const deployed = !!heistAddress();
  page(
    'home',
    el(
      'section',
      { class: 'hero' },
      el(
        'div',
        {},
        el('h1', {}, 'Steal in the dark. ', el('em', {}, 'The guards are encrypted.')),
        el(
          'p',
          { class: 'lead' },
          'The power is out at the museum. Four guards stand somewhere in the dark, and where they stand is encrypted on-chain: nobody can read it, not you, not the chain. You get three nights. Each night the contract tells only you the moment a flashlight caught you.',
        ),
        el(
          'div',
          { class: 'cta' },
          el('a', { class: 'btn primary big', href: '#/play', role: 'button' }, deployed ? 'Play on Sepolia' : 'Play (Sepolia soon)'),
          el('a', { class: 'btn big', href: '#/practice', role: 'button' }, 'Practice without a wallet'),
          el('a', { class: 'btn ghost big', href: '#/duel', role: 'button' }, 'Challenge a friend'),
        ),
      ),
      art,
    ),
    el(
      'div',
      { class: 'steps' },
      step('1', 'Plan', 'Draw a path from the entrance. Click a painting and the planner finds the darkest way there.'),
      step('2', 'Sneak', 'Send the path. The contract checks it against the encrypted guards and keeps the answer encrypted for you.'),
      step('3', 'Learn', '"Seen at step 9" rules out guard layouts. The floor turns red where you are likely to be seen.'),
      step('4', 'Reveal', 'After three nights the guards are decrypted for everyone, with a proof, and the contract replays every night.'),
    ),
    el('h2', { class: 'section-title' }, 'What stays secret'),
    secretsTable(),
    el(
      'p',
      { class: 'muted', style: 'max-width:58em' },
      'On a transparent chain the guard layout would sit in storage for anyone to read. A commit-reveal game would need the guard player, or a server, to come back after every night and say whether you were seen. They could lie or walk away, and a solo game has nobody behind the guards at all. Here the chain itself answers each night, on encrypted data.',
    ),
    myGamesBlock(),
  );
  const board = new Board(art, m, masks, { press: () => {}, drag: () => {}, hover: () => {}, release: () => {} });
  board.set({
    risk: PRIOR_RISK,
    path: [],
    showPosts: true,
    postOdds: null,
    hover: null,
    previewPost: null,
    guards: null,
    stolen: 0,
    thief: m.entrance,
    spotted: null,
    alarm: 0,
    picking: false,
    trails: [],
  });
}

function step(n: string, title: string, text: string): HTMLElement {
  return el('div', { class: 'step' }, el('div', { class: 'n' }, `Step ${n}`), el('h3', {}, title), el('p', {}, text));
}

function secretsTable(): HTMLElement {
  const row = (what: string, ...cells: [string, boolean | string][]) =>
    el(
      'tr',
      {},
      el('td', {}, what),
      ...cells.map(([t, ok]) => el('td', { class: ok === true ? 'yes' : ok === false ? 'no' : 'muted' }, t)),
    );
  return el(
    'table',
    { class: 'table' },
    el('tr', {}, ...['Value', 'Thief', 'Curator (duel)', 'Everyone'].map((t) => el('th', {}, t))),
    row('Where each guard stands', ['hidden', false], ['own guards', true], ['after the game', 'x']),
    row('The step a flashlight caught you', ['decrypts it', true], ['decrypts it', true], ['after the game', 'x']),
    row('Paintings taken and loot', ['decrypts it', true], ['decrypts it', true], ['after the game', 'x']),
    row('Your paths', ['public', 'x'], ['public', 'x'], ['public', 'x']),
  );
}

function myGamesBlock(): HTMLElement {
  const box = el('div', {});
  if (!wallet || !heistAddress()) return box;
  box.append(el('h2', { class: 'section-title' }, 'Your heists'));
  const list = el('div', { class: 'muted small' }, 'Loading…');
  box.append(list);
  readMyGames(wallet.account)
    .then((games) => {
      if (games.length === 0) return list.replaceChildren('No heists yet.');
      list.replaceChildren(
        el(
          'table',
          { class: 'table' },
          el('tr', {}, ...['Game', 'Mode', 'You are', 'State', ''].map((t) => el('th', {}, t))),
          ...games.map((g) =>
            el(
              'tr',
              {},
              el('td', {}, `#${g.gameId}`),
              el('td', {}, g.mode),
              el('td', {}, g.role),
              el('td', {}, stageText(g)),
              el('td', {}, el('a', { href: `#/game/${g.gameId}` }, g.stage === 'revealed' ? 'View' : 'Continue')),
            ),
          ),
        ),
      );
    })
    .catch((e) => list.replaceChildren(errorText(e)));
  return box;
}

// ------------------------------------------------------------------ play (solo on Sepolia)

function playScreen(): void {
  const status = el('div', { class: 'status' });
  const err = el('div', {});
  const deployed = !!heistAddress();
  const start = el('button', { class: 'btn primary big', disabled: !deployed }, wallet ? 'Start a solo heist' : 'Connect wallet and start');
  start.onclick = async () => {
    err.replaceChildren();
    start.disabled = true;
    try {
      if (!wallet && !(await connect())) return;
      const say = (t: string) => status.replaceChildren(el('span', { class: 'spinner' }), t);
      const id = await wallet!.startSolo(say);
      location.hash = `#/game/${id}`;
    } catch (e) {
      err.replaceChildren(el('div', { class: 'error' }, errorText(e)));
    } finally {
      start.disabled = !deployed;
      status.replaceChildren();
    }
  };
  page(
    'play',
    el(
      'div',
      { class: 'card', style: 'margin: 30px auto' },
      el('h2', {}, 'A solo heist on Sepolia'),
      el(
        'p',
        { class: 'muted' },
        'The contract places four guards with on-chain encrypted randomness: one per wing, on one of its 16 posts. Nobody knows where, not even whoever deployed the contract. You will send four transactions: start, then one per night. Gas on Sepolia costs next to nothing.',
      ),
      el(
        'ul',
        { class: 'muted small' },
        el(
          'li',
          {},
          'You need a browser wallet on the Sepolia test network with a little Sepolia ETH (free from a ',
          el('a', { href: FAUCET_URL, target: '_blank', rel: 'noopener' }, 'faucet'),
          ').',
        ),
        el('li', {}, 'The first result asks you to sign a decryption permit once, so that only your address can read your results.'),
        el('li', {}, 'After the third night, anyone can open the guards with a proof; the contract replays your nights and posts your loot.'),
      ),
      deployed ? '' : el('div', { class: 'hint' }, 'The contract is not deployed yet. Try the practice mode meanwhile.'),
      el('div', { class: 'row', style: 'margin-top:14px' }, start, el('a', { class: 'btn big', href: '#/practice' }, 'Practice first')),
      status,
      err,
    ),
  );
}

async function loadGame(id: bigint): Promise<void> {
  const status = el('div', { class: 'status' }, el('span', { class: 'spinner' }), `Loading heist #${id}…`);
  page('play', el('div', { class: 'card', style: 'margin: 30px auto' }, status));
  try {
    if (!wallet && Wallet.available()) {
      // Reconnect quietly if the site is already authorised.
      const accounts = (await window.ethereum!.request({ method: 'eth_accounts' })) as string[];
      if (accounts.length) await connect();
    }
    const backend = await ChainBackend.load(id, wallet, (t) => status.replaceChildren(el('span', { class: 'spinner' }), t));
    gameScreen(backend);
  } catch (e) {
    status.replaceChildren(el('div', { class: 'error' }, errorText(e)));
  }
}

// ------------------------------------------------------------------ the game

function gameScreen(backend: Backend): void {
  let snap: Snapshot = backend.snapshot();
  let path: number[] = [m.entrance];
  let layouts: Uint16Array = ALL_LAYOUTS;
  let risk = PRIOR_RISK;
  let odds: number[][] | null = null;
  let busy = false;
  let showRisk = true;
  let showPosts = true;
  let hover: number | null = null;
  let previewPost: number | null = null;
  let thief: number | null = snap.stage === 'revealed' ? null : m.entrance;
  let spottedCell: number | null = null;
  let alarm = 0;
  let lastNight: HTMLElement | null = null;
  let error: string | null = null;
  let statusText = '';
  let statusSince: number | null = null;
  let history: ChainEvent[] | null = null;
  let recordOpen = false;
  /** While replaying a revealed game: how many earlier nights to draw, and what was stolen so far. */
  let replayUpTo: number | null = null;
  let replayStolen: number | null = null;

  const host = el('div', { class: 'board-host' });
  const hoverInfo = el('span', {});
  const legend = el(
    'div',
    { class: 'legend' },
    el('span', {}, el('i', { class: 'swatch', style: 'background:rgba(232,72,72,.55)' }), 'Likely seen'),
    ...WING_COLORS.map((c, w) => el('span', {}, el('i', { class: 'swatch', style: `background:${c}` }), m.wingNames[w]!.replace(' wing', ''))),
  );
  const toggles = el(
    'div',
    { class: 'legend' },
    toggle('Danger', showRisk, (v) => ((showRisk = v), draw())),
    toggle('Guard posts', showPosts, (v) => ((showPosts = v), draw())),
  );
  const panel = el('aside', { class: 'panel', 'aria-live': 'polite' });
  page(
    backend.mode === 'practice' ? 'practice' : backend.mode === 'duel' ? 'duel' : 'play',
    el(
      'div',
      { class: 'game' },
      el('div', { class: 'board-wrap' }, host, el('div', { class: 'board-bar' }, legend, toggles), el('div', { class: 'board-bar' }, hoverInfo)),
      panel,
    ),
  );

  const board = new Board(host, m, masks, {
    press: (c) => press(c),
    drag: (c) => drag(c),
    hover: (c) => {
      hover = c;
      previewPost = c !== null && showPosts && POST_OF_CELL.has(c) ? POST_OF_CELL.get(c)! : null;
      hoverText();
      draw();
    },
    release: () => {},
  });

  const canPlan = () => !busy && snap.stage === 'playing' && snap.role === 'thief';

  function recompute(): void {
    const seen = snap.paths
      .map((p, i) => ({ path: p, spotted: snap.spotted[i] }))
      .filter((o): o is { path: number[]; spotted: number } => o.spotted !== null && o.spotted !== undefined);
    layouts = seen.length ? possibleLayouts(masks, seen) : ALL_LAYOUTS;
    risk = seen.length ? cellRisk(masks, layouts) : PRIOR_RISK;
    odds = seen.length ? postOdds(layouts) : null;
  }

  function press(c: number): void {
    if (!canPlan()) return;
    const at = path.indexOf(c);
    if (at >= 0) {
      path = path.slice(0, at + 1);
    } else if (isWalkable(m, c)) {
      const end = path[path.length - 1]!;
      const leg = isNeighbour(m, end, c) ? [c] : safestRoute(m, showRisk ? risk : null, end, c, new Set(path));
      if (leg && path.length - 1 + leg.length <= MAX_STEPS) path = [...path, ...leg];
      else if (leg) flash(`That would take ${path.length - 1 + leg.length} steps; a night is at most ${MAX_STEPS}.`);
    }
    error = null;
    update();
  }

  function drag(c: number): void {
    if (!canPlan()) return;
    const end = path[path.length - 1]!;
    if (path.length >= 2 && path[path.length - 2] === c) path.pop();
    else if (isNeighbour(m, end, c) && path.length - 1 < MAX_STEPS) path.push(c);
    update();
  }

  function onKey(e: KeyboardEvent): void {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    const w = m.grid.width;
    const end = path[path.length - 1]!;
    const dir: Record<string, number> = { ArrowUp: -w, ArrowDown: w, ArrowLeft: -1, ArrowRight: 1 };
    if (e.key in dir && canPlan()) {
      e.preventDefault();
      const c = end + dir[e.key]!;
      if (path.length >= 2 && path[path.length - 2] === c) path.pop();
      else if (isNeighbour(m, end, c) && path.length - 1 < MAX_STEPS) path.push(c);
      update();
    } else if (e.key === 'Backspace' && canPlan() && path.length > 1) {
      e.preventDefault();
      path.pop();
      update();
    } else if (e.key === 'Enter' && canPlan() && path.length > 1) {
      e.preventDefault();
      void sneak();
    }
  }
  window.addEventListener('keydown', onKey);
  screenCleanup = () => window.removeEventListener('keydown', onKey);

  // Development only: the demo's director (director.ts) plays through these, so
  // whoever records the demo only confirms in the wallet. Builds drop this block.
  if (import.meta.env.DEV) {
    Object.assign(window, {
      __heistDirector: {
        gameId: snap.gameId,
        ready: canPlan,
        stage: () => snap.stage,
        knowledge: () => ({ museum: m, masks, risk, layouts, stolen: snap.stolen }),
        setPath: (p: number[]) => {
          if (!canPlan()) return;
          path = p;
          error = null;
          update();
        },
        sneak,
        reveal,
        replay,
        openRecord: () => {
          recordOpen = true;
          renderPanel();
        },
      },
    });
    screenCleanup = () => {
      window.removeEventListener('keydown', onKey);
      Reflect.deleteProperty(window, '__heistDirector');
    };
  }

  function flash(t: string): void {
    error = t;
    renderPanel();
  }

  function hoverText(): void {
    // With the lights on the guards are known, so say who lights a cell instead of guessing.
    const known = snap.stage === 'revealed' && snap.guards ? snap.guards : null;
    if (hover === null || !isWalkable(m, hover)) {
      return hoverInfo.replaceChildren(
        known ? 'Hover a cell to see which guard lights it.' : 'Hover a cell to see its danger. Hover a post to see what a guard there would light.',
      );
    }
    const x = hover % m.grid.width;
    const y = Math.floor(hover / m.grid.width);
    const p = POST_OF_CELL.get(hover);
    const parts: string[] = [];
    if (known) {
      const who = watchers(hover, known);
      const stood = p !== undefined && known[p >> 4] === (p & 15);
      const what = stood ? `the ${m.wingNames[p >> 4]!.toLowerCase().replace(' wing', '')} guard stood here` : who ? `lit by ${who}` : 'dark, no guard sees it';
      parts.push(`Cell ${x},${y}: ${what}`);
    } else {
      parts.push(`Cell ${x},${y}: ${fmtPct(risk[hover]!)} chance a guard sees it`);
      if (p !== undefined) {
        const o = odds ? odds[p >> 4]![p & 15]! : 1 / POSTS_PER_WING;
        parts.push(`${m.wingNames[p >> 4]} post, guard here: ${fmtPct(o)}`);
      }
    }
    const painting = m.paintings.find((q) => q.cell === hover);
    if (painting) parts.push(`${painting.title} (${painting.value})`);
    hoverInfo.replaceChildren(parts.join(' · '));
  }

  function draw(): void {
    // With the lights on there is no danger to shade and no post to guess.
    const lit = snap.stage === 'revealed';
    toggles.hidden = lit;
    (legend.firstElementChild as HTMLElement).hidden = lit;
    board.set({
      risk: showRisk && snap.stage !== 'revealed' ? risk : null,
      path,
      showPosts: showPosts && snap.stage !== 'revealed',
      postOdds: odds,
      hover,
      previewPost: snap.stage === 'revealed' ? null : previewPost,
      guards: snap.guards,
      stolen: replayStolen ?? snap.stolen,
      thief,
      spotted: spottedCell,
      alarm,
      picking: false,
      trails: snap.paths.slice(0, replayUpTo ?? snap.paths.length).map((p, i) => ({ path: p, spotted: snap.spotted[i] ?? null })),
    });
  }

  /** The game's transactions on Etherscan, so anyone can check each step. */
  function loadHistory(): void {
    if (!(backend instanceof ChainBackend) || snap.gameId === null) return;
    readHistory(snap.gameId)
      .then((h) => {
        history = h;
        renderPanel();
      })
      .catch(() => {
        // The record is a convenience; the game works without it.
      });
  }

  /** Walk every night again with the lights on. */
  async function replay(): Promise<void> {
    const r = snap.revealed;
    if (busy || !r) return;
    busy = true;
    error = null;
    replayStolen = 0;
    try {
      for (let n = 0; n < snap.paths.length; n++) {
        const p = snap.paths[n]!;
        const seen = r.spotted[n] ?? NEVER;
        replayUpTo = n;
        lastNight = el('div', { class: 'hint' }, `Replaying night ${n + 1}…`);
        renderPanel();
        if (n === 0) showBoard();
        await animateNight(p, seen);
        if (seen === NEVER) replayStolen |= paintingsOnPath(m, p);
        replayUpTo = n + 1;
        lastNight = el(
          'div',
          { class: `banner ${seen === NEVER ? 'free' : 'caught'}` },
          seen === NEVER ? `Night ${n + 1}: unseen${takenText(p)}.` : `Night ${n + 1}: seen at step ${seen}${catcher(p, seen, r.posts)}.`,
        );
        spottedCell = null;
        thief = null;
        update();
        await wait(1400);
      }
    } finally {
      replayUpTo = null;
      replayStolen = null;
      thief = null;
      spottedCell = null;
      busy = false;
      update();
    }
  }

  function update(): void {
    draw();
    renderPanel();
  }

  async function sneak(): Promise<void> {
    if (!canPlan() || path.length < 2) return;
    busy = true;
    error = null;
    const night = snap.paths.length;
    const sent = [...path];
    setStatus('Night falls…');
    try {
      const next = await backend.sneak(sent, setStatus);
      const result = next.spotted[night] ?? null;
      // Keep the old snapshot on screen until the thief has walked the night.
      setStatus('');
      showBoard();
      await animateNight(sent, result);
      snap = next;
      lastNight = nightBanner(night, sent, result);
      path = [m.entrance];
      thief = m.entrance;
      recompute();
    } catch (e) {
      error = errorText(e);
      // The night may have gone through even if reading it back failed.
      if (backend instanceof ChainBackend) {
        try {
          snap = await backend.refresh(setStatus);
          recompute();
        } catch {
          // keep the error shown
        }
      }
    } finally {
      busy = false;
      setStatus('');
      update();
      loadHistory();
    }
  }

  async function reveal(): Promise<void> {
    busy = true;
    error = null;
    try {
      snap = await backend.reveal(setStatus);
      setStatus('');
      spottedCell = null;
      thief = null;
      recompute();
      update();
      resultsCard(snap, backend.mode);
    } catch (e) {
      error = errorText(e);
    } finally {
      busy = false;
      setStatus('');
      update();
      loadHistory();
    }
  }

  /** On a phone the panel sits under the board: bring the board back before the thief walks. */
  function showBoard(): void {
    if (host.getBoundingClientRect().top < 0) host.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function animateNight(p: number[], result: number | null): Promise<void> {
    spottedCell = null;
    const stop = result === null || result === NEVER ? p.length - 1 : result;
    for (let i = 0; i <= stop; i++) {
      thief = p[i]!;
      draw();
      await wait(i === 0 ? 150 : 90);
    }
    if (result !== null && result !== NEVER) {
      spottedCell = p[result]!;
      for (const a of [1, 0.3, 0.9, 0.2, 0.6, 0]) {
        alarm = a;
        draw();
        await wait(110);
      }
    } else {
      for (let i = p.length - 2; i >= 0; i--) {
        thief = p[i]!;
        draw();
        await wait(35);
      }
    }
  }

  function nightBanner(night: number, p: number[], result: number | null): HTMLElement {
    if (result === null) return el('div', { class: 'hint' }, `Night ${night + 1} is played. Only the thief can read the result.`);
    if (result === NEVER) {
      const got = paintingsOnPath(m, p);
      const names = m.paintings.filter((_, i) => (got >> i) & 1).map((q) => q.title);
      return el(
        'div',
        { class: 'banner free' },
        names.length ? `Night ${night + 1}: unseen! You took ${names.join(', ')}.` : `Night ${night + 1}: unseen, but empty-handed.`,
      );
    }
    return el('div', { class: 'banner caught' }, `Night ${night + 1}: a flashlight caught you at step ${result}.`);
  }

  function setStatus(t: string): void {
    statusText = t;
    renderPanel();
  }

  function renderPanel(): void {
    const nightsPlayed = snap.paths.length;
    const children: (Node | string)[] = [];
    const title =
      backend.mode === 'practice' ? 'Practice heist' : backend.mode === 'duel' ? `Duel #${snap.gameId}` : `Heist #${snap.gameId}`;
    children.push(
      el(
        'div',
        {},
        el('h2', {}, title),
        el(
          'div',
          { class: 'badges', style: 'margin-top:6px' },
          el('span', { class: 'badge gold' }, backend.mode === 'practice' ? 'Offline · guards in your browser' : 'Sepolia · guards encrypted'),
          snap.role !== 'thief' ? el('span', { class: 'badge' }, snap.role === 'curator' ? 'You placed the guards' : 'Watching') : '',
        ),
      ),
    );

    // Nights.
    children.push(
      el(
        'div',
        { class: 'nights' },
        ...[0, 1, 2].map((n) => {
          const played = n < nightsPlayed;
          const r = snap.spotted[n];
          const cls = !played ? (n === nightsPlayed && snap.stage === 'playing' ? 'now' : '') : r === null || r === undefined ? '' : r === NEVER ? 'free' : 'caught';
          const text = !played ? (n === nightsPlayed && snap.stage === 'playing' ? 'Tonight' : 'Not yet') : r === null || r === undefined ? 'Played' : r === NEVER ? 'Unseen' : `Seen, step ${r}`;
          return el('div', { class: `night ${cls}` }, el('span', { class: 'moon' }, played ? (r === NEVER ? '🌑' : '🔦') : '🌙'), el('b', {}, `Night ${n + 1}`), text);
        }),
      ),
    );

    if (lastNight) children.push(lastNight);

    // Stage-specific content.
    if (snap.stage === 'open') {
      children.push(...openDuelBlock());
    } else if (snap.stage === 'playing' && snap.role === 'thief') {
      const onPath = paintingsOnPath(m, path) & ~snap.stolen;
      const gain = lootOf(m, onPath);
      const safe = pathSafety(masks, layouts, path);
      const steps = path.length - 1;
      children.push(
        el(
          'div',
          { class: 'stat-row' },
          el(
            'div',
            { class: 'stat' },
            el('div', { class: 'k' }, 'Chance unseen'),
            el('div', { class: `v ${steps === 0 ? '' : safe >= 0.6 ? 'good' : safe >= 0.3 ? 'warn' : 'bad'}` }, steps === 0 ? '—' : fmtPct(safe)),
            el('div', { class: 'meter' }, el('i', { style: `width:${(steps ? safe : 0) * 100}%` })),
          ),
          el(
            'div',
            { class: 'stat' },
            el('div', { class: 'k' }, 'Loot on this path'),
            el('div', { class: 'v' }, String(gain)),
            el('div', { class: 'k' }, `${steps} of ${MAX_STEPS} steps`),
          ),
        ),
      );
      const names = m.paintings.map((q, i) => ({ q, i })).filter(({ i }) => (onPath >> i) & 1);
      if (names.length) children.push(el('ul', { class: 'plan-list' }, ...names.map(({ q }) => el('li', {}, el('span', {}, q.title), el('span', { class: 'muted' }, String(q.value))))));
      children.push(
        el(
          'div',
          { class: 'hint' },
          steps === 0
            ? 'Click a painting (or the crown) to plan the darkest way there, or drag from the entrance. Click your path to cut it back.'
            : 'You leave the way you came. Add another painting, or sneak in.',
        ),
      );
      children.push(
        el('button', { class: 'btn primary big', disabled: busy || steps === 0, onclick: () => void sneak() }, `Sneak in: night ${nightsPlayed + 1}`),
        el(
          'div',
          { class: 'row' },
          el('button', { class: 'btn grow', disabled: busy || steps === 0, onclick: () => ((path = path.slice(0, -1)), update()) }, 'Undo'),
          el('button', { class: 'btn ghost grow', disabled: busy || steps === 0, onclick: () => ((path = [m.entrance]), update()) }, 'Clear'),
        ),
      );
      children.push(
        el('div', { class: 'faint small' }, 'Keys: ', el('span', { class: 'kbd' }, '←↑→↓'), ' walk, ', el('span', { class: 'kbd' }, 'Backspace'), ' undo, ', el('span', { class: 'kbd' }, 'Enter'), ' sneak'),
      );
      if (nightsPlayed > 0) {
        children.push(el('div', { class: 'small muted' }, `${plural(layouts.length, 'guard layout')} of ${LAYOUTS.toLocaleString('en-US')} still fit what you have learned.`));
      }
    } else if (snap.stage === 'playing') {
      children.push(el('div', { class: 'hint' }, snap.role === 'curator' ? 'Your guards are lit on the board. The thief has not finished yet; their paths appear as they play.' : 'This heist is in progress.'));
    } else if (snap.stage === 'ended') {
      children.push(
        el(
          'div',
          { class: 'hint' },
          backend.mode === 'practice'
            ? 'Three nights are over. Turn the lights on to see where the guards were.'
            : `Three nights are over. The guards and results can now be decrypted by anyone. Reveal them with a proof; the contract replays every night and records ${snap.role === 'thief' ? 'your' : "the thief's"} loot.`,
        ),
      );
      children.push(el('button', { class: 'btn primary big', disabled: busy || (backend.mode !== 'practice' && !wallet), onclick: () => void reveal() }, 'Turn the lights on'));
    } else if (snap.stage === 'revealed') {
      if (!lastNight) children.push(el('div', { class: 'hint' }, 'The lights are on: the four guards and what they saw are on the board.'));
      children.push(
        el(
          'div',
          { class: 'row' },
          el('button', { class: 'btn primary grow', disabled: busy, onclick: () => void replay() }, 'Replay the nights'),
          el('button', { class: 'btn grow', disabled: busy, onclick: () => resultsCard(snap, backend.mode) }, 'Show the results'),
        ),
      );
    }

    // What the chain is doing right now, next to the buttons that started it.
    if (statusText) {
      statusSince ??= Date.now();
      children.push(el('div', { class: 'status' }, el('span', { class: 'spinner' }), statusText, el('span', { class: 'elapsed', 'data-since': String(statusSince) })));
    } else {
      statusSince = null;
    }
    if (error) children.push(el('div', { class: 'error' }, error));

    // Loot.
    if (snap.role !== 'viewer' || snap.stage === 'revealed') {
      const stolenNames = m.paintings.filter((_, i) => (snap.stolen >> i) & 1).map((q) => q.title);
      const lootLabel = snap.role === 'thief' ? 'Your loot' : snap.role === 'curator' ? 'Stolen from your museum' : "The thief's loot";
      const over = snap.stage === 'ended' || snap.stage === 'revealed';
      children.push(
        el(
          'div',
          { class: 'stat' },
          el('div', { class: 'k' }, lootLabel),
          el('div', { class: 'v warn' }, String(snap.loot)),
          el('div', { class: 'k' }, stolenNames.length ? stolenNames.join(', ') : over ? 'Nothing' : 'Nothing yet'),
        ),
      );
    }

    if (backend.mode !== 'practice' && !wallet && snap.stage !== 'revealed') {
      children.push(el('button', { class: 'btn', onclick: async () => (await connect()) && loadGame(snap.gameId!) }, 'Connect wallet to play'));
    }

    // Every step of this game on Etherscan.
    if (history && history.length) {
      const record = el(
        'details',
        { class: 'record', open: recordOpen, ontoggle: () => (recordOpen = record.open) },
        el('summary', {}, `On-chain record: ${plural(history.length, 'transaction')}`),
        el(
          'ul',
          { class: 'plan-list' },
          ...history.map((h) =>
            el(
              'li',
              {},
              el('span', {}, eventLabel(h, snap.mode)),
              el('a', { href: `${EXPLORER}/tx/${h.tx}`, target: '_blank', rel: 'noopener', class: 'mono' }, `${h.tx.slice(0, 8)}…`),
            ),
          ),
        ),
      );
      children.push(record);
    }
    panel.replaceChildren(...children);
  }

  function openDuelBlock(): (Node | string)[] {
    const link = `${location.origin}${location.pathname}#/game/${snap.gameId}`;
    if (snap.role === 'curator') {
      return [
        el('div', { class: 'hint' }, 'Your guards are placed and encrypted. Send this link to the thief:'),
        el('input', { class: 'text', value: link, readonly: true, onclick: (e: Event) => (e.target as HTMLInputElement).select() }),
        el('button', { class: 'btn', onclick: () => navigator.clipboard?.writeText(link) }, 'Copy link'),
      ];
    }
    const invited = snap.thief;
    if (invited && wallet && invited.toLowerCase() !== wallet.account.toLowerCase()) {
      return [el('div', { class: 'hint' }, `This duel is reserved for ${shortAddress(invited)}.`)];
    }
    const join = el('button', { class: 'btn primary big', disabled: busy }, wallet ? 'Join as the thief' : 'Connect and join as the thief');
    join.onclick = async () => {
      busy = true;
      try {
        if (!wallet && !(await connect())) return;
        await wallet!.joinDuel(snap.gameId!, setStatus);
        await loadGame(snap.gameId!);
      } catch (e) {
        error = errorText(e);
      } finally {
        busy = false;
        setStatus('');
      }
    };
    return [el('div', { class: 'hint' }, `A curator has hidden four guards in this museum${invited ? ' for you' : ''}. Three nights, one thief.`), join];
  }

  recompute();
  hoverText();
  update();
  loadHistory();
  if (snap.role === 'thief' && snap.stage === 'playing' && snap.paths.length === 0) introOnce();
}

function eventLabel(h: ChainEvent, mode: string): string {
  if (h.kind === 'opened') return 'Curator locked four encrypted guards';
  if (h.kind === 'started') return 'Guards placed by encrypted randomness';
  if (h.kind === 'joined') return 'Thief joined';
  if (h.kind === 'night') return `Night ${h.night + 1}: path checked in the dark`;
  return mode === 'duel' ? 'Guards opened with a KMS proof, nights replayed' : 'Guards opened with a KMS proof, nights replayed, loot recorded';
}

/** ", and took X, Y" for the paintings on an unseen path. */
function takenText(p: readonly number[]): string {
  const got = paintingsOnPath(m, p as number[]);
  const names = m.paintings.filter((_, i) => (got >> i) & 1).map((q) => q.title);
  return names.length ? `: took ${names.join(', ')}` : ', but empty-handed';
}

/** " by the north-west guard": who saw the thief at that step, given the opened posts. */
/** "the north-east guard", or "the north-west and north-east guards": who lights this cell. */
function watchers(cell: number, posts: readonly number[]): string {
  const who: string[] = [];
  for (let w = 0; w < 4; w++) {
    const post = w * POSTS_PER_WING + posts[w]!;
    if (((masks[cell]! >> BigInt(post)) & 1n) === 1n) who.push(m.wingNames[w]!.toLowerCase().replace(' wing', ''));
  }
  if (who.length === 0) return '';
  return `the ${who.join(' and ')} guard${who.length > 1 ? 's' : ''}`;
}

function catcher(p: readonly number[], step: number, posts: readonly number[]): string {
  const who = watchers(p[step]!, posts);
  return who ? ` by ${who}` : '';
}

function toggle(label: string, on: boolean, change: (v: boolean) => void): HTMLElement {
  const box = el('input', { type: 'checkbox', checked: on, onchange: (e: Event) => change((e.target as HTMLInputElement).checked) });
  return el('label', { class: 'toggle' }, box, label);
}

function introOnce(): void {
  try {
    if (localStorage.getItem('bh-intro')) return;
    localStorage.setItem('bh-intro', '1');
  } catch {
    // Private windows may refuse storage; show the intro anyway.
  }
  const close = () => overlay.remove();
  const overlay = el(
    'div',
    { class: 'overlay', onclick: (e: Event) => e.target === overlay && close() },
    el(
      'div',
      { class: 'card' },
      el('h2', {}, 'How to steal in the dark'),
      el(
        'ul',
        { class: 'muted' },
        el('li', {}, 'Each wing has one guard on one of its 16 posts (the small diamonds). Their flashlights reach 3 cells and stop at walls and statues; glass cases do not stop them.'),
        el('li', {}, 'Click a painting to plan the darkest way there. Red cells are likely watched.'),
        el('li', {}, 'If a flashlight catches you, the night is lost, but you learn the step where it happened. Use it.'),
        el('li', {}, 'Three nights. The crown is worth 1,000; the paintings 200 or 300.'),
      ),
      el('button', { class: 'btn primary', onclick: close }, 'Got it'),
    ),
  );
  document.body.append(overlay);
}

function resultsCard(snap: Snapshot, mode: string): void {
  const r = snap.revealed;
  if (!r) return;
  const close = () => overlay.remove();
  const lines = snap.paths.map((p, n) => {
    const replay = playNight(m, masks, p, r.posts);
    const ok = replay.spotted === r.spotted[n];
    return el(
      'li',
      {},
      el('span', {}, `Night ${n + 1}: `, replay.spotted === NEVER ? 'unseen' : `seen at step ${replay.spotted}${catcher(p, replay.spotted, r.posts)}`),
      el('span', { class: ok ? 'yes' : 'no' }, ok ? '✓ replayed' : '✗ mismatch'),
    );
  });
  // A short line to paste anywhere: the nights as moons and flashlights, the loot and a link.
  const here = `${location.origin}${location.pathname}`;
  const share = [
    `Blackout Heist ${mode === 'practice' ? '(practice)' : `#${snap.gameId}`}`,
    `${r.spotted.slice(0, snap.paths.length).map((x) => (x === NEVER ? '🌑' : '🔦')).join(' ')}  ${r.loot.toLocaleString('en-US')} stolen`,
    mode === 'practice' ? here : `${here}#/game/${snap.gameId}`,
  ].join('\n');
  const copy = el('button', { class: 'btn ghost' }, 'Copy result');
  const manual = el('div', {});
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(share);
      copy.textContent = 'Copied';
    } catch {
      // Some browsers and embedded views refuse the clipboard: let the player copy it by hand.
      const box = el('textarea', { class: 'text share', readonly: true, rows: 3 }, share);
      manual.replaceChildren(box);
      box.select();
    }
  };
  const overlay = el(
    'div',
    { class: 'overlay', onclick: (e: Event) => e.target === overlay && close() },
    el(
      'div',
      { class: 'card' },
      el('h2', {}, 'Lights on'),
      el('div', { class: 'big-number' }, String(r.loot)),
      el('div', { class: 'muted' }, r.loot ? 'stolen in three nights' : 'Nothing stolen this time.'),
      el('ul', { class: 'plan-list', style: 'margin:14px 0' }, ...lines),
      el(
        'p',
        { class: 'small muted' },
        mode === 'practice'
          ? 'In a real heist the guards are decrypted with a KMS proof and the contract replays these nights itself before it records your loot.'
          : 'The guards were decrypted with a KMS proof, checked on-chain, and every night was replayed by the contract against them. Your browser replayed them too.',
      ),
      el(
        'div',
        { class: 'row' },
        el('a', { class: 'btn primary', href: mode === 'practice' ? '#/play' : '#/leaderboard', onclick: close }, mode === 'practice' ? 'Play for real' : 'Leaderboard'),
        el('a', { class: 'btn', href: mode === 'practice' ? '#/practice' : '#/play', onclick: () => (close(), mode === 'practice' && route()) }, 'Play again'),
        copy,
        el('button', { class: 'btn ghost', onclick: close }, 'Close'),
      ),
      manual,
    ),
  );
  document.body.append(overlay);
}

// ------------------------------------------------------------------ duel setup (curator)

function duelScreen(): void {
  const choice: (number | null)[] = [null, null, null, null];
  const host = el('div', { class: 'board-host' });
  const panel = el('aside', { class: 'panel' });
  const invite = el('input', { class: 'text', placeholder: 'Thief address (optional: leave empty for anyone)' }) as HTMLInputElement;
  let status = '';
  let error = '';
  let busy = false;
  let previewPost: number | null = null;
  page(
    'duel',
    el(
      'div',
      { class: 'game' },
      el('div', { class: 'board-wrap' }, host, el('div', { class: 'board-bar' }, el('span', {}, 'Click one post (diamond) in each wing to place its guard. Hover a post to see what it lights.'))),
      panel,
    ),
  );
  const board = new Board(host, m, masks, {
    press: (c) => {
      const p = POST_OF_CELL.get(c);
      if (p === undefined || busy) return;
      choice[p >> 4] = p & 15;
      draw();
    },
    drag: () => {},
    hover: (c) => {
      previewPost = c !== null && POST_OF_CELL.has(c) ? POST_OF_CELL.get(c)! : null;
      draw();
    },
    release: () => {},
  });
  function draw(): void {
    board.set({
      risk: null,
      path: [],
      showPosts: true,
      postOdds: null,
      hover: null,
      previewPost,
      guards: choice,
      stolen: 0,
      thief: null,
      spotted: null,
      alarm: 0,
      picking: true,
      trails: [],
    });
    renderPanel();
  }
  function renderPanel(): void {
    const ready = choice.every((x) => x !== null);
    const lock = el('button', { class: 'btn primary big', disabled: !ready || busy || !heistAddress() }, wallet ? 'Encrypt and lock the guards' : 'Connect, encrypt and lock');
    lock.onclick = async () => {
      error = '';
      busy = true;
      renderPanel();
      try {
        if (!wallet && !(await connect())) return;
        const raw = invite.value.trim();
        if (raw && !/^0x[0-9a-fA-F]{40}$/.test(raw)) throw new Error('That thief address does not look like an address.');
        const id = await wallet!.openDuel(choice as number[], raw ? (raw as `0x${string}`) : null, (t) => ((status = t), renderPanel()));
        location.hash = `#/game/${id}`;
      } catch (e) {
        error = errorText(e);
      } finally {
        busy = false;
        status = '';
        renderPanel();
      }
    };
    panel.replaceChildren(
      el('h2', {}, 'Be the curator'),
      el('p', { class: 'muted small', style: 'margin:0' }, 'Place one guard in each wing. Your choices are encrypted in your browser before they reach the chain: the thief can never read them, and you cannot move them later.'),
      el(
        'ul',
        { class: 'plan-list' },
        ...m.wingNames.map((name, w) =>
          el(
            'li',
            {},
            el('span', {}, el('i', { class: 'swatch', style: `background:${WING_COLORS[w]};margin-right:6px` }), name),
            el('span', { class: choice[w] === null ? 'faint' : '' }, choice[w] === null ? 'not placed' : `post ${choice[w]! + 1} of 16`),
          ),
        ),
      ),
      invite,
      lock,
      heistAddress() ? '' : el('div', { class: 'hint' }, 'The contract is not deployed yet.'),
      status ? el('div', { class: 'status' }, el('span', { class: 'spinner' }), status) : '',
      error ? el('div', { class: 'error' }, error) : '',
    );
  }
  draw();
}

// ------------------------------------------------------------------ leaderboard

function leaderboardScreen(): void {
  const body = el('div', { class: 'muted' }, 'Loading…');
  const recent = el('div', { class: 'muted' }, 'Loading…');
  page(
    'leaderboard',
    el('h2', { class: 'section-title' }, 'Best solo heists'),
    body,
    el('h2', { class: 'section-title' }, 'Recent heists'),
    el('p', { class: 'small muted' }, 'Every game is public. Open one to see its paths and its transactions on Etherscan, and, once the lights are on, to replay its nights. No wallet needed.'),
    recent,
  );
  if (!heistAddress()) {
    recent.replaceChildren();
    body.replaceChildren('The contract is not deployed yet.');
    return;
  }
  readLeaderboard()
    .then((rows) => {
      if (rows.length === 0) return body.replaceChildren('No revealed heists yet. Be the first.');
      body.replaceChildren(
        el(
          'table',
          { class: 'table' },
          el('tr', {}, ...['#', 'Thief', 'Loot', 'Heist'].map((t) => el('th', {}, t))),
          ...rows.map((r, i) =>
            el('tr', {}, el('td', {}, String(i + 1)), el('td', {}, shortAddress(r.thief)), el('td', {}, String(r.loot)), el('td', {}, el('a', { href: `#/game/${r.gameId}` }, `#${r.gameId}`))),
          ),
        ),
        el('p', { class: 'small faint' }, 'Only revealed games count: the loot was checked against the decrypted guards with a KMS proof and replayed on-chain.'),
      );
    })
    .catch((e) => body.replaceChildren(errorText(e)));

  readRecentGames()
    .then((games) => {
      if (games.length === 0) return recent.replaceChildren('No heists yet.');
      recent.replaceChildren(
        el(
          'table',
          { class: 'table' },
          el('tr', {}, ...['Heist', 'Mode', 'Thief', 'State', ''].map((t) => el('th', {}, t))),
          ...games.map((g) =>
            el(
              'tr',
              {},
              el('td', {}, `#${g.gameId}`),
              el('td', {}, g.mode),
              el('td', {}, g.thief ? shortAddress(g.thief) : '–'),
              el('td', {}, stageText(g)),
              el('td', {}, el('a', { href: `#/game/${g.gameId}` }, 'View')),
            ),
          ),
        ),
      );
    })
    .catch((e) => recent.replaceChildren(errorText(e)));
}

function stageText(g: GameRow): string {
  if (g.stage === 'open') return 'waiting for a thief';
  if (g.stage === 'playing') return `${g.nights} of ${NIGHTS} nights`;
  if (g.stage === 'ended') return 'waiting for the lights';
  return `lights on, ${g.loot ?? 0} stolen`;
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
