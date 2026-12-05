import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { loadGame, publicOpen } from "../tasks/heist";

type Game = Awaited<ReturnType<typeof loadGame>>;
type Heist = Awaited<ReturnType<typeof deploy>>;

const NEVER = 255n;
const HCU_LIMIT = 20_000_000;
const HCU_DEPTH_LIMIT = 5_000_000;

async function deploy() {
  const factory = await ethers.getContractFactory("BlackoutHeist");
  const heist = await factory.deploy();
  return heist;
}

function hex(path: readonly number[]): string {
  return ethers.hexlify(Uint8Array.from(path));
}

/** A random walk from the entrance, deterministic for a seed. */
function randomWalk(game: Game, seed: number, steps: number): number[] {
  const m = game.museum.BLACKOUT;
  const w = m.grid.width;
  let s = seed >>> 0;
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const path = [m.entrance];
  for (let i = 0; i < steps; i++) {
    const c = path[path.length - 1]!;
    const x = c % w;
    const options = [c - w, c + w, x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1].filter((n) =>
      game.museum.isWalkable(m, n),
    );
    path.push(options[Math.floor(rnd() * options.length)]!);
  }
  return path;
}

/** Shortest path between two cells (for readable tests). */
function route(game: Game, from: number, to: number): number[] {
  const m = game.museum.BLACKOUT;
  const w = m.grid.width;
  const prev = new Map<number, number>([[from, from]]);
  const queue = [from];
  while (queue.length && !prev.has(to)) {
    const c = queue.shift()!;
    const x = c % w;
    for (const n of [c - w, c + w, x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1]) {
      if (!prev.has(n) && game.museum.isWalkable(m, n)) {
        prev.set(n, c);
        queue.push(n);
      }
    }
  }
  const path = [to];
  while (path[0] !== from) path.unshift(prev.get(path[0]!)!);
  return path;
}

async function gameIdFrom(heist: Heist, tx: Promise<any>, event: string): Promise<bigint> {
  const rc = await (await tx).wait();
  const ev = rc!.logs.map((l: any) => heist.interface.parseLog(l)).find((e: any) => e?.name === event);
  return ev!.args.gameId as bigint;
}

/** Open a game's nine reveal handles, as anyone would after the last night. */
async function openAll(heist: Heist, gameId: bigint): Promise<{ cleartexts: string; proof: string }> {
  return publicOpen({ fhevm, ethers }, [...(await heist.revealHandles(gameId))]);
}

describe("BlackoutHeist", function () {
  let game: Game;
  let masks: bigint[];
  let thief: HardhatEthersSigner;
  let curator: HardhatEthersSigner;
  let stranger: HardhatEthersSigner;
  let heist: Heist;
  let address: string;

  before(async function () {
    if (!fhevm.isMock) this.skip();
    game = await loadGame();
    masks = game.museum.watchMasks(game.museum.BLACKOUT);
    [thief, curator, stranger] = await ethers.getSigners();
  });

  beforeEach(async function () {
    heist = await deploy();
    address = await heist.getAddress();
  });

  describe("plan", function () {
    it("builds the same first-seen tables as the game engine", async function () {
      for (let seed = 1; seed <= 25; seed++) {
        const path = randomWalk(game, seed, 5 + (seed * 7) % 59);
        const [tables, onPath] = await heist.plan(hex(path));
        const expected = game.heist.firstSeenTables(masks, path);
        expect(tables.map((t: bigint) => t)).to.deep.equal(expected);
        expect(Number(onPath)).to.equal(game.heist.paintingsOnPath(game.museum.BLACKOUT, path));
      }
    });

    it("rejects paths that leave the floor, jump or run too long", async function () {
      const m = game.museum.BLACKOUT;
      const w = m.grid.width;
      await expect(heist.plan(hex([]))).to.be.revertedWithCustomError(heist, "BadPath");
      await expect(heist.plan(hex([m.entrance - w]))).to.be.revertedWithCustomError(heist, "BadPath");
      await expect(heist.plan(hex([m.entrance, m.entrance - 2 * w]))).to.be.revertedWithCustomError(heist, "BadPath");
      await expect(heist.plan(hex([m.entrance, m.entrance + 1]))).to.be.revertedWithCustomError(heist, "BadPath");
      const long = randomWalk(game, 99, 64);
      await expect(heist.plan(hex(long))).to.be.revertedWithCustomError(heist, "BadPath");
      await heist.plan(hex(long.slice(0, 64)));
    });
  });

  describe("solo", function () {
    it("plays three nights, lets only the thief decrypt, then reveals and replays", async function () {
      const m = game.museum.BLACKOUT;
      const gameId = await gameIdFrom(heist, heist.connect(thief).startSolo(), "GameStarted");
      const crown = m.paintings[8]!.cell;
      const paintingTwo = m.paintings[1]!.cell;
      const nights = [route(game, m.entrance, crown), route(game, m.entrance, paintingTwo), randomWalk(game, 7, 40)];

      for (let n = 0; n < 3; n++) {
        const rc = await (await heist.connect(thief).sneak(gameId, hex(nights[n]!))).wait();
        const hcu = fhevm.computeTransactionHCU(rc!);
        console.log(`      night ${n + 1}: ${nights[n]!.length - 1} steps, gas ${rc!.gasUsed}, HCU ${hcu.globalHCU} (depth ${hcu.maxHCUDepth})`);
        expect(hcu.globalHCU).to.be.lessThan(HCU_LIMIT);
        expect(hcu.maxHCUDepth).to.be.lessThan(HCU_DEPTH_LIMIT);
      }

      const handles = await heist.nightHandles(gameId);
      const spotted = [];
      for (let n = 0; n < 3; n++) {
        spotted.push(await fhevm.userDecryptEuint(FhevmType.euint8, handles.spotted[n]!, address, thief));
      }
      const loot = await fhevm.userDecryptEuint(FhevmType.euint16, handles.loot, address, thief);

      // A stranger is not allowed to decrypt the thief's results.
      let refused = false;
      try {
        await fhevm.userDecryptEuint(FhevmType.euint8, handles.spotted[0]!, address, stranger);
      } catch {
        refused = true;
      }
      expect(refused).to.equal(true);

      const info = await heist.gameInfo(gameId);
      expect(info.stage).to.equal(3n); // Ended

      const pub = await openAll(heist, gameId);
      await expect(heist.connect(stranger).reveal(gameId, pub.cleartexts, pub.proof)).to.emit(
        heist,
        "GameRevealed",
      );
      const r = await heist.revealed(gameId);
      const posts = r.posts.map(Number);
      for (const p of posts) expect(p).to.be.within(0, 15);

      // The engine, given the opened posts, agrees with every encrypted night.
      let stolen = 0;
      for (let n = 0; n < 3; n++) {
        const res = game.heist.playNight(m, masks, nights[n]!, posts);
        expect(BigInt(res.spotted)).to.equal(spotted[n]);
        if (res.spotted === Number(NEVER)) stolen |= res.taken;
      }
      expect(Number(r.loot)).to.equal(game.heist.lootOf(m, stolen));
      expect(r.loot).to.equal(loot);

      const board = await heist.leaderboard();
      expect(board.length).to.equal(1);
      expect(board[0]!.gameId).to.equal(gameId);
    });

    it("refuses a fourth night, other players and an early reveal", async function () {
      const m = game.museum.BLACKOUT;
      const gameId = await gameIdFrom(heist, heist.connect(thief).startSolo(), "GameStarted");
      const path = hex([m.entrance, m.entrance - m.grid.width]);
      await expect(heist.connect(stranger).sneak(gameId, path)).to.be.revertedWithCustomError(heist, "NotYourGame");
      await expect(heist.reveal(gameId, "0x", "0x")).to.be.revertedWithCustomError(heist, "WrongStage");
      for (let n = 0; n < 3; n++) await (await heist.connect(thief).sneak(gameId, path)).wait();
      await expect(heist.connect(thief).sneak(gameId, path)).to.be.revertedWithCustomError(heist, "WrongStage");
      await expect(heist.sneak(999, path)).to.be.revertedWithCustomError(heist, "NoSuchGame");
    });

    it("keeps the guards closed until the last night and refuses changed results", async function () {
      const m = game.museum.BLACKOUT;
      const gameId = await gameIdFrom(heist, heist.connect(thief).startSolo(), "GameStarted");
      const path = hex(route(game, m.entrance, m.paintings[8]!.cell));

      // Nobody can open the guards in the middle of a game, and the thief cannot read them at all.
      for (let n = 0; n < 2; n++) await (await heist.connect(thief).sneak(gameId, path)).wait();
      let early = false;
      try {
        await fhevm.publicDecrypt(await heist.revealHandles(gameId));
      } catch {
        early = true;
      }
      expect(early).to.equal(true);
      let peeked = false;
      try {
        await fhevm.userDecryptEuint(FhevmType.euint8, (await heist.postHandles(gameId))[0]!, address, thief);
      } catch {
        peeked = true;
      }
      expect(peeked).to.equal(true);

      // After the last night anyone can open them, but only with the values the KMS signed.
      await (await heist.connect(thief).sneak(gameId, path)).wait();
      const { cleartexts, proof } = await openAll(heist, gameId);
      const words = ethers.getBytes(cleartexts);
      const forged = Uint8Array.from(words);
      forged[31] = (forged[31]! + 1) % 16; // move the north-west guard by one post
      await expect(heist.connect(stranger).reveal(gameId, forged, proof)).to.be.reverted;
      await expect(heist.connect(stranger).reveal(gameId, words, proof)).to.emit(heist, "GameRevealed");
      await expect(heist.connect(stranger).reveal(gameId, words, proof)).to.be.revertedWithCustomError(
        heist,
        "WrongStage",
      );
    });
  });

  describe("duel", function () {
    it("scores a curator's encrypted guards exactly like the engine", async function () {
      const m = game.museum.BLACKOUT;
      const posts = [3, 12, 0, 9];
      const input = fhevm.createEncryptedInput(address, curator.address);
      for (const p of posts) input.add8(p);
      const enc = await input.encrypt();
      const gameId = await gameIdFrom(
        heist,
        heist.connect(curator).openDuel([enc.handles[0]!, enc.handles[1]!, enc.handles[2]!, enc.handles[3]!], enc.inputProof, thief.address),
        "DuelOpened",
      );
      await expect(heist.connect(stranger).joinDuel(gameId)).to.be.revertedWithCustomError(heist, "NotInvited");
      await (await heist.connect(thief).joinDuel(gameId)).wait();

      // The curator can always read their own guards; the thief cannot.
      const postHandles = await heist.postHandles(gameId);
      expect(await fhevm.userDecryptEuint(FhevmType.euint8, postHandles[1]!, address, curator)).to.equal(12n);
      let refused = false;
      try {
        await fhevm.userDecryptEuint(FhevmType.euint8, postHandles[1]!, address, thief);
      } catch {
        refused = true;
      }
      expect(refused).to.equal(true);

      let stolen = 0;
      for (let n = 0; n < 3; n++) {
        const target = m.paintings[[0, 3, 5][n]!]!.cell;
        const path = route(game, m.entrance, target);
        await (await heist.connect(thief).sneak(gameId, hex(path))).wait();
        const handles = await heist.nightHandles(gameId);
        const expected = game.heist.playNight(m, masks, path, posts);
        const got = await fhevm.userDecryptEuint(FhevmType.euint8, handles.spotted[n]!, address, thief);
        expect(got).to.equal(BigInt(expected.spotted));
        // The curator sees the same alarm.
        expect(await fhevm.userDecryptEuint(FhevmType.euint8, handles.spotted[n]!, address, curator)).to.equal(got);
        if (expected.spotted === 255) stolen |= expected.taken;
      }
      const handles = await heist.nightHandles(gameId);
      expect(await fhevm.userDecryptEuint(FhevmType.euint16, handles.loot, address, thief)).to.equal(
        BigInt(game.heist.lootOf(m, stolen)),
      );
    });

    it("never lets the curator play the thief, reveals repeated nights, and keeps duels off the solo leaderboard", async function () {
      const m = game.museum.BLACKOUT;
      const input = fhevm.createEncryptedInput(address, curator.address);
      for (const p of [1, 2, 3, 4]) input.add8(p);
      const enc = await input.encrypt();
      const posts = [enc.handles[0]!, enc.handles[1]!, enc.handles[2]!, enc.handles[3]!] as const;
      await expect(heist.connect(curator).openDuel(posts, enc.inputProof, curator.address)).to.be.revertedWithCustomError(
        heist,
        "CuratorCannotSteal",
      );

      // Open to anyone: the curator still cannot take the thief's seat.
      const gameId = await gameIdFrom(heist, heist.connect(curator).openDuel(posts, enc.inputProof, ethers.ZeroAddress), "DuelOpened");
      // One step and back out, three times: no painting, and the same answer every night.
      const path = hex([m.entrance, m.entrance - m.grid.width]);
      await expect(heist.connect(curator).joinDuel(gameId)).to.be.revertedWithCustomError(heist, "CuratorCannotSteal");
      await expect(heist.connect(stranger).sneak(gameId, path)).to.be.revertedWithCustomError(heist, "WrongStage");
      await (await heist.connect(stranger).joinDuel(gameId)).wait();
      await expect(heist.connect(thief).joinDuel(gameId)).to.be.revertedWithCustomError(heist, "WrongStage");
      await expect(heist.connect(curator).sneak(gameId, path)).to.be.revertedWithCustomError(heist, "NotYourGame");

      for (let n = 0; n < 3; n++) await (await heist.connect(stranger).sneak(gameId, path)).wait();
      const handles = await heist.revealHandles(gameId);
      expect(new Set(handles).size).to.be.lessThan(handles.length); // repeated handles still reveal
      const { cleartexts, proof } = await openAll(heist, gameId);
      await expect(heist.reveal(gameId, cleartexts, proof)).to.emit(heist, "GameRevealed");
      expect((await heist.revealed(gameId)).posts.map(Number)).to.deep.equal([1, 2, 3, 4]);
      expect(await heist.leaderboard()).to.have.length(0);
    });
  });

  describe("cost", function () {
    it("stays well inside the HCU limits on the most expensive night", async function () {
      // A long walk that passes many posts and several paintings.
      const m = game.museum.BLACKOUT;
      let worst = { hcu: 0, depth: 0 };
      for (const seed of [3, 11, 42]) {
        const gameId = await gameIdFrom(heist, heist.connect(thief).startSolo(), "GameStarted");
        const p = m.paintings;
        const path = [
          ...route(game, m.entrance, p[2]!.cell),
          ...route(game, p[2]!.cell, p[6]!.cell).slice(1),
          ...route(game, p[6]!.cell, p[8]!.cell).slice(1),
        ];
        const walk = path.length <= 64 ? path : randomWalk(game, seed, 63);
        const rc = await (await heist.connect(thief).sneak(gameId, hex(walk))).wait();
        const hcu = fhevm.computeTransactionHCU(rc!);
        worst = { hcu: Math.max(worst.hcu, hcu.globalHCU), depth: Math.max(worst.depth, hcu.maxHCUDepth) };
      }
      console.log(`      worst night: HCU ${worst.hcu} of ${HCU_LIMIT}, depth ${worst.depth} of ${HCU_DEPTH_LIMIT}`);
      expect(worst.hcu).to.be.lessThan(HCU_LIMIT / 2);
      expect(worst.depth).to.be.lessThan(HCU_DEPTH_LIMIT / 2);
    });
  });
});
