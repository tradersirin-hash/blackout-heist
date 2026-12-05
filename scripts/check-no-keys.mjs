// Fails if a Sepolia test key, or the development-only demo wallet, ends up somewhere public.
//
//   node scripts/check-no-keys.mjs --dist web/dist   the built site (runs after every web build)
//   node scripts/check-no-keys.mjs --repo            every file git tracks, or would add
//
// Keys are read from the local key folder (HEIST_DEV_KEY_DIR, else ~/.secrets/blackout-heist)
// and compared in memory; they are never printed. Where there is no key folder, as in CI,
// the site is still checked for the demo wallet's code.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const distArg = args.includes('--dist') ? args[args.indexOf('--dist') + 1] : undefined;
const checkRepo = args.includes('--repo');
if (!distArg && !checkRepo) {
  console.error('Usage: node scripts/check-no-keys.mjs [--dist <dir>] [--repo]');
  process.exit(2);
}

// Strings that only the demo wallet and its director contain (src/devwallet.ts,
// src/director.ts, demo-wallet.ts).
const DEMO_WALLET_MARKERS = ['/__demo-wallet', 'x-demo-wallet', 'HEIST_DEMO_WALLET', 'installDevWallet', 'Demo wallet', 'player.key', 'sepolia.key', '__heistDirector', 'runDirector'];

function loadSecrets() {
  const dir = process.env.HEIST_DEV_KEY_DIR ?? join(homedir(), '.secrets', 'blackout-heist');
  const secrets = [];
  if (!existsSync(dir)) return { secrets, found: false };
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (!statSync(file).isFile()) continue;
    for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      for (const m of line.matchAll(/(?:0x)?([0-9a-fA-F]{64})(?![0-9a-fA-F])/g)) secrets.push({ name, value: m[1].toLowerCase() });
      const words = line.toLowerCase().split(/\s+/);
      if ([12, 15, 18, 21, 24].includes(words.length) && words.every((w) => /^[a-z]+$/.test(w))) secrets.push({ name, value: words.join(' ') });
    }
  }
  return { secrets, found: true };
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function repoFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repo, encoding: 'utf8' });
  return out.split('\0').filter(Boolean).map((f) => join(repo, f)).filter((f) => existsSync(f) && statSync(f).isFile());
}

const { secrets, found } = loadSecrets();
const problems = [];

function scan(files, { markers }) {
  for (const file of files) {
    if (statSync(file).size > 64 * 1024 * 1024) continue;
    const text = readFileSync(file).toString('latin1');
    const lower = text.toLowerCase();
    const where = relative(repo, file).replaceAll('\\', '/');
    for (const s of secrets) {
      if (lower.includes(s.value)) problems.push(`${where} contains the key from ${s.name}`);
    }
    if (markers) {
      for (const m of DEMO_WALLET_MARKERS) {
        if (text.includes(m)) problems.push(`${where} contains demo wallet code ("${m}")`);
      }
    }
  }
  return files.length;
}

const keys = `${secrets.length} key${secrets.length === 1 ? '' : 's'} from the local key folder`;
if (checkRepo) {
  const n = scan(repoFiles(), { markers: false });
  console.log(`check-no-keys: repository, ${n} files ${found ? `checked for ${keys}` : 'not checked: there is no local key folder'}.`);
}
if (distArg) {
  const dist = resolve(process.cwd(), distArg);
  if (existsSync(dist)) {
    const n = scan(walk(dist), { markers: true });
    const what = found ? `${keys} and for the demo wallet code` : 'the demo wallet code (there is no local key folder)';
    console.log(`check-no-keys: ${relative(repo, dist).replaceAll('\\', '/')}, ${n} files checked for ${what}.`);
  } else if (!checkRepo) {
    problems.push(`${distArg} does not exist; build the site first`);
  }
}

if (problems.length) {
  for (const p of problems) console.error(`check-no-keys: FAIL ${p}`);
  process.exit(1);
}
