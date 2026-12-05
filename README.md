# Blackout Heist

A museum heist in the dark. Four guards stand somewhere in the museum, one per wing, and where they stand is encrypted on-chain with fully homomorphic encryption (FHE). Nobody can read it: not the thief, not the chain. You get three nights to steal what you can.

> This project is not audited, endorsed or operated by Zama. Use at your own risk.

**Play:** https://tradersirin-hash.github.io/blackout-heist/ on Sepolia, with any browser wallet and a little Sepolia ETH from a [faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia). The practice mode needs no wallet.

## How a game goes

1. **Start a heist.** In solo mode the contract places the four guards with on-chain encrypted randomness. In a duel, a curator places them as encrypted input and invites a thief.
2. **Plan a night.** Draw a path from the entrance through the dark museum. Paintings on your path are yours if nobody sees you. Guards' flashlights reach three cells and stop at walls and statues; glass cases block your feet, not their light.
3. **Sneak.** The contract checks your path against the encrypted guard posts and stores the first step at which a flashlight caught you, still encrypted. Only you can decrypt it.
4. **Learn.** "Seen at step 9" means something watches step 9 and nothing saw steps 0 to 8. The app keeps every guard layout that agrees with what you have learned and shades the floor with the chance of being seen.
5. **Reveal.** After the third night the guard posts and results become publicly decryptable. Anyone can submit the decryption with its KMS proof; the contract checks the signatures, replays every night in the clear against the opened posts, and puts your loot on the leaderboard.

## Why this needs encrypted state

The game is the hidden guard layout. On a transparent chain the layout sits in storage for anyone to read. A commit-reveal scheme would need the curator, or a server, to come back after every night and say whether the thief was seen; they could lie or stall, and a solo game has nobody behind the guards at all. Here the chain answers each night on encrypted data, and only the thief learns the answer.

| Value | Type | Thief | Curator (duel) | Everyone |
|---|---|---|---|---|
| Guard post per wing | `euint8` | no | yes | after the game |
| First step seen, per night | `euint8` | yes | yes | after the game |
| Paintings taken, loot | `euint16` | yes | yes | after the game |
| Paths walked | `bytes` | public | public | public |

### Why loot is not a confidential token

Loot stays an encrypted counter in the contract and is not minted as an ERC-7984 confidential token, on purpose. The secret in this game only has to last until the lights come on: at the reveal the guard posts, the alarms and the loot are all opened so that anyone can check the result, and the leaderboard is public. A confidential token would wrap a number the reveal publishes anyway, and it would add approvals and transfers without hiding anything.

A confidential token would protect something real in a duel with a hidden wager, where both players stake an amount the other never sees and the winner takes both stakes. That needs its own win rules and a test token, so it is left for later.

## How a night is computed

For each wing the contract builds, in the clear, a 128-bit table whose byte *k* is the first step at which a guard on post *k* would see the path (255 if never). Reading the guard's byte is a single encrypted shift by `post × 8`; the alarm is the minimum over the four wings. Loot is added with an encrypted `select` only if the thief was never seen.

The cost does not depend on the path length. On the local FHE mock the most expensive night uses **2.49M HCU** of the 20M per-transaction limit (depth 1.09M of 5M) and about 0.6M gas.

```mermaid
sequenceDiagram
    participant T as Thief's browser
    participant C as BlackoutHeist on Sepolia
    participant Z as FHE coprocessors, relayer and KMS
    participant A as Anyone
    T->>C: sneak(game, path): the path is public
    Note over C: four first-seen tables, built in the clear<br/>alarm = min over wings of shr(table, post x 8)<br/>loot grows by select(alarm == never, paintings)
    C-->>Z: encrypted operations on the guard handles
    Note over Z: compute on the ciphertexts
    T->>Z: user decryption, signed with an EIP-712 permit
    Z-->>T: "seen at step 9", readable by the thief only (ACL)
    Note over T: drop the guard layouts that disagree, redraw the danger map
    Note over C: after night 3 the posts, alarms and loot become publicly decryptable
    A->>Z: public decryption of 9 values
    Z-->>A: clear values and a KMS proof
    A->>C: reveal(game, values, proof)
    Note over C: FHE.checkSignatures, replay every night in the clear,<br/>revert on any mismatch, record the loot
```

## Check a game yourself

Every revealed game can be checked without trusting this website. The Leaderboard page lists the newest games, solo and duel, and each one opens without a wallet.

- **On-chain record.** A game's page lists its transactions on Etherscan: the start (four guards from `FHE.randEuint8`, or the curator's encrypted input), each night with its public path, and the reveal with its KMS proof.
- **The contract's replay.** `reveal` refuses the decrypted values unless replaying the three public paths against the opened posts gives the same alarms, paintings and loot.
- **The browser's replay.** "Replay the nights" walks each night again with the lights on, and the results card replays every night in the browser with the same engine (`game/heist.ts`) and marks it ✓ or ✗.

## On Sepolia

Contract: [`0xAd99D3Dd5246b9ED495BcE6ac21d09948872DEAb`](https://sepolia.etherscan.io/address/0xAd99D3Dd5246b9ED495BcE6ac21d09948872DEAb). Measured on 4 December 2026, with full games played both from the command line and from the web app (solo and duel):

| Step | Gas | Time |
|---|---|---|
| Start a solo heist (four encrypted random guards) | 1.96–2.06M | one block |
| Open a duel (guards encrypted in the browser: 8.5 s with cross-origin isolation, 13.6 s without it, as on GitHub Pages) | 2.26M | one block |
| Join a duel | 0.68M | one block |
| A night | 0.55–1.58M | one block, then 2.6–8.6 s until the thief can decrypt the result |
| The last night (also opens the game for public decryption) | 1.83–2.65M | as above |
| Reveal: KMS proof checked on-chain, every night replayed | 0.83–1.10M | public decryption of 9 values in 3.5–4.6 s, then one block |

From a click on "Sneak in" to the result on screen took 14–40 s, most of it waiting for the block.

## Repository

| Path | What it is |
|---|---|
| `contracts/BlackoutHeist.sol` | Solo and duel games, nights, reveal with `FHE.checkSignatures`, replay, leaderboard |
| `contracts/MuseumData.sol` | The public floor plan, generated from `game/museum.ts` |
| `game/` | The game engine in plain TypeScript: museum, rules, inference, route planner, and their tests |
| `scripts/` | Floor plan generator, balance statistics, key helper, key leak check |
| `tasks/heist.ts` | Hardhat tasks: deploy, and a full game end to end with timings |
| `test/` | Contract tests on the FHE mock, cross-checked against the engine |
| `web/` | The game in the browser: Vite, viem and the Zama SDK (`@zama-fhe/sdk`), and the dev server's demo wallet |

## Run it

Node 22.18 or newer.

```bash
npm install --ignore-scripts
npm test                 # key leak check, 10 engine tests, then 8 contract tests on the FHE mock
npm run stats            # how risky each painting is, and how a careful thief scores
npm run gen:museum       # regenerate contracts/MuseumData.sol after editing the floor plan
```

The web app:

```bash
cd web
npm install --ignore-scripts
npm run dev              # http://localhost:5173; practice mode needs no wallet
npm run demo             # the same, on 127.0.0.1, with a demo wallet (below)
npm run build            # static site in web/dist, then the key leak check
```

In the browser, results are decrypted with the Zama SDK: the first time, the player signs an EIP-712 permit so that only their address can read their results. Duel guards are encrypted in the browser before they are sent. The practice mode runs the same rules with guards placed by the browser, so players can learn the game without a wallet.

**Demo wallet.** For rehearsals and screen recordings without a wallet extension, `npm run demo` serves the game with a demo wallet that signs with a local Sepolia test key (`~/.secrets/blackout-heist/player.key`, or `npm run demo -- curator` for `sepolia.key`). The key stays in the dev server process (`web/demo-wallet.ts`) and never reaches the page. The page shows each connection, permit and transaction in a "Demo wallet" dialog and waits for Confirm. With `npm run demo -- --director`, the page also plays a short heist for a recording (`web/src/director.ts`), one step each time N is pressed, so the person recording only reads and confirms. The dev server answers only the page on this computer, and only sends calls to the BlackoutHeist contract. None of this is part of a build: every web build ends with `scripts/check-no-keys.mjs`, which fails if a local key or the demo wallet's code turns up in `web/dist`, and `npm test` runs the same key check over the repository.

Sepolia: `npm run key:new` creates a dedicated test key outside the repository and prints its address; fund it from a Sepolia faucet, then `npm run deploy:sepolia` and `npm run spike:sepolia`.

## Prior work

The line-of-sight engine (`game/grid.ts`, `game/visibility.ts`) is copied, unchanged apart from a header, from **Sightlines**, an earlier puzzle game by the same author about placing guards so their lanterns light a museum. Everything else here (the heist rules, the encrypted contract, the inference and the web app) is new for this project.

## License

Apache-2.0. The FHEVM libraries used here keep their own licenses.
