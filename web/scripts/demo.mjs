// npm run demo: the game on http://127.0.0.1:5173 with the demo wallet, for recording
// or rehearsing without a wallet extension. The Sepolia test key stays in this dev
// server process (demo-wallet.ts); it never reaches the page and is never built.
//
//   npm run demo                 the player's key (player.key in the key folder)
//   npm run demo -- curator      the curator's key (sepolia.key), to open a duel
//   npm run demo -- --no-open    do not open the default browser
//   npm run demo -- --director   the page plays a short heist, one step per press of N
//                                (src/director.ts); you confirm in the demo wallet. Each
//                                take's timeline goes to video/takes/, for captions

import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const args = process.argv.slice(2);
const role = args.find((a) => !a.startsWith('--')) ?? 'player';
if (role !== 'player' && role !== 'curator') {
  console.error(`Unknown wallet "${role}": use player or curator.`);
  process.exit(1);
}
process.env.HEIST_DEMO_WALLET = role;
if (args.includes('--director')) process.env.HEIST_DIRECTOR = '1';

const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({
  root,
  configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  server: { host: '127.0.0.1', port: 5173, open: !args.includes('--no-open') },
});
await server.listen();
server.printUrls();
console.log('  Demo wallet: a Sepolia test key, on this computer only. Ctrl+C stops the server.\n');
