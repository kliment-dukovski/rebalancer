use anchor_lang::prelude::*;

use crate::constants::{
    MAX_ORACLE_AGE_SECONDS, MAX_ORACLE_CONF_BPS, PYTH_RECEIVER_PROGRAM_ID, SOL_USD_FEED_ID,
};
use crate::errors::VaultError;

/// Anchor discriminator for Pyth `PriceUpdateV2`:
/// `sha256("account:PriceUpdateV2")[..8]`.
pub const PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];

const WSOL_DECIMALS: i32 = 9;
const USDC_DECIMALS: i32 = 6;
const BPS_DENOMINATOR: u128 = 10_000;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum VerificationLevel {
    Partial { num_signatures: u8 },
    Full,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceFeedMessage {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
    pub prev_publish_time: i64,
    pub ema_price: i64,
    pub ema_conf: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceUpdateV2 {
    pub write_authority: Pubkey,
    pub verification_level: VerificationLevel,
    pub price_message: PriceFeedMessage,
    pub posted_slot: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ValidatedPrice {
    pub price: u64,
    pub conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
}

/// Deserializes and validates a Pyth `PriceUpdateV2` account for SOL/USD.
pub fn load_sol_usd_price(
    price_update_info: &AccountInfo<'_>,
    current_timestamp: i64,
) -> Result<ValidatedPrice> {
    require_keys_eq!(
        *price_update_info.owner,
        PYTH_RECEIVER_PROGRAM_ID,
        VaultError::InvalidOracleAccount
    );

    let data = price_update_info.try_borrow_data()?;
    parse_and_validate_price_update(&data, &SOL_USD_FEED_ID, current_timestamp)
}

/// Parses raw Pyth `PriceUpdateV2` account bytes and enforces feed ID,
/// verification level, positivity, staleness, and confidence checks.
pub fn parse_and_validate_price_update(
    data: &[u8],
    expected_feed_id: &[u8; 32],
    current_timestamp: i64,
) -> Result<ValidatedPrice> {
    require!(
        data.len() >= 8 + 32 + 1 + 84 + 8,
        VaultError::InvalidOracleAccount
    );
    require!(
        data[..8] == PRICE_UPDATE_V2_DISCRIMINATOR,
        VaultError::InvalidOracleAccount
    );

    let mut slice = &data[8..];
    let update = PriceUpdateV2::deserialize(&mut slice)
        .map_err(|_| error!(VaultError::InvalidOracleAccount))?;

    require!(
        update.verification_level == VerificationLevel::Full,
        VaultError::InvalidOracleAccount
    );
    require!(
        update.price_message.feed_id == *expected_feed_id,
        VaultError::InvalidOracleAccount
    );

    validate_price_message(&update.price_message, current_timestamp)
}

/// Validates a `PriceFeedMessage` for positive price, sane exponent, staleness, and confidence.
pub fn validate_price_message(
    msg: &PriceFeedMessage,
    current_timestamp: i64,
) -> Result<ValidatedPrice> {
    require!(msg.price > 0, VaultError::InvalidOraclePrice);
    require!(
        msg.exponent <= 0 && msg.exponent >= -18,
        VaultError::InvalidOraclePrice
    );

    // Allow up to 5s forward clock skew on-chain, reject if older than MAX_ORACLE_AGE_SECONDS.
    if current_timestamp >= msg.publish_time {
        let age = current_timestamp
            .checked_sub(msg.publish_time)
            .ok_or(VaultError::MathOverflow)?;
        require!(age <= MAX_ORACLE_AGE_SECONDS, VaultError::StaleOraclePrice);
    } else {
        let skew = msg
            .publish_time
            .checked_sub(current_timestamp)
            .ok_or(VaultError::MathOverflow)?;
        require!(skew <= 5, VaultError::StaleOraclePrice);
    }

    let price_u64 = msg.price as u64;
    let conf_lhs = (msg.conf as u128)
        .checked_mul(BPS_DENOMINATOR)
        .ok_or(VaultError::MathOverflow)?;
    let conf_rhs = (price_u64 as u128)
        .checked_mul(MAX_ORACLE_CONF_BPS as u128)
        .ok_or(VaultError::MathOverflow)?;
    require!(conf_lhs <= conf_rhs, VaultError::OracleConfidenceTooWide);

    Ok(ValidatedPrice {
        price: price_u64,
        conf: msg.conf,
        exponent: msg.exponent,
        publish_time: msg.publish_time,
    })
}

/// Converts a raw WSOL amount (9 decimals) into raw USDC value (6 decimals) using the oracle price.
pub fn quote_wsol_in_usdc(wsol_amount: u64, price: &ValidatedPrice) -> Result<u64> {
    let scale_exp = (WSOL_DECIMALS - USDC_DECIMALS)
        .checked_sub(price.exponent)
        .ok_or(VaultError::MathOverflow)?;
    require!(scale_exp >= 0, VaultError::InvalidOraclePrice);

    let scale = 10u128
        .checked_pow(scale_exp as u32)
        .ok_or(VaultError::MathOverflow)?;
    let numerator = (wsol_amount as u128)
        .checked_mul(price.price as u128)
        .ok_or(VaultError::MathOverflow)?;
    let out = numerator
        .checked_div(scale)
        .ok_or(VaultError::MathOverflow)?;

    u64::try_from(out).map_err(|_| error!(VaultError::MathOverflow))
}

/// Converts a raw USDC amount (6 decimals) into raw WSOL value (9 decimals) using the oracle price.
pub fn quote_usdc_in_wsol(usdc_amount: u64, price: &ValidatedPrice) -> Result<u64> {
    let scale_exp = (WSOL_DECIMALS - USDC_DECIMALS)
        .checked_sub(price.exponent)
        .ok_or(VaultError::MathOverflow)?;
    require!(scale_exp >= 0, VaultError::InvalidOraclePrice);

    let scale = 10u128
        .checked_pow(scale_exp as u32)
        .ok_or(VaultError::MathOverflow)?;
    let numerator = (usdc_amount as u128)
        .checked_mul(scale)
        .ok_or(VaultError::MathOverflow)?;
    let out = numerator
        .checked_div(price.price as u128)
        .ok_or(VaultError::MathOverflow)?;

    u64::try_from(out).map_err(|_| error!(VaultError::MathOverflow))
}

/// Computes the oracle-fair minimum output amount bounded by `max_slippage_bps`.
pub fn compute_min_amount_out(
    amount_in: u64,
    wsol_to_usdc: bool,
    price: &ValidatedPrice,
    max_slippage_bps: u16,
) -> Result<u64> {
    require!(
        max_slippage_bps > 0 && (max_slippage_bps as u128) < BPS_DENOMINATOR,
        VaultError::InvalidMaxSlippage
    );

    let fair_out = if wsol_to_usdc {
        quote_wsol_in_usdc(amount_in, price)?
    } else {
        quote_usdc_in_wsol(amount_in, price)?
    };

    let min_out = (fair_out as u128)
        .checked_mul(BPS_DENOMINATOR - (max_slippage_bps as u128))
        .ok_or(VaultError::MathOverflow)?
        .checked_div(BPS_DENOMINATOR)
        .ok_or(VaultError::MathOverflow)?;

    u64::try_from(min_out).map_err(|_| error!(VaultError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_price_update(price: i64, conf: u64, publish_time: i64, feed_id: [u8; 32]) -> Vec<u8> {
        let update = PriceUpdateV2 {
            write_authority: Pubkey::default(),
            verification_level: VerificationLevel::Full,
            price_message: PriceFeedMessage {
                feed_id,
                price,
                conf,
                exponent: -8,
                publish_time,
                prev_publish_time: publish_time - 1,
                ema_price: price,
                ema_conf: conf,
            },
            posted_slot: 100,
        };
        let mut buf = PRICE_UPDATE_V2_DISCRIMINATOR.to_vec();
        update.serialize(&mut buf).unwrap();
        buf
    }

    #[test]
    fn test_valid_price_and_quotes() {
        // $150.00 SOL with exponent -8 and $0.15 confidence (0.1%)
        let bytes = sample_price_update(150_00000000, 15_000000, 1_000, SOL_USD_FEED_ID);
        let validated = parse_and_validate_price_update(&bytes, &SOL_USD_FEED_ID, 1_010).unwrap();

        // 1 WSOL -> 150 USDC
        assert_eq!(
            quote_wsol_in_usdc(1_000_000_000, &validated).unwrap(),
            150_000_000
        );
        // 150 USDC -> 1 WSOL
        assert_eq!(
            quote_usdc_in_wsol(150_000_000, &validated).unwrap(),
            1_000_000_000
        );
        // 1% max slippage on 1 WSOL -> 148.50 USDC
        assert_eq!(
            compute_min_amount_out(1_000_000_000, true, &validated, 100).unwrap(),
            148_500_000
        );
    }

    #[test]
    fn test_rejects_stale_price() {
        let bytes = sample_price_update(150_00000000, 15_000000, 1_000, SOL_USD_FEED_ID);
        let err = parse_and_validate_price_update(&bytes, &SOL_USD_FEED_ID, 1_100).unwrap_err();
        assert!(err.to_string().contains("StaleOraclePrice"));
    }

    #[test]
    fn test_rejects_wide_confidence() {
        // 5% confidence > MAX_ORACLE_CONF_BPS (2%)
        let bytes = sample_price_update(150_00000000, 7_50000000, 1_000, SOL_USD_FEED_ID);
        let err = parse_and_validate_price_update(&bytes, &SOL_USD_FEED_ID, 1_005).unwrap_err();
        assert!(err.to_string().contains("OracleConfidenceTooWide"));
    }

    #[test]
    fn test_rejects_wrong_feed_id() {
        let bytes = sample_price_update(150_00000000, 15_000000, 1_000, [1u8; 32]);
        let err = parse_and_validate_price_update(&bytes, &SOL_USD_FEED_ID, 1_005).unwrap_err();
        assert!(err.to_string().contains("InvalidOracleAccount"));
    }

    #[test]
    fn test_rejects_zero_or_negative_price() {
        let bytes = sample_price_update(0, 0, 1_000, SOL_USD_FEED_ID);
        let err = parse_and_validate_price_update(&bytes, &SOL_USD_FEED_ID, 1_005).unwrap_err();
        assert!(err.to_string().contains("InvalidOraclePrice"));
    }
}
