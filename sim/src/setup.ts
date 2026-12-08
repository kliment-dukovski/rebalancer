import fs from "node:fs";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  createMint,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { parse } from "csv-parse/sync";
import {
  INITIAL_QUOTE_LIQUIDITY_USDC,
  PATHS,
  RPC_URL,
  TOKEN_DECIMALS,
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
  if (balance >= minSol * LAMPORTS_PER_SOL) return;
  const sig = await connection.requestAirdrop(pubkey, minSol * LAMPORTS_PER_SOL);
  await connection.confirmTransaction(sig, "confirmed");
}

function readFirstPriceTick(): PriceTick {
  const csvRaw = fs.readFileSync(PATHS.pricesCsv, "utf8");
  const rows = parse(csvRaw, {
    columns: true,
    skip_empty_lines: true,
  }) as Array<{ timestamp: string; SOL: string; GOLD: string }>;

  if (rows.length === 0) {
    throw new Error(`No price rows found in ${PATHS.pricesCsv}`);
  }
  return {
    timestamp: rows[0].timestamp,
    SOL: Number(rows[0].SOL),
    GOLD: Number(rows[0].GOLD),
  };
}

async function createAndFundPool(params: {
  connection: Connection;
  admin: Keypair;
  name: "mSOL/USDC" | "mGOLD/USDC";
  baseSymbol: "mSOL" | "mGOLD";
  baseMint: PublicKey;
  baseDecimals: number;
  quoteMint: PublicKey;
  quoteDecimals: number;
  initialPrice: number;
}): Promise<PoolConfig> {
  const {
    connection,
    admin,
    name,
    baseSymbol,
    baseMint,
    baseDecimals,
    quoteMint,
    quoteDecimals,
    initialPrice,
  } = params;

  const [token0Mint, token1Mint] = sortMints(baseMint, quoteMint);
  const baseIsToken0 = token0Mint.equals(baseMint);

  const ammConfig = deriveAmmConfig(0);
  const pdas = derivePoolPdas(token0Mint, token1Mint, ammConfig);

  const quoteHuman = INITIAL_QUOTE_LIQUIDITY_USDC;
  const baseHuman = quoteHuman / initialPrice;

  const baseRaw = toRawAmount(baseHuman, baseDecimals);
  const quoteRaw = toRawAmount(quoteHuman, quoteDecimals);

  const initAmount0 = baseIsToken0 ? baseRaw : quoteRaw;
  const initAmount1 = baseIsToken0 ? quoteRaw : baseRaw;

  const creatorToken0Ata = await getOrCreateAssociatedTokenAccount(
    connection,
    admin,
    token0Mint,
    admin.publicKey
  );
  const creatorToken1Ata = await getOrCreateAssociatedTokenAccount(
    connection,
    admin,
    token1Mint,
    admin.publicKey
  );

  await mintTo(
    connection,
    admin,
    token0Mint,
    creatorToken0Ata.address,
    admin,
    initAmount0
  );
  await mintTo(
    connection,
    admin,
    token1Mint,
    creatorToken1Ata.address,
    admin,
    initAmount1
  );

  const creatorLpToken = getAssociatedTokenAddressSync(
    pdas.lpMint,
    admin.publicKey
  );

  const ix = buildInitializeIx({
    creator: admin.publicKey,
    pdas,
    token0Mint,
    token1Mint,
    creatorToken0: creatorToken0Ata.address,
    creatorToken1: creatorToken1Ata.address,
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
    `Initialized ${name} pool (${pdas.poolState.toBase58()}) at ${initialPrice.toFixed(2)} USDC | tx=${sig}`
  );

  return {
    name,
    baseSymbol,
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

  console.log(`Connecting to Surfpool at ${RPC_URL}...`);
  await airdropIfNeeded(connection, admin.publicKey, 20);
  await airdropIfNeeded(connection, arbBot.publicKey, 10);

  const usdcMint = await createMint(
    connection,
    admin,
    admin.publicKey,
    null,
    TOKEN_DECIMALS.USDC
  );
  const mSolMint = await createMint(
    connection,
    admin,
    admin.publicKey,
    null,
    TOKEN_DECIMALS.mSOL
  );
  const mGoldMint = await createMint(
    connection,
    admin,
    admin.publicKey,
    null,
    TOKEN_DECIMALS.mGOLD
  );

  console.log(`Created mints:
  USDC:  ${usdcMint.toBase58()}
  mSOL:  ${mSolMint.toBase58()}
  mGOLD: ${mGoldMint.toBase58()}`);

  const tick0 = readFirstPriceTick();
  console.log(`Seeding pools from tick 0 (${tick0.timestamp}): SOL=${tick0.SOL}, GOLD=${tick0.GOLD}`);

  const solPool = await createAndFundPool({
    connection,
    admin,
    name: "mSOL/USDC",
    baseSymbol: "mSOL",
    baseMint: mSolMint,
    baseDecimals: TOKEN_DECIMALS.mSOL,
    quoteMint: usdcMint,
    quoteDecimals: TOKEN_DECIMALS.USDC,
    initialPrice: tick0.SOL,
  });

  const goldPool = await createAndFundPool({
    connection,
    admin,
    name: "mGOLD/USDC",
    baseSymbol: "mGOLD",
    baseMint: mGoldMint,
    baseDecimals: TOKEN_DECIMALS.mGOLD,
    quoteMint: usdcMint,
    quoteDecimals: TOKEN_DECIMALS.USDC,
    initialPrice: tick0.GOLD,
  });

  // Fund arbBot with generous inventory in all 3 tokens
  const arbFunding: Array<{
    symbol: "USDC" | "mSOL" | "mGOLD";
    mint: PublicKey;
    decimals: number;
    amountHuman: number;
  }> = [
    { symbol: "USDC", mint: usdcMint, decimals: TOKEN_DECIMALS.USDC, amountHuman: 10_000_000 },
    { symbol: "mSOL", mint: mSolMint, decimals: TOKEN_DECIMALS.mSOL, amountHuman: 200_000 },
    { symbol: "mGOLD", mint: mGoldMint, decimals: TOKEN_DECIMALS.mGOLD, amountHuman: 5_000 },
  ];

  const tokens = {} as Record<"USDC" | "mSOL" | "mGOLD", TokenInfo>;
  for (const item of arbFunding) {
    const ata = await getOrCreateAssociatedTokenAccount(
      connection,
      admin,
      item.mint,
      arbBot.publicKey
    );
    await mintTo(
      connection,
      admin,
      item.mint,
      ata.address,
      admin,
      toRawAmount(item.amountHuman, item.decimals)
    );
    tokens[item.symbol] = {
      symbol: item.symbol,
      mint: item.mint.toBase58(),
      decimals: item.decimals,
      arbAta: ata.address.toBase58(),
    };
  }

  const state: SimState = {
    rpcUrl: RPC_URL,
    createdAt: new Date().toISOString(),
    adminPubkey: admin.publicKey.toBase58(),
    arbBotPubkey: arbBot.publicKey.toBase58(),
    tokens,
    pools: {
      "mSOL/USDC": solPool,
      "mGOLD/USDC": goldPool,
    },
  };

  fs.writeFileSync(PATHS.stateJson, JSON.stringify(state, null, 2));
  console.log(`Saved simulator state to ${PATHS.stateJson}`);
}

main().catch((err) => {
  console.error("Setup failed:", err);
  process.exit(1);
});
