# Task List — Execution Track (Subhadeep)
This checklist covers the **Execution** track from the project work split, aligned with [SIMULATION_GUIDE.md](file:///home/subha/code/builders-Q4/rebalancer/sim/SIMULATION_GUIDE.md) (**Surfpool** local validator on `http://127.0.0.1:8899` with **mainnet Raydium CPMM** `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C` forked on demand) and the current state of `anchor/programs/vault/` and `sim/`.
> **Coordination note:** Before writing handlers that read or mutate `Position`, align with Kliment on any additions to `Position` state (e.g., drift threshold bps, target allocation, rebalance mode, pinned pool/oracle pubkeys, paused flag) and instruction interfaces so both tracks stay in sync.
---
## 0. Alignment & Interface Agreement (with Kliment)
- [ ] Review current `Position` account in `anchor/programs/vault/src/state/position.rs` (`owner`, `mint_a`, `mint_b`, `interval`, `last_rebalance_timestamp`, `bump`).
- [ ] Confirm `Position` stays **2-asset (`WSOL` + `USDC`, 50/50 target)** for MVP (multi-asset/`mGOLD` deferred to v2), and agree on extra fields for **drift-based rebalancing** (`drift_threshold_bps`, `max_slippage_bps`, `paused`, pinned pool/oracle pubkeys).
- [ ] Keep `WSOL_MINT` and `USDC_MINT` hardcoded in `constants.rs` / `open_position.rs` (`sim/` will be adapted to use `WSOL`/`USDC` on Surfpool).
- [ ] Agree on `rebalance_position` instruction signature, accounts struct, and error codes (`anchor/programs/vault/src/errors.rs`).
---
## 1. Raydium CPMM CPI Feasibility Spike (Surfpool Mainnet Fork)
- [ ] Review `sim/src/raydium.ts` and `sim/src/config.ts`, which already define the mainnet Raydium CPMM program ID (`CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`), PDA derivations (`deriveAmmConfig`, `deriveAuthority`, `derivePoolPdas`), and `swap_base_input` instruction discriminator + account layout.
- [ ] Decide how to invoke Raydium CPMM from Anchor (`anchor/programs/vault/`):
  - Add Raydium CPMM CPI crate / IDL interface, **or** build a minimal typed CPI helper (`swap_base_input` discriminator + `AccountMeta`s matching `sim/src/raydium.ts`) signed by the `position` PDA (`seeds = [b"position", owner.key().as_ref()], bump`).
- [ ] Validate CPI feasibility against **Surfpool** (with Raydium CPMM forked from mainnet and pools initialized via `cd sim && npm run setup`) to confirm the `position` PDA can sign as the swap authority for `vault_a` and `vault_b`.
---
## 2. Oracle Adapter, Allocation Math & Rebalance Handler
### Oracle Adapter (`anchor/programs/vault/src/`)
- [ ] Choose and integrate the on-chain price feed (e.g., Pyth mainnet feed forked via Surfpool, plus a configurable/mock oracle adapter for `mSOL`/`mGOLD` simulated mints in Surfpool if needed).
- [ ] Pin the expected oracle feed ID(s) in `constants.rs` or `Position` state so arbitrary price accounts cannot be passed.
- [ ] Implement price validation checks:
  - Price > 0 and valid exponent normalization.
  - Staleness / max age check against `Clock::get()?.unix_timestamp`.
  - Confidence interval check (reject overly wide confidence bands).
### Allocation Math
- [ ] Compute current quote (`USDC`) value of vault holdings using oracle price and token decimals (`9` for SOL/mSOL, `6` for USDC/mGOLD).
- [ ] Implement target allocation math (e.g., 50/50 or configured target weights) using checked `u128` arithmetic to avoid overflow and precision loss.
- [ ] Compute **drift-based trigger eligibility** (chosen mode, matching `sim/`):
  - Current asset weight deviation in bps from target weight >= configured `drift_threshold_bps` (e.g., 500 bps / ±5%).
  - *(Optional cooldown guard: `now - position.last_rebalance_timestamp >= min_cooldown_seconds` if needed, rather than pure interval-only triggering.)*
- [ ] Compute exact `amount_in` to swap (from overweight vault to underweight vault) and `minimum_amount_out` bounded by `max_slippage_bps` and max trade size.
### `rebalance_position` Instruction (`anchor/programs/vault/src/instructions/`)
- [ ] Create `rebalance_position.rs` and export it in `instructions/mod.rs` and `lib.rs`.
- [ ] Enforce account & security constraints:
  - Pin mints, Raydium CPMM program ID (`CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C`), pool ID, and canonical pool vaults.
  - Validate `vault_a` and `vault_b` belong to `position`.
  - Keeper pays transaction fees and **never** gains custody of vault funds.
- [ ] Execute Raydium CPMM `swap_base_input` CPI signed by `position` PDA.
- [ ] Post-swap checks:
  - Verify `minimum_amount_out` received.
  - Verify post-swap vault balances moved closer to target allocation.
  - Update `position.last_rebalance_timestamp` and emit a rebalance event.
- [ ] Regenerate Codama TypeScript client (`npm run codama:js` / `npm run setup`) and deploy the updated Vault program to Surfpool.
---
## 3. Keeper Monitoring & Simulation Integration (`sim/`)
- [ ] Create `sim/src/keeper.ts` (as outlined in `sim/SIMULATION_GUIDE.md` Section 6):
  - Read `Position` state and `vault_a` / `vault_b` token balances (`WSOL` and `USDC`) on Surfpool.
  - Build and submit `rebalance_position` transactions using `@solana/kit` + the Codama-generated client (`app/generated/vault/`), computing `minimum_amount_out` from pool reserves and simulating before sending.
- [ ] Update `sim/src/setup.ts` (if needed) to use the hardcoded `WSOL_MINT` / `USDC_MINT` pool on Surfpool so it matches the Anchor program's mint checks.
- [ ] Integrate `keeper.ts` into `sim/src/replay.ts`:
  - On each historical day tick in `sim/data/prices.csv`, after `arbitragePool(...)` aligns the `SOL/USDC` pool, run `checkAndRebalance(...)` for the 2-asset vault.
  - Log portfolio value, `SOL`/`USDC` weights, rebalance events, and Raydium `0.25%` swap fees/slippage to `sim/out/`.
---
## 4. Swap & Oracle Tests
- [ ] Unit & integration tests in `anchor/programs/vault/src/tests.rs` (LiteSVM) and Surfpool integration tests:
  - Happy-path rebalance: overweight asset → swaps into underweight asset via Raydium CPMM CPI.
  - Oracle security tests: rejects stale price, negative/zero price, wide confidence interval, and wrong feed ID.
  - Slippage & bounds tests: rejects swap when output is below `minimum_amount_out` or trade size exceeds bounds.
  - Account validation tests: rejects wrong mints, wrong pool/program ID, or non-canonical vaults.
- [ ] Run full historical replay (`cd sim && npm run setup && npm run replay`) on Surfpool with the deployed Vault program and verify `sim/out/` metrics.
