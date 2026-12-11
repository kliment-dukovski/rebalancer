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
    #[msg("Drift threshold bps must be between 1 and 5000")]
    InvalidDriftThreshold,
    #[msg("Max slippage bps must be between 1 and 1000")]
    InvalidMaxSlippage,
    #[msg("Position is paused")]
    PositionPaused,
    #[msg("Portfolio drift is below threshold")]
    DriftBelowThreshold,
    #[msg("Swap output is below minimum amount out")]
    SlippageExceeded,
    #[msg("Oracle price is stale")]
    StaleOraclePrice,
    #[msg("Oracle price is invalid")]
    InvalidOraclePrice,
    #[msg("Oracle confidence interval is too wide")]
    OracleConfidenceTooWide,
    #[msg("Invalid oracle account")]
    InvalidOracleAccount,
    #[msg("Invalid Raydium pool or vault accounts")]
    InvalidPool,
    #[msg("Invalid Raydium CPMM program")]
    InvalidCpmmProgram,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Current time is earlier than the last rebalance")]
    InvalidTimestamp,
    #[msg("Rebalance interval has not elapsed")]
    RebalanceTooSoon,
}
