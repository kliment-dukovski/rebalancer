use anchor_lang::prelude::*;

#[account]
pub struct Position {
    pub owner: Pubkey,
    pub mint_a: Pubkey,
    pub mint_b: Pubkey,
    pub interval: u64,
    pub last_rebalance_timestamp: i64,
    pub bump: u8,
}