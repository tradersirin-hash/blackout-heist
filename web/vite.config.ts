import { defineConfig } from 'vite';
import { demoWallet } from './demo-wallet.ts';

// Served from GitHub Pages under /blackout-heist/, so every asset path is relative.
export default defineConfig({
  base: './',
  // Development only: a wallet backed by Sepolia test keys outside the repository,
  // so the game can be played on localhost without a wallet extension (npm run demo,
  // or ?devwallet=player and ?devwallet=curator). It never takes part in a build.
  plugins: [demoWallet()],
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
});
