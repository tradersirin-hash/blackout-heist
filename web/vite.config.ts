import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vite';

// Served from GitHub Pages under /blackout-heist/, so every asset path is relative.
export default defineConfig(({ command }) => {
  // Development only: Sepolia test keys outside the repository let the game be
  // played on localhost without a wallet extension (?devwallet=player or =curator).
  const dir = process.env.HEIST_DEV_KEY_DIR ?? join(homedir(), '.secrets', 'blackout-heist');
  const key = (name: string) => {
    const file = join(dir, name);
    return command === 'serve' && existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  };
  const devKeys = { player: key('player.key'), curator: key('sepolia.key') };
  return {
    base: './',
    define: { __DEV_KEYS__: JSON.stringify(devKeys) },
    server: {
      fs: { allow: ['..'] },
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    },
    build: {
      target: 'es2022',
      chunkSizeWarningLimit: 4096,
    },
    worker: { format: 'es' },
  };
});
