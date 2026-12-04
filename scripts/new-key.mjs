// Creates a dedicated Sepolia test key outside the repository and prints only
// its address. Refuses to overwrite an existing key.
//
//   node scripts/new-key.mjs

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Wallet } = require('ethers');

const file = process.env.HEIST_KEY_FILE ?? join(homedir(), '.secrets', 'blackout-heist', 'sepolia.key');
if (existsSync(file)) {
  console.log(`A key already exists at ${file}; not touching it.`);
  process.exit(0);
}
mkdirSync(dirname(file), { recursive: true });
const wallet = Wallet.createRandom();
writeFileSync(file, wallet.privateKey + '\n', { mode: 0o600 });
console.log(`New Sepolia test key written to ${file}`);
console.log(`Address: ${wallet.address}`);
