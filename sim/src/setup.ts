import fs from "node:fs";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
} from "@solana/spl-token";
import { parse } from "csv-parse/sync";
import {
  INITIAL_QUOTE_LIQUIDITY_USDC,
  PATHS,
  RPC_URL,
  TOKEN_DECIMALS,
  USDC_MINT,
  WSOL_MINT,
} from "./config.js";
import {
  buildInitializeIx,
  deriveAmmConfig,
  derivePoolPdas,
  sortMints,
} from "./raydium.js";
import type { PoolConfig, PriceTick, SimState, TokenInfo } from "./types.js";

function loadKeypair(filePath: string): Keypair {
  const secret = JSON.parse(fs.readFileSync(filePath, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function toRawAmount(humanAmount: number, decimals: number): bigint {
  return BigInt(Math.round(humanAmount * 10 ** decimals));
}

async function airdropIfNeeded(
  connection: Connection,
  pubkey: PublicKey,
  minSol: number
): Promise<void> {
  const balance = await connection.getBalance(pubkey);
  const targetLamports = Math.ceil(minSol) * LAMPORTS_PER_SOL;
  if (balance >= targetLamports) return;
  const amount = Math.max(targetLamports - balance, LAMPORTS_PER_SOL);
  const sig = await connection.requestAirdrop(pubkey, amount);
  await connection.confirmTransaction(sig, "confirmed");
}

async function setTokenAccountViaSurfpool(
  rpcUrl: string,
  owner: PublicKey,
  mint: PublicKey,
  amountRaw: bigint
): Promise<PublicKey> {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "surfnet_setTokenAccount",
      params: [
        owner.toBase58(),
        mint.toBase58(),
        {
          amount: Number(amountRaw),
          state: "initialized",
        },
      ],
    }),
  });

  if (!response.ok) {
    throw new Error(
      `surfnet_setTokenAccount HTTP error: ${response.status} ${response.statusText}`
    );
  }
  const json = (await response.json()) as { error?: { message?: string } };
  if (json.error) {
    throw new Error(
      `surfnet_setTokenAccount RPC error: ${json.error.message ?? JSON.stringify(json.error)}`
    );
  }

  return getAssociatedTokenAddressSync(mint, owner);
}

async function wrapSol(
  connection: Connection,
  payer: Keypair,
  owner: PublicKey,
  amountLamports: bigint
): Promise<PublicKey> {
  const ata = await getOrCreateAssociatedTokenAccount(
    connection,
    payer,
    WSOL_MINT,
    owner
  );

  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: ata.address,
      lamports: amountLamports,
    }),
    createSyncNativeInstruction(ata.address)
  );
  await sendAndConfirmTransaction(connection, tx, [payer], {
    commitment: "confirmed",
  });

  return ata.address;
}

function readFirstPriceTick(): PriceTick {
  const csvRaw = fs.readFileSync(PATHS.pricesCsv, "utf8");
  const rows = parse(csvRaw, {
    columns: true,
    skip_empty_lines: true,
  }) as Array<{ timestamp: string; SOL: string }>;

  if (rows.length === 0) {
    throw new Error(`No price rows found in ${PATHS.pricesCsv}`);
  }
  return {
    timestamp: rows[0].timestamp,
    SOL: Number(rows[0].SOL),
  };
}

async function createAndFundWsolUsdcPool(params: {
  connection: Connection;
  admin: Keypair;
  initialPrice: number;
}): Promise<PoolConfig> {
  const { connection, admin, initialPrice } = params;

  const [token0Mint, token1Mint] = sortMints(WSOL_MINT, USDC_MINT);
  const baseIsToken0 = token0Mint.equals(WSOL_MINT);

  let ammConfig = deriveAmmConfig(0);
  let pdas = derivePoolPdas(token0Mint, token1Mint, ammConfig);
  let foundFreeSlot = false;

  for (let idx = 0; idx <= 20; idx++) {
    const candidateConfig = deriveAmmConfig(idx);
    const configInfo = await connection.getAccountInfo(candidateConfig);
    if (!configInfo) continue;

    const candidatePdas = derivePoolPdas(token0Mint, token1Mint, candidateConfig);
    const poolInfo = await connection.getAccountInfo(candidatePdas.poolState);
    if (!poolInfo) {
      ammConfig = candidateConfig;
      pdas = candidatePdas;
      foundFreeSlot = true;
      console.log(`Using Raydium ammConfig index ${idx} (${ammConfig.toBase58()})`);
      break;
    }
  }

  if (!foundFreeSlot) {
    console.log(
      `No free ammConfig slot found; reusing existing WSOL/USDC pool (${pdas.poolState.toBase58()})`
    );
  } else {
    const quoteHuman = INITIAL_QUOTE_LIQUIDITY_USDC;
    const baseHuman = quoteHuman / initialPrice;

    const baseRaw = toRawAmount(baseHuman, TOKEN_DECIMALS.WSOL);
    const quoteRaw = toRawAmount(quoteHuman, TOKEN_DECIMALS.USDC);

    const initAmount0 = baseIsToken0 ? baseRaw : quoteRaw;
    const initAmount1 = baseIsToken0 ? quoteRaw : baseRaw;

    const creatorWsolAta = await wrapSol(connection, admin, admin.publicKey, baseRaw);
    const creatorUsdcAta = await setTokenAccountViaSurfpool(
      RPC_URL,
      admin.publicKey,
      USDC_MINT,
      quoteRaw
    );

    const creatorToken0 = baseIsToken0 ? creatorWsolAta : creatorUsdcAta;
    const creatorToken1 = baseIsToken0 ? creatorUsdcAta : creatorWsolAta;

    const creatorLpToken = getAssociatedTokenAddressSync(
      pdas.lpMint,
      admin.publicKey
    );

    const ix = buildInitializeIx({
      creator: admin.publicKey,
      pdas,
      token0Mint,
      token1Mint,
      creatorToken0,
      creatorToken1,
      creatorLpToken,
      initAmount0,
      initAmount1,
      openTime: 0n,
    });

    const tx = new Transaction().add(ix);
    const sig = await sendAndConfirmTransaction(connection, tx, [admin], {
      commitment: "confirmed",
    });

    console.log(
      `Initialized WSOL/USDC pool (${pdas.poolState.toBase58()}) at ${initialPrice.toFixed(2)} USDC | tx=${sig}`
    );
  }

  return {
    name: "WSOL/USDC",
    baseSymbol: "WSOL",
    quoteSymbol: "USDC",
    ammConfig: ammConfig.toBase58(),
    authority: pdas.authority.toBase58(),
    poolState: pdas.poolState.toBase58(),
    lpMint: pdas.lpMint.toBase58(),
    observationState: pdas.observationState.toBase58(),
    token0Mint: token0Mint.toBase58(),
    token1Mint: token1Mint.toBase58(),
    token0Vault: pdas.token0Vault.toBase58(),
    token1Vault: pdas.token1Vault.toBase58(),
    baseIsToken0,
  };
}

async function main(): Promise<void> {
  const connection = new Connection(RPC_URL, "confirmed");
  const admin = loadKeypair(PATHS.adminKeypair);
  const arbBot = loadKeypair(PATHS.arbBotKeypair);

  const tick0 = readFirstPriceTick();
  const initialPoolWsol = INITIAL_QUOTE_LIQUIDITY_USDC / tick0.SOL;
  const arbWsolHuman = 200_000;
  const arbUsdcHuman = 10_000_000;

  console.log(`Connecting to Surfpool at ${RPC_URL}...`);
  await airdropIfNeeded(
    connection,
    admin.publicKey,
    initialPoolWsol + arbWsolHuman + 50
  );
  await airdropIfNeeded(connection, arbBot.publicKey, 20);

  console.log(`Using mints:
  WSOL: ${WSOL_MINT.toBase58()}
  USDC: ${USDC_MINT.toBase58()}`);
  console.log(`Seeding WSOL/USDC pool from tick 0 (${tick0.timestamp}): SOL=${tick0.SOL}`);

  const solPool = await createAndFundWsolUsdcPool({
    connection,
    admin,
    initialPrice: tick0.SOL,
  });

  const arbUsdcAta = await setTokenAccountViaSurfpool(
    RPC_URL,
    arbBot.publicKey,
    USDC_MINT,
    toRawAmount(arbUsdcHuman, TOKEN_DECIMALS.USDC)
  );
  const arbWsolAta = await wrapSol(
    connection,
    admin,
    arbBot.publicKey,
    toRawAmount(arbWsolHuman, TOKEN_DECIMALS.WSOL)
  );

  const tokens: Record<"USDC" | "WSOL", TokenInfo> = {
    USDC: {
      symbol: "USDC",
      mint: USDC_MINT.toBase58(),
      decimals: TOKEN_DECIMALS.USDC,
      arbAta: arbUsdcAta.toBase58(),
    },
    WSOL: {
      symbol: "WSOL",
      mint: WSOL_MINT.toBase58(),
      decimals: TOKEN_DECIMALS.WSOL,
      arbAta: arbWsolAta.toBase58(),
    },
  };

  const state: SimState = {
    rpcUrl: RPC_URL,
    createdAt: new Date().toISOString(),
    adminPubkey: admin.publicKey.toBase58(),
    arbBotPubkey: arbBot.publicKey.toBase58(),
    tokens,
    pools: {
      "WSOL/USDC": solPool,
    },
  };

  fs.writeFileSync(PATHS.stateJson, JSON.stringify(state, null, 2));
  console.log(`Saved simulator state to ${PATHS.stateJson}`);
}

main().catch((err) => {
  console.error("Setup failed:", err);
  process.exit(1);
});
