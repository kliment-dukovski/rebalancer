import crypto from "node:crypto";
import {
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { RAYDIUM_CPMM_PROGRAM_ID } from "./config.js";

// Mainnet Raydium CPMM pool creation fee receiver
export const RAYDIUM_CREATE_POOL_FEE_RECEIVER = new PublicKey(
  "DNXgeM9EiiaAbaWvwjHj9fQQLAX5ZsfHyvmYUNRAdNC8"
);

function anchorDiscriminator(ixName: string): Buffer {
  return crypto
    .createHash("sha256")
    .update(`global:${ixName}`)
    .digest()
    .subarray(0, 8);
}

const INITIALIZE_DISC = anchorDiscriminator("initialize");
const SWAP_BASE_INPUT_DISC = anchorDiscriminator("swap_base_input");

export function deriveAmmConfig(index = 0): PublicKey {
  const indexBuf = Buffer.alloc(2);
  indexBuf.writeUInt16BE(index, 0);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("amm_config"), indexBuf],
    RAYDIUM_CPMM_PROGRAM_ID
  )[0];
}

export function deriveAuthority(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vault_and_lp_mint_auth_seed")],
    RAYDIUM_CPMM_PROGRAM_ID
  )[0];
}

export function sortMints(mintA: PublicKey, mintB: PublicKey): [PublicKey, PublicKey] {
  return mintA.toBuffer().compare(mintB.toBuffer()) < 0
    ? [mintA, mintB]
    : [mintB, mintA];
}

export interface PoolPdas {
  ammConfig: PublicKey;
  authority: PublicKey;
  poolState: PublicKey;
  lpMint: PublicKey;
  token0Vault: PublicKey;
  token1Vault: PublicKey;
  observationState: PublicKey;
}

export function derivePoolPdas(
  token0Mint: PublicKey,
  token1Mint: PublicKey,
  ammConfig = deriveAmmConfig(0)
): PoolPdas {
  const authority = deriveAuthority();
  const [poolState] = PublicKey.findProgramAddressSync(
    [
      Buffer.from("pool"),
      ammConfig.toBuffer(),
      token0Mint.toBuffer(),
      token1Mint.toBuffer(),
    ],
    RAYDIUM_CPMM_PROGRAM_ID
  );
  const [lpMint] = PublicKey.findProgramAddressSync(
    [Buffer.from("pool_lp_mint"), poolState.toBuffer()],
    RAYDIUM_CPMM_PROGRAM_ID
  );
  const [token0Vault] = PublicKey.findProgramAddressSync(
    [Buffer.from("pool_vault"), poolState.toBuffer(), token0Mint.toBuffer()],
    RAYDIUM_CPMM_PROGRAM_ID
  );
  const [token1Vault] = PublicKey.findProgramAddressSync(
    [Buffer.from("pool_vault"), poolState.toBuffer(), token1Mint.toBuffer()],
    RAYDIUM_CPMM_PROGRAM_ID
  );
  const [observationState] = PublicKey.findProgramAddressSync(
    [Buffer.from("observation"), poolState.toBuffer()],
    RAYDIUM_CPMM_PROGRAM_ID
  );

  return {
    ammConfig,
    authority,
    poolState,
    lpMint,
    token0Vault,
    token1Vault,
    observationState,
  };
}

export function buildInitializeIx(params: {
  creator: PublicKey;
  pdas: PoolPdas;
  token0Mint: PublicKey;
  token1Mint: PublicKey;
  creatorToken0: PublicKey;
  creatorToken1: PublicKey;
  creatorLpToken: PublicKey;
  initAmount0: bigint;
  initAmount1: bigint;
  openTime?: bigint;
}): TransactionInstruction {
  const data = Buffer.alloc(8 + 8 + 8 + 8);
  INITIALIZE_DISC.copy(data, 0);
  data.writeBigUInt64LE(params.initAmount0, 8);
  data.writeBigUInt64LE(params.initAmount1, 16);
  data.writeBigUInt64LE(params.openTime ?? 0n, 24);

  return new TransactionInstruction({
    programId: RAYDIUM_CPMM_PROGRAM_ID,
    keys: [
      { pubkey: params.creator, isSigner: true, isWritable: true },
      { pubkey: params.pdas.ammConfig, isSigner: false, isWritable: false },
      { pubkey: params.pdas.authority, isSigner: false, isWritable: false },
      { pubkey: params.pdas.poolState, isSigner: false, isWritable: true },
      { pubkey: params.token0Mint, isSigner: false, isWritable: false },
      { pubkey: params.token1Mint, isSigner: false, isWritable: false },
      { pubkey: params.pdas.lpMint, isSigner: false, isWritable: true },
      { pubkey: params.creatorToken0, isSigner: false, isWritable: true },
      { pubkey: params.creatorToken1, isSigner: false, isWritable: true },
      { pubkey: params.creatorLpToken, isSigner: false, isWritable: true },
      { pubkey: params.pdas.token0Vault, isSigner: false, isWritable: true },
      { pubkey: params.pdas.token1Vault, isSigner: false, isWritable: true },
      { pubkey: RAYDIUM_CREATE_POOL_FEE_RECEIVER, isSigner: false, isWritable: true },
      { pubkey: params.pdas.observationState, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export function buildSwapBaseInputIx(params: {
  payer: PublicKey;
  authority: PublicKey;
  ammConfig: PublicKey;
  poolState: PublicKey;
  inputTokenAccount: PublicKey;
  outputTokenAccount: PublicKey;
  inputVault: PublicKey;
  outputVault: PublicKey;
  inputTokenMint: PublicKey;
  outputTokenMint: PublicKey;
  observationState: PublicKey;
  amountIn: bigint;
  minimumAmountOut: bigint;
}): TransactionInstruction {
  const data = Buffer.alloc(8 + 8 + 8);
  SWAP_BASE_INPUT_DISC.copy(data, 0);
  data.writeBigUInt64LE(params.amountIn, 8);
  data.writeBigUInt64LE(params.minimumAmountOut, 16);

  return new TransactionInstruction({
    programId: RAYDIUM_CPMM_PROGRAM_ID,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.authority, isSigner: false, isWritable: false },
      { pubkey: params.ammConfig, isSigner: false, isWritable: false },
      { pubkey: params.poolState, isSigner: false, isWritable: true },
      { pubkey: params.inputTokenAccount, isSigner: false, isWritable: true },
      { pubkey: params.outputTokenAccount, isSigner: false, isWritable: true },
      { pubkey: params.inputVault, isSigner: false, isWritable: true },
      { pubkey: params.outputVault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: params.inputTokenMint, isSigner: false, isWritable: false },
      { pubkey: params.outputTokenMint, isSigner: false, isWritable: false },
      { pubkey: params.observationState, isSigner: false, isWritable: true },
    ],
    data,
  });
}
