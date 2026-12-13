use crate::constants::{USDC_MINT, WSOL_MINT};
use crate::cpmm::{self, SwapBaseInputAccounts};
use crate::errors::VaultError;
use crate::oracle;
use crate::state::Position;
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

#[derive(Accounts)]
pub struct Rebalance<'info> {
    pub keeper: Signer<'info>,

    #[account(
        mut,
        seeds = [b"position", position.owner.as_ref()],
        bump = position.bump,
    )]
    pub position: Account<'info, Position>,

    #[account(
        mut,
        seeds = [b"vault_a", position.key().as_ref()],
        bump,
        token::mint = position.mint_a,
        token::authority = position,
    )]
    pub vault_a: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [b"vault_b", position.key().as_ref()],
        bump,
        token::mint = position.mint_b,
        token::authority = position,
    )]
    pub vault_b: Account<'info, TokenAccount>,

    /// CHECK: Validated in `oracle::load_sol_usd_price` against `PYTH_RECEIVER_PROGRAM_ID` and `SOL_USD_FEED_ID`.
    pub price_update: UncheckedAccount<'info>,

    /// CHECK: Validated in `cpmm::validate_cpmm_pool_accounts` against `CPMM_PROGRAM`.
    pub cpmm_program: UncheckedAccount<'info>,

    /// CHECK: Validated in `cpmm::validate_cpmm_pool_accounts` as the Raydium CPMM authority PDA.
    pub authority: UncheckedAccount<'info>,

    /// CHECK: Used to derive and validate `pool_state` in `cpmm::validate_cpmm_pool_accounts`.
    pub amm_config: UncheckedAccount<'info>,

    /// CHECK: Validated in `cpmm::validate_cpmm_pool_accounts` as the Raydium CPMM `pool_state` PDA.
    #[account(mut)]
    pub pool_state: UncheckedAccount<'info>,

    /// CHECK: Validated in `cpmm::validate_cpmm_pool_accounts` as the Raydium CPMM `input_vault` PDA.
    #[account(mut)]
    pub input_vault: UncheckedAccount<'info>,

    /// CHECK: Validated in `cpmm::validate_cpmm_pool_accounts` as the Raydium CPMM `output_vault` PDA.
    #[account(mut)]
    pub output_vault: UncheckedAccount<'info>,

    pub input_token_program: Program<'info, Token>,
    pub output_token_program: Program<'info, Token>,

    pub input_token_mint: Account<'info, Mint>,
    pub output_token_mint: Account<'info, Mint>,

    /// CHECK: Validated in `cpmm::validate_cpmm_pool_accounts` as the Raydium CPMM `observation_state` PDA.
    #[account(mut)]
    pub observation_state: UncheckedAccount<'info>,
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

    require!(
        ctx.accounts.position.mint_a == WSOL_MINT && ctx.accounts.position.mint_b == USDC_MINT,
        VaultError::InvalidMint
    );

    let price = oracle::load_sol_usd_price(&ctx.accounts.price_update.to_account_info(), now)?;

    let wsol_balance = ctx.accounts.vault_a.amount;
    let usdc_balance = ctx.accounts.vault_b.amount;

    let wsol_value_usdc = oracle::quote_wsol_in_usdc(wsol_balance, &price)?;
    let total_value_usdc = (wsol_value_usdc as u128)
        .checked_add(usdc_balance as u128)
        .ok_or(VaultError::MathOverflow)?;
    require!(total_value_usdc > 0, VaultError::InvalidAmount);

    let diff_usdc = wsol_value_usdc.abs_diff(usdc_balance) as u128;
    let drift_bps = diff_usdc
        .checked_mul(10_000)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(
            total_value_usdc
                .checked_mul(2)
                .ok_or(VaultError::MathOverflow)?,
        )
        .ok_or(VaultError::MathOverflow)?;
    require!(
        drift_bps >= ctx.accounts.position.drift_threshold_bps as u128,
        VaultError::DriftBelowThreshold
    );

    let wsol_to_usdc = wsol_value_usdc > usdc_balance;
    let swap_value_usdc = u64::try_from(diff_usdc / 2)
        .map_err(|_| error!(VaultError::MathOverflow))?;

    let (
        amount_in,
        expected_input_mint,
        expected_output_mint,
        input_token_account,
        output_token_account,
    ) = if wsol_to_usdc {
        let raw_in = oracle::quote_usdc_in_wsol(swap_value_usdc, &price)?;
        (
            raw_in.min(wsol_balance),
            WSOL_MINT,
            USDC_MINT,
            ctx.accounts.vault_a.to_account_info(),
            ctx.accounts.vault_b.to_account_info(),
        )
    } else {
        (
            swap_value_usdc.min(usdc_balance),
            USDC_MINT,
            WSOL_MINT,
            ctx.accounts.vault_b.to_account_info(),
            ctx.accounts.vault_a.to_account_info(),
        )
    };

    require!(amount_in > 0, VaultError::InvalidAmount);
    require_keys_eq!(
        ctx.accounts.input_token_mint.key(),
        expected_input_mint,
        VaultError::InvalidMint
    );
    require_keys_eq!(
        ctx.accounts.output_token_mint.key(),
        expected_output_mint,
        VaultError::InvalidMint
    );

    let minimum_amount_out = oracle::compute_min_amount_out(
        amount_in,
        wsol_to_usdc,
        &price,
        ctx.accounts.position.max_slippage_bps,
    )?;

    let position_owner = ctx.accounts.position.owner;
    let position_bump = ctx.accounts.position.bump;

    cpmm::swap_base_input(
        SwapBaseInputAccounts {
            cpmm_program: ctx.accounts.cpmm_program.to_account_info(),
            payer: ctx.accounts.position.to_account_info(),
            authority: ctx.accounts.authority.to_account_info(),
            amm_config: ctx.accounts.amm_config.to_account_info(),
            pool_state: ctx.accounts.pool_state.to_account_info(),
            input_token_account,
            output_token_account,
            input_vault: ctx.accounts.input_vault.to_account_info(),
            output_vault: ctx.accounts.output_vault.to_account_info(),
            input_token_program: ctx.accounts.input_token_program.to_account_info(),
            output_token_program: ctx.accounts.output_token_program.to_account_info(),
            input_token_mint: ctx.accounts.input_token_mint.to_account_info(),
            output_token_mint: ctx.accounts.output_token_mint.to_account_info(),
            observation_state: ctx.accounts.observation_state.to_account_info(),
        },
        amount_in,
        minimum_amount_out,
        &position_owner,
        position_bump,
    )?;

    ctx.accounts.position.last_rebalance_timestamp = now;

    Ok(())
}
