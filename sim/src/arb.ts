import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { AccountLayout } from "@solana/spl-token";
import { ARB_THRESHOLD_BPS, POOL_FEE_BPS } from "./config.js";
import { buildSwapBaseInputIx } from "./raydium.js";
import type { PoolConfig, TokenInfo } from "./types.js";

export interface ArbResult {
  poolPriceBefore: number;
  poolPriceAfter: number;
  errBps: number;
  didTrade: boolean;
  txSig?: string;
}

async function fetchPoolReserves(
  connection: Connection,
  pool: PoolConfig,
  baseDecimals: number,
  quoteDecimals: number
): Promise<{ baseHuman: number; quoteHuman: number; price: number }> {
  const vault0 = new PublicKey(pool.token0Vault);
  const vault1 = new PublicKey(pool.token1Vault);

  const infos = await connection.getMultipleAccountsInfo([vault0, vault1], "confirmed");
  if (!infos[0] || !infos[1]) {
    throw new Error(`Missing vault accounts for pool ${pool.name}`);
  }

  const raw0 = AccountLayout.decode(infos[0].data).amount;
  const raw1 = AccountLayout.decode(infos[1].data).amount;

  const baseRaw = pool.baseIsToken0 ? raw0 : raw1;
  const quoteRaw = pool.baseIsToken0 ? raw1 : raw0;

  const baseHuman = Number(baseRaw) / 10 ** baseDecimals;
  const quoteHuman = Number(quoteRaw) / 10 ** quoteDecimals;
  const price = quoteHuman / baseHuman;

  return { baseHuman, quoteHuman, price };
}

export async function arbitragePool(params: {
  connection: Connection;
  arbBot: Keypair;
  pool: PoolConfig;
  baseToken: TokenInfo;
  quoteToken: TokenInfo;
  targetPrice: number;
}): Promise<ArbResult> {
  const { connection, arbBot, pool, baseToken, quoteToken, targetPrice } = params;

  const before = await fetchPoolReserves(
    connection,
    pool,
    baseToken.decimals,
    quoteToken.decimals
  );

  const gapBps = (Math.abs(targetPrice - before.price) / before.price) * 10_000;
  if (gapBps <= ARB_THRESHOLD_BPS) {
    return {
      poolPriceBefore: before.price,
      poolPriceAfter: before.price,
      errBps: gapBps,
      didTrade: false,
    };
  }

  const fee = POOL_FEE_BPS / 10_000;
  const k = before.baseHuman * before.quoteHuman;
  const buyBase = targetPrice > before.price;

  let amountInHuman: number;
  let inputToken: TokenInfo;
  let outputToken: TokenInfo;
  let inputVault: PublicKey;
  let outputVault: PublicKey;

  const baseVault = new PublicKey(
    pool.baseIsToken0 ? pool.token0Vault : pool.token1Vault
  );
  const quoteVault = new PublicKey(
    pool.baseIsToken0 ? pool.token1Vault : pool.token0Vault
  );

  if (buyBase) {
    // Pool price is too low: send USDC in to push quote up and base down
    const quoteTarget = Math.sqrt(k * targetPrice);
    amountInHuman = (quoteTarget - before.quoteHuman) / (1 - fee);
    inputToken = quoteToken;
    outputToken = baseToken;
    inputVault = quoteVault;
    outputVault = baseVault;
  } else {
    // Pool price is too high: send base in to push base up and quote down
    const baseTarget = Math.sqrt(k / targetPrice);
    amountInHuman = (baseTarget - before.baseHuman) / (1 - fee);
    inputToken = baseToken;
    outputToken = quoteToken;
    inputVault = baseVault;
    outputVault = quoteVault;
  }

  const amountInRaw = BigInt(Math.floor(amountInHuman * 10 ** inputToken.decimals));
  if (amountInRaw <= 0n) {
    return {
      poolPriceBefore: before.price,
      poolPriceAfter: before.price,
      errBps: gapBps,
      didTrade: false,
    };
  }

  const ix = buildSwapBaseInputIx({
    payer: arbBot.publicKey,
    authority: new PublicKey(pool.authority),
    ammConfig: new PublicKey(pool.ammConfig),
    poolState: new PublicKey(pool.poolState),
    inputTokenAccount: new PublicKey(inputToken.arbAta),
    outputTokenAccount: new PublicKey(outputToken.arbAta),
    inputVault,
    outputVault,
    inputTokenMint: new PublicKey(inputToken.mint),
    outputTokenMint: new PublicKey(outputToken.mint),
    observationState: new PublicKey(pool.observationState),
    amountIn: amountInRaw,
    minimumAmountOut: 0n,
  });

  const tx = new Transaction().add(ix);
  const txSig = await sendAndConfirmTransaction(connection, tx, [arbBot], {
    commitment: "confirmed",
  });

  const after = await fetchPoolReserves(
    connection,
    pool,
    baseToken.decimals,
    quoteToken.decimals
  );
  const errBps = (Math.abs(targetPrice - after.price) / targetPrice) * 10_000;

  return {
    poolPriceBefore: before.price,
    poolPriceAfter: after.price,
    errBps,
    didTrade: true,
    txSig,
  };
}
