use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Vault already exists")]
    VaultAlreadyExists,
    #[msg("Invalid amount")]
    InvalidAmount,
    #[msg("Invalid mint: Expected WSOL and USDC tokens")]
    InvalidMint,
    #[msg("Rebalance interval must be greater than zero")]
    InvalidInterval,
    #[msg("Drift threshold bps must be between 1 and 5000")]
    InvalidDriftThreshold,
    #[msg("Max slippage bps must be between 1 and 1000")]
    InvalidMaxSlippage,
}