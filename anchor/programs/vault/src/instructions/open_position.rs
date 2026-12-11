use crate::state::Position;
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount, TransferChecked};
use crate::errors::VaultError;
use crate::constants::{WSOL_MINT, USDC_MINT};

#[derive(Accounts)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        init,
        payer = owner,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"position", owner.key().as_ref()],
        bump
    )]
    pub position: Account<'info, Position>,

    #[account(
        init,
        payer = owner,
        seeds = [b"vault_a", position.key().as_ref()],
        bump,
        token::mint = mint_a,
        token::authority = position
    )]
    pub vault_a: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = owner,
        seeds = [b"vault_b", position.key().as_ref()],
        bump,
        token::mint = mint_b,
        token::authority = position
    )]
    pub vault_b: Account<'info, TokenAccount>,

    pub mint_a: Account<'info, Mint>,
    pub mint_b: Account<'info, Mint>,

    #[account(
        mut,
        token::mint = mint_a,
        token::authority = owner
    )]
    pub owner_token_a: Account<'info, TokenAccount>,
    #[account(
        mut,
        token::mint = mint_b,
        token::authority = owner
    )]
    pub owner_token_b: Account<'info, TokenAccount>,

    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,

}

pub fn open_position_handler(
    ctx: Context<OpenPosition>,
    deposit_amount_a: u64,
    deposit_amount_b: u64,
    interval_seconds: u64,
    drift_threshold_bps: u16,
    max_slippage_bps: u16,
) -> Result<()> {
    require!(deposit_amount_a > 0 && deposit_amount_b > 0, VaultError::InvalidAmount);
    require!(interval_seconds > 0, VaultError::InvalidInterval);
    require!(
        drift_threshold_bps > 0 && drift_threshold_bps <= 5_000,
        VaultError::InvalidDriftThreshold
    );
    require!(
        max_slippage_bps > 0 && max_slippage_bps <= 1_000,
        VaultError::InvalidMaxSlippage
    );
    require!(ctx.accounts.mint_a.key() == WSOL_MINT && ctx.accounts.mint_b.key() == USDC_MINT, VaultError::InvalidMint);

    ctx.accounts.position.owner = ctx.accounts.owner.key();
    ctx.accounts.position.mint_a = ctx.accounts.mint_a.key();
    ctx.accounts.position.mint_b = ctx.accounts.mint_b.key();
    ctx.accounts.position.interval = interval_seconds;
    ctx.accounts.position.last_rebalance_timestamp = Clock::get()?.unix_timestamp;
    ctx.accounts.position.drift_threshold_bps = drift_threshold_bps;
    ctx.accounts.position.max_slippage_bps = max_slippage_bps;
    ctx.accounts.position.paused = false;
    ctx.accounts.position.bump = ctx.bumps.position;

    let cpi_accounts_a = TransferChecked {
        from: ctx.accounts.owner_token_a.to_account_info(),
        mint: ctx.accounts.mint_a.to_account_info(),
        to: ctx.accounts.vault_a.to_account_info(),
        authority: ctx.accounts.owner.to_account_info(),
    };

    let cpi_ctx_a = CpiContext::new(
        ctx.accounts.token_program.key(),
        cpi_accounts_a
    );
    anchor_spl::token::transfer_checked(
        cpi_ctx_a,
        deposit_amount_a,
        ctx.accounts.mint_a.decimals
    )?;

    let cpi_accounts_b = TransferChecked {
        from: ctx.accounts.owner_token_b.to_account_info(),
        mint: ctx.accounts.mint_b.to_account_info(),
        to: ctx.accounts.vault_b.to_account_info(),
        authority: ctx.accounts.owner.to_account_info(),
    };

    let cpi_ctx_b = CpiContext::new(
        ctx.accounts.token_program.key(),
        cpi_accounts_b
    );
    anchor_spl::token::transfer_checked(
        cpi_ctx_b,
        deposit_amount_b,
        ctx.accounts.mint_b.decimals
    )?;
        Ok(())
}
