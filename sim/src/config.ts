import { PublicKey } from "@solana/web3.js";
import { NATIVE_MINT } from "@solana/spl-token";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SIM_ROOT = path.resolve(__dirname, "..");

export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";

// Hardcoded 2-asset mints (WSOL + mainnet USDC)
export const WSOL_MINT = NATIVE_MINT;
export const USDC_MINT = new PublicKey(
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
);

// Raydium CPMM mainnet program (forked on demand by Surfpool)
export const RAYDIUM_CPMM_PROGRAM_ID = new PublicKey(
  "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C"
);

// Pool & arbitrage parameters
export const POOL_FEE_BPS = 25; // 0.25% standard Raydium CPMM tier
export const ARB_THRESHOLD_BPS = 30; // trade when price gap > pool fee
export const INITIAL_QUOTE_LIQUIDITY_USDC = 1_000_000; // $1M per pool

export const TOKEN_DECIMALS = {
  USDC: 6,
  WSOL: 9,
} as const;

export const PATHS = {
  pricesCsv: path.join(SIM_ROOT, "data/prices.csv"),
  stateJson: path.join(SIM_ROOT, "state.json"),
  adminKeypair: path.join(SIM_ROOT, "keys/admin.json"),
  arbBotKeypair: path.join(SIM_ROOT, "keys/arb-bot.json"),
  raydiumIdl: path.join(SIM_ROOT, "idl/raydium_cp_swap.json"),
  outDir: path.join(SIM_ROOT, "out"),
} as const;
