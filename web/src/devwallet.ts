// Development only: a browser wallet backed by a local Sepolia test key, so the
// game can be played end to end on localhost without a wallet extension.
// Vite only defines the key when the dev server runs and the key file exists;
// production builds never contain it.

import { type EIP1193Provider, type Hex, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { RPC_URL } from './chain.ts';

declare const __DEV_KEYS__: Record<string, string>;

export function installDevWallet(): boolean {
  if (!import.meta.env.DEV) return false;
  const which = new URLSearchParams(location.search).get('devwallet');
  if (which === null) return false;
  const key = __DEV_KEYS__[which || 'player'];
  if (!key) return false;
  const account = privateKeyToAccount(key as Hex);
  const client = createWalletClient({ account, chain: sepolia, transport: http(RPC_URL) });
  const chainId = `0x${sepolia.id.toString(16)}`;
  const rpc = async (method: string, params: unknown[] = []) => {
    const res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const json = await res.json();
    if (json.error) throw Object.assign(new Error(json.error.message), { code: json.error.code });
    return json.result;
  };
  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts':
          return [account.address];
        case 'eth_chainId':
          return chainId;
        case 'wallet_switchEthereumChain':
        case 'wallet_addEthereumChain':
          return null;
        case 'eth_sendTransaction': {
          const tx = (params?.[0] ?? {}) as { to?: Hex; data?: Hex; value?: Hex; gas?: Hex };
          return client.sendTransaction({
            to: tx.to,
            data: tx.data,
            value: tx.value ? BigInt(tx.value) : undefined,
            gas: tx.gas ? BigInt(tx.gas) : undefined,
          });
        }
        case 'eth_signTypedData_v4': {
          const typed = JSON.parse(params?.[1] as string);
          const { EIP712Domain: _domain, ...types } = typed.types;
          return account.signTypedData({ domain: typed.domain, types, primaryType: typed.primaryType, message: typed.message });
        }
        case 'personal_sign':
          return account.signMessage({ message: { raw: params?.[0] as Hex } });
        default:
          return rpc(method, params ?? []);
      }
    },
    on() {},
    removeListener() {},
  } as unknown as EIP1193Provider;
  window.ethereum = provider;
  console.info(`Development wallet ${account.address}`);
  return true;
}
