import { FhevmType } from "@fhevm/hardhat-plugin";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { task, types } from "hardhat/config";
import type { HardhatRuntimeEnvironment } from "hardhat/types";

// The game engine is plain ESM TypeScript (run by Node's own type stripping).
// Hardhat loads this file as CommonJS, so import it the native way.
const nativeImport = new Function("p", "return import(p)") as (p: string) => Promise<any>;
export function loadGame(): Promise<{
  museum: typeof import("../game/museum");
  heist: typeof import("../game/heist");
}> {
  const root = join(__dirname, "..", "game");
  return Promise.all([
    nativeImport(pathToFileURL(join(root, "museum.ts")).href),
    nativeImport(pathToFileURL(join(root, "heist.ts")).href),
  ]).then(([museum, heist]) => ({ museum, heist }));
}

/**
 * Publicly decrypt reveal handles. A repeated night, or a game that never passes a painting,
 * repeats a handle. The KMS signs one value per handle, in order, and the Zama SDK encodes them
 * that way; the plugin keys its clear values by handle, so its own encoding drops the repeats.
 * With repeats, the values are encoded here, one per handle.
 */
export async function publicOpen(
  { fhevm, ethers }: Pick<HardhatRuntimeEnvironment, "fhevm" | "ethers">,
  handles: readonly string[],
): Promise<{ cleartexts: string; proof: string }> {
  const pub = await fhevm.publicDecrypt([...handles]);
  if (new Set(handles).size === handles.length) return { cleartexts: pub.abiEncodedClearValues, proof: pub.decryptionProof };
  const values = handles.map((h) => {
    const v = pub.clearValues[h as `0x${string}`];
    if (v === undefined) throw new Error(`No clear value for ${h}`);
    return BigInt(v as bigint | number | boolean);
  });
  const cleartexts = ethers.AbiCoder.defaultAbiCoder().encode(handles.map(() => "uint256"), values);
  return { cleartexts, proof: pub.decryptionProof };
}

function deploymentFile(network: string): string {
  return join(__dirname, "..", "deployments", `${network}.json`);
}

export function deployedAddress(hre: HardhatRuntimeEnvironment): string {
  const file = deploymentFile(hre.network.name);
  if (!existsSync(file)) throw new Error(`No deployment for ${hre.network.name}; run heist:deploy first`);
  return JSON.parse(readFileSync(file, "utf8")).BlackoutHeist as string;
}

task("heist:address", "Print the deployer address (never the key)").setAction(async (_, hre) => {
  const [signer] = await hre.ethers.getSigners();
  if (!signer) throw new Error("No account configured for this network");
  const balance = await hre.ethers.provider.getBalance(signer.address);
  console.log(`deployer ${signer.address} on ${hre.network.name}: ${hre.ethers.formatEther(balance)} ETH`);
});

task("heist:deploy", "Deploy BlackoutHeist and record its address").setAction(async (_, hre) => {
  const [signer] = await hre.ethers.getSigners();
  const factory = await hre.ethers.getContractFactory("BlackoutHeist", signer);
  const t0 = Date.now();
  const contract = await factory.deploy();
  const receipt = await contract.deploymentTransaction()!.wait();
  const address = await contract.getAddress();
  mkdirSync(join(__dirname, "..", "deployments"), { recursive: true });
  writeFileSync(
    deploymentFile(hre.network.name),
    JSON.stringify(
      { BlackoutHeist: address, chainId: Number((await hre.ethers.provider.getNetwork()).chainId), block: receipt!.blockNumber },
      null,
      2,
    ) + "\n",
  );
  if (hre.network.name === "sepolia") {
    const header = "// Written by `npx hardhat heist:deploy --network sepolia`. Do not edit by hand.\n";
    const body = `export const DEPLOYMENT: { address: string | null; block: number } = { address: "${address}", block: ${receipt!.blockNumber} };\n`;
    writeFileSync(join(__dirname, "..", "web", "src", "deployment.ts"), header + body);
  }
  console.log(`BlackoutHeist ${address} (gas ${receipt!.gasUsed}, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
});

task("heist:spike", "Play a full solo game end to end and time each step")
  .addOptionalParam("game", "Continue this game id instead of starting one", 0, types.int)
  .setAction(async ({ game }: { game: number }, hre) => {
    const { ethers, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const [thief] = await ethers.getSigners();
    const address = deployedAddress(hre);
    const heist = await ethers.getContractAt("BlackoutHeist", address, thief);
    const { museum } = await loadGame();
    const m = museum.BLACKOUT;
    const w = m.grid.width;
    const at = (x: number, y: number) => y * w + x;
    const time = async <T>(label: string, f: () => Promise<T>, retries = 0): Promise<T> => {
      const t0 = Date.now();
      for (let attempt = 0; ; attempt++) {
        try {
          const out = await f();
          console.log(`${label}: ${((Date.now() - t0) / 1000).toFixed(1)} s${attempt ? ` (${attempt} retries)` : ""}`);
          return out;
        } catch (e) {
          if (attempt >= retries) throw e;
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    };

    let gameId = BigInt(game);
    if (!gameId) {
      const rc = await time("startSolo (tx mined)", async () => (await (await heist.startSolo()).wait())!);
      const ev = rc.logs.map((l) => heist.interface.parseLog(l)).find((e) => e?.name === "GameStarted");
      gameId = ev!.args.gameId as bigint;
      console.log(`game ${gameId}, gas ${rc.gasUsed}`);
    }

    // Three short nights up the central gallery, each a little further.
    const nights = [
      [at(8, 13), at(8, 12), at(8, 11), at(8, 10)],
      [at(8, 13), at(8, 12), at(8, 11), at(8, 10), at(8, 9), at(8, 8), at(9, 8), at(10, 8), at(11, 8)],
      [at(8, 13), at(8, 12), at(8, 11), at(8, 10), at(8, 9), at(8, 8), at(8, 7), at(8, 6), at(8, 5)],
    ];
    const info = await heist.gameInfo(gameId);
    for (let n = Number(info.nightsPlayed); n < 3; n++) {
      const path = ethers.hexlify(Uint8Array.from(nights[n]!));
      const rc = await time(`night ${n + 1} sneak (tx mined)`, async () => (await (await heist.sneak(gameId, path)).wait())!);
      console.log(`  gas ${rc.gasUsed}`);
      if (fhevm.isMock) {
        const hcu = fhevm.computeTransactionHCU(rc);
        console.log(`  HCU global ${hcu.globalHCU}, depth ${hcu.maxHCUDepth}`);
      }
      // Public RPC endpoints are load balanced: wait until the node we hit has the new night.
      let handles = await heist.nightHandles(gameId);
      for (let i = 0; handles.spotted[n] === ethers.ZeroHash && i < 30; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        handles = await heist.nightHandles(gameId);
      }
      const spotted = await time(`  user-decrypt spotted`, () =>
        fhevm.userDecryptEuint(FhevmType.euint8, handles.spotted[n]!, address, thief),
      40);
      const loot = await time(`  user-decrypt loot`, () =>
        fhevm.userDecryptEuint(FhevmType.euint16, handles.loot, address, thief),
      40);
      console.log(`  spotted ${spotted === 255n ? "never" : `at step ${spotted}`}, loot ${loot}`);
    }

    const handles = await heist.revealHandles(gameId);
    const pub = await time("public decrypt (9 handles)", () => publicOpen(hre, handles), 40);
    const rc = await time("reveal (tx mined)", async () =>
      (await (await heist.reveal(gameId, pub.cleartexts, pub.proof)).wait())!,
    );
    console.log(`  gas ${rc.gasUsed}`);
    const r = await heist.revealed(gameId);
    console.log(`posts ${r.posts.join(",")}, spotted ${r.spotted.join(",")}, loot ${r.loot}`);
  });
