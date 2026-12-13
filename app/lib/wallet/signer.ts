import {
  getTransactionEncoder,
  getTransactionDecoder,
  signatureBytes,
  type TransactionSigner,
  type TransactionSendingSigner,
  type TransactionModifyingSigner,
} from "@solana/kit";
import type { WalletSession } from "./types";

async function simulateOnSurfpool(wireBytes: Uint8Array): Promise<void> {
  const transaction = btoa(
    Array.from(wireBytes, (byte) => String.fromCharCode(byte)).join("")
  );

  const response = await fetch("http://127.0.0.1:8899", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "simulateTransaction",
      params: [
        transaction,
        {
          encoding: "base64",
          sigVerify: false,
          replaceRecentBlockhash: false,
          commitment: "processed",
        },
      ],
    }),
  });

  if (!response.ok) {
    throw new Error(`Surfpool simulation HTTP error: ${response.status}`);
  }

  const result = await response.json();

  if (result.error) {
    throw new Error(
      `Surfpool simulation RPC error: ${result.error.message}`
    );
  }

  if (!result.result?.value) {
    throw new Error("Surfpool returned no simulation result.");
  }

  const simulation = result.result.value;

  if (simulation.err !== null) {
    const logs = (simulation.logs ?? []).join("\n");

    throw new Error(
      `Local simulation failed: ${JSON.stringify(simulation.err)}\n${logs}`
    );
  }

  console.info("Surfpool simulation passed.", simulation.logs);
}

function createSendingSigner(
  session: WalletSession,
  chain: string
): TransactionSendingSigner {
  return {
    address: session.account.address,
    signAndSendTransactions: async (transactions) => {
      const encoder = getTransactionEncoder();
      return Promise.all(
        transactions.map(async (tx) => {
          const wireBytes = new Uint8Array(
            encoder.encode(tx as Parameters<(typeof encoder)["encode"]>[0])
          );
          const sigBytes = await session.sendTransaction!(wireBytes, chain);
          return signatureBytes(sigBytes);
        })
      );
    },
  };
}

/**
 * Uses TransactionModifyingSigner so the full signed transaction returned
 * by the wallet is preserved. This is critical because wallet-standard
 * signTransaction may return a modified transaction (e.g. added memo,
 * changed compute budget). Extracting only signatures and applying them
 * to the original message would cause a signature/message mismatch.
 */
function createModifyingSigner(
  session: WalletSession,
  chain: string
): TransactionModifyingSigner {
  return {
    address: session.account.address,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    modifyAndSignTransactions: (async (transactions: readonly unknown[]) => {
      const encoder = getTransactionEncoder();
      const decoder = getTransactionDecoder();
      return Promise.all(
        transactions.map(async (tx) => {
          const wireBytes = new Uint8Array(
            encoder.encode(tx as Parameters<(typeof encoder)["encode"]>[0])
          );
          if (chain === "solana:localnet") {
            await simulateOnSurfpool(wireBytes);
          }

          const signedBytes = await session.signTransaction!(wireBytes, chain);
          const signedTx = decoder.decode(signedBytes);
          // Return the full decoded transaction — preserving whatever the
          // wallet signed (including any message modifications).
          // Carry over the lifetimeConstraint from the original transaction
          // since it's runtime metadata not present in the wire format.
          return Object.freeze({
            ...signedTx,
            ...("lifetimeConstraint" in (tx as Record<string, unknown>)
              ? {
                lifetimeConstraint: (tx as Record<string, unknown>)
                  .lifetimeConstraint,
              }
              : {}),
          });
        })
      );
    }) as unknown as TransactionModifyingSigner["modifyAndSignTransactions"],
  };
}

export function createWalletSigner(
  session: WalletSession,
  chain: string
): TransactionSigner {
  if (session.signTransaction) {
    return createModifyingSigner(session, chain);
  }
  if (session.sendTransaction) {
    return createSendingSigner(session, chain);
  }
  throw new Error("Wallet does not support transaction signing");
}
