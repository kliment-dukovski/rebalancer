import fs from "node:fs";
import path from "node:path";
import { AnchorProvider, Program, Wallet, type Idl } from "@coral-xyz/anchor";
import { AccountLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
} from "@solana/web3.js";
import {
  RAYDIUM_CPMM_PROGRAM_ID,
  SIM_ROOT,
  USDC_MINT,
  WSOL_MINT,
} from "./config.js";
import type { PoolConfig } from "./types.js";

export const VAULT_PROGRAM_ID = new PublicKey(
  "Gp2QvxdGoYn5D4EY3ratHC6F4xEtJs46J3QxKTipztSQ"
);
export const PYTH_RECEIVER_PROGRAM_ID = new PublicKey(
  "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"
);

export const SOL_USD_FEED_ID = Buffer.from(
  "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  "hex"
);

const PRICE_UPDATE_V2_DISCRIMINATOR = Buffer.from([
  34, 241, 35, 99, 157, 126, 244, 205,
]);

export const DEFAULT_PYTH_PRICE_UPDATE_PUBKEY = PublicKey.findProgramAddressSync(
  [Buffer.from("sim-pyth-sol-usd")],
  VAULT_PROGRAM_ID
)[0];

export interface RebalanceCheckResult {
  attempted: boolean;
  rebalanced: boolean;
  driftBps?: number;
  txSig?: string;
  reason?: string;
}

export async function getOnChainUnixTimestamp(
  connection: Connection
): Promise<bigint> {
  const clockInfo = await connection.getAccountInfo(
    SYSVAR_CLOCK_PUBKEY,
    "confirmed"
  );
  if (!clockInfo) {
    throw new Error("Failed to fetch SYSVAR_CLOCK_PUBKEY");
  }
  return clockInfo.data.readBigInt64LE(32);
}

/**
 * Encodes a Pyth `PriceUpdateV2` account matching `anchor/programs/vault/src/oracle.rs`
 * and injects it into Surfpool via `surfnet_setAccount`.
 */
export async function setPythPriceUpdateAccount(params: {
  rpcUrl: string;
  connection: Connection;
  priceUpdatePubkey?: PublicKey;
  solPriceUsd: number;
}): Promise<PublicKey> {
  const {
    rpcUrl,
    connection,
    priceUpdatePubkey = DEFAULT_PYTH_PRICE_UPDATE_PUBKEY,
    solPriceUsd,
  } = params;

  const now = await getOnChainUnixTimestamp(connection);
  const exponent = -8;
  const price = BigInt(Math.round(solPriceUsd * 1e8));
  const conf = price / 1000n > 0n ? price / 1000n : 1n; // 0.10% confidence

  const data = Buffer.alloc(133);
  let offset = 0;

  PRICE_UPDATE_V2_DISCRIMINATOR.copy(data, offset);
  offset += 8;

  // write_authority (32 bytes, zeroed)
  offset += 32;

  // VerificationLevel::Full (variant index 1)
  data.writeUInt8(1, offset);
  offset += 1;

  // PriceFeedMessage
  SOL_USD_FEED_ID.copy(data, offset);
  offset += 32;
  data.writeBigInt64LE(price, offset);
  offset += 8;
  data.writeBigUInt64LE(conf, offset);
  offset += 8;
  data.writeInt32LE(exponent, offset);
  offset += 4;
  data.writeBigInt64LE(now, offset);
  offset += 8;
  data.writeBigInt64LE(now - 1n, offset);
  offset += 8;
  data.writeBigInt64LE(price, offset);
  offset += 8;
  data.writeBigUInt64LE(conf, offset);
  offset += 8;

  // posted_slot
  data.writeBigUInt64LE(1n, offset);

  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "surfnet_setAccount",
      params: [
        priceUpdatePubkey.toBase58(),
        {
          lamports: 2_000_000,
          data: data.toString("hex"),
          owner: PYTH_RECEIVER_PROGRAM_ID.toBase58(),
          executable: false,
        },
      ],
    }),
  });

  if (!response.ok) {
    throw new Error(
      `surfnet_setAccount HTTP error: ${response.status} ${response.statusText}`
    );
  }
  const json = (await response.json()) as { error?: { message?: string } };
  if (json.error) {
    throw new Error(
      `surfnet_setAccount RPC error: ${json.error.message ?? JSON.stringify(json.error)}`
    );
  }

  return priceUpdatePubkey;
}

export function derivePositionPdas(owner: PublicKey): {
  position: PublicKey;
  vaultA: PublicKey;
  vaultB: PublicKey;
} {
  const [position] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), owner.toBuffer()],
    VAULT_PROGRAM_ID
  );
  const [vaultA] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_a"), position.toBuffer()],
    VAULT_PROGRAM_ID
  );
  const [vaultB] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_b"), position.toBuffer()],
    VAULT_PROGRAM_ID
  );
  return { position, vaultA, vaultB };
}

function loadVaultProgram(connection: Connection, payer: Keypair): Program {
  const idlPath = path.resolve(SIM_ROOT, "../anchor/target/idl/vault.json");
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8")) as Idl;
  const provider = new AnchorProvider(connection, new Wallet(payer), {
    commitment: "confirmed",
  });
  return new Program(idl, provider);
}

interface DecodedPosition {
  owner: PublicKey;
  mintA: PublicKey;
  mintB: PublicKey;
  interval: { toString(): string };
  lastRebalanceTimestamp: { toString(): string };
  driftThresholdBps: number;
  maxSlippageBps: number;
  paused: boolean;
  bump: number;
}

export async function checkAndRebalance(params: {
  connection: Connection;
  keeper: Keypair;
  owner: PublicKey;
  pool: PoolConfig;
  priceUpdatePubkey: PublicKey;
  solPriceUsd: number;
}): Promise<RebalanceCheckResult> {
  const {
    connection,
    keeper,
    owner,
    pool,
    priceUpdatePubkey,
    solPriceUsd,
  } = params;

  const program = loadVaultProgram(connection, keeper);
  const { position: positionPda, vaultA, vaultB } = derivePositionPdas(owner);

  const accountNamespace = program.account as Record<
    string,
    { fetchNullable: (addr: PublicKey) => Promise<DecodedPosition | null> }
  >;
  const position = await accountNamespace.position.fetchNullable(positionPda);
  if (!position) {
    return { attempted: false, rebalanced: false, reason: "no_position" };
  }
  if (position.paused) {
    return { attempted: false, rebalanced: false, reason: "paused" };
  }

  const now = await getOnChainUnixTimestamp(connection);
  const lastRebalance = BigInt(position.lastRebalanceTimestamp.toString());
  const interval = BigInt(position.interval.toString());
  if (now - lastRebalance < interval) {
    return { attempted: false, rebalanced: false, reason: "cooldown" };
  }

  const vaultInfos = await connection.getMultipleAccountsInfo(
    [vaultA, vaultB],
    "confirmed"
  );
  if (!vaultInfos[0] || !vaultInfos[1]) {
    return { attempted: false, rebalanced: false, reason: "missing_vaults" };
  }

  const wsolRaw = AccountLayout.decode(vaultInfos[0].data).amount;
  const usdcRaw = AccountLayout.decode(vaultInfos[1].data).amount;

  const wsolValueUsdc = (Number(wsolRaw) / 1e9) * solPriceUsd;
  const usdcValue = Number(usdcRaw) / 1e6;
  const totalValue = wsolValueUsdc + usdcValue;
  if (totalValue <= 0) {
    return { attempted: false, rebalanced: false, reason: "empty_vaults" };
  }

  const driftBps = (Math.abs(wsolValueUsdc - usdcValue) / (2 * totalValue)) * 10_000;
  if (driftBps < position.driftThresholdBps) {
    return {
      attempted: false,
      rebalanced: false,
      driftBps,
      reason: "below_threshold",
    };
  }

  const wsolToUsdc = wsolValueUsdc > usdcValue;
  const inputTokenMint = wsolToUsdc ? WSOL_MINT : USDC_MINT;
  const outputTokenMint = wsolToUsdc ? USDC_MINT : WSOL_MINT;

  const wsolVault = pool.baseIsToken0 ? pool.token0Vault : pool.token1Vault;
  const usdcVault = pool.baseIsToken0 ? pool.token1Vault : pool.token0Vault;
  const inputVault = new PublicKey(wsolToUsdc ? wsolVault : usdcVault);
  const outputVault = new PublicKey(wsolToUsdc ? usdcVault : wsolVault);

  const txSig = await program.methods
    .rebalance()
    .accountsPartial({
      keeper: keeper.publicKey,
      position: positionPda,
      vaultA,
      vaultB,
      priceUpdate: priceUpdatePubkey,
      cpmmProgram: RAYDIUM_CPMM_PROGRAM_ID,
      authority: new PublicKey(pool.authority),
      ammConfig: new PublicKey(pool.ammConfig),
      poolState: new PublicKey(pool.poolState),
      inputVault,
      outputVault,
      inputTokenProgram: TOKEN_PROGRAM_ID,
      outputTokenProgram: TOKEN_PROGRAM_ID,
      inputTokenMint,
      outputTokenMint,
      observationState: new PublicKey(pool.observationState),
    })
    .signers([keeper])
    .rpc();

  return {
    attempted: true,
    rebalanced: true,
    driftBps,
    txSig,
  };
}
