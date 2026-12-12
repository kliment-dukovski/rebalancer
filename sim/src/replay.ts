import fs from "node:fs";
import path from "node:path";
import { Connection, Keypair } from "@solana/web3.js";
import { parse } from "csv-parse/sync";
import { arbitragePool } from "./arb.js";
import { PATHS } from "./config.js";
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

async function main(): Promise<void> {
  if (!fs.existsSync(PATHS.stateJson)) {
    throw new Error(
      `Missing ${PATHS.stateJson}. Run "npm run setup" against Surfpool first.`
    );
  }

  const state = JSON.parse(fs.readFileSync(PATHS.stateJson, "utf8")) as SimState;
  const connection = new Connection(state.rpcUrl, "confirmed");
  const arbBot = loadKeypair(PATHS.arbBotKeypair);
  const ticks = readPrices();

  fs.mkdirSync(PATHS.outDir, { recursive: true });
  const outCsvPath = path.join(PATHS.outDir, "arb_check.csv");
  const lines: string[] = [
    "tick,timestamp,target_SOL,pool_SOL,sol_err_bps,sol_traded",
  ];

  let solTrades = 0;
  let maxSolErrBps = 0;

  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i];

    const solRes = await arbitragePool({
      connection,
      arbBot,
      pool: state.pools["WSOL/USDC"],
      baseToken: state.tokens.WSOL,
      quoteToken: state.tokens.USDC,
      targetPrice: tick.SOL,
    });

    if (solRes.didTrade) solTrades++;
    if (solRes.errBps > maxSolErrBps) maxSolErrBps = solRes.errBps;

    lines.push(
      [
        i,
        tick.timestamp,
        tick.SOL.toFixed(4),
        solRes.poolPriceAfter.toFixed(4),
        solRes.errBps.toFixed(2),
        solRes.didTrade,
      ].join(",")
    );

    if (i % 10 === 0 || i === ticks.length - 1) {
      console.log(
        `Tick ${String(i).padStart(2, "0")}/${ticks.length - 1} (${tick.timestamp.slice(0, 10)}) | ` +
          `SOL: target=${tick.SOL.toFixed(2)} pool=${solRes.poolPriceAfter.toFixed(2)} (${solRes.errBps.toFixed(1)} bps)`
      );
    }
  }

  fs.writeFileSync(outCsvPath, lines.join("\n") + "\n");
  console.log(`\nReplay complete across ${ticks.length} ticks.`);
  console.log(`SOL trades: ${solTrades}, max error: ${maxSolErrBps.toFixed(2)} bps`);
  console.log(`Output written to ${outCsvPath}`);
}

main().catch((err) => {
  console.error("Replay failed:", err);
  process.exit(1);
});
