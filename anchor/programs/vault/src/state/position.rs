use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub mint_a: Pubkey,
    pub mint_b: Pubkey,
    pub interval: u64,
    pub last_rebalance_timestamp: i64,
    pub drift_threshold_bps: u16,
    pub max_slippage_bps: u16,
    pub paused: bool,
    pub bump: u8,
}