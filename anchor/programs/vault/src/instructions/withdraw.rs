use crate::errors::VaultError;
use crate::state::Position;
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount, TransferChecked};

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub owner: Signer<'info>,

    #[account(
    seeds = [b"position", owner.key().as_ref()],
    bump = position.bump,
    has_one = owner,
    has_one = mint_a,
    has_one = mint_b
)]
    pub position: Account<'info, Position>,

    #[account(
        mut,
        seeds = [b"vault_a", position.key().as_ref()],
        bump,
        token::mint = mint_a,
        token::authority = position
    )]
    pub vault_a: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        seeds = [b"vault_b", position.key().as_ref()],
        bump,
        token::mint = mint_b,
        token::authority = position
    )]
    pub vault_b: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = mint_a,
        token::authority = owner
    )]
    pub owner_token_a: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = mint_b,
        token::authority = owner
    )]
    pub owner_token_b: Box<Account<'info, TokenAccount>>,

    pub mint_a: Account<'info, Mint>,
    pub mint_b: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,

}

pub fn withdraw_handler(
    ctx: Context<Withdraw>,
    withdraw_amount_a: u64,
    withdraw_amount_b: u64,
) -> Result<()> {

    require!(withdraw_amount_a > 0 || withdraw_amount_b > 0, VaultError::InvalidAmount);
    require!(withdraw_amount_a <= ctx.accounts.vault_a.amount && withdraw_amount_b <= ctx.accounts.vault_b.amount, VaultError::InvalidAmount);

    let cpi_accounts_a = TransferChecked {
        from: ctx.accounts.vault_a.to_account_info(),
        to: ctx.accounts.owner_token_a.to_account_info(),
        authority: ctx.accounts.position.to_account_info(),
        mint: ctx.accounts.mint_a.to_account_info(),
    };

    let owner_key = ctx.accounts.owner.key();
    let bump = [ctx.accounts.position.bump];

    let position_seeds: &[&[u8]] = &[
        b"position",
        owner_key.as_ref(),
        bump.as_ref()
        ];

    let signer_seeds = &[position_seeds];

    let cpi_ctx_a = CpiContext::new_with_signer(
        ctx.accounts.token_program.key(),
        cpi_accounts_a,
        signer_seeds,
    );

    anchor_spl::token::transfer_checked(
        cpi_ctx_a,
        withdraw_amount_a,
        ctx.accounts.mint_a.decimals
    )?;

    let cpi_accounts_b = TransferChecked {
        from: ctx.accounts.vault_b.to_account_info(),
        to: ctx.accounts.owner_token_b.to_account_info(),
        authority: ctx.accounts.position.to_account_info(),
        mint: ctx.accounts.mint_b.to_account_info(),
    };

    let cpi_ctx_b = CpiContext::new_with_signer(
        ctx.accounts.token_program.key(),
        cpi_accounts_b,
        signer_seeds,
    );

    anchor_spl::token::transfer_checked(
        cpi_ctx_b,
        withdraw_amount_b,
        ctx.accounts.mint_b.decimals
    )?;

    Ok(())
}
