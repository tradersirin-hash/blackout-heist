// Development only: the demo wallet, a browser wallet for playing on localhost
// without a wallet extension. The Sepolia test key stays in the dev server
// (demo-wallet.ts), which signs on request; this page never sees it. Production
// builds drop this module, and scripts/check-no-keys.mjs fails the build if it,
// or a key, ever shows up there.
//
//   npm run demo                   the player's wallet; asks before every
//                                  connection, network switch, permit and transaction
//   npm run demo -- --director     the same, and director.ts plays a short heist
//   ?devwallet=player | =curator   the same wallets, approving silently (for testing)
//   &confirm                       ask anyway
//   &start=mainnet                 begin on Ethereum mainnet, so the app has to switch

import { type Address, type EIP1193Provider, type Hex, decodeFunctionData, isAddressEqual, zeroAddress } from 'viem';
import { heistAbi } from './abi.ts';
import { DEPLOYMENT } from './deployment.ts';
import { RPC_URL } from './network.ts';

const ENDPOINT = '/__demo-wallet';
const SEPOLIA = '0xaa36a7';

type Ask = { title: string; lines: string[]; ok: string };
type Config = { demo: string | null; director: boolean; accounts: Record<string, Address> };

const walletError = (code: number, message: string) => Object.assign(new Error(message), { code });

async function signer(method: string, role: string | null, params: unknown[] = []): Promise<any> {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-demo-wallet': '1' },
    body: JSON.stringify({ role, method, params }),
  });
  const json = await res.json().catch(() => ({ error: { code: -32603, message: `The demo wallet answered ${res.status}.` } }));
  if (json.error) throw walletError(json.error.code, json.error.message);
  return json.result;
}

async function rpc(method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw walletError(json.error.code, json.error.message);
  return json.result;
}

export async function installDevWallet(): Promise<boolean> {
  if (!import.meta.env.DEV) return false;
  const query = new URLSearchParams(location.search);
  const asked = query.get('devwallet');
  let config: Config;
  try {
    config = await signer('config', null);
  } catch {
    return false;
  }
  const role = asked === null ? config.demo : asked || 'player';
  if (!role) return false;
  const address = config.accounts[role];
  if (!address) {
    console.warn(`Demo wallet: there is no ${role} test key.`);
    return false;
  }

  const confirmEach = asked === null || query.has('confirm');
  const remembered = `demo-wallet-connected-${address}`;
  let connected = !confirmEach || readFlag(remembered);
  let chainId = query.get('start') === 'mainnet' ? '0x1' : SEPOLIA;
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const emit = (event: string, value: unknown) => listeners.get(event)?.forEach((f) => f(value));
  const approve = async (ask: Ask) => {
    if (confirmEach && !(await confirmDialog(ask))) throw walletError(4001, 'User rejected the request.');
  };
  const mustBeConnected = () => {
    if (!connected) throw walletError(4100, 'Connect the demo wallet first.');
  };

  const provider = {
    async request({ method, params = [] }: { method: string; params?: unknown[] }) {
      switch (method) {
        case 'eth_accounts':
          return connected ? [address] : [];
        case 'eth_requestAccounts':
          if (!connected) {
            await approve({
              title: 'Connect to Blackout Heist',
              lines: [`Share the address ${short(address)} with this site.`, 'It signs with a Sepolia test key that the dev server keeps on this computer.'],
              ok: 'Connect',
            });
            connected = true;
            writeFlag(remembered);
            emit('accountsChanged', [address]);
          }
          return [address];
        case 'eth_chainId':
          return chainId;
        case 'net_version':
          return String(parseInt(chainId, 16));
        case 'wallet_switchEthereumChain':
        case 'wallet_addEthereumChain': {
          const wanted = String((params[0] as { chainId?: string } | undefined)?.chainId ?? '').toLowerCase();
          if (wanted !== SEPOLIA) throw walletError(4902, 'The demo wallet only knows Sepolia.');
          if (chainId !== SEPOLIA) {
            await approve({ title: 'Switch network', lines: ['From Ethereum mainnet to Sepolia, the test network this game runs on.'], ok: 'Switch' });
            chainId = SEPOLIA;
            emit('chainChanged', SEPOLIA);
          }
          return null;
        }
        case 'eth_sendTransaction': {
          mustBeConnected();
          await approve(describeTransaction((params[0] ?? {}) as { to?: Address; data?: Hex }));
          return signer(method, role, params);
        }
        case 'eth_signTypedData_v4': {
          mustBeConnected();
          const typed = JSON.parse(params[1] as string);
          // Browser wallets refuse typed data meant for another network; so does this one.
          const domainChain = typed.domain?.chainId;
          if (domainChain !== undefined && BigInt(domainChain) !== BigInt(chainId)) {
            throw walletError(-32602, `Provided chainId "${domainChain}" must match the active chainId "${parseInt(chainId, 16)}"`);
          }
          await approve(describeTypedData(typed));
          return signer(method, role, params);
        }
        case 'personal_sign':
          mustBeConnected();
          await approve({ title: 'Sign a message', lines: ['A plain message, not a transaction. No fee.'], ok: 'Sign' });
          return signer(method, role, params);
        default:
          return rpc(method, params);
      }
    },
    on(event: string, f: (value: unknown) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(f);
    },
    removeListener(event: string, f: (value: unknown) => void) {
      listeners.get(event)?.delete(f);
    },
  } as unknown as EIP1193Provider;

  window.ethereum = provider;
  showBadge(address);
  console.info(`Demo wallet (${role}) ${address}`);
  if (config.director) void import('./director.ts').then((d) => d.runDirector(address));
  return true;
}

// ------------------------------------------------------------------ what is asked

const CALLS: Record<string, (args: readonly any[]) => string> = {
  startSolo: () => 'Start a solo heist. The contract places four guards with encrypted randomness.',
  openDuel: (a) => `Open a duel with four guards encrypted in this browser${a[2] && a[2] !== zeroAddress ? `, for ${short(a[2])}` : ''}.`,
  joinDuel: (a) => `Join duel #${a[0]} as the thief.`,
  // The path lists every cell from the entrance, so it is one longer than its steps.
  sneak: (a) => `A night in heist #${a[0]}: a path of ${(String(a[1]).length - 2) / 2 - 1} steps, public on-chain.`,
  reveal: (a) => `Turn the lights on in heist #${a[0]}: send the opened values with their KMS proof.`,
};

function describeTransaction(tx: { to?: Address; data?: Hex }): Ask {
  const heist = DEPLOYMENT.address as Address | null;
  const lines: string[] = [];
  if (heist && tx.to && isAddressEqual(tx.to, heist) && tx.data) {
    try {
      const { functionName, args = [] } = decodeFunctionData({ abi: heistAbi, data: tx.data });
      lines.push(CALLS[functionName]?.(args) ?? `Call ${functionName}.`);
    } catch {
      lines.push('A call to the BlackoutHeist contract.');
    }
    lines.push(`Contract: BlackoutHeist ${short(heist)}`);
  } else {
    lines.push(`To ${tx.to ? short(tx.to) : 'a new contract'}.`);
  }
  lines.push('Network: Sepolia. The fee is paid in test ETH.');
  return { title: 'Send a transaction', lines, ok: 'Confirm' };
}

function describeTypedData(typed: { primaryType?: string; domain?: { name?: string }; message?: any }): Ask {
  if (typed.primaryType === 'UserDecryptRequestVerification') {
    const days = Number(typed.message?.durationDays ?? 0);
    const contracts: string[] = typed.message?.contractAddresses ?? [];
    const heist = DEPLOYMENT.address as Address | null;
    const which = contracts.length === 1 && heist && isAddressEqual(contracts[0] as Address, heist) ? 'BlackoutHeist' : `${contracts.length} contracts`;
    return {
      title: 'Sign a decryption permit',
      lines: [
        `Lets this browser decrypt your results from ${which}. Nobody else can read them.`,
        `Valid for ${days} day${days === 1 ? '' : 's'}. No transaction and no fee.`,
      ],
      ok: 'Sign',
    };
  }
  return { title: 'Sign typed data', lines: [`${typed.primaryType ?? 'Data'} for ${typed.domain?.name ?? 'this site'}. No fee.`], ok: 'Sign' };
}

// ------------------------------------------------------------------ on the page

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function readFlag(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    sessionStorage.setItem(key, '1');
  } catch {
    // Private windows may refuse storage; the wallet then asks again after a reload.
  }
}

const STYLE = `
body.dw-on { padding-bottom: 48px; }
.dw-badge { position: fixed; left: 12px; bottom: 12px; z-index: 50; max-width: calc(100vw - 24px);
  font: 12px/1.3 var(--sans); color: var(--muted); background: var(--panel); border: 1px solid var(--line);
  border-radius: 999px; padding: 6px 12px; pointer-events: none; }
.dw-badge b { color: var(--gold); font-weight: 600; }
.dw-back { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; padding: 16px;
  background: rgba(5, 7, 11, 0.62); }
.dw-box { width: min(390px, 100%); background: var(--panel-2); border: 1px solid var(--line);
  border-radius: var(--radius); padding: 18px 20px 16px; box-shadow: 0 24px 70px rgba(0, 0, 0, 0.55); }
.dw-kicker { font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--gold); }
.dw-box h2 { font: 600 20px/1.3 var(--serif); margin: 4px 0 10px; color: var(--text); }
.dw-box p { margin: 0 0 8px; color: var(--muted); }
.dw-row { display: flex; gap: 10px; justify-content: flex-end; margin-top: 16px; }
`;

function addStyle(): void {
  if (document.getElementById('dw-style')) return;
  const style = document.createElement('style');
  style.id = 'dw-style';
  style.textContent = STYLE;
  document.head.append(style);
}

function showBadge(address: Address): void {
  addStyle();
  const badge = document.createElement('div');
  badge.className = 'dw-badge';
  const name = document.createElement('b');
  name.textContent = 'Demo wallet';
  badge.append(name, ` ${short(address)} · Sepolia test key on this computer`);
  document.body.classList.add('dw-on');
  document.body.append(badge);
}

function confirmDialog(ask: Ask): Promise<boolean> {
  addStyle();
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'dw-back';
    const box = document.createElement('div');
    box.className = 'dw-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', ask.title);
    const kicker = document.createElement('div');
    kicker.className = 'dw-kicker';
    kicker.textContent = 'Demo wallet';
    const title = document.createElement('h2');
    title.textContent = ask.title;
    const lines = ask.lines.map((text) => {
      const p = document.createElement('p');
      p.textContent = text;
      return p;
    });
    const reject = document.createElement('button');
    reject.className = 'btn';
    reject.textContent = 'Reject';
    const ok = document.createElement('button');
    ok.className = 'btn primary';
    ok.textContent = ask.ok;
    const row = document.createElement('div');
    row.className = 'dw-row';
    row.append(reject, ok);
    box.append(kicker, title, ...lines, row);
    back.append(box);

    // The director (director.ts) times each wallet question for the demo video's captions.
    const tell = (phase: 'open' | 'close') => window.dispatchEvent(new CustomEvent('demo-wallet', { detail: { phase, ok: ask.ok } }));
    const done = (answer: boolean) => {
      document.removeEventListener('keydown', onKey);
      back.remove();
      tell('close');
      resolve(answer);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') done(false);
    };
    reject.onclick = () => done(false);
    ok.onclick = () => done(true);
    document.addEventListener('keydown', onKey);
    document.body.append(back);
    ok.focus();
    tell('open');
  });
}
