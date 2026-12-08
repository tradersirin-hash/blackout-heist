// Development only: the signing half of the demo wallet, as a Vite dev-server plugin.
//
// The Sepolia test keys are read here, in the dev server process, and are never sent
// to the page. The page's demo wallet (src/devwallet.ts) posts each request to this
// endpoint, which signs it. `apply: 'serve'` keeps the plugin out of every build, and
// scripts/check-no-keys.mjs fails the build if a key or this endpoint shows up there.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { type Address, type Hex, createPublicClient, createWalletClient, formatEther, http, isAddressEqual } from 'viem';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { DEPLOYMENT } from './src/deployment.ts';
import { RPC_URL } from './src/network.ts';

const ENDPOINT = '/__demo-wallet';
const KEY_FILES = { player: 'player.key', curator: 'sepolia.key' } as const;
type Role = keyof typeof KEY_FILES;

type Mark = { at: number; what: string };
type Timeline = { started: number; prepared: string | null; marks: Mark[] };

/** The director's timeline of a take (src/director.ts), checked before it is written. */
function timeline(log: any): Timeline | null {
  if (!log || !Number.isSafeInteger(log.started) || log.started <= 0) return null;
  if (log.prepared !== null && !/^\d{1,20}$/.test(String(log.prepared))) return null;
  if (!Array.isArray(log.marks) || log.marks.length > 1000) return null;
  const marks: Mark[] = [];
  for (const m of log.marks) {
    if (typeof m?.at !== 'number' || !Number.isFinite(m.at) || typeof m.what !== 'string' || !/^[a-z0-9 ]{1,40}$/i.test(m.what)) return null;
    marks.push({ at: m.at, what: m.what });
  }
  return { started: log.started, prepared: log.prepared, marks };
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function loadAccounts(): Partial<Record<Role, PrivateKeyAccount>> {
  const dir = process.env.HEIST_DEV_KEY_DIR ?? join(homedir(), '.secrets', 'blackout-heist');
  const accounts: Partial<Record<Role, PrivateKeyAccount>> = {};
  for (const role of Object.keys(KEY_FILES) as Role[]) {
    const file = join(dir, KEY_FILES[role]);
    if (existsSync(file)) accounts[role] = privateKeyToAccount(readFileSync(file, 'utf8').trim() as Hex);
  }
  return accounts;
}

// Only this page, served from this computer, may ask: not another device on the
// network, and not another website open in the same browser.
function fromThisPage(req: IncomingMessage): boolean {
  if (req.method !== 'POST' || req.headers['x-demo-wallet'] !== '1') return false;
  if (!LOOPBACK.has(req.socket.remoteAddress ?? '')) return false;
  const host = req.headers.host ?? '';
  if (!LOCAL_HOSTS.has(host.replace(/:\d+$/, ''))) return false;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return false;
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin';
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('The request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function demoWallet(): Plugin {
  return {
    name: 'blackout-heist-demo-wallet',
    apply: 'serve',
    configureServer(server) {
      const accounts = loadAccounts();
      const asked = process.env.HEIST_DEMO_WALLET as Role | undefined;
      const demo = asked && accounts[asked] ? asked : null;
      const heist = DEPLOYMENT.address as Address | null;
      const log = server.config.logger;

      if (asked && !demo) log.warn(`  Demo wallet: there is no ${KEY_FILES[asked] ?? asked} in the key folder.`);
      if (demo) {
        const address = accounts[demo]!.address;
        const client = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });
        Promise.all([client.getBalance({ address }), client.getGasPrice()])
          .then(([wei, price]) => {
            log.info(`  Demo wallet: ${demo} ${address}, ${formatEther(wei)} Sepolia ETH`);
            // A full solo game (start, three nights, reveal) uses about 10M gas.
            const game = 15_000_000n * price;
            if (wei < game) log.warn(`  Demo wallet: a full solo game may cost up to ${formatEther(game)} Sepolia ETH at today's gas price; top the key up first.`);
          })
          .catch(() => log.warn('  Demo wallet: could not read the balance.'));
      }

      server.middlewares.use(ENDPOINT, (req: IncomingMessage, res: ServerResponse) => {
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.setHeader('cache-control', 'no-store');
          res.end(JSON.stringify(body));
        };
        const fail = (status: number, code: number, message: string) => send(status, { error: { code, message } });
        if (!fromThisPage(req)) return fail(403, 4100, 'The demo wallet only answers this page, on this computer.');

        void (async () => {
          try {
            const { role, method, params = [] } = await readJson(req);
            if (method === 'config') {
              const addresses = Object.fromEntries(Object.entries(accounts).map(([r, a]) => [r, a.address]));
              return send(200, { result: { demo, director: process.env.HEIST_DIRECTOR === '1', accounts: addresses } });
            }
            if (method === 'director_log') {
              // One file per take in video/takes/ (ignored by git), named after when the take began.
              const log = process.env.HEIST_DIRECTOR === '1' ? timeline(params[0]) : null;
              if (!log) return fail(400, -32602, 'Not a director timeline.');
              const dir = join(server.config.root, '..', 'video', 'takes');
              mkdirSync(dir, { recursive: true });
              const name = `take-${new Date(log.started).toISOString().replace(/[:.]/g, '-')}.json`;
              writeFileSync(join(dir, name), `${JSON.stringify(log, null, 2)}\n`);
              return send(200, { result: name });
            }
            const account = accounts[role as Role];
            if (!account) return fail(400, 4100, `There is no ${role} test key.`);
            switch (method) {
              case 'eth_sendTransaction': {
                const tx = (params[0] ?? {}) as { to?: Address; data?: Hex; value?: Hex; gas?: Hex };
                const toHeist = !!heist && !!tx.to && isAddressEqual(tx.to, heist);
                if (!toHeist || (tx.value !== undefined && BigInt(tx.value) !== 0n)) {
                  return fail(400, 4100, 'The demo wallet only sends calls to the BlackoutHeist contract, with no value.');
                }
                const client = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });
                const hash = await client.sendTransaction({ to: tx.to, data: tx.data, gas: tx.gas ? BigInt(tx.gas) : undefined });
                return send(200, { result: hash });
              }
              case 'eth_signTypedData_v4': {
                const typed = typeof params[1] === 'string' ? JSON.parse(params[1]) : params[1];
                const { EIP712Domain: _domain, ...types } = typed.types;
                const signature = await account.signTypedData({ domain: typed.domain, types, primaryType: typed.primaryType, message: typed.message });
                return send(200, { result: signature });
              }
              case 'personal_sign':
                return send(200, { result: await account.signMessage({ message: { raw: params[0] as Hex } }) });
              default:
                return fail(400, 4200, `The demo wallet does not handle ${method}.`);
            }
          } catch (e) {
            const err = e as { shortMessage?: string; message?: string };
            return fail(500, -32603, err.shortMessage ?? err.message ?? String(e));
          }
        })();
      });
    },
  };
}
