// The contract on Sepolia, through the player's browser wallet and the Zama SDK.

import { ZamaSDK } from '@zama-fhe/sdk';
import { sepolia as fheSepolia } from '@zama-fhe/sdk/chains';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import {
  type Address,
  type EIP1193Provider,
  type Hex,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  custom,
  decodeEventLog,
  getAddress,
  http,
  toHex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { NEVER } from '../../game/museum.ts';
import { heistAbi } from './abi.ts';
import type { Backend, Mode, Reveal, Role, Say, Snapshot, Stage } from './backend.ts';
import { DEPLOYMENT } from './deployment.ts';

export const RPC_URL = 'https://ethereum-sepolia-rpc.publicnode.com';
export const EXPLORER = 'https://sepolia.etherscan.io';
const STAGES: Stage[] = ['open', 'open', 'playing', 'ended', 'revealed'];
const ZERO = `0x${'0'.repeat(64)}` as Hex;

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

/** The contract address: the deployed one, or ?contract=0x… for testing. */
export function heistAddress(): Address | null {
  const fromUrl = new URLSearchParams(location.search).get('contract');
  if (fromUrl && /^0x[0-9a-fA-F]{40}$/.test(fromUrl)) return getAddress(fromUrl);
  return DEPLOYMENT.address ? getAddress(DEPLOYMENT.address) : null;
}

export const publicClient: PublicClient = createPublicClient({ chain: sepolia, transport: http(RPC_URL), pollingInterval: 1_000 });

/** The block of this tab's last transaction: reads must not come from an older state. */
let minBlock = 0n;

/**
 * Public RPC endpoints are load balanced, and a node behind the others can
 * answer with the state from before our own transaction. Pin every read to a
 * block at least as new as our last write, and retry nodes that lack it.
 */
async function freshBlock(): Promise<bigint> {
  for (let i = 0; ; i++) {
    const latest = await publicClient.getBlockNumber({ cacheTime: 0 });
    if (latest >= minBlock || i >= 20) return latest > minBlock ? latest : minBlock;
    await sleep(1500);
  }
}

async function readAt<T>(blockNumber: bigint, functionName: string, args: readonly unknown[] = []): Promise<T> {
  const address = requireAddress();
  for (let i = 0; ; i++) {
    try {
      return (await publicClient.readContract({
        address,
        abi: heistAbi,
        functionName: functionName as any,
        args: args as any,
        blockNumber,
      })) as T;
    } catch (e) {
      if (i >= 6) throw e;
      await sleep(1500);
    }
  }
}

export class Wallet {
  private constructor(
    readonly account: Address,
    readonly walletClient: WalletClient,
    readonly sdk: ZamaSDK,
  ) {}

  static available(): boolean {
    return typeof window !== 'undefined' && !!window.ethereum;
  }

  static async connect(): Promise<Wallet> {
    const ethereum = window.ethereum;
    if (!ethereum) throw new Error('No browser wallet found. Install one (for example MetaMask) to play on Sepolia.');
    const accounts = (await ethereum.request({ method: 'eth_requestAccounts' })) as string[];
    if (!accounts[0]) throw new Error('The wallet did not share an account.');
    await ensureSepolia(ethereum);
    const account = getAddress(accounts[0]);
    const walletClient = createWalletClient({ account, chain: sepolia, transport: custom(ethereum) });
    const sdk = new ZamaSDK(
      createConfig({
        chains: [fheSepolia],
        publicClient,
        walletClient,
        ethereum,
        relayers: { [fheSepolia.id]: web() },
        telemetry: 'off',
      }),
    );
    return new Wallet(account, walletClient, sdk);
  }

  async write(functionName: string, args: readonly unknown[], say: Say): Promise<{ hash: Hex; logs: any[] }> {
    const address = requireAddress();
    say('Confirm in your wallet…');
    const hash = await this.walletClient.writeContract({
      address,
      abi: heistAbi,
      functionName: functionName as any,
      args: args as any,
      account: this.account,
      chain: sepolia,
    });
    say('Waiting for the block…');
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error('The transaction reverted.');
    if (receipt.blockNumber > minBlock) minBlock = receipt.blockNumber;
    return { hash, logs: receipt.logs };
  }

  /** Decrypt values this account may read, retrying while the network catches up. */
  async decrypt(handles: Hex[], say: Say): Promise<bigint[]> {
    const address = requireAddress();
    const wanted = handles.filter((h) => h !== ZERO);
    if (wanted.length === 0) return handles.map(() => 0n);
    if (!(await this.sdk.permits.hasPermit([address]))) {
      say('Sign once so that only you can read your results…');
      await this.sdk.permits.grantPermit([address]);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        say(attempt === 0 ? 'Decrypting your result…' : 'Still computing on encrypted data…');
        const out = await this.sdk.decryption.decryptValues(wanted.map((h) => ({ encryptedValue: h, contractAddress: address })));
        return handles.map((h) => (h === ZERO ? 0n : BigInt(out[h] as bigint | number | string)));
      } catch (e) {
        if (isUserRejection(e) || attempt >= 40) throw e;
        await sleep(3000);
      }
    }
  }

  async startSolo(say: Say): Promise<bigint> {
    const { logs } = await this.write('startSolo', [], say);
    return gameIdFrom(logs, 'GameStarted');
  }

  async openDuel(posts: number[], invited: Address | null, say: Say): Promise<bigint> {
    const address = requireAddress();
    say('Encrypting your guards in the browser (10–20 seconds)…');
    const enc = await this.sdk.encrypt({
      values: posts.map((p) => ({ value: BigInt(p), type: 'euint8' as const })),
      contractAddress: address,
      userAddress: this.account,
    });
    const handles = enc.encryptedValues.slice(0, 4) as Hex[];
    const { logs } = await this.write(
      'openDuel',
      [handles, enc.inputProof, invited ?? '0x0000000000000000000000000000000000000000'],
      say,
    );
    return gameIdFrom(logs, 'DuelOpened');
  }

  async joinDuel(gameId: bigint, say: Say): Promise<void> {
    await this.write('joinDuel', [gameId], say);
  }
}

/** A game on the contract, seen by one wallet (or by nobody, read-only). */
export class ChainBackend implements Backend {
  readonly mode: Mode;
  private state: Snapshot;

  private constructor(
    readonly gameId: bigint,
    private wallet: Wallet | null,
    state: Snapshot,
  ) {
    this.state = state;
    this.mode = state.mode;
  }

  static async load(gameId: bigint, wallet: Wallet | null, say: Say): Promise<ChainBackend> {
    const b = new ChainBackend(gameId, wallet, await readSnapshot(gameId, wallet, say));
    return b;
  }

  snapshot(): Snapshot {
    return structuredClone(this.state);
  }

  async refresh(say: Say): Promise<Snapshot> {
    this.state = await readSnapshot(this.gameId, this.wallet, say);
    return this.snapshot();
  }

  async sneak(path: number[], say: Say): Promise<Snapshot> {
    const w = this.need();
    const hex = `0x${path.map((c) => c.toString(16).padStart(2, '0')).join('')}` as Hex;
    await w.write('sneak', [this.gameId, hex], say);
    return this.refresh(say);
  }

  async reveal(say: Say): Promise<Snapshot> {
    const w = this.need();
    const address = requireAddress();
    say('Asking the network to open the guards and results…');
    const handles = await readAt<Hex[]>(await freshBlock(), 'revealHandles', [this.gameId]);
    let res: Awaited<ReturnType<typeof w.sdk.decryption.decryptPublicValues>> | null = null;
    for (let attempt = 0; !res; attempt++) {
      try {
        res = await w.sdk.decryption.decryptPublicValues(handles);
      } catch (e) {
        if (attempt >= 40) throw e;
        say(`Waiting for the decryption network… (${(attempt + 1) * 3}s)`);
        await sleep(3000);
      }
    }
    say('Submitting the proof; the contract will replay every night…');
    await w.write('reveal', [this.gameId, res.abiEncodedClearValues, res.decryptionProof], say);
    return this.refresh(say);
  }

  private need(): Wallet {
    if (!this.wallet) throw new Error('Connect a wallet first.');
    return this.wallet;
  }
}

async function readSnapshot(gameId: bigint, wallet: Wallet | null, say: Say): Promise<Snapshot> {
  const block = await freshBlock();
  const read = (functionName: string, args: readonly unknown[] = [gameId]) => readAt<any>(block, functionName, args);
  const [thief, curator, mode, stage, nightsPlayed] = (await read('gameInfo')) as [Address, Address, number, number, number];
  const pathsHex = (await read('paths')) as Hex[];
  const paths = pathsHex.slice(0, nightsPlayed).map((h) => Array.from(hexBytes(h)));
  const me = wallet?.account.toLowerCase();
  const role: Role = me && me === thief.toLowerCase() ? 'thief' : me && me === curator.toLowerCase() ? 'curator' : 'viewer';
  const st = STAGES[stage] ?? 'playing';
  const snap: Snapshot = {
    mode: mode === 1 ? 'duel' : 'solo',
    role,
    stage: st,
    gameId,
    thief: /^0x0+$/.test(thief) ? null : thief,
    curator: /^0x0+$/.test(curator) ? null : curator,
    paths,
    spotted: paths.map(() => null),
    stolen: 0,
    loot: 0,
    guards: null,
    revealed: null,
  };

  if (st === 'revealed') {
    const r = (await read('revealed')) as { posts: readonly number[]; spotted: readonly number[]; stolen: number; loot: number };
    const reveal: Reveal = {
      posts: r.posts.map(Number),
      spotted: r.spotted.map(Number),
      stolen: Number(r.stolen),
      loot: Number(r.loot),
    };
    snap.revealed = reveal;
    snap.guards = reveal.posts;
    snap.spotted = reveal.spotted.slice(0, nightsPlayed);
    snap.stolen = reveal.stolen;
    snap.loot = reveal.loot;
    return snap;
  }

  // Before the first night there is nothing to read yet, so no permit is asked for.
  if (wallet && (role === 'thief' || role === 'curator') && st !== 'open' && nightsPlayed > 0) {
    const [spotted, stolen, loot] = (await read('nightHandles')) as [Hex[], Hex, Hex];
    const handles = [...spotted.slice(0, nightsPlayed), stolen, loot];
    const clear = await wallet.decrypt(handles, say);
    snap.spotted = clear.slice(0, nightsPlayed).map(Number);
    snap.stolen = Number(clear[nightsPlayed]);
    snap.loot = Number(clear[nightsPlayed + 1]);
  }
  if (wallet && role === 'curator') {
    const posts = (await read('postHandles')) as Hex[];
    snap.guards = (await wallet.decrypt(posts, say)).map(Number);
  }
  return snap;
}

export async function readLeaderboard(): Promise<{ gameId: bigint; thief: Address; loot: number }[]> {
  const address = heistAddress();
  if (!address) return [];
  const rows = (await publicClient.readContract({ address, abi: heistAbi, functionName: 'leaderboard' })) as readonly {
    gameId: bigint;
    thief: Address;
    loot: number;
  }[];
  return rows.map((r) => ({ gameId: r.gameId, thief: r.thief, loot: Number(r.loot) }));
}

/** A game as a list row: public fields only, and the loot once the lights are on. */
export type GameRow = { gameId: bigint; mode: Mode; stage: Stage; nights: number; thief: Address | null; curator: Address | null; loot: number | null };

async function readGameRow(address: Address, gameId: bigint): Promise<GameRow> {
  const [thief, curator, mode, stage, nights] = (await publicClient.readContract({
    address,
    abi: heistAbi,
    functionName: 'gameInfo',
    args: [gameId],
  })) as readonly [Address, Address, number, number, number, bigint];
  const st = STAGES[stage] ?? 'playing';
  let loot: number | null = null;
  if (st === 'revealed') {
    const r = (await publicClient.readContract({ address, abi: heistAbi, functionName: 'revealed', args: [gameId] })) as { loot: number };
    loot = Number(r.loot);
  }
  const none = (a: Address) => /^0x0+$/.test(a);
  return {
    gameId,
    mode: mode === 1 ? 'duel' : 'solo',
    stage: st,
    nights,
    thief: none(thief) ? null : thief,
    curator: none(curator) ? null : curator,
    loot,
  };
}

export async function readMyGames(account: Address): Promise<(GameRow & { role: Role })[]> {
  const address = requireAddress();
  const ids = (await publicClient.readContract({ address, abi: heistAbi, functionName: 'gamesOf', args: [account] })) as readonly bigint[];
  const recent = [...ids].reverse().slice(0, 8);
  const me = account.toLowerCase();
  return Promise.all(
    recent.map(async (gameId) => {
      const row = await readGameRow(address, gameId);
      return { ...row, role: (row.thief?.toLowerCase() === me ? 'thief' : 'curator') as Role };
    }),
  );
}

/** The newest games of every player, solo and duel, in any stage. */
export async function readRecentGames(limit = 10): Promise<GameRow[]> {
  const address = requireAddress();
  const count = (await publicClient.readContract({ address, abi: heistAbi, functionName: 'gameCount' })) as bigint;
  const ids: bigint[] = [];
  for (let id = count; id >= 1n && ids.length < limit; id--) ids.push(id);
  return Promise.all(ids.map((id) => readGameRow(address, id)));
}

/** One transaction in a game's life, from the contract's events. */
export type ChainEvent = { kind: 'opened' | 'started' | 'joined' | 'night' | 'revealed'; night: number; tx: Hex };

/** Public nodes answer at most 50,000 blocks per log query. */
const LOG_WINDOW = 49_000n;

/** Every transaction of one game, oldest first. */
export async function readHistory(gameId: bigint): Promise<ChainEvent[]> {
  const address = requireAddress();
  const latest = await freshBlock();
  const topic = `0x${gameId.toString(16).padStart(64, '0')}` as Hex;
  const out: ChainEvent[] = [];
  for (let from = BigInt(DEPLOYMENT.block); from <= latest; from += LOG_WINDOW) {
    const to = from + LOG_WINDOW - 1n < latest ? from + LOG_WINDOW - 1n : latest;
    let logs: { data: Hex; topics: [Hex, ...Hex[]]; transactionHash: Hex }[] = [];
    for (let attempt = 0; ; attempt++) {
      try {
        logs = (await publicClient.request({
          method: 'eth_getLogs',
          params: [{ address, fromBlock: toHex(from), toBlock: toHex(to), topics: [null, topic] }],
        })) as typeof logs;
        break;
      } catch (e) {
        if (attempt >= 3) throw e;
        await sleep(1500);
      }
    }
    for (const log of logs) {
      try {
        const ev = decodeEventLog({ abi: heistAbi, data: log.data, topics: log.topics });
        const args = ev.args as { mode?: number; night?: number };
        const tx = log.transactionHash;
        if (ev.eventName === 'DuelOpened') out.push({ kind: 'opened', night: 0, tx });
        else if (ev.eventName === 'GameStarted') out.push({ kind: Number(args.mode) === 1 ? 'joined' : 'started', night: 0, tx });
        else if (ev.eventName === 'NightPlayed') out.push({ kind: 'night', night: Number(args.night), tx });
        else if (ev.eventName === 'GameRevealed') out.push({ kind: 'revealed', night: 0, tx });
        // GameEnded shares its transaction with the last night.
      } catch {
        // Not one of ours.
      }
    }
  }
  return out;
}

function gameIdFrom(logs: any[], event: 'GameStarted' | 'DuelOpened'): bigint {
  for (const log of logs) {
    try {
      const ev = decodeEventLog({ abi: heistAbi, data: log.data, topics: log.topics });
      if (ev.eventName === event) return (ev.args as { gameId: bigint }).gameId;
    } catch {
      // Logs from other contracts (the FHE executor, the ACL) do not decode here.
    }
  }
  throw new Error(`No ${event} event in the receipt.`);
}

async function ensureSepolia(ethereum: EIP1193Provider): Promise<void> {
  const chainId = `0x${sepolia.id.toString(16)}`;
  try {
    await ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (e: any) {
    if (e?.code !== 4902) throw e;
    await ethereum.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId,
          chainName: 'Sepolia',
          nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: [RPC_URL],
          blockExplorerUrls: [EXPLORER],
        },
      ],
    });
  }
}

function requireAddress(): Address {
  const a = heistAddress();
  if (!a) throw new Error('The game is not deployed on Sepolia yet.');
  return a;
}

function hexBytes(h: Hex): Uint8Array {
  const s = h.slice(2);
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function isUserRejection(e: unknown): boolean {
  const any = e as { code?: number; name?: string; message?: string };
  return any?.code === 4001 || any?.name === 'SigningRejectedError' || /reject|denied/i.test(any?.message ?? '');
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function shortAddress(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export { NEVER };
