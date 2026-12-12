import fs from "node:fs";
import path from "node:path";
import anchor, { AnchorProvider, Program, Wallet, type Idl } from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { PATHS, RPC_URL, SIM_ROOT, TOKEN_DECIMALS, USDC_MINT, WSOL_MINT } from "./config.js";
import { derivePositionPdas } from "./keeper.js";

function loadKeypair(filePath: string): Keypair {
  const secret = JSON.parse(fs.readFileSync(filePath, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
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

async function main(): Promise<void> {
  const connection = new Connection(RPC_URL, "confirmed");
  const admin = loadKeypair(PATHS.adminKeypair);
  const { position, vaultA, vaultB } = derivePositionPdas(admin.publicKey);

  const existing = await connection.getAccountInfo(position, "confirmed");
  if (existing) {
    console.log(
      `Position already exists for ${admin.publicKey.toBase58()} (${position.toBase58()})`
    );
    return;
  }

  const depositWsol = 10;
  const depositUsdc = 760;
  const depositWsolRaw = BigInt(depositWsol * 10 ** TOKEN_DECIMALS.WSOL);
  const depositUsdcRaw = BigInt(depositUsdc * 10 ** TOKEN_DECIMALS.USDC);

  const balance = await connection.getBalance(admin.publicKey);
  if (balance < 20 * LAMPORTS_PER_SOL) {
    const sig = await connection.requestAirdrop(
      admin.publicKey,
      20 * LAMPORTS_PER_SOL - balance
    );
    await connection.confirmTransaction(sig, "confirmed");
  }

  const ownerWsolAta = await getOrCreateAssociatedTokenAccount(
    connection,
    admin,
    WSOL_MINT,
    admin.publicKey
  );
  const wrapTx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: admin.publicKey,
      toPubkey: ownerWsolAta.address,
      lamports: depositWsolRaw,
    }),
    createSyncNativeInstruction(ownerWsolAta.address)
  );
  await sendAndConfirmTransaction(connection, wrapTx, [admin], {
    commitment: "confirmed",
  });

  const ownerUsdcAta = await setTokenAccountViaSurfpool(
    RPC_URL,
    admin.publicKey,
    USDC_MINT,
    depositUsdcRaw
  );

  const idlPath = path.resolve(SIM_ROOT, "../anchor/target/idl/vault.json");
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8")) as Idl;
  const provider = new AnchorProvider(connection, new Wallet(admin), {
    commitment: "confirmed",
  });
  const program = new Program(idl, provider);

  const txSig = await program.methods
    .openPosition(
      new anchor.BN(depositWsolRaw.toString()),
      new anchor.BN(depositUsdcRaw.toString()),
      new anchor.BN(1), // interval_seconds
      200, // drift_threshold_bps (2%)
      500 // max_slippage_bps (5%)
    )
    .accountsStrict({
      owner: admin.publicKey,
      position,
      vaultA,
      vaultB,
      mintA: WSOL_MINT,
      mintB: USDC_MINT,
      ownerTokenA: ownerWsolAta.address,
      ownerTokenB: ownerUsdcAta,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  console.log(
    `Opened position ${position.toBase58()} for ${admin.publicKey.toBase58()} (${depositWsol} WSOL + ${depositUsdc} USDC) | tx=${txSig}`
  );
}

main().catch((err) => {
  console.error("open-position failed:", err);
  process.exit(1);
});
