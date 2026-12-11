use crate::errors::VaultError;
use crate::state::Position;
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct Rebalance<'info> {
    pub keeper: Signer<'info>,

    #[account(
        mut,
        seeds = [b"position", position.owner.as_ref()],
        bump = position.bump,
    )]
    pub position: Account<'info, Position>,
}

pub fn rebalance_handler(ctx: Context<Rebalance>) -> Result<()> {
    require!(!ctx.accounts.position.paused, VaultError::PositionPaused);

    let now = Clock::get()?.unix_timestamp;

    let elapsed_now = now
        .checked_sub(ctx.accounts.position.last_rebalance_timestamp)
        .ok_or(VaultError::MathOverflow)?;

    require!(elapsed_now >= 0, VaultError::InvalidTimestamp);

    let elapsed = elapsed_now as u64;

    require!(
        elapsed >= ctx.accounts.position.interval,
        VaultError::RebalanceTooSoon
    );

    Ok(())
}
