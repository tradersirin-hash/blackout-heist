# Blackout Heist: build plan

Target: Zama Developer Program Mainnet Season 5, special bounty "confidential gaming".
Form: https://forms.zama.org/zama-developer-program-mainnet-season-5-confidential-gaming
Deadline: 14 December 2026, 23:59 AoE = **15 December 14:59 Türkiye time**. Everything ready by the evening of 14 December (TR); freeze on 13 December.
Rewards: 5,000 cUSDT, up to 3 winners (2,500 / 1,500 / 1,000), may be adjusted by quality. cUSDT on Ethereum mainnet is Zama's confidential wrapper of USDT (registry entry `CONFIDENTIAL_USDT`, 0xAe0207C757Aa2B4019Ad96edD0092ddc63EF0c50), so it can be unwrapped to USDT.

The folder is called `zama-heist` locally only. The project name and the public repository must not contain "Zama" (form rule).

## 1. What the form asks for (read 4 December, all six pages, nothing filled in)

- **Challenge:** the best onchain game where confidentiality or verifiable fairness unlocks something that is not possible today, with the Zama Protocol as the confidentiality layer.
- **Objective (page 2):** a game that only works because its state stays encrypted and that people want to play; polished, intuitive frontend that makes confidentiality feel effortless.
- **Capabilities they look for:** Zama Protocol as the confidentiality layer; a clean frontend that walks the player through; hidden state stays encrypted onchain; only the right players can decrypt what concerns them; where chance is involved, onchain randomness with verifiable outcomes; extras for gameplay, accessibility, replayability.
- **Requirements:** functioning game on Sepolia; ERC-7984 confidential tokens "where applicable"; a game that could not exist on a transparent chain; contract + frontend; clear documentation; 3-minute video (real person, no generated voice or video); a thread or article on X.
- **Judging:** gameplay and UX, confidentiality design (what stays encrypted and does it matter), fairness (onchain randomness, verifiable outcome), functionality (end to end on Sepolia, a full round can be played and verified), demo quality, code quality (clean, tested, documented).
- **Submission rules (page 3):** one submission per email, cannot be edited; the email should match the one used to request an API key (no key is needed for Sepolia; use the same email everywhere); no "Zama" in the project name; show this disclaimer in the app and README: "This project is not audited, endorsed or operated by Zama. Use at your own risk."
- **Form fields (pages 4–5):** email, GitHub profile, X profile (required), LinkedIn and team (optional); project name, description, contract repo link, frontend repo link (same repo twice is fine), demo website, video link (X preferred, else YouTube or Loom only), X post link (tag @zama and #ZamaDeveloperProgram; a single post, thread, article or the video itself), optional feedback, leaderboard consent, a CAPTCHA, and an optional marketing-email checkbox.
- **No KYC, country, wallet or payout rule appears on the form or the linked pages.** Zama's legal page has no developer-program terms; the "Reward Campaign Rules" there cover Zama App vault rewards only.

## 2. The game

**Blackout Heist.** The power is out at the museum. Four guards stand somewhere in the dark, one in each wing, with flashlights that reach three cells. Where they stand is encrypted onchain. The thief has three nights.

- **A night:** the thief draws a path from the entrance through the museum and sends it. The contract computes, on the encrypted guard posts, the first step at which a flashlight caught them, or "never". Only the thief can decrypt it. If they were never seen, the paintings on the path are theirs.
- **Learning:** being caught at step 9 says "something sees cell 9, and nothing saw steps 0 to 8". The browser keeps every guard layout that agrees with what the thief has learned (16^4 = 65,536 to start) and shades the floor with the chance of being seen. No secret is needed for this: only public paths and the thief's own decrypted results.
- **End:** after the third night the posts and results become publicly decryptable. Anyone can submit the relayer's answer; the contract checks the KMS signatures, replays every night in the clear against the opened posts, and puts the loot on the leaderboard.
- **Solo:** the guards are placed with `FHE.randEuint8(16)`; nobody, including the deployer, knows where they are.
- **Duel:** a curator places the four guards as encrypted input and invites a thief (or anyone). The curator can decrypt their own guards and every night's alarm; the thief cannot see the guards.

**Why it cannot exist on a transparent chain:** the whole game is the hidden guard layout. On a public chain the layout is in storage for anyone to read, and a commit-reveal scheme would need the curator (or a server) to come back after every night to say whether the thief was seen, which lets them lie or stall and cannot work for a solo game with nobody behind the guards. Here the chain itself answers each night on encrypted data, and only the thief learns the answer.

**What is encrypted and who can read it:**

| Value | Type | Thief | Curator (duel) | Everyone |
|---|---|---|---|---|
| Guard post per wing | euint8 | no | yes | after the game |
| First seen step per night | euint8 | yes | yes | after the game |
| Paintings taken, loot | euint16 | yes | yes | after the game |
| Paths | bytes | public | public | public |

## 3. How a night is computed (and why it is cheap)

For each wing the contract builds, in the clear, a 128-bit table whose byte k is the first step at which a guard on post k would see the path (255 if never). Reading the guard's byte is one encrypted shift by `post * 8`. The alarm is the minimum of the four wings. Loot is added with `select` only if the thief was never seen. Measured on the local FHE mock (`npm run test:contracts`): **worst night 2.49M HCU of the 20M limit, depth 1.09M of 5M; about 0.6M gas.** The cost does not grow with path length.

## 4. Build

- `game/`: plain TypeScript engine (museum, rules, inference), run by Node's own type stripping and bundled by the web app. Line-of-sight is copied from Sightlines (prior work, see README).
- `scripts/gen-museum.ts` writes `contracts/MuseumData.sol` from the same floor plan; a test checks the contract's tables against the engine on 25 random walks.
- `contracts/BlackoutHeist.sol`: solo, duel, nights, reveal with `FHE.checkSignatures`, replay in the clear, leaderboard.
- `web/`: static Vite app with `@zama-fhe/sdk` (decrypt with an EIP-712 permit; encrypt for duel guards), hosted on GitHub Pages.
- Toolchain follows Zama's Hardhat template: hardhat 2.29, @fhevm/solidity 0.11.1, @fhevm/hardhat-plugin 0.4.2. Packages installed with `--ignore-scripts --before=2026-11-20`.

## 5. Timeline

| Date | Milestone |
|---|---|
| 4 Dec | Form read; game designed; contract and engine written; 6 mock tests pass (done). |
| 4 Dec | Spike on Sepolia done: contract 0xAd99D3Dd5246b9ED495BcE6ac21d09948872DEAb; full solo games from the CLI and the web app, and a full duel from the web app (browser encryption, user decryption, public decryption and on-chain reveal). |
| by 10 Dec | Web app playable end to end on Sepolia (solo); duel playable. |
| by 12 Dec | Polish: onboarding, sound-free animations, mobile layout, README, docs, tests. GitHub Pages live (founder steps 3–4). |
| 13 Dec | Freeze. Shot list and plain facts for the X thread handed over. |
| 13–14 Dec | Founder records the video and posts the X thread. |
| 15 Dec morning TR | Founder submits the form. |

## 6. Risks

- **Relayer latency on Sepolia.** Measured: one block (7–30 s) plus 2.6–8.6 s until the result decrypts; 14–40 s from click to result. Public RPC nodes lag behind each other: reads are pinned to the block of the last write and decryptions retry.
- **GitHub Pages has no COOP/COEP headers,** so the FHE WASM runs single-threaded. Solo play only decrypts; duel encryption is four 8-bit values. Measured on a local server that copies Pages (subpath, no COOP/COEP): encrypting the duel guards takes 16 s the first time and 13.6 s after (8.5 s with isolation); the leaderboard and game pages load without errors. Acceptable.
- **Judges need Sepolia ETH.** Gas is almost free on Sepolia today (about 0.000002 gwei); document a faucet in the README.
- **The SDK moves fast** (@zama-fhe/sdk 3.9 on 3 Dec). Pin 3.8.0 (published 16 Nov).
- **Map balance.** Measured 4 December (`npm run stats`): each painting is 25–50% safe on the first night, the crown 42%. The crown is the best first-night target (expected 415 against 295 for the next plan), and the real choices come on nights 2 and 3. A careful scripted thief scores 797 of 3,000 on average over 60 random layouts, best 1,900, empty-handed in 17%. Kept as is: changing the floor plan means redeploying and resetting the leaderboard for little gain.

## 7. Prior work and reuse

The line-of-sight code (`game/grid.ts`, `game/visibility.ts`) is copied from Sightlines, a Reddit game by the same author entered in another hackathon. Disclose it in the README and the submission notes.

## 8. Decided, and later

- Loot as an ERC-7984 confidential token: decided against on 5 Dec. The reveal publishes the loot for verifiability, so a confidential token would hide nothing (README, "Why loot is not a confidential token"). The meaningful use, a duel with hidden ERC-7984 stakes, is left for later.
- A replay viewer for revealed games: shipped on 5 Dec ("Replay the nights", the on-chain record).
- Later: a daily museum (new floor plan per day).
