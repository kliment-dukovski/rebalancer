use anchor_lang::prelude::*;

pub mod state;
pub mod instructions;
pub mod errors;
pub mod constants;
pub mod cpmm;
pub mod oracle;

pub use instructions::*;

#[cfg(test)]
mod tests;

declare_id!("Gp2QvxdGoYn5D4EY3ratHC6F4xEtJs46J3QxKTipztSQ");

#[program]
pub mod vault {
    use super::*;

    pub fn open_position(
        ctx: Context<OpenPosition>,
        deposit_amount_a: u64,
        deposit_amount_b: u64,
        interval_seconds: u64,
        drift_threshold_bps: u16,
        max_slippage_bps: u16,
    ) -> Result<()> {
        instructions::open_position_handler(
            ctx,
            deposit_amount_a,
            deposit_amount_b,
            interval_seconds,
            drift_threshold_bps,
            max_slippage_bps,
        )
    }

    pub fn withdraw(
        ctx: Context<Withdraw>,
        withdraw_amount_a: u64,
        withdraw_amount_b: u64,
    ) -> Result<()> {
        instructions::withdraw_handler(
            ctx,
            withdraw_amount_a,
            withdraw_amount_b
        )
    }

    pub fn close_position(ctx: Context<ClosePosition>) -> Result<()> {
        instructions::close_position_handler(ctx)
    }

    pub fn rebalance(ctx: Context<Rebalance>) -> Result<()> {
        instructions::rebalance_handler(ctx)
    }
}