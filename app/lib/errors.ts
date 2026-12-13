import {
  isSolanaError,
  SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM,
} from "@solana/kit";
// Codama omits its error-message strings in production. Keep actionable UI messages.
const VAULT_ERROR_MESSAGES: Record<number, string> = {
  6000: "A position already exists for this wallet.",
  6001: "Check the token amounts and available balances.",
  6002: "This position requires WSOL and mainnet USDC on the local fork.",
  6003: "Choose an interval greater than zero.",
  6004: "Withdraw both assets before closing the position.",
  6005: "Choose a drift threshold between 0.01% and 50%.",
  6006: "Choose a slippage limit between 0.01% and 10%.",
  6007: "This position is paused.",
  6008: "The portfolio is still within its allocation threshold.",
  6009: "Swap output would be below your minimum amount.",
  6010: "The oracle update is stale. Run the simulation replay to refresh it.",
  6011: "The oracle price is invalid.",
  6012: "The oracle confidence interval is too wide.",
  6013: "The price account does not match the expected SOL/USD oracle.",
  6014: "Pool accounts do not match. Reimport the current sim/state.json.",
  6015: "The Raydium program address is invalid.",
  6016: "The program rejected an arithmetic overflow.",
  6017: "The chain clock is earlier than the last rebalance.",
  6018: "The rebalance interval has not elapsed yet.",
};

export function parseTransactionError(err: unknown): string {
  // Wallet rejection (comes from wallet-standard, not a SolanaError)
  if (err instanceof Error && err.message.includes("User rejected")) {
    return "Transaction was rejected by the wallet.";
  }

  // Anchor custom program errors — use the Codama-generated error messages
  if (
    isSolanaError(err, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM) &&
    typeof err.context?.code === "number"
  ) {
    const message = VAULT_ERROR_MESSAGES[err.context.code];
    if (message !== undefined) {
      return message;
    }
  }

  // For all other errors, kit's SolanaError already has readable messages.
  // Walk the cause chain to find the deepest message.
  const message = getDeepestMessage(err);
  return message.length > 200 ? `${message.slice(0, 200)}...` : message;
}

function getDeepestMessage(err: unknown): string {
  let deepest = err instanceof Error ? err.message : String(err);
  let current: unknown = err;

  while (current instanceof Error && current.cause) {
    current = current.cause;
    if (current instanceof Error) {
      deepest = current.message;
    }
  }

  return deepest;
}
