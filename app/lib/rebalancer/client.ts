import {
  AccountRole,
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import {
  findPositionPda,
  findVaultAPda,
  findVaultBPda,
  getPositionDecoder,
  getOpenPositionInstructionAsync,
  getWithdrawInstructionAsync,
  getClosePositionInstructionAsync,
  getRebalanceInstructionAsync,
  VAULT_PROGRAM_ADDRESS,
  POSITION_DISCRIMINATOR,
  type Position,
} from "../../generated/vault";

export const RPC_URL = "http://127.0.0.1:8899";
export const WSOL = address("So11111111111111111111111111111111111111112");
export const USDC = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
export const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM = address("11111111111111111111111111111111");
const PYTH = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
const FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
export const CPMM = address("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
const MAX_U64 = (1n << 64n) - 1n;

/** Convert decimal text without floating-point rounding or exponent notation. */
export function parseUnits(value: string, decimals: number): bigint {
  const text = value.trim();
  if (!/^\d+(\.\d*)?$/.test(text))
    throw new Error("Enter a positive decimal amount.");
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > decimals)
    throw new Error(`Use no more than ${decimals} decimal places.`);
  const amount =
    BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0");
  if (amount > MAX_U64) throw new Error("Amount is too large.");
  return amount;
}

export function formatUnits(value: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const fraction = (value % scale)
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return `${value / scale}${fraction ? `.${fraction}` : ""}`;
}

type RawAccount = {
  owner: string;
  lamports: number;
  executable: boolean;
  data: [string, string];
};
type RpcResponse<T> = { result?: T; error?: { message: string } };
export async function rpc<T>(
  method: string,
  params: unknown[],
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal,
  });
  if (!response.ok)
    throw new Error(`Local RPC returned HTTP ${response.status}.`);
  const body = (await response.json()) as RpcResponse<T>;
  if (body.error) throw new Error(body.error.message);
  if (!("result" in body))
    throw new Error("Local RPC returned an invalid response.");
  return body.result as T;
}
function bytes(account: RawAccount): Uint8Array {
  return Uint8Array.from(atob(account.data[0]), (c) => c.charCodeAt(0));
}
function view(data: Uint8Array) {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}
function tokenAmount(
  account: RawAccount | null,
  mint: Address,
  authority: Address,
): bigint {
  if (!account) return 0n;
  const data = bytes(account);
  const encode = getAddressEncoder();
  if (
    account.owner !== TOKEN ||
    data.length !== 165 ||
    data[108] !== 1 ||
    !encode.encode(mint).every((b, i) => b === data[i]) ||
    !encode.encode(authority).every((b, i) => b === data[32 + i])
  ) {
    throw new Error(
      "Token account does not match the expected mint and owner.",
    );
  }
  return view(data).getBigUint64(64, true);
}

export async function deriveAccounts(owner: Address) {
  const [position] = await findPositionPda({ owner });
  const [[vaultA], [vaultB], [ownerTokenA], [ownerTokenB], [priceUpdate]] =
    await Promise.all([
      findVaultAPda({ position }),
      findVaultBPda({ position }),
      associatedToken(owner, WSOL),
      associatedToken(owner, USDC),
      getProgramDerivedAddress({
        programAddress: VAULT_PROGRAM_ADDRESS,
        seeds: [new TextEncoder().encode("sim-pyth-sol-usd")],
      }),
    ]);
  return { position, vaultA, vaultB, ownerTokenA, ownerTokenB, priceUpdate };
}
function associatedToken(owner: Address, mint: Address) {
  const e = getAddressEncoder();
  return getProgramDerivedAddress({
    programAddress: ATA_PROGRAM,
    seeds: [e.encode(owner), e.encode(TOKEN), e.encode(mint)],
  });
}
export type Addresses = Awaited<ReturnType<typeof deriveAccounts>>;
export type Snapshot = {
  addresses: Addresses;
  position: Position | null;
  programReady: boolean;
  vaultA: bigint;
  vaultB: bigint;
  walletA: bigint;
  walletB: bigint;
  nativeLamports: bigint;
  price: number | null;
  oracleNote: string;
  chainTime: number;
};

export async function readSnapshot(
  owner: Address,
  oracleAddress?: string,
  signal?: AbortSignal,
): Promise<Snapshot> {
  const a = await deriveAccounts(owner);
  const clock = "SysvarC1ock11111111111111111111111111111111";
  const selectedOracle = oracleAddress ? address(oracleAddress) : a.priceUpdate;
  const { value: accounts } = await rpc<{ value: (RawAccount | null)[] }>(
    "getMultipleAccounts",
    [
      [
        a.position,
        a.vaultA,
        a.vaultB,
        a.ownerTokenA,
        a.ownerTokenB,
        owner,
        selectedOracle,
        clock,
        VAULT_PROGRAM_ADDRESS,
      ],
      { encoding: "base64", commitment: "confirmed" },
    ],
    signal,
  );
  const [p, va, vb, wa, wb, wallet, priceAccount, clockAccount, program] =
    accounts;
  let position: Position | null = null;
  if (p) {
    const data = bytes(p);
    if (
      p.owner !== VAULT_PROGRAM_ADDRESS ||
      !POSITION_DISCRIMINATOR.every((b, i) => b === data[i])
    )
      throw new Error("The position does not match this program version.");
    position = getPositionDecoder().decode(data);
    if (
      position.owner !== owner ||
      position.mintA !== WSOL ||
      position.mintB !== USDC
    )
      throw new Error(
        "This UI supports the WSOL/mainnet-USDC position pair on localnet.",
      );
    if (!va || !vb)
      throw new Error("The position's token vaults could not be loaded.");
  }
  if (!clockAccount) throw new Error("The local chain clock is unavailable.");
  const chainTime = Number(view(bytes(clockAccount)).getBigInt64(32, true));
  let price: number | null = null;
  let oracleNote =
    "No price update. Start the simulation replay to publish a local price.";
  if (priceAccount) {
    const data = bytes(priceAccount);
    const d = view(data);
    const discriminator = [34, 241, 35, 99, 157, 126, 244, 205];
    const feed = Array.from(data.slice(41, 73), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    if (
      priceAccount.owner === PYTH &&
      data.length >= 133 &&
      data[40] === 1 &&
      discriminator.every((b, i) => b === data[i]) &&
      feed === FEED
    ) {
      const raw = d.getBigInt64(73, true),
        conf = d.getBigUint64(81, true);
      const exponent = d.getInt32(89, true),
        published = Number(d.getBigInt64(93, true));
      const age = chainTime - published;
      if (
        raw > 0n &&
        exponent <= 0 &&
        exponent >= -18 &&
        conf * 10000n <= raw * 200n &&
        age >= -5 &&
        age <= 60
      ) {
        price = Number(raw) * 10 ** exponent;
        oracleNote = `Validated local update · ${Math.max(0, age)}s old`;
      } else
        oracleNote =
          "Price update is stale or outside the program's validation limits.";
    } else
      oracleNote = "Price account does not match the expected SOL/USD feed.";
  }
  return {
    addresses: a,
    position,
    programReady: !!program?.executable,
    vaultA: tokenAmount(va, WSOL, a.position),
    vaultB: tokenAmount(vb, USDC, a.position),
    walletA: tokenAmount(wa, WSOL, owner),
    walletB: tokenAmount(wb, USDC, owner),
    nativeLamports: BigInt(wallet?.lamports ?? 0),
    price,
    oracleNote,
    chainTime,
  };
}

function writableSigner(signer: TransactionSigner) {
  return { address: signer.address, role: AccountRole.WRITABLE_SIGNER, signer };
}
function createAta(
  payer: TransactionSigner,
  ata: Address,
  mint: Address,
): Instruction {
  return {
    programAddress: ATA_PROGRAM,
    data: new Uint8Array([1]),
    accounts: [
      writableSigner(payer),
      { address: ata, role: AccountRole.WRITABLE },
      { address: payer.address, role: AccountRole.READONLY },
      { address: mint, role: AccountRole.READONLY },
      { address: SYSTEM, role: AccountRole.READONLY },
      { address: TOKEN, role: AccountRole.READONLY },
    ],
  };
}
export type OpenValues = {
  sol: string;
  usdc: string;
  interval: number;
  drift: number;
  slippage: number;
};
export async function buildOpen(
  signer: TransactionSigner,
  snapshot: Snapshot,
  values: OpenValues,
): Promise<Instruction[]> {
  const depositAmountA = parseUnits(values.sol, 9),
    depositAmountB = parseUnits(values.usdc, 6);
  if (depositAmountA === 0n || depositAmountB === 0n)
    throw new Error("Deposit a positive amount of both tokens.");
  if (snapshot.position)
    throw new Error("Close the existing position before opening another.");
  const drift = Math.round(values.drift * 100),
    slippage = Math.round(values.slippage * 100);
  if (
    !Number.isInteger(values.interval) ||
    values.interval < 1 ||
    values.interval > 31536000 ||
    drift < 1 ||
    drift > 5000 ||
    slippage < 1 ||
    slippage > 1000
  )
    throw new Error("Check the interval, drift, and slippage settings.");
  if (depositAmountB > snapshot.walletB)
    throw new Error("Not enough USDC in your wallet.");
  const a = snapshot.addresses;
  const instructions: Instruction[] = [
    createAta(signer, a.ownerTokenA, WSOL),
    createAta(signer, a.ownerTokenB, USDC),
  ];
  const shortage =
    depositAmountA > snapshot.walletA ? depositAmountA - snapshot.walletA : 0n;
  if (snapshot.nativeLamports < shortage + 10000000n)
    throw new Error(
      "Keep at least 0.01 SOL available for fees and account rent, plus SOL to wrap.",
    );
  if (shortage > 0n) {
    const data = new Uint8Array(12);
    view(data).setUint32(0, 2, true);
    view(data).setBigUint64(4, shortage, true);
    instructions.push({
      programAddress: SYSTEM,
      data,
      accounts: [
        writableSigner(signer),
        { address: a.ownerTokenA, role: AccountRole.WRITABLE },
      ],
    });
    instructions.push({
      programAddress: TOKEN,
      data: new Uint8Array([17]),
      accounts: [{ address: a.ownerTokenA, role: AccountRole.WRITABLE }],
    });
  }
  instructions.push(
    await getOpenPositionInstructionAsync({
      owner: signer,
      ...a,
      mintA: WSOL,
      mintB: USDC,
      depositAmountA,
      depositAmountB,
      intervalSeconds: BigInt(values.interval),
      driftThresholdBps: drift,
      maxSlippageBps: slippage,
    }),
  );
  return instructions;
}
export async function buildWithdraw(
  signer: TransactionSigner,
  snapshot: Snapshot,
  sol: string,
  usdc: string,
): Promise<Instruction[]> {
  const withdrawAmountA = parseUnits(sol || "0", 9),
    withdrawAmountB = parseUnits(usdc || "0", 6);
  if (withdrawAmountA === 0n && withdrawAmountB === 0n)
    throw new Error("Enter at least one withdrawal amount.");
  if (withdrawAmountA > snapshot.vaultA || withdrawAmountB > snapshot.vaultB)
    throw new Error("Withdrawal exceeds your position balance.");
  const a = snapshot.addresses;
  return [
    createAta(signer, a.ownerTokenA, WSOL),
    createAta(signer, a.ownerTokenB, USDC),
    await getWithdrawInstructionAsync({
      owner: signer,
      ...a,
      mintA: WSOL,
      mintB: USDC,
      withdrawAmountA,
      withdrawAmountB,
    }),
  ];
}
export async function buildClose(
  signer: TransactionSigner,
  snapshot: Snapshot,
): Promise<Instruction[]> {
  if (snapshot.vaultA !== 0n || snapshot.vaultB !== 0n)
    throw new Error("Withdraw both tokens before closing the position.");
  return [
    await getClosePositionInstructionAsync({
      owner: signer,
      ...snapshot.addresses,
    }),
  ];
}
export type PoolSettings = {
  authority: string;
  ammConfig: string;
  poolState: string;
  token0Vault: string;
  token1Vault: string;
  observationState: string;
  baseIsToken0: boolean;
  priceUpdate?: string;
};
export function parsePoolSettings(text: string): PoolSettings {
  const json = JSON.parse(text);
  const pool = json?.pools?.["WSOL/USDC"];
  if (!pool || typeof pool.baseIsToken0 !== "boolean")
    throw new Error("Choose the WSOL/USDC simulation's state.json file.");
  if (
    !(
      (pool.token0Mint === WSOL && pool.token1Mint === USDC) ||
      (pool.token0Mint === USDC && pool.token1Mint === WSOL)
    ) ||
    pool.baseIsToken0 !== (pool.token0Mint === WSOL)
  )
    throw new Error("Pool mints do not match WSOL/USDC.");
  const clean: PoolSettings = {
    authority: address(pool.authority),
    ammConfig: address(pool.ammConfig),
    poolState: address(pool.poolState),
    token0Vault: address(pool.token0Vault),
    token1Vault: address(pool.token1Vault),
    observationState: address(pool.observationState),
    baseIsToken0: pool.baseIsToken0,
  };
  if (typeof json.priceUpdate === "string")
    clean.priceUpdate = address(json.priceUpdate);
  return clean;
}
export async function buildRebalance(
  signer: TransactionSigner,
  snapshot: Snapshot,
  pool: PoolSettings,
): Promise<Instruction[]> {
  if (!snapshot.price || !snapshot.position)
    throw new Error("A position and a valid oracle price are required.");
  const wsolValue = (Number(snapshot.vaultA) / 1e9) * snapshot.price;
  const toUsdc = wsolValue > Number(snapshot.vaultB) / 1e6;
  const wsolVault = pool.baseIsToken0 ? pool.token0Vault : pool.token1Vault;
  const usdcVault = pool.baseIsToken0 ? pool.token1Vault : pool.token0Vault;
  return [
    await getRebalanceInstructionAsync({
      keeper: signer,
      ...snapshot.addresses,
      priceUpdate: address(pool.priceUpdate ?? snapshot.addresses.priceUpdate),
      cpmmProgram: CPMM,
      authority: address(pool.authority),
      ammConfig: address(pool.ammConfig),
      poolState: address(pool.poolState),
      inputVault: address(toUsdc ? wsolVault : usdcVault),
      outputVault: address(toUsdc ? usdcVault : wsolVault),
      inputTokenMint: toUsdc ? WSOL : USDC,
      outputTokenMint: toUsdc ? USDC : WSOL,
      observationState: address(pool.observationState),
    }),
  ];
}
