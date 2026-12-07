# Market Simulation & Rebalancing Test Guide


## 1. Why Use a Simulation?

Testing an automated portfolio rebalancer directly on Solana mainnet or devnet has major drawbacks:

- **Mainnet is expensive and slow:** Testing with real money risks real losses, and waiting for real market cycles (months of price swings) would take months.
- **Devnet is unrealistic:** Public devnet liquidity pools are often empty, broken, or have fake prices that do not move like real markets.
- **Pure math spreadsheets miss on-chain reality:** Backtesting in Excel or Python ignores real blockchain constraints like Automated Market Maker (AMM) slippage, swap fees, token decimals, and transaction execution.

Our **local market simulation** solves all three problems. Using **Surfpool** (a local Solana validator that can clone real mainnet programs on demand), we run the **actual Raydium CPMM program** locally, seed it with realistic liquidity, and fast-forward through months of real historical market prices in seconds—at zero cost and with 100% repeatability.

---

## 2. What Data Did We Need, and How Does Historical Data Help?

A rebalancer's job is to maintain target portfolio weights (for example, keeping a vault balanced between two assets and cash/USDC). When one asset surges in value and the other drops, the portfolio drifts away from its target weights, and the rebalancer sells some of the winner to buy more of the laggard.

To test that mechanism properly, we need:
1. **At least 2 distinct assets** priced in a common quote currency (`USDC`).
2. **A time series of prices** showing how both assets move relative to each other over time.

**How historical data helps:**
- **Real market regimes:** Historical prices naturally include rallies, sharp crashes, sideways chop, and periods where the two assets move in opposite directions.
- **Stress-testing triggers & slippage:** We can verify whether our rebalance threshold triggers at the right moments, how much value is lost to Raydium's `0.25%` swap fee and slippage, and whether the vault stays balanced through real volatility.

---

## 3. Why Daily Closing Prices of 2 Assets (SOL & GOLD), and How Were Dates Chosen?

### Why 2 Assets (`SOL` and `GOLD`)?
- **Minimum viable portfolio:** Two volatile assets paired against `USDC` (`mSOL/USDC` and `mGOLD/USDC`) is the simplest setup that still creates real cross-asset portfolio drift.
- **Uncorrelated behavior:** Pairing a high-volatility crypto asset (`SOL`) with a traditional store-of-value commodity (`GOLD`) creates frequent divergence—when one moves sharply and the other lags or moves differently, the rebalancer is forced to act.

### Why Daily Closing Prices?
- **Signal without noise:** Using one closing price per day (`00:00:00 UTC`) captures meaningful multi-week trends and daily swings without requiring thousands of intraday ticks that would slow down on-chain replay.
- **Clean alignment:** Both assets share the exact same daily timestamps, so every tick in the simulation represents one synchronized market day.

### Why a 365-Day vs. 90-Day Window, and How Start/End Dates Were Chosen
- **The 365-day rationale:** A 1-year (365-day) rolling window is the standard benchmark for portfolio backtesting because it spans multiple market cycles and seasons.
- **Current dataset in `sim/data/prices.csv`:** Right now, `sim/data/prices.csv` contains **90 daily ticks** starting **`2026-08-17`** and ending **`2026-11-14`** (a recent 3-month window leading up to when the simulator was created).
  - Even within these 90 days, both assets experience significant swings:
    - **SOL:** starts at **$76.02**, rallies to **$109.14**, and pulls back to **$70.28**.
    - **GOLD:** starts at **$4,419.51**, reaches **$4,673.67**, and drops to **$3,801.10**.
  - **Note:** Because the simulator reads `prices.csv` dynamically, expanding the file to a full **365 days** (or any custom start/end date range) requires **zero code changes**—only updating the CSV.

---

## 4. How the Data Is Extracted and Structured

1. **Extraction:** Historical daily closing prices (in USD) for `SOL` and `GOLD` are collected for the target date range and aligned by UTC date.
2. **Normalization into `sim/data/prices.csv`:** The data is stored as a simple 3-column CSV:
   ```csv
   timestamp,SOL,GOLD
   2026-08-17T00:00:00.000Z,76.02,4419.51
   2026-08-18T00:00:00.000Z,77.05,4336.39
   ...
   ```
3. **Mapping to On-Chain Tokens (`sim/src/config.ts` & `sim/src/types.ts`):**
   - `USDC` (6 decimals) — the quote currency.
   - `mSOL` (9 decimals) — simulated SOL token, traded in the `mSOL/USDC` pool.
   - `mGOLD` (6 decimals) — simulated GOLD token, traded in the `mGOLD/USDC` pool.

---

## 5. How the Simulation Works

The simulation has three phases: **Setup**, **Market Replay (Arb Bot)**, and **Rebalancing (Keeper Bot)**.

```
prices.csv (Day 1..N)
       │
       ▼
┌─────────────────────────────────────────────────────────┐
│  1. Arbitrage Bot (arb.ts)                              │
│     Compares Raydium pool price vs. historical price.   │
│     If gap > 0.30%, swaps on Raydium to match market.   │
└─────────────────────────────────────────────────────────┘
       │
       ▼  (Pool prices now match historical Day N)
┌─────────────────────────────────────────────────────────┐
│  2. Keeper / Rebalancer Bot (Planned Integration)       │
│     Reads vault balances + current pool prices.         │
│     If portfolio weights drifted past threshold,        │
│     calls the Vault program's rebalance instruction.    │
└─────────────────────────────────────────────────────────┘
```

### How the `arb` Script Works (`sim/src/arb.ts` & `sim/src/replay.ts`)
In the real world, arbitrage traders keep DEX pool prices aligned with global market prices. Our `arb` script plays that exact role:
1. Reads the current token reserves (`baseHuman`, `quoteHuman`) directly from the on-chain Raydium pool vaults.
2. Computes the current pool price (`quoteHuman / baseHuman`) and compares it to the day's historical `targetPrice`.
3. Checks if the price gap exceeds `ARB_THRESHOLD_BPS` (**30 bps / 0.30%**), which is set just above Raydium's **25 bps (0.25%)** pool fee so trades are economically realistic.
4. If the gap is larger than 0.30%, it uses the constant-product AMM formula ($k = \text{base} \times \text{quote}$) to compute the exact swap size needed to move the pool price to `targetPrice`, and submits a real `swap_base_input` transaction to the Raydium CPMM program.
5. `replay.ts` loops through every row of `prices.csv` and logs the before/after prices and tracking error (in basis points) to `sim/out/arb_check.csv`.

### How the `keeper` Script Will Work (Next Step)
In a live DeFi protocol, a **keeper** is an off-chain bot that monitors the on-chain vault and triggers rebalances when needed:
1. After the `arb` bot updates the pools to Day *N*'s prices, the keeper reads the vault's `mSOL`, `mGOLD`, and `USDC` holdings and calculates current portfolio weights.
2. If any asset's weight has drifted beyond the allowed band (e.g., ±5% from target), the keeper sends a transaction to the on-chain **Vault** program.
3. The Vault program executes the rebalance swap(s) through the simulated Raydium CPMM pools—experiencing real AMM fees and slippage.

---

## 6. Integration Plan (Connecting `sim/` to the Vault Program)

Currently, `sim/` independently runs the market replay (`setup.ts` + `replay.ts` + `arb.ts`), while `anchor/programs/vault` is still the starter SOL deposit/withdraw vault. To integrate them:

1. **Add Rebalancing Logic to the Vault Program (`anchor/programs/vault`):** Implement multi-asset vault state, target weights, drift threshold checks, and CPI swaps into Raydium CPMM.
2. **Deploy Vault to Surfpool:** Include the compiled Vault program in the local Surfpool environment alongside Raydium CPMM.
3. **Add `keeper.ts` to `sim/src/`:** Create a keeper module that inspects the vault state on each tick and calls the Vault's `rebalance` instruction when drift exceeds the threshold.
4. **Update `replay.ts`:** On each historical day tick:
   - Run `arbitragePool(...)` for `mSOL/USDC` and `mGOLD/USDC`.
   - Run `checkAndRebalance(...)` via the keeper.
   - Record portfolio value, weights, rebalance events, and fees to `sim/out/`.

---

## 7. Setup & How to Run the Current Simulation

### Prerequisites
- **Node.js** (v20+ recommended) and `npm`
- **Surfpool** running locally on `http://127.0.0.1:8899` (with Raydium CPMM `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C` available/forked from mainnet)

### Steps
1. **Install simulator dependencies:**
   ```bash
   cd sim
   npm install
   ```
2. **Initialize pools and fund the arbitrage bot:**
   ```bash
   npm run setup
   ```
   This creates `USDC`, `mSOL`, and `mGOLD` mints, initializes both Raydium CPMM pools with **$1,000,000 USDC** liquidity each at Day 0 prices, funds `arb-bot`, and writes `sim/state.json`.
3. **Run the historical market replay:**
   ```bash
   npm run replay
   ```
   This replays every daily tick in `sim/data/prices.csv`, executes arbitrage swaps on-chain, prints progress every 10 ticks, and writes detailed results to `sim/out/arb_check.csv`.
4. **Verify results:**
   Check `sim/out/arb_check.csv` to confirm that `pool_SOL` and `pool_GOLD` closely track `target_SOL` and `target_GOLD` with low error (`err_bps`).
