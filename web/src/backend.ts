// What a game screen needs from wherever the guards live: the browser for a
// practice game, or the contract on Sepolia.

import { lootOf, playNight } from '../../game/heist.ts';
import { BLACKOUT, NEVER, NIGHTS, watchMasks } from '../../game/museum.ts';

export type Mode = 'practice' | 'solo' | 'duel';
export type Role = 'thief' | 'curator' | 'viewer';
export type Stage = 'open' | 'playing' | 'ended' | 'revealed';

export type Reveal = { posts: number[]; spotted: number[]; stolen: number; loot: number; txHash?: string };

export type Snapshot = {
  mode: Mode;
  role: Role;
  stage: Stage;
  gameId: bigint | null;
  thief: string | null;
  curator: string | null;
  paths: number[][];
  /** Per played night: first step seen (NEVER if never), or null if not readable by this player. */
  spotted: (number | null)[];
  stolen: number;
  loot: number;
  /** Guards the player may know: the curator's own, or after the reveal. */
  guards: number[] | null;
  revealed: Reveal | null;
};

export type Say = (message: string) => void;

export interface Backend {
  readonly mode: Mode;
  snapshot(): Snapshot;
  /** Play the next night. Resolves with the updated snapshot. */
  sneak(path: number[], say: Say): Promise<Snapshot>;
  /** Open the guards and results for everyone. */
  reveal(say: Say): Promise<Snapshot>;
}

/** A game against guards placed by the browser. Nothing leaves the page. */
export class PracticeBackend implements Backend {
  readonly mode = 'practice' as const;
  private posts: number[];
  private state: Snapshot;
  private masks = watchMasks(BLACKOUT);

  constructor() {
    const r = new Uint8Array(4);
    crypto.getRandomValues(r);
    this.posts = Array.from(r, (b) => b & 15);
    this.state = {
      mode: 'practice',
      role: 'thief',
      stage: 'playing',
      gameId: null,
      thief: null,
      curator: null,
      paths: [],
      spotted: [],
      stolen: 0,
      loot: 0,
      guards: null,
      revealed: null,
    };
  }

  snapshot(): Snapshot {
    return structuredClone(this.state);
  }

  async sneak(path: number[], say: Say): Promise<Snapshot> {
    say('The guards check their flashlights…');
    await new Promise((r) => setTimeout(r, 500));
    const res = playNight(BLACKOUT, this.masks, path, this.posts);
    const s = this.state;
    s.paths.push(path);
    s.spotted.push(res.spotted);
    if (res.spotted === NEVER) {
      s.stolen |= res.taken;
      s.loot = lootOf(BLACKOUT, s.stolen);
    }
    if (s.paths.length === NIGHTS) s.stage = 'ended';
    return this.snapshot();
  }

  async reveal(say: Say): Promise<Snapshot> {
    say('Turning the lights back on…');
    await new Promise((r) => setTimeout(r, 400));
    const s = this.state;
    s.stage = 'revealed';
    s.guards = [...this.posts];
    s.revealed = { posts: [...this.posts], spotted: s.spotted.map((x) => x ?? NEVER), stolen: s.stolen, loot: s.loot };
    return this.snapshot();
  }
}
