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
    #[msg("Both vaults must be empty before closing")]
    VaultNotEmpty,
}
