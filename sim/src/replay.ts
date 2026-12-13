import fs from "node:fs";
import path from "node:path";
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
} from "@solana/web3.js";
import { parse } from "csv-parse/sync";
import { arbitragePool } from "./arb.js";
import { PATHS } from "./config.js";
import { checkAndRebalance, setPythPriceUpdateAccount } from "./keeper.js";
import type { PriceTick, SimState } from "./types.js";

function loadKeypair(filePath: string): Keypair {
  const secret = JSON.parse(fs.readFileSync(filePath, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

function readPrices(): PriceTick[] {
  const csvRaw = fs.readFileSync(PATHS.pricesCsv, "utf8");
  const rows = parse(csvRaw, {
    columns: true,
    skip_empty_lines: true,
  }) as Array<{ timestamp: string; SOL: string }>;

  return rows.map((row) => ({
    timestamp: row.timestamp,
    SOL: Number(row.SOL),
  }));
}

async function advanceLocalClock(connection: Connection): Promise<void> {
  const endpoint = new URL(connection.rpcEndpoint);

  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
  ) {
    throw new Error("Clock advancement is only allowed on local Surfpool.");
  }

  const clock = await connection.getAccountInfo(
    SYSVAR_CLOCK_PUBKEY,
    "processed"
  );

  if (!clock || clock.data.length < 40) {
    throw new Error("Could not read the Surfpool clock.");
  }

  const currentSeconds = clock.data.readBigInt64LE(32);
  const targetSeconds = currentSeconds + 86_400n;

  const response = await fetch(connection.rpcEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "surfnet_timeTravel",
      params: [
        {
          absoluteTimestamp: Number(targetSeconds) * 1000,
        },
      ],
    }),
  });

  if (!response.ok) {
    throw new Error(`Time travel HTTP error: ${response.status}`);
  }

  const result = await response.json();

  if (result.error) {
    throw new Error(`Time travel failed: ${result.error.message}`);
  }

  const updatedClock = await connection.getAccountInfo(
    SYSVAR_CLOCK_PUBKEY,
    "processed"
  );

  if (
    !updatedClock ||
    updatedClock.data.readBigInt64LE(32) < targetSeconds
  ) {
    throw new Error("Surfpool did not advance its clock as expected.");
  }
}

async function main(): Promise<void> {
  if (!fs.existsSync(PATHS.stateJson)) {
    throw new Error(
      `Missing ${PATHS.stateJson}. Run "npm run setup" against Surfpool first.`
    );
  }

  const state = JSON.parse(fs.readFileSync(PATHS.stateJson, "utf8")) as SimState;
  let connection = new Connection(state.rpcUrl, "confirmed");
  const arbBot = loadKeypair(PATHS.arbBotKeypair);
  const positionOwner = new PublicKey(
    process.env.REBALANCE_OWNER ?? state.adminPubkey
  );
  const ticks = readPrices();

  fs.mkdirSync(PATHS.outDir, { recursive: true });
  const outCsvPath = path.join(PATHS.outDir, "arb_check.csv");
  const lines: string[] = [
    "tick,timestamp,target_SOL,pool_SOL,sol_err_bps,sol_traded,rebalanced,drift_bps",
  ];

  let solTrades = 0;
  let maxSolErrBps = 0;
  let rebalances = 0;

  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i];

    await advanceLocalClock(connection);

    connection = new Connection(state.rpcUrl, "confirmed");

    const solRes = await arbitragePool({
      connection,
      arbBot,
      pool: state.pools["WSOL/USDC"],
      baseToken: state.tokens.WSOL,
      quoteToken: state.tokens.USDC,
      targetPrice: tick.SOL,
    });

    const priceUpdatePubkey = await setPythPriceUpdateAccount({
      rpcUrl: state.rpcUrl,
      connection,
      solPriceUsd: tick.SOL,
    });

    const rebalanceRes = await checkAndRebalance({
      connection,
      keeper: arbBot,
      owner: positionOwner,
      pool: state.pools["WSOL/USDC"],
      priceUpdatePubkey,
      solPriceUsd: tick.SOL,
    });

    if (solRes.didTrade) solTrades++;
    if (solRes.errBps > maxSolErrBps) maxSolErrBps = solRes.errBps;
    if (rebalanceRes.rebalanced) rebalances++;

    lines.push(
      [
        i,
        tick.timestamp,
        tick.SOL.toFixed(4),
        solRes.poolPriceAfter.toFixed(4),
        solRes.errBps.toFixed(2),
        solRes.didTrade,
        rebalanceRes.rebalanced,
        rebalanceRes.driftBps !== undefined
          ? rebalanceRes.driftBps.toFixed(2)
          : "",
      ].join(",")
    );

    if (i % 10 === 0 || i === ticks.length - 1) {
      console.log(
        `Tick ${String(i).padStart(2, "0")}/${ticks.length - 1} (${tick.timestamp.slice(0, 10)}) | ` +
        `SOL: target=${tick.SOL.toFixed(2)} pool=${solRes.poolPriceAfter.toFixed(2)} (${solRes.errBps.toFixed(1)} bps) | ` +
        `rebalance=${rebalanceRes.rebalanced ? "YES" : rebalanceRes.reason ?? "no"}`
      );
    }
  }

  fs.writeFileSync(outCsvPath, lines.join("\n") + "\n");
  console.log(`\nReplay complete across ${ticks.length} ticks.`);
  console.log(
    `SOL trades: ${solTrades}, max error: ${maxSolErrBps.toFixed(2)} bps, rebalances: ${rebalances}`
  );
  console.log(`Output written to ${outCsvPath}`);
}

main().catch((err) => {
  console.error("Replay failed:", err);
  process.exit(1);
});
