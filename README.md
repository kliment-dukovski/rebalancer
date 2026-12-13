# Rebalancer

A Solana capstone that manages a two-asset WSOL/USDC position with a fixed 50/50 target by market value. Owners deposit and withdraw their tokens; a keeper can execute a Raydium CPMM swap when the position's drift threshold and minimum interval permit it.

Built by **Kliment Dukovski and Subhadeep Sengupta** for the Turbin3 capstone.

## Deployment and validation

**Devnet Program ID:**

```text
Gp2QvxdGoYn5D4EY3ratHC6F4xEtJs46J3QxKTipztSQ
```

[View the deployed program on Solana Explorer](https://explorer.solana.com/address/Gp2QvxdGoYn5D4EY3ratHC6F4xEtJs46J3QxKTipztSQ?cluster=devnet).

Devnet deployment was verified on December 13, 2026, at slot **532653543**. [Deployment transaction](https://explorer.solana.com/tx/4YRd5ym9yuhSew15sR5smBGhsYBQFMwEY8j219DbRDoeipt3wHsXJVNU2sFBSETx21B5aebdbVqxtkqHZqAzJyL3?cluster=devnet).

| Environment | What has been verified | Scope |
| --- | --- | --- |
| Public Solana devnet | Deployed program; opening, deposits, partial/full withdrawals, authorization and amount checks, closing, rent refund | Nine lifecycle checks and their parent test: **10 passed, 0 failed** |
| Local Rust/LiteSVM | Instruction lifecycle, rebalance validation, oracle parsing and validation, CPMM instruction encoding | **10 passed, 0 failed** in the recorded devnet-feature local run |
| Surfpool mainnet fork | Actual Raydium CPMM integration using historical prices and an injected mock oracle | Recorded replay: **90 ticks, 41 successful rebalances**, no replay error |
| Frontend | Production build and TypeScript checking; local wallet-driven open, withdrawal and close lifecycle | `npm run build` passed; manual localnet lifecycle exercised with Phantom |

**Scope limitation:** successful rebalance swaps have not been verified on public devnet. The devnet build selects devnet USDC, but the CPMM integration still targets the mainnet Raydium program used by Surfpool.

### Passing devnet tests

![Devnet lifecycle tests: deployed Program ID, nine checks plus parent test, 10 passed and 0 failed](docs/devnet-tests.png)

The screenshot records execution against public devnet. The suite checks:

1. Opening stores the owner, mints, settings and bump; both deposits arrive in the correct position-owned vaults.
2. A withdrawal of zero for both assets rejects with `InvalidAmount`.
3. A withdrawal above the available balance rejects with `InvalidAmount`.
4. Closing funded vaults rejects with `VaultNotEmpty`.
5. An unauthorized withdrawal rejects with `ConstraintSeeds`.
6. An unauthorized close rejects with `ConstraintSeeds`.
7. Partial withdrawal changes both vault and recipient balances by the exact expected amounts.
8. Full withdrawal empties both vaults and restores the owner's starting token balances, measured after test preparation.
9. Closing removes the position and both vault accounts and returns their rent, accounting for the transaction fee.

Rejected-action checks also verify unchanged token balances and position data. Some rejection checks are evaluated by devnet transaction preflight and do not produce an on-chain transaction signature.

Example confirmed devnet transactions from the passing run:

| Action | Transaction |
| --- | --- |
| Open | [4ZqM9teb…](https://explorer.solana.com/tx/4ZqM9tebLgJCWbuH72CmEs862MqcBPpq29X5umd3ZdaJLEgYsZqSyXEvtumRxo7WEhgGcyBB24DzXHrUsosiXk9m?cluster=devnet) |
| Partial withdrawal | [2v23SYBD…](https://explorer.solana.com/tx/2v23SYBDoiyMAZYcZdqxS2AhimENDFLAzsJ5kMQYYaChwBbEEkboXVh6EMR5ntY56i8a9gPgrCVjG84FzU4uZqNa?cluster=devnet) |
| Full withdrawal | [37bJuu2E…](https://explorer.solana.com/tx/37bJuu2E9vdPTZw4PjVygYBHmDrPjpDM9nSX33ppN4RkEYYzj6S1qwkbV6rDM8MGVmRJi5tgopgyWQqGKF8tL6i1?cluster=devnet) |
| Close | [32SpL2WV…](https://explorer.solana.com/tx/32SpL2WVLL16MdLB1Y39GNRLZpJy3sHwKR15DEZRp8w7R7YBaPaV7G1GsKQyXM2W7WNFd1RjKuHxbmP3hsf24Qqb?cluster=devnet) |

## Problem and solution

A portfolio's asset weights change as prices move. An initially equal-value SOL/USDC position can become overweight in SOL after a price increase or underweight after a decrease. Rebalancer stores an owner's strategy and holds its assets in program-controlled vaults. A keeper checks whether enough time has passed and whether the deviation from 50/50 exceeds the configured threshold before submitting a swap.

The program validates the request on-chain. The keeper cannot withdraw the owner's assets or choose arbitrary recipients. Rebalancing targets equal market value; it does not guarantee returns or protect against market losses, trading fees, slippage, or USDC depegging.

## Program specifications

### Instructions

| Instruction | Inputs | Authorization and behavior |
| --- | --- | --- |
| `open_position` | Raw token amounts A/B, interval in seconds, drift threshold in basis points, maximum slippage in basis points | Owner signs. Creates one position and two vaults, stores settings, transfers both deposits. |
| `withdraw` | Raw withdrawal amounts A/B | Owner signs. Transfers tokens from position vaults to token accounts owned by that owner. Allows partial or full withdrawal. |
| `close_position` | No instruction arguments | Owner signs. Both vault balances must be zero. Closes both vaults and the position, returning rent to the owner. |
| `rebalance` | No instruction arguments; oracle and pool accounts supplied | Keeper signs. Validates position, elapsed time, oracle and pool accounts, computes direction and amount, and executes a CPMM swap with the position PDA as authority. Updates the timestamp after a successful swap. |

The keeper is permissionless: it does not need to be the position owner. Ownership is not transferable in this MVP. There is one active position per owner; after closing, that owner can open another at the same PDA.

Both opening deposits must be positive. The interval must be greater than zero. Drift threshold must be **1–5,000 bps** (0.01%–50%); maximum slippage must be **1–1,000 bps** (0.01%–10%). Initial deposits are not required to be exactly 50/50. Existing positions do not have a separate top-up, settings-update, or pause/unpause instruction in this MVP; the frontend displays their stored settings.

Token amounts use base units: WSOL has 9 decimals and USDC has 6. Withdrawal requires at least one positive amount, and neither requested amount may exceed its vault balance. WSOL withdrawal transfers wrapped tokens; it does not automatically unwrap them into native SOL.

### Accounts and ownership

| Account | Address or derivation | Role |
| --- | --- | --- |
| Owner | Wallet signer | Opens, withdraws and closes its own position. |
| Keeper | Wallet signer | Pays for rebalance transactions; cannot redirect withdrawals. |
| Position | PDA: `[b"position", owner]` | Program-owned state; also serves as SPL token authority for both vaults. |
| Vault A | PDA: `[b"vault_a", position]` | SPL Token account holding WSOL, with the position PDA as token authority. |
| Vault B | PDA: `[b"vault_b", position]` | SPL Token account holding USDC, with the position PDA as token authority. |
| Owner token accounts | Matching mint and owner required | Deposit sources and withdrawal destinations. An ATA is supported but not required. |
| Mints | Allowlisted WSOL and build-selected USDC | Identify supported assets and their decimals. |
| Price update | Validated Pyth `PriceUpdateV2`-format account | SOL/USD valuation for rebalancing. Surfpool supplies a local mock. |
| Raydium accounts | Program, authority, config, pool, vaults and observation state | Validated accounts for the CPMM swap. |

`Position` stores `owner`, `mint_a`, `mint_b`, `interval`, `last_rebalance_timestamp`, `drift_threshold_bps`, `max_slippage_bps`, `paused`, and `bump`.

### Rebalance calculation and checks

USDC is treated as $1. Let `A` be the USDC-denominated value of WSOL and `B` the USDC balance:

```text
total value = A + B
drift bps = floor(abs(A - B) × 10,000 / (2 × total value))
swap value ≈ abs(A - B) / 2
```

A 55%/45% allocation has a 5 percentage-point deviation from target, or 500 bps. If WSOL is overweight, the program sells WSOL for USDC; otherwise it sells USDC for WSOL. Rounding, pool fees and execution prices mean the resulting weights may not be exactly 50/50.

The program checks paused state, elapsed interval and nonnegative elapsed time; validates allowed mints and pool accounts; rejects an empty portfolio or zero calculated input; uses checked arithmetic; and derives a minimum output from the oracle valuation and the owner's slippage limit. Failure rolls back the instruction's state changes.

Oracle validation checks the account owner, discriminator, verification level, SOL/USD feed ID, positive price, supported exponent, age and confidence. Maximum age is **60 seconds** and maximum confidence-to-price ratio is **2%**. The simulation writes a Pyth-format fixture locally; it does not fetch or cryptographically verify live Pyth updates.

## Architecture diagrams

### Components and trust boundaries

```mermaid
flowchart TD
    UI["Next.js dashboard"] --> Wallet["Owner wallet"]
    Wallet --> Program["Anchor rebalancer program"]
    Keeper["Keeper process"] --> Program
    Program --> State["Position PDA"]
    Program --> Vaults["WSOL and USDC vaults"]
    Oracle["Validated SOL/USD account"] --> Program
    Program --> CPMM["Raydium CPMM"]
    CPMM --> Vaults
```

The owner controls withdrawals and closing. The position PDA authorizes vault transfers. The keeper submits a rebalance request; the program enforces its conditions and swap accounts.

### Position lifecycle

```mermaid
stateDiagram-v2
    [*] --> NoPosition
    NoPosition --> Funded: Owner opens and deposits both assets
    Funded --> Funded: Eligible keeper rebalance
    Funded --> Funded: Owner withdraws part
    Funded --> Empty: Owner withdraws remaining tokens
    Empty --> NoPosition: Owner closes and receives rent
```

### Local historical replay

```mermaid
flowchart TD
    CSV["Historical SOL price CSV"] --> Clock["Advance local blockchain clock"]
    Clock --> Arb["Move local pool price with arbitrage"]
    Arb --> Mock["Write fresh mock oracle price"]
    Mock --> Check["Keeper checks position eligibility"]
    Check --> Swap["Program executes eligible swap"]
    Check --> Report["CSV replay report"]
    Swap --> Report
```

Each daily tick advances the local clock by one day before the fresh price is written. A new RPC connection after each jump avoids reusing a cached blockhash from before time travel. Historical dates label the input data; the replay advances from the current local clock rather than moving it backward to those calendar dates.

## Technology and layout

| Layer | Technology |
| --- | --- |
| Program | Rust, Anchor 1.1.2, Anchor SPL Token |
| Local tests | LiteSVM and Rust tests |
| Devnet tests | Node test runner, TypeScript, Anchor TypeScript client |
| Frontend | Next.js 16, React 19, TypeScript, custom dashboard styling |
| Browser transactions | `@solana/kit`, Codama client, Wallet Standard |
| Simulation | Surfpool, Raydium CPMM, `@solana/web3.js`, historical CSV |

| Path | Contents |
| --- | --- |
| `anchor/programs/vault/src/instructions/` | Open, withdraw, close and rebalance handlers and account constraints |
| `anchor/programs/vault/src/state/position.rs` | Position state |
| `anchor/programs/vault/src/constants.rs` | Network-selected mint and integration constants |
| `anchor/programs/vault/src/oracle.rs` | Price parsing, validation and quotes |
| `anchor/programs/vault/src/cpmm.rs` | Raydium account validation and CPI construction |
| `anchor/programs/vault/src/tests.rs` | Local lifecycle and validation tests |
| `sim/src/devnet-lifecycle.test.ts` | Tests against the public devnet deployment |
| `sim/src/setup.ts`, `keeper.ts`, `replay.ts`, `arb.ts` | Local pool setup, mock price injection, keeper and replay |
| `app/components/rebalancer-dashboard.tsx` | Demo and localnet dashboard |
| `app/lib/rebalancer/` | Account reads and frontend instruction construction |
| `app/generated/vault/` | Codama-generated client |
| `docs/devnet-tests.png` | Passing devnet test screenshot |

## Install dependencies

Prerequisites: Node.js and npm, Rust, Solana CLI, Anchor 1.1.2, and Surfpool for the local swap demo. The verified environment used Solana CLI 4.1.2 and Surfpool 1.6.1. Devnet deployment required sBPFv3; the successful build used platform tools v1.57.

```bash
git clone https://github.com/kliment-dukovski/rebalancer.git
cd rebalancer
npm ci
npm --prefix sim ci
```

The frontend and simulator have separate dependencies. Install both before running the root frontend build because TypeScript also checks simulator sources.

## Reproduce the devnet lifecycle tests

These tests run against the deployed program, not LiteSVM or Surfpool. They require a local Anchor IDL and an explicitly selected wallet funded with test SOL and test USDC.

### Prepare the wallet and IDL

Use `solana config get` to find your wallet's keypair path. Set `ANCHOR_WALLET` to that absolute path; it can differ from `~/.config/solana/id.json`.

```bash
export ANCHOR_WALLET=/absolute/path/to/your/devnet-wallet.json
solana-keygen pubkey "$ANCHOR_WALLET"
solana balance --keypair "$ANCHOR_WALLET" --url devnet
```

Fund that public address with at least **0.05 devnet SOL** and **1 test USDC**. Obtain test USDC from [Circle's faucet](https://faucet.circle.com/) with **Solana Devnet** selected. The script discovers a funded token account owned by the selected wallet; it does not require the USDC to be in its ATA.

Generate the IDL locally if `anchor/target/idl/vault.json` is absent:

```bash
cd anchor
anchor build --ignore-keys -- --features devnet
cd ..
```

This intermediate Anchor build creates the IDL. For deployment, use the explicit sBPFv3 build documented below. Building locally does not update the deployed program.

### Run

From the repository root:

```bash
npm --prefix sim run typecheck
cd sim
npx tsx --test src/devnet-lifecycle.test.ts
```

The script verifies the devnet genesis hash and deployed program, then deposits **0.01 WSOL and 1 USDC**. It wraps a SOL shortfall as needed, checks rejection cases and exact balances, withdraws the tokens and closes the position. Returned WSOL remains wrapped in the owner's token account. Successful completion returns deposited tokens and position/vault rent; transaction fees and any newly created owner token-account rent remain spent or allocated.

The suite refuses to run if this wallet already has a position. Use a dedicated funded test wallet, run it alone without concurrent transactions from that wallet, and inspect failures before rerunning. If a run stops after opening, the position can remain open. Do not delete the wallet keypair.

RPC reads are batched and paced. For public endpoint rate limits, optionally export `DEVNET_RPC_URL` with a devnet endpoint you control before running; the genesis check still enforces devnet. Keep provider API keys out of commits and screenshots.

Expected recorded summary: **10 tests, 10 passed, 0 failed**, comprising nine subtests and their parent test. The suite does not execute a successful rebalance swap on devnet.

## Build and deploy the devnet program

The `devnet` Cargo feature changes USDC to Circle's devnet mint. With no feature, the program retains mainnet USDC for the Surfpool demo. WSOL's mint is the same in both configurations.

| Setting | Default Surfpool build | Devnet-feature build |
| --- | --- | --- |
| WSOL mint | `So11111111111111111111111111111111111111112` | Same |
| USDC mint | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |
| Successful swaps | Demonstrated on a mainnet fork | Not demonstrated; mainnet CPMM constant is not replaced by this feature |

The following deployment steps are for maintainers with the existing program identity keypair and upgrade authority. Testing the existing deployment does not require either deployment key. Never commit private keys or recovery phrases.

From `anchor/`:

```bash
anchor build --ignore-keys -- --features devnet
cargo build-sbf \
  --manifest-path programs/vault/Cargo.toml \
  --arch v3 \
  --tools-version v1.57 \
  -- --features devnet
readelf -h target/deploy/vault.so | grep Flags
```

The executable flags should identify **v3 (`0x3`)**. Then:

```bash
solana program deploy target/deploy/vault.so \
  --program-id target/deploy/vault-keypair.json \
  --url devnet
solana program show Gp2QvxdGoYn5D4EY3ratHC6F4xEtJs46J3QxKTipztSQ --url devnet
```

Both build configurations write the same `target/deploy/vault.so` path. Rebuild for the intended environment before deploying. Retain `--ignore-keys` in Anchor commands to avoid an unintended source program-ID change. A new independent deployment requires its own program ID and matching source, configuration and generated client changes.

## Local tests and Surfpool demo

### Local program tests

The local tests load the compiled executable. Rebuild the default simulation binary before running the default-feature tests:

```bash
cd anchor
anchor build --ignore-keys
cargo test
cd ..
```

These are local tests. They do not send transactions to public devnet and are not the devnet screenshot evidence.

### Start Surfpool and deploy locally

In a terminal, start a local mainnet fork and keep it running:

```bash
cd anchor
surfpool start --network mainnet --no-deploy
```

In another terminal, from `anchor/`, fund the selected CLI payer on the local network if needed, then deploy the default binary:

```bash
solana airdrop 10 --url http://127.0.0.1:8899
solana program deploy target/deploy/vault.so \
  --program-id target/deploy/vault-keypair.json \
  --url http://127.0.0.1:8899
```

The datasource is mainnet, but these transactions execute on local Surfpool. Do not point simulation scripts at a public network. `surfnet_*` account and clock modifications are local testing utilities.

### Configure the pool and frontend

From the repository root:

```bash
RPC_URL=http://127.0.0.1:8899 npm --prefix sim run setup
npm run dev
```

Setup seeds or reuses a WSOL/USDC CPMM pool and writes `sim/state.json`. Its admin and arbitrage keys are disposable local simulation identities; do not use them as public-network wallets. If the key files referenced by `sim/src/config.ts` are absent, create separate disposable local keypairs at those paths before setup. Do not replace the program identity keypair with a simulation key.

Open [http://localhost:3000](http://localhost:3000). The dashboard starts with a clearly labeled sample-data demo; connecting a wallet does not automatically leave demo mode. Choose **Use localnet** for on-chain local accounts.

Use a separate browser test wallet on Localnet. The verified manual flow used Phantom's Localnet option. Wallet-specific preview limitations were encountered during testing; a successful local pre-sign simulation does not guarantee the extension will display a successful preview. Investigate unexpected warnings and verify the network and transaction rather than treating warnings as generally safe to bypass.

The browser wallet is separate from the CLI payer. Airdrop it local SOL:

```bash
solana airdrop 10 YOUR_BROWSER_WALLET_PUBLIC_KEY --url http://127.0.0.1:8899
```

Set its local test USDC balance using Surfpool, replacing the placeholder with that same public key:

```bash
curl http://127.0.0.1:8899 \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"surfnet_setTokenAccount","params":["YOUR_BROWSER_WALLET_PUBLIC_KEY","EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",{"amount":1000000000,"state":"initialized"}]}'
```

This sets **1,000 local USDC**. In **Position settings**, import `sim/state.json`; it contains the public pool configuration. Open a position with both assets. The UI wraps available native SOL as needed while retaining a fee/rent reserve. To start near 50/50, choose deposits with equal value at the first CSV price, rather than assuming the form's example amounts match that price.

### Run the replay for the browser position

From the repository root, replace the owner placeholder with the public address that opened the position:

```bash
REBALANCE_OWNER=YOUR_BROWSER_WALLET_PUBLIC_KEY npm --prefix sim run replay
```

The arbitrage bot signs keeper requests; the owner does not need to sign each rebalance. Each tick advances local time, moves the pool toward the historical price, injects a fresh mock oracle account, and evaluates the position. Results are written to `sim/out/arb_check.csv`. The reported pool/arbitrage trade count is distinct from the position's rebalance count.

In the recorded run, the replay completed **90 ticks**, **82 pool arbitrage trades**, and **41 rebalances**, with a maximum reported pool-price error of **27.69 bps**. Counts depend on settings and starting state; this run continued from an existing test position, so it is integration evidence, not a clean backtest or a profit comparison.

Once replay stops, the mock oracle becomes stale after 60 seconds of local chain time; the dashboard then hides SOL valuation and disables rebalance. Replaying again restarts the input price series using current balances; it does not reset the portfolio. Withdrawals and closing do not depend on a fresh oracle price.

### Frontend validation and client generation

```bash
npm --prefix sim run typecheck
npm run build
```

The shipped dashboard supports sample-data demo mode and the local Surfpool endpoint. It is not a devnet frontend. Activity and valuation charts reflect the browser session, not a historical transaction index or a complete performance record. Settings are established at opening and are read-only for an existing position.

When instruction interfaces change, regenerate the client from the matching Anchor IDL:

```bash
npm run codama:js
```

This is an educational MVP. It has not been independently audited or validated as a production deployment. Live oracle delivery, production keeper operation, complete devnet swap infrastructure, and settings-update instructions remain outside the demonstrated implementation.
