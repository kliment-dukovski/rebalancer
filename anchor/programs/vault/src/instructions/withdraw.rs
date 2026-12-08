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
        has_one = owner
    )]
    pub position: Account<'info, Position>,

    #[account(
        mut,
        seeds = [b"vault_a", position.key().as_ref()],
        bump,
        token::mint = mint_a,
        token::authority = position
    )]
    pub vault_a: Account<'info, TokenAccount>,


}
