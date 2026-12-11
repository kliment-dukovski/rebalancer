use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;

use crate::constants::{CPMM_PROGRAM, USDC_MINT, WSOL_MINT};
use crate::errors::VaultError;

/// Anchor discriminator for Raydium CPMM `swap_base_input`:
/// `sha256("global:swap_base_input")[..8]`.
pub const SWAP_BASE_INPUT_DISCRIMINATOR: [u8; 8] = [143, 190, 90, 218, 196, 30, 51, 222];

const VAULT_AND_LP_MINT_AUTH_SEED: &[u8] = b"vault_and_lp_mint_auth_seed";
const POOL_SEED: &[u8] = b"pool";
const POOL_VAULT_SEED: &[u8] = b"pool_vault";
const OBSERVATION_SEED: &[u8] = b"observation";

/// Accounts required to invoke Raydium CPMM `swap_base_input` via CPI.
pub struct SwapBaseInputAccounts<'info> {
    pub cpmm_program: AccountInfo<'info>,
    pub payer: AccountInfo<'info>,
    pub authority: AccountInfo<'info>,
    pub amm_config: AccountInfo<'info>,
    pub pool_state: AccountInfo<'info>,
    pub input_token_account: AccountInfo<'info>,
    pub output_token_account: AccountInfo<'info>,
    pub input_vault: AccountInfo<'info>,
    pub output_vault: AccountInfo<'info>,
    pub input_token_program: AccountInfo<'info>,
    pub output_token_program: AccountInfo<'info>,
    pub input_token_mint: AccountInfo<'info>,
    pub output_token_mint: AccountInfo<'info>,
    pub observation_state: AccountInfo<'info>,
}

/// Orders two mint pubkeys lexicographically to match Raydium CPMM pool seed ordering.
pub fn sort_mints(mint_a: Pubkey, mint_b: Pubkey) -> (Pubkey, Pubkey) {
    if mint_a.to_bytes() < mint_b.to_bytes() {
        (mint_a, mint_b)
    } else {
        (mint_b, mint_a)
    }
}

/// Serializes the 24-byte instruction data for Raydium CPMM `swap_base_input`.
pub fn build_swap_base_input_data(amount_in: u64, minimum_amount_out: u64) -> [u8; 24] {
    let mut data = [0u8; 24];
    data[..8].copy_from_slice(&SWAP_BASE_INPUT_DISCRIMINATOR);
    data[8..16].copy_from_slice(&amount_in.to_le_bytes());
    data[16..24].copy_from_slice(&minimum_amount_out.to_le_bytes());
    data
}

/// Validates the Raydium CPMM program ID, supported mint pair, and canonical pool PDAs.
pub fn validate_cpmm_pool_accounts(accounts: &SwapBaseInputAccounts<'_>) -> Result<()> {
    require_keys_eq!(
        accounts.cpmm_program.key(),
        CPMM_PROGRAM,
        VaultError::InvalidCpmmProgram
    );

    let input_mint = accounts.input_token_mint.key();
    let output_mint = accounts.output_token_mint.key();
    let is_valid_pair = (input_mint == WSOL_MINT && output_mint == USDC_MINT)
        || (input_mint == USDC_MINT && output_mint == WSOL_MINT);
    require!(is_valid_pair, VaultError::InvalidMint);

    let (expected_authority, _) =
        Pubkey::find_program_address(&[VAULT_AND_LP_MINT_AUTH_SEED], &CPMM_PROGRAM);
    require_keys_eq!(
        accounts.authority.key(),
        expected_authority,
        VaultError::InvalidPool
    );

    let (token_0_mint, token_1_mint) = sort_mints(input_mint, output_mint);
    let (expected_pool_state, _) = Pubkey::find_program_address(
        &[
            POOL_SEED,
            accounts.amm_config.key.as_ref(),
            token_0_mint.as_ref(),
            token_1_mint.as_ref(),
        ],
        &CPMM_PROGRAM,
    );
    require_keys_eq!(
        accounts.pool_state.key(),
        expected_pool_state,
        VaultError::InvalidPool
    );

    let (expected_input_vault, _) = Pubkey::find_program_address(
        &[
            POOL_VAULT_SEED,
            accounts.pool_state.key.as_ref(),
            input_mint.as_ref(),
        ],
        &CPMM_PROGRAM,
    );
    require_keys_eq!(
        accounts.input_vault.key(),
        expected_input_vault,
        VaultError::InvalidPool
    );

    let (expected_output_vault, _) = Pubkey::find_program_address(
        &[
            POOL_VAULT_SEED,
            accounts.pool_state.key.as_ref(),
            output_mint.as_ref(),
        ],
        &CPMM_PROGRAM,
    );
    require_keys_eq!(
        accounts.output_vault.key(),
        expected_output_vault,
        VaultError::InvalidPool
    );

    let (expected_observation_state, _) = Pubkey::find_program_address(
        &[OBSERVATION_SEED, accounts.pool_state.key.as_ref()],
        &CPMM_PROGRAM,
    );
    require_keys_eq!(
        accounts.observation_state.key(),
        expected_observation_state,
        VaultError::InvalidPool
    );

    Ok(())
}

/// Executes a Raydium CPMM `swap_base_input` CPI signed by the `position` PDA.
pub fn swap_base_input<'info>(
    accounts: SwapBaseInputAccounts<'info>,
    amount_in: u64,
    minimum_amount_out: u64,
    position_owner: &Pubkey,
    position_bump: u8,
) -> Result<()> {
    require!(amount_in > 0, VaultError::InvalidAmount);
    validate_cpmm_pool_accounts(&accounts)?;

    let ix_data = build_swap_base_input_data(amount_in, minimum_amount_out);
    let ix = Instruction {
        program_id: CPMM_PROGRAM,
        accounts: vec![
            AccountMeta::new(*accounts.payer.key, true),
            AccountMeta::new_readonly(*accounts.authority.key, false),
            AccountMeta::new_readonly(*accounts.amm_config.key, false),
            AccountMeta::new(*accounts.pool_state.key, false),
            AccountMeta::new(*accounts.input_token_account.key, false),
            AccountMeta::new(*accounts.output_token_account.key, false),
            AccountMeta::new(*accounts.input_vault.key, false),
            AccountMeta::new(*accounts.output_vault.key, false),
            AccountMeta::new_readonly(*accounts.input_token_program.key, false),
            AccountMeta::new_readonly(*accounts.output_token_program.key, false),
            AccountMeta::new_readonly(*accounts.input_token_mint.key, false),
            AccountMeta::new_readonly(*accounts.output_token_mint.key, false),
            AccountMeta::new(*accounts.observation_state.key, false),
        ],
        data: ix_data.to_vec(),
    };

    let account_infos = [
        accounts.payer,
        accounts.authority,
        accounts.amm_config,
        accounts.pool_state,
        accounts.input_token_account,
        accounts.output_token_account,
        accounts.input_vault,
        accounts.output_vault,
        accounts.input_token_program,
        accounts.output_token_program,
        accounts.input_token_mint,
        accounts.output_token_mint,
        accounts.observation_state,
        accounts.cpmm_program,
    ];

    let signer_seeds: &[&[u8]] = &[b"position", position_owner.as_ref(), &[position_bump]];
    invoke_signed(&ix, &account_infos, &[signer_seeds])?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_swap_base_input_data_layout() {
        let data = build_swap_base_input_data(1_000_000_000, 95_000_000);
        assert_eq!(&data[..8], &SWAP_BASE_INPUT_DISCRIMINATOR);
        assert_eq!(u64::from_le_bytes(data[8..16].try_into().unwrap()), 1_000_000_000);
        assert_eq!(u64::from_le_bytes(data[16..24].try_into().unwrap()), 95_000_000);
    }

    #[test]
    fn test_sort_mints_is_deterministic() {
        let (first, second) = sort_mints(WSOL_MINT, USDC_MINT);
        let (first_rev, second_rev) = sort_mints(USDC_MINT, WSOL_MINT);
        assert_eq!((first, second), (first_rev, second_rev));
        assert!(first.to_bytes() < second.to_bytes());
    }
}
