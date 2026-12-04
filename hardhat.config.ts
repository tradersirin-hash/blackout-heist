import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-ethers";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HardhatUserConfig } from "hardhat/config";

import "./tasks/heist";

// The Sepolia deployer key lives outside the repository. `npm run key:new`
// creates it; HEIST_KEY_FILE can point somewhere else.
const KEY_FILE = process.env.HEIST_KEY_FILE ?? join(homedir(), ".secrets", "blackout-heist", "sepolia.key");
const sepoliaAccounts = existsSync(KEY_FILE) ? [readFileSync(KEY_FILE, "utf8").trim()] : [];
const SEPOLIA_RPC_URL = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";

const config: HardhatUserConfig = {
  defaultNetwork: "hardhat",
  networks: {
    hardhat: { chainId: 31337 },
    sepolia: { url: SEPOLIA_RPC_URL, chainId: 11155111, accounts: sepoliaAccounts },
  },
  solidity: {
    version: "0.8.27",
    settings: {
      metadata: { bytecodeHash: "none" },
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
    },
  },
  mocha: { timeout: 600_000 },
};

export default config;
