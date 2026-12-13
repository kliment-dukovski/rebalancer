/** Devnet lifecycle tests. Run from sim with: npx tsx --test src/devnet-lifecycle.test.ts */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import anchor, { AnchorProvider, Program, Wallet, type Idl } from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  createSyncNativeInstruction,
  getAccount,
  getOrCreateAssociatedTokenAccount,
  unpackAccount,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";

const PROGRAM_ID = new PublicKey("Gp2QvxdGoYn5D4EY3ratHC6F4xEtJs46J3QxKTipztSQ");
const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
const USDC = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const DEVNET_GENESIS =
  "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const DEPOSIT_A = 10_000_000n; // 0.01 WSOL
const DEPOSIT_B = 1_000_000n; // 1 test USDC

function errorNumber(error: unknown): number | undefined {
  const e = error as {
    error?: { errorCode?: { number?: number } };
    logs?: string[];
  };
  return e.error?.errorCode?.number ??
    (Array.isArray(e.logs)
      ? anchor.AnchorError.parse(e.logs)?.error.errorCode.number
      : undefined);
}

test("DEVNET deployed vault lifecycle (no swap execution)", { timeout: 600_000 }, async (t) => {
  let nextRpcRequestAt = 0;

  const connection = new Connection(
    process.env.DEVNET_RPC_URL ?? "https://api.devnet.solana.com",
    {
      commitment: "confirmed",
      fetch: async (input, init) => {
        const now = Date.now();
        const scheduledAt = Math.max(now, nextRpcRequestAt);
        nextRpcRequestAt = scheduledAt + 500;

        if (scheduledAt > now) {
          await new Promise((resolve) =>
            setTimeout(resolve, scheduledAt - now),
          );
        }

        return fetch(input, init);
      },
    },
  );
  assert.equal(await connection.getGenesisHash(), DEVNET_GENESIS,
    "Refusing to run: RPC is not Solana devnet.");
  const keyFile = process.env.ANCHOR_WALLET ??
    path.join(os.homedir(), ".config/solana/id.json");
  const owner = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(keyFile, "utf8"))),
  );
  const idlFile = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../anchor/target/idl/vault.json",
  );
  const idl = JSON.parse(fs.readFileSync(idlFile, "utf8")) as Idl;
  assert.equal(idl.address, PROGRAM_ID.toBase58(), "IDL program ID mismatch.");
  const program = new Program(idl, new AnchorProvider(connection, new Wallet(owner), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  }));
  const [position, bump] = PublicKey.findProgramAddressSync(
    [Buffer.from("position"), owner.publicKey.toBuffer()], PROGRAM_ID,
  );
  const [vaultA] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_a"), position.toBuffer()], PROGRAM_ID,
  );
  const [vaultB] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_b"), position.toBuffer()], PROGRAM_ID,
  );
  assert.equal(await connection.getAccountInfo(position), null,
    "This wallet already has a devnet position. Close it intentionally before rerunning; this test will not alter an existing position.");
  const deployed = await connection.getAccountInfo(PROGRAM_ID);
  assert.ok(deployed?.executable, "Vault program is not deployed.");
  assert.ok(await connection.getBalance(owner.publicKey) >= 50_000_000,
    "Keep at least 0.05 devnet SOL for wrapping, account rent and fees.");
  console.log(`Network: devnet | Program: ${PROGRAM_ID} | Wallet: ${owner.publicKey}`);

  const tokenA = (await getOrCreateAssociatedTokenAccount(connection, owner, WSOL, owner.publicKey)).address;
  const usdcAccounts = await connection.getTokenAccountsByOwner(
    owner.publicKey,
    { mint: USDC },
  );

  const decodedUsdcAccounts = await Promise.all(
    usdcAccounts.value.map(({ pubkey }) =>
      getAccount(connection, pubkey)
    ),
  );

  const usdcSource = decodedUsdcAccounts.find(
    (account) =>
      account.owner.equals(owner.publicKey) &&
      account.mint.equals(USDC) &&
      !account.isFrozen &&
      account.amount >= DEPOSIT_B,
  );

  console.log("Test wallet:", owner.publicKey.toBase58());
  console.log("USDC mint:", USDC.toBase58());
  console.log("Required raw amount:", DEPOSIT_B.toString());

  console.table(
    decodedUsdcAccounts.map((account) => ({
      address: account.address.toBase58(),
      owner: account.owner.toBase58(),
      rawAmount: account.amount.toString(),
      frozen: account.isFrozen,
    })),
  );

  assert.ok(usdcSource, "Wallet needs a funded devnet USDC token account.");

  const tokenB = usdcSource.address;
  assert.ok((await getAccount(connection, tokenB)).amount >= DEPOSIT_B,
    "CLI wallet needs at least 1 devnet USDC from Circle's faucet.");
  const wsol = await getAccount(connection, tokenA);
  if (wsol.amount < DEPOSIT_A) {
    await sendAndConfirmTransaction(connection, new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: owner.publicKey,
        toPubkey: tokenA,
        lamports: DEPOSIT_A - wsol.amount,
      }),
      createSyncNativeInstruction(tokenA),
    ), [owner], { commitment: "confirmed" });
  }
  const initialA = (await getAccount(connection, tokenA)).amount;
  const initialB = (await getAccount(connection, tokenB)).amount;
  const common = {
    owner: owner.publicKey, position, vaultA, vaultB,
    ownerTokenA: tokenA, ownerTokenB: tokenB,
    mintA: WSOL, mintB: USDC, tokenProgram: TOKEN_PROGRAM_ID,
  };
  const closeAccounts = {
    owner: owner.publicKey, position, vaultA, vaultB, tokenProgram: TOKEN_PROGRAM_ID,
  };
  const bn = (n: bigint) => new anchor.BN(n.toString());
  const withdraw = (a: bigint, b: bigint, signer?: Keypair) => program.methods
    .withdraw(bn(a), bn(b))
    .accountsStrict({ ...common, owner: signer?.publicKey ?? owner.publicKey })
    .signers(signer ? [signer] : [])
    .rpc();
  const close = (signer?: Keypair) => program.methods.closePosition()
    .accountsStrict({ ...closeAccounts, owner: signer?.publicKey ?? owner.publicKey })
    .signers(signer ? [signer] : [])
    .rpc();
  async function amounts() {
    const addresses = [vaultA, vaultB, tokenA, tokenB];
    const accounts = await connection.getMultipleAccountsInfo(
      addresses,
      "confirmed",
    );

    return accounts.map((account, index) => {
      assert.ok(account, `Missing token account: ${addresses[index]}`);

      return unpackAccount(
        addresses[index],
        account,
        TOKEN_PROGRAM_ID,
      ).amount;
    });
  }
  async function rejectedUnchanged(action: () => Promise<string>, expected: number) {
    const before = await amounts();
    const stateBefore = (await connection.getAccountInfo(position))!.data;
    await assert.rejects(action, (error: unknown) => {
      assert.equal(errorNumber(error), expected,
        `Expected Anchor error ${expected}; received: ${String(error)}`);
      return true;
    });
    assert.deepEqual(await amounts(), before, "Rejected action changed token balances.");
    assert.deepEqual((await connection.getAccountInfo(position))!.data, stateBefore,
      "Rejected action changed position data.");
  }

  await t.test("open position: stored owner/mints/settings and both deposit balances", async () => {
    const signature = await program.methods
      .openPosition(bn(DEPOSIT_A), bn(DEPOSIT_B), new anchor.BN(120), 500, 100)
      .accountsStrict({ ...common, systemProgram: SystemProgram.programId })
      .rpc();
    console.log(`open: ${signature}`);
    assert.deepEqual(await amounts(),
      [DEPOSIT_A, DEPOSIT_B, initialA - DEPOSIT_A, initialB - DEPOSIT_B]);
    const namespace = program.account as Record<string, { fetch(key: PublicKey): Promise<Record<string, unknown>> }>;
    const state = await namespace.position.fetch(position);
    assert.equal(String(state.owner), owner.publicKey.toBase58());
    assert.equal(String(state.mintA), WSOL.toBase58());
    assert.equal(String(state.mintB), USDC.toBase58());
    assert.equal(String(state.interval), "120");
    assert.equal(state.driftThresholdBps, 500);
    assert.equal(state.maxSlippageBps, 100);
    assert.equal(state.paused, false);
    assert.equal(state.bump, bump);
    assert.equal((await getAccount(connection, vaultA)).owner.toBase58(), position.toBase58());
    assert.equal((await getAccount(connection, vaultB)).owner.toBase58(), position.toBase58());
  });
  if (t.signal.aborted || !(await connection.getAccountInfo(position))) return;

  await t.test("zero withdrawal rejects with InvalidAmount; balances and state unchanged", async () => {
    await rejectedUnchanged(() => withdraw(0n, 0n), 6001);
  });
  await t.test("excess withdrawal rejects with InvalidAmount; balances and state unchanged", async () => {
    await rejectedUnchanged(() => withdraw(DEPOSIT_A + 1n, 0n), 6001);
  });
  await t.test("closing funded vaults rejects with VaultNotEmpty; balances and state unchanged", async () => {
    await rejectedUnchanged(() => close(), 6004);
  });
  const attacker = Keypair.generate(); // Own signer, but no authority over this position.
  await t.test("unauthorized withdrawal rejects with ConstraintSeeds; balances and state unchanged", async () => {
    await rejectedUnchanged(() => withdraw(1n, 0n, attacker), 2006);
  });
  await t.test("unauthorized close rejects with ConstraintSeeds; balances and state unchanged", async () => {
    await rejectedUnchanged(() => close(attacker), 2006);
  });
  await t.test("partial withdrawal: both vault and recipient balances match exactly", async () => {
    console.log(`partial withdraw: ${await withdraw(DEPOSIT_A / 2n, DEPOSIT_B / 2n)}`);
    assert.deepEqual(await amounts(), [
      DEPOSIT_A / 2n, DEPOSIT_B / 2n,
      initialA - DEPOSIT_A / 2n, initialB - DEPOSIT_B / 2n,
    ]);
  });
  await t.test("full withdrawal: empty vaults and restored owner token balances", async () => {
    const [a, b] = await amounts();
    // Distinct compute-budget instruction avoids a duplicate signature if the
    // remaining amounts equal the immediately preceding partial withdrawal.
    const signature = await program.methods.withdraw(bn(a), bn(b))
      .accountsStrict(common)
      .preInstructions([anchor.web3.ComputeBudgetProgram.setComputeUnitLimit({ units: 200_001 })])
      .rpc();
    console.log(`full withdraw: ${signature}`);
    assert.deepEqual(await amounts(), [0n, 0n, initialA, initialB]);
  });
  await t.test("close empty position: all three accounts removed and rent returned less fee", async () => {
    const rentAccounts = await connection.getMultipleAccountsInfo([position, vaultA, vaultB]);
    const rent = rentAccounts.reduce((sum, a) => sum + BigInt(a!.lamports), 0n);
    const before = BigInt(await connection.getBalance(owner.publicKey));
    const signature = await close();
    console.log(`close: ${signature}`);
    assert.deepEqual(await connection.getMultipleAccountsInfo([position, vaultA, vaultB]),
      [null, null, null]);
    let receipt = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    for (let i = 0; !receipt && i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      receipt = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    }
    assert.ok(receipt?.meta, "Confirmed transaction metadata not yet available; inspect its signature.");
    assert.equal(receipt.meta.err, null);
    assert.equal(BigInt(await connection.getBalance(owner.publicKey)),
      before + rent - BigInt(receipt.meta.fee));
  });
  console.log("No successful rebalance swap is tested here; swaps are demonstrated separately on Surfpool.");
});
