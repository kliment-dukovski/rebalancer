mod tests {
    use crate::constants::{USDC_MINT, WSOL_MINT};
    use crate::ID as PROGRAM_ID;
    use anchor_lang::prelude::Clock;
    use anchor_lang::solana_program::{program_option::COption, program_pack::Pack};
    use anchor_lang::system_program;
    use anchor_lang::AccountDeserialize;
    use anchor_lang::AccountSerialize;
    use anchor_lang::{InstructionData, ToAccountMetas};
    use anchor_spl::token::spl_token;
    use litesvm::LiteSVM;
    use solana_sdk::account::Account;
    use solana_sdk::{
        instruction::Instruction, pubkey::Pubkey, signature::Keypair, signer::Signer,
        transaction::Transaction,
    };
    use spl_token::state::{Account as SplAccount, AccountState, Mint};

    const LAMPORTS_PER_SOL: u64 = 1_000_000_000;

    fn create_mint(svm: &mut LiteSVM, mint_pubkey: Pubkey, decimals: u8) {
        let mint = Mint {
            mint_authority: COption::None,
            supply: 0,
            decimals,
            is_initialized: true,
            freeze_authority: COption::None,
        };

        let mut data = vec![0u8; Mint::LEN];
        Mint::pack(mint, &mut data).unwrap();

        let account = Account {
            lamports: svm.minimum_balance_for_rent_exemption(Mint::LEN),
            data,
            owner: spl_token::ID,
            executable: false,
            rent_epoch: 0,
        };

        svm.set_account(mint_pubkey, account).unwrap();
    }

    fn create_token_account(svm: &mut LiteSVM, mint: Pubkey, owner: Pubkey, amount: u64) -> Pubkey {
        let address = Keypair::new().pubkey();

        let rent = svm.minimum_balance_for_rent_exemption(SplAccount::LEN);

        let is_wsol = mint == WSOL_MINT;

        let token_account = SplAccount {
            mint,
            owner,
            amount,
            delegate: COption::None,
            state: AccountState::Initialized,
            is_native: if is_wsol {
                COption::Some(rent)
            } else {
                COption::None
            },
            delegated_amount: 0,
            close_authority: COption::None,
        };

        let mut data = vec![0u8; SplAccount::LEN];
        SplAccount::pack(token_account, &mut data).unwrap();

        let account = Account {
            lamports: if is_wsol { rent + amount } else { rent },
            data,
            owner: spl_token::ID,
            executable: false,
            rent_epoch: 0,
        };

        svm.set_account(address, account).unwrap();

        address
    }

    #[test]
    fn test_open_position() {
        let mut svm = LiteSVM::new();

        let program_bytes = include_bytes!("../../../target/deploy/vault.so");

        svm.add_program(PROGRAM_ID, program_bytes).unwrap();

        let owner = Keypair::new();

        svm.airdrop(&owner.pubkey(), 10 * LAMPORTS_PER_SOL).unwrap();

        let (position_pubkey, position_bump) =
            Pubkey::find_program_address(&[b"position", owner.pubkey().as_ref()], &PROGRAM_ID);

        let (vault_a_pubkey, _) =
            Pubkey::find_program_address(&[b"vault_a", position_pubkey.as_ref()], &PROGRAM_ID);

        let (vault_b_pubkey, _) =
            Pubkey::find_program_address(&[b"vault_b", position_pubkey.as_ref()], &PROGRAM_ID);

        create_mint(&mut svm, WSOL_MINT, 9);
        create_mint(&mut svm, USDC_MINT, 6);

        let owner_token_a =
            create_token_account(&mut svm, WSOL_MINT, owner.pubkey(), 5_000_000_000);

        let owner_token_b =
            create_token_account(&mut svm, USDC_MINT, owner.pubkey(), 1_000_000_000);

        let deposit_amount_a = 1_000_000_000;
        let deposit_amount_b = 100_000_000;
        let interval_seconds = 120;
        let drift_threshold_bps = 500;
        let max_slippage_bps = 100;

        let open_position_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::OpenPosition {
                owner: owner.pubkey(),
                position: position_pubkey,
                vault_a: vault_a_pubkey,
                vault_b: vault_b_pubkey,
                mint_a: WSOL_MINT,
                mint_b: USDC_MINT,
                owner_token_a,
                owner_token_b,
                system_program: system_program::ID,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: crate::instruction::OpenPosition {
                deposit_amount_a,
                deposit_amount_b,
                interval_seconds,
                drift_threshold_bps,
                max_slippage_bps,
            }
            .data(),
        };

        let blockhash = svm.latest_blockhash();

        let tx = Transaction::new_signed_with_payer(
            &[open_position_ix],
            Some(&owner.pubkey()),
            &[&owner],
            blockhash,
        );

        let result = svm.send_transaction(tx);

        assert!(result.is_ok(), "Open position failed: {:?}", result);

        let early_rebalance_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::Rebalance {
                keeper: owner.pubkey(),
                position: position_pubkey,
            }
            .to_account_metas(None),
            data: crate::instruction::Rebalance {}.data(),
        };

        let early_tx = Transaction::new_signed_with_payer(
            &[early_rebalance_ix],
            Some(&owner.pubkey()),
            &[&owner],
            svm.latest_blockhash(),
        );

        let error = svm.send_transaction(early_tx).unwrap_err();

        assert_eq!(
            error.err,
            solana_sdk::transaction::TransactionError::InstructionError(
                0,
                solana_sdk::instruction::InstructionError::Custom(
                    crate::errors::VaultError::RebalanceTooSoon.into(),
                ),
            )
        );

        let mut clock = svm.get_sysvar::<Clock>();
        clock.unix_timestamp += interval_seconds as i64;
        svm.set_sysvar(&clock);

        svm.expire_blockhash();
        let blockhash = svm.latest_blockhash();

        let eligible_rebalance_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::Rebalance {
                keeper: owner.pubkey(),
                position: position_pubkey,
            }
            .to_account_metas(None),
            data: crate::instruction::Rebalance {}.data(),
        };

        let eligible_tx = Transaction::new_signed_with_payer(
            &[eligible_rebalance_ix],
            Some(&owner.pubkey()),
            &[&owner],
            blockhash,
        );

        let result = svm.send_transaction(eligible_tx);
        assert!(
            result.is_ok(),
            "Rebalance eligibility check failed: {:?}",
            result
        );

        let mut paused_account = svm.get_account(&position_pubkey).unwrap();

        let mut paused_position =
            crate::state::Position::try_deserialize(&mut paused_account.data.as_slice()).unwrap();

        paused_position.paused = true;

        paused_position
            .try_serialize(&mut &mut paused_account.data[..])
            .unwrap();

        svm.set_account(position_pubkey, paused_account).unwrap();

        svm.expire_blockhash();
        let blockhash = svm.latest_blockhash();

        let paused_rebalance_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::Rebalance {
                keeper: owner.pubkey(),
                position: position_pubkey,
            }
            .to_account_metas(None),
            data: crate::instruction::Rebalance {}.data(),
        };

        let paused_tx = Transaction::new_signed_with_payer(
            &[paused_rebalance_ix],
            Some(&owner.pubkey()),
            &[&owner],
            blockhash,
        );

        let error = svm.send_transaction(paused_tx).unwrap_err();

        assert_eq!(
            error.err,
            solana_sdk::transaction::TransactionError::InstructionError(
                0,
                solana_sdk::instruction::InstructionError::Custom(
                    crate::errors::VaultError::PositionPaused.into(),
                ),
            )
        );

        let mut restored_account = svm.get_account(&position_pubkey).unwrap();

        paused_position.paused = false;

        paused_position
            .try_serialize(&mut &mut restored_account.data[..])
            .unwrap();

        svm.set_account(position_pubkey, restored_account).unwrap();

        let vault_a = svm.get_account(&vault_a_pubkey).unwrap();
        let vault_b = svm.get_account(&vault_b_pubkey).unwrap();

        let vault_a_state = SplAccount::unpack(&vault_a.data).unwrap();
        let vault_b_state = SplAccount::unpack(&vault_b.data).unwrap();

        assert_eq!(vault_a_state.amount, deposit_amount_a);
        assert_eq!(vault_b_state.amount, deposit_amount_b);

        assert_eq!(vault_a_state.owner, position_pubkey);
        assert_eq!(vault_b_state.owner, position_pubkey);

        let position_account = svm.get_account(&position_pubkey).unwrap();

        let position =
            crate::state::Position::try_deserialize(&mut position_account.data.as_slice()).unwrap();

        assert_eq!(position.owner, owner.pubkey());
        assert_eq!(position.mint_a, WSOL_MINT);
        assert_eq!(position.mint_b, USDC_MINT);
        assert_eq!(position.interval, interval_seconds);
        assert_eq!(position.drift_threshold_bps, drift_threshold_bps);
        assert_eq!(position.max_slippage_bps, max_slippage_bps);
        assert!(!position.paused);
        assert_eq!(position.bump, position_bump);

        println!(
            "WSOL mint exists: {}",
            svm.get_account(&WSOL_MINT).is_some()
        );

        println!(
            "USDC mint exists: {}",
            svm.get_account(&USDC_MINT).is_some()
        );

        let funded_close_ix = close_position_ix(
            owner.pubkey(),
            position_pubkey,
            vault_a_pubkey,
            vault_b_pubkey,
        );

        let tx = Transaction::new_signed_with_payer(
            &[funded_close_ix],
            Some(&owner.pubkey()),
            &[&owner],
            svm.latest_blockhash(),
        );

        let error = svm.send_transaction(tx).unwrap_err();

        assert_eq!(
            error.err,
            solana_sdk::transaction::TransactionError::InstructionError(
                0,
                solana_sdk::instruction::InstructionError::Custom(
                    crate::errors::VaultError::VaultNotEmpty.into(),
                ),
            )
        );

        let withdraw_amount_a: u64 = 500_000_000;
        let withdraw_amount_b: u64 = 50_000_000;

        let withdraw_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::Withdraw {
                owner: owner.pubkey(),
                position: position_pubkey,
                vault_a: vault_a_pubkey,
                vault_b: vault_b_pubkey,
                owner_token_a,
                owner_token_b,
                mint_a: WSOL_MINT,
                mint_b: USDC_MINT,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: crate::instruction::Withdraw {
                withdraw_amount_a,
                withdraw_amount_b,
            }
            .data(),
        };

        let tx = Transaction::new_signed_with_payer(
            &[withdraw_ix],
            Some(&owner.pubkey()),
            &[&owner],
            blockhash,
        );

        let result = svm.send_transaction(tx);
        assert!(result.is_ok(), "Withdraw failed: {:?}", result);

        let vault_a_after = svm.get_account(&vault_a_pubkey).unwrap();
        let vault_a_state_after = SplAccount::unpack(&vault_a_after.data).unwrap();

        assert_eq!(
            vault_a_state_after.amount,
            deposit_amount_a - withdraw_amount_a
        );

        let vault_b_after = svm.get_account(&vault_b_pubkey).unwrap();
        let vault_b_state_after = SplAccount::unpack(&vault_b_after.data).unwrap();

        assert_eq!(
            vault_b_state_after.amount,
            deposit_amount_b - withdraw_amount_b
        );

        let owner_a_after = svm.get_account(&owner_token_a).unwrap();
        let owner_a_state_after = SplAccount::unpack(&owner_a_after.data).unwrap();

        assert_eq!(
            owner_a_state_after.amount,
            5_000_000_000 - deposit_amount_a + withdraw_amount_a
        );

        let owner_b_after = svm.get_account(&owner_token_b).unwrap();
        let owner_b_state_after = SplAccount::unpack(&owner_b_after.data).unwrap();

        assert_eq!(
            owner_b_state_after.amount,
            1_000_000_000 - deposit_amount_b + withdraw_amount_b
        );

        let zero_withdraw_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::Withdraw {
                owner: owner.pubkey(),
                position: position_pubkey,
                vault_a: vault_a_pubkey,
                vault_b: vault_b_pubkey,
                owner_token_a,
                owner_token_b,
                mint_a: WSOL_MINT,
                mint_b: USDC_MINT,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: crate::instruction::Withdraw {
                withdraw_amount_a: 0,
                withdraw_amount_b: 0,
            }
            .data(),
        };

        let tx = Transaction::new_signed_with_payer(
            &[zero_withdraw_ix],
            Some(&owner.pubkey()),
            &[&owner],
            blockhash,
        );

        let result = svm.send_transaction(tx);
        assert!(
            result.is_err(),
            "Withdrawal with both amounts zero should fail"
        );

        let error = result.unwrap_err();

        assert_eq!(
            error.err,
            solana_sdk::transaction::TransactionError::InstructionError(
                0,
                solana_sdk::instruction::InstructionError::Custom(6001),
            )
        );

        let excess_withdraw_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::Withdraw {
                owner: owner.pubkey(),
                position: position_pubkey,
                vault_a: vault_a_pubkey,
                vault_b: vault_b_pubkey,
                owner_token_a,
                owner_token_b,
                mint_a: WSOL_MINT,
                mint_b: USDC_MINT,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: crate::instruction::Withdraw {
                withdraw_amount_a: 500_000_001,
                withdraw_amount_b: 0,
            }
            .data(),
        };

        let tx = Transaction::new_signed_with_payer(
            &[excess_withdraw_ix],
            Some(&owner.pubkey()),
            &[&owner],
            blockhash,
        );

        let result = svm.send_transaction(tx);

        let error = result.unwrap_err();

        assert_eq!(
            error.err,
            solana_sdk::transaction::TransactionError::InstructionError(
                0,
                solana_sdk::instruction::InstructionError::Custom(6001),
            )
        );

        let vault_a_final = svm.get_account(&vault_a_pubkey).unwrap();
        let vault_a_final_state = SplAccount::unpack(&vault_a_final.data).unwrap();

        assert_eq!(vault_a_final_state.amount, vault_a_state_after.amount);

        let vault_b_final = svm.get_account(&vault_b_pubkey).unwrap();
        let vault_b_final_state = SplAccount::unpack(&vault_b_final.data).unwrap();

        assert!(vault_b_final_state.amount == vault_b_state_after.amount);

        let owner_a_final = svm.get_account(&owner_token_a).unwrap();
        let owner_a_final_state = SplAccount::unpack(&owner_a_final.data).unwrap();

        assert_eq!(owner_a_final_state.amount, owner_a_state_after.amount);

        let owner_b_final = svm.get_account(&owner_token_b).unwrap();
        let owner_b_final_state = SplAccount::unpack(&owner_b_final.data).unwrap();

        assert_eq!(owner_b_final_state.amount, owner_b_state_after.amount);

        let attacker = Keypair::new();
        svm.airdrop(&attacker.pubkey(), LAMPORTS_PER_SOL).unwrap();

        let attacker_token_a = create_token_account(&mut svm, WSOL_MINT, attacker.pubkey(), 0);

        let attacker_token_b = create_token_account(&mut svm, USDC_MINT, attacker.pubkey(), 0);

        let unauthorized_withdraw_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::Withdraw {
                owner: attacker.pubkey(),
                position: position_pubkey,
                vault_a: vault_a_pubkey,
                vault_b: vault_b_pubkey,
                owner_token_a: attacker_token_a,
                owner_token_b: attacker_token_b,
                mint_a: WSOL_MINT,
                mint_b: USDC_MINT,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: crate::instruction::Withdraw {
                withdraw_amount_a: 100_000_000,
                withdraw_amount_b: 10_000_000,
            }
            .data(),
        };

        let tx = Transaction::new_signed_with_payer(
            &[unauthorized_withdraw_ix],
            Some(&attacker.pubkey()),
            &[&attacker],
            blockhash,
        );

        let result = svm.send_transaction(tx);
        assert!(
            result.is_err(),
            "Unauthorized withdraw succeeded: {:?}",
            result
        );

        let error = result.unwrap_err();
        assert_eq!(
            error.err,
            solana_sdk::transaction::TransactionError::InstructionError(
                0,
                solana_sdk::instruction::InstructionError::Custom(2006),
            )
        );

        let attacker_after = svm.get_account(&attacker_token_a).unwrap();
        let attacker_a_state_after = SplAccount::unpack(&attacker_after.data).unwrap();

        assert_eq!(attacker_a_state_after.amount, 0);

        let attacker_after = svm.get_account(&attacker_token_b).unwrap();
        let attacker_b_state_after = SplAccount::unpack(&attacker_after.data).unwrap();

        assert_eq!(attacker_b_state_after.amount, 0);

        let full_withdraw_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::Withdraw {
                owner: owner.pubkey(),
                position: position_pubkey,
                vault_a: vault_a_pubkey,
                vault_b: vault_b_pubkey,
                owner_token_a,
                owner_token_b,
                mint_a: WSOL_MINT,
                mint_b: USDC_MINT,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: crate::instruction::Withdraw {
                withdraw_amount_a: 500_000_000,
                withdraw_amount_b: 50_000_000,
            }
            .data(),
        };

        svm.expire_blockhash();
        let blockhash = svm.latest_blockhash();

        let tx = Transaction::new_signed_with_payer(
            &[full_withdraw_ix],
            Some(&owner.pubkey()),
            &[&owner],
            blockhash,
        );

        let result = svm.send_transaction(tx);
        assert!(result.is_ok(), "Full withdrawal failed: {:?}", result);

        let owner_a_full = svm.get_account(&owner_token_a).unwrap();
        let owner_a_full_state = SplAccount::unpack(&owner_a_full.data).unwrap();

        assert_eq!(owner_a_full_state.amount, 5_000_000_000);

        let owner_b_full = svm.get_account(&owner_token_b).unwrap();
        let owner_b_full_state = SplAccount::unpack(&owner_b_full.data).unwrap();

        assert_eq!(owner_b_full_state.amount, 1_000_000_000);

        let vault_a_empty = svm.get_account(&vault_a_pubkey).unwrap();
        let vault_a_empty_state = SplAccount::unpack(&vault_a_empty.data).unwrap();

        assert_eq!(vault_a_empty_state.amount, 0);

        let vault_b_empty = svm.get_account(&vault_b_pubkey).unwrap();
        let vault_b_empty_state = SplAccount::unpack(&vault_b_empty.data).unwrap();

        assert_eq!(vault_b_empty_state.amount, 0);

        let rent_to_return = svm.get_account(&position_pubkey).unwrap().lamports
            + svm.get_account(&vault_a_pubkey).unwrap().lamports
            + svm.get_account(&vault_b_pubkey).unwrap().lamports;

        fn close_position_ix(
            owner: Pubkey,
            position: Pubkey,
            vault_a: Pubkey,
            vault_b: Pubkey,
        ) -> Instruction {
            Instruction {
                program_id: PROGRAM_ID,
                accounts: crate::accounts::ClosePosition {
                    owner,
                    position,
                    vault_a,
                    vault_b,
                    token_program: spl_token::ID,
                }
                .to_account_metas(None),
                data: crate::instruction::ClosePosition {}.data(),
            }
        }

        let attacker_close_ix = close_position_ix(
            attacker.pubkey(),
            position_pubkey,
            vault_a_pubkey,
            vault_b_pubkey,
        );

        let attacker_tx = Transaction::new_signed_with_payer(
            &[attacker_close_ix],
            Some(&attacker.pubkey()),
            &[&attacker],
            svm.latest_blockhash(),
        );

        let error = svm.send_transaction(attacker_tx).unwrap_err();

        assert_eq!(
            error.err,
            solana_sdk::transaction::TransactionError::InstructionError(
                0,
                solana_sdk::instruction::InstructionError::Custom(2006),
            )
        );

        let owner_lamports_before = svm.get_account(&owner.pubkey()).unwrap().lamports;

        let close_ix = close_position_ix(
            owner.pubkey(),
            position_pubkey,
            vault_a_pubkey,
            vault_b_pubkey,
        );

        let tx = Transaction::new_signed_with_payer(
            &[close_ix],
            Some(&owner.pubkey()),
            &[&owner],
            blockhash,
        );

        let result = svm.send_transaction(tx);
        assert!(result.is_ok(), "Close position failed: {:?}", result);

        assert!(svm.get_account(&position_pubkey).is_none());
        assert!(svm.get_account(&vault_a_pubkey).is_none());
        assert!(svm.get_account(&vault_b_pubkey).is_none());

        let metadata = result.unwrap();
        let owner_lamports_after = svm.get_account(&owner.pubkey()).unwrap().lamports;

        assert_eq!(
            owner_lamports_after,
            owner_lamports_before + rent_to_return - metadata.fee
        );

        let reopen_ix = Instruction {
            program_id: PROGRAM_ID,
            accounts: crate::accounts::OpenPosition {
                owner: owner.pubkey(),
                position: position_pubkey,
                vault_a: vault_a_pubkey,
                vault_b: vault_b_pubkey,
                mint_a: WSOL_MINT,
                mint_b: USDC_MINT,
                owner_token_a,
                owner_token_b,
                system_program: system_program::ID,
                token_program: spl_token::ID,
            }
            .to_account_metas(None),
            data: crate::instruction::OpenPosition {
                deposit_amount_a,
                deposit_amount_b,
                interval_seconds,
                drift_threshold_bps: 500,
                max_slippage_bps: 100,
            }
            .data(),
        };

        svm.expire_blockhash();
        let reopen_blockhash = svm.latest_blockhash();

        let tx = Transaction::new_signed_with_payer(
            &[reopen_ix],
            Some(&owner.pubkey()),
            &[&owner],
            reopen_blockhash,
        );

        let result = svm.send_transaction(tx);
        assert!(result.is_ok(), "Reopening position failed: {:?}", result);

        let reopened_vault_a = svm.get_account(&vault_a_pubkey).unwrap();
        let reopened_vault_a_state = SplAccount::unpack(&reopened_vault_a.data).unwrap();

        assert_eq!(reopened_vault_a_state.amount, deposit_amount_a);
    }
}
