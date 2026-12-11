use crate::errors::VaultError;
use crate::state::Position;
use anchor_lang::prelude::*;
use anchor_spl::token::{CloseAccount, Token, TokenAccount};

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        close = owner,
        seeds = [b"position", owner.key().as_ref()],
        bump = position.bump,
        has_one = owner,
    )]
    pub position: Account<'info, Position>,
    #[account(
        mut,
        seeds = [b"vault_a", position.key().as_ref()],
        bump,
        constraint = vault_a.mint == position.mint_a,
        token::authority = position
    )]
    pub vault_a: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        seeds = [b"vault_b", position.key().as_ref()],
        bump,
        constraint = vault_b.mint == position.mint_b,
        token::authority = position
    )]
    pub vault_b: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
}

pub fn close_position_handler(ctx: Context<ClosePosition>) -> Result<()> {
    require!(
        ctx.accounts.vault_a.amount == 0 && ctx.accounts.vault_b.amount == 0,
        VaultError::VaultNotEmpty
    );

    let cpi_accounts_a = CloseAccount {
        account: ctx.accounts.vault_a.to_account_info(),
        destination: ctx.accounts.owner.to_account_info(),
        authority: ctx.accounts.position.to_account_info(),
    };

    let owner_key = ctx.accounts.owner.key();
    let bump = [ctx.accounts.position.bump];

    let position_seeds: &[&[u8]] = &[b"position", owner_key.as_ref(), &bump];

    let signer_seeds = &[position_seeds];

    let cpi_ctx_a = CpiContext::new_with_signer(
        ctx.accounts.token_program.key(),
        cpi_accounts_a,
        signer_seeds,
    );

    anchor_spl::token::close_account(cpi_ctx_a)?;

    let cpi_accounts_b = CloseAccount {
        account: ctx.accounts.vault_b.to_account_info(),
        destination: ctx.accounts.owner.to_account_info(),
        authority: ctx.accounts.position.to_account_info(),
    };

    let cpi_ctx_b = CpiContext::new_with_signer(
        ctx.accounts.token_program.key(),
        cpi_accounts_b,
        signer_seeds,
    );

    anchor_spl::token::close_account(cpi_ctx_b)?;

    Ok(())
}
