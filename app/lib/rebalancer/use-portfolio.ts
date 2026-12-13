"use client";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useWallet } from "../wallet/context";
import { useSendTransaction } from "../hooks/use-send-transaction";
import { parseTransactionError } from "../errors";
import {
  readSnapshot,
  buildOpen,
  buildWithdraw,
  buildClose,
  buildRebalance,
  parseUnits,
  formatUnits,
  parsePoolSettings,
  type Snapshot,
  type PoolSettings,
  type OpenValues,
} from "./client";

export type Action = "open" | "withdraw" | "close";
export type Activity = {
  id: string;
  action: string;
  detail: string;
  time: string;
  signature?: string;
  demo: boolean;
};
const initialDemo = {
  exists: true,
  a: 60000000000n,
  b: 6400000000n,
  interval: 120,
  drift: 5,
  slippage: 1,
  last: 0,
};
const sampleEvents: Activity[] = [
  {
    id: "sample1",
    action: "Rebalance",
    detail: "Sold 2.41 WSOL · allocation restored",
    time: "Example",
    demo: true,
  },
  {
    id: "sample2",
    action: "Position opened",
    detail: "60 WSOL + 6,400 USDC deposited",
    time: "Example",
    demo: true,
  },
];

export function usePortfolio() {
  const wallet = useWallet();
  const { send, isSending } = useSendTransaction();
  const [demoMode, setDemoMode] = useState(true);
  const [demo, setDemo] = useState(initialDemo);
  const [demoActivity, setDemoActivity] = useState(sampleEvents);
  const [liveActivity, setLiveActivity] = useState<Activity[]>([]);
  const [live, setLive] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pool, setPool] = useState<PoolSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(0);
  const [history, setHistory] = useState<{ time: string; value: number }[]>([]);
  const owner = wallet.wallet?.account.address;
  const ownerRef = useRef(owner);
  ownerRef.current = owner;

  useEffect(() => {
    const update = () => setNow(Math.floor(Date.now() / 1000));
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    try {
      const stored = localStorage.getItem("rebalancer:pool:v1");
      if (stored) setPool(parsePoolSettings(stored));
    } catch {
      localStorage.removeItem("rebalancer:pool:v1");
    }
  }, []);
  useEffect(() => {
    setHistory([]);
    setLiveActivity([]);
  }, [demoMode, owner]);
  useEffect(() => {
    if (demoMode || !owner) {
      setLive(null);
      setError("");
      setLoading(false);
      return;
    }
    let disposed = false,
      inFlight = false;
    const controller = new AbortController();
    setLive(null);
    setError("");
    setLoading(true);
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await readSnapshot(
          owner,
          pool?.priceUpdate,
          controller.signal,
        );
        if (!disposed) {
          setLive(next);
          setError("");
          if (next.position && next.price)
            setHistory((prev) => [
              ...prev.slice(-59),
              {
                time: new Date().toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
                value:
                  (Number(next.vaultA) / 1e9) * next.price! +
                  Number(next.vaultB) / 1e6,
              },
            ]);
        }
      } catch (e) {
        if (!disposed)
          setError(
            e instanceof Error ? e.message : "Local validator unavailable.",
          );
      } finally {
        inFlight = false;
        if (!disposed) setLoading(false);
      }
    };
    void refresh();
    const id = window.setInterval(refresh, 8000);
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(id);
    };
  }, [demoMode, owner, pool?.priceUpdate, revision]);

  const exists = demoMode ? demo.exists : !!live?.position;
  const a = demoMode ? demo.a : (live?.vaultA ?? 0n);
  const b = demoMode ? demo.b : (live?.vaultB ?? 0n);
  const price = demoMode ? 142.8 : (live?.price ?? null);
  const valueA = price === null ? null : (Number(a) / 1e9) * price;
  const valueB = Number(b) / 1e6;
  const total = valueA === null ? null : valueA + valueB;
  const weight = total && valueA !== null ? (valueA / total) * 100 : 50;
  const drift = Math.abs(weight - 50);
  const interval = demoMode
    ? demo.interval
    : Number(live?.position?.interval ?? 120n);
  const threshold = demoMode
    ? demo.drift
    : (live?.position?.driftThresholdBps ?? 500) / 100;
  const slippage = demoMode
    ? demo.slippage
    : (live?.position?.maxSlippageBps ?? 100) / 100;
  const last = demoMode
    ? demo.last
    : Number(live?.position?.lastRebalanceTimestamp ?? 0n);
  const paused = !demoMode && !!live?.position?.paused;
  const remaining = Math.max(
    0,
    interval - ((demoMode ? now : (live?.chainTime ?? 0)) - last),
  );
  const ready =
    exists &&
    price !== null &&
    total !== null &&
    total > 0 &&
    drift >= threshold &&
    remaining === 0 &&
    !paused;
  const enabled =
    demoMode || (!!wallet.signer && !!live?.programReady && !error && !loading);
  const locked = busy || isSending;

  function log(action: string, detail: string, signature?: string) {
    const item: Activity = {
      id: crypto.randomUUID(),
      action,
      detail,
      demo: demoMode,
      signature,
      time: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };
    (demoMode ? setDemoActivity : setLiveActivity)((prev) =>
      [item, ...prev].slice(0, 30),
    );
  }
  async function execute(action: Action, values: OpenValues) {
    setBusy(true);
    try {
      if (demoMode) {
        if (action === "open") {
          const a = parseUnits(values.sol, 9),
            b = parseUnits(values.usdc, 6);
          if (
            !a ||
            !b ||
            values.interval < 1 ||
            values.drift < 0.01 ||
            values.drift > 50 ||
            values.slippage < 0.01 ||
            values.slippage > 10
          )
            throw new Error(
              "Enter positive deposits and valid strategy settings.",
            );
          setDemo({
            exists: true,
            a,
            b,
            interval: values.interval,
            drift: values.drift,
            slippage: values.slippage,
            last: now,
          });
          log(
            "Position opened",
            `${formatUnits(a, 9)} WSOL + ${formatUnits(b, 6)} USDC`,
          );
        } else if (action === "withdraw") {
          const a = parseUnits(values.sol || "0", 9),
            b = parseUnits(values.usdc || "0", 6);
          if ((!a && !b) || a > demo.a || b > demo.b)
            throw new Error("Enter amounts within your position balances.");
          setDemo((prev) => ({ ...prev, a: prev.a - a, b: prev.b - b }));
          log(
            "Withdrawal",
            `${formatUnits(a, 9)} WSOL + ${formatUnits(b, 6)} USDC`,
          );
        } else {
          if (demo.a || demo.b)
            throw new Error("Withdraw both assets before closing.");
          setDemo((prev) => ({ ...prev, exists: false }));
          log("Position closed", "Empty vaults and position closed");
        }
        toast.success("Demo updated", {
          description: "Simulated action. No transaction was sent.",
        });
      } else {
        if (!wallet.signer || !enabled)
          throw new Error(
            "Connect your wallet and load the local position first.",
          );
        const actingOwner = wallet.signer.address;
        const fresh = await readSnapshot(actingOwner, pool?.priceUpdate);
        if (!fresh.programReady)
          throw new Error(
            "Deploy the vault program to your local validator first.",
          );
        const instructions =
          action === "open"
            ? await buildOpen(wallet.signer, fresh, values)
            : action === "withdraw"
              ? await buildWithdraw(
                  wallet.signer,
                  fresh,
                  values.sol,
                  values.usdc,
                )
              : await buildClose(wallet.signer, fresh);
        const signature = await send({ instructions });
        if (ownerRef.current === actingOwner) {
          log(
            action === "open"
              ? "Position opened"
              : action === "withdraw"
                ? "Withdrawal"
                : "Position closed",
            "Confirmed on localnet",
            String(signature),
          );
          setRevision((v) => v + 1);
        }
        toast.success("Transaction confirmed on localnet");
      }
    } finally {
      setBusy(false);
    }
  }
  async function rebalance() {
    setBusy(true);
    try {
      if (demoMode) {
        const target =
          ((Number(demo.a) / 1e9) * 142.8 + Number(demo.b) / 1e6) / 2;
        setDemo((prev) => ({
          ...prev,
          a: BigInt(Math.floor((target / 142.8) * 1e9)),
          b: BigInt(Math.floor(target * 1e6)),
          last: now,
        }));
        log("Rebalance", "Allocation restored to approximately 50/50");
        toast.success("Demo portfolio rebalanced", {
          description: "Simulation ignores fees and price impact.",
        });
      } else {
        if (!wallet.signer || !pool || !enabled)
          throw new Error(
            "Connect your wallet and import the simulation pool configuration.",
          );
        const actingOwner = wallet.signer.address;
        const fresh = await readSnapshot(actingOwner, pool.priceUpdate);
        const signature = await send({
          instructions: await buildRebalance(wallet.signer, fresh, pool),
        });
        if (ownerRef.current === actingOwner) {
          log("Rebalance", "Confirmed on localnet", String(signature));
          setRevision((v) => v + 1);
        }
        toast.success("Rebalance confirmed");
      }
    } catch (e) {
      toast.error(parseTransactionError(e));
    } finally {
      setBusy(false);
    }
  }
  async function importPool(file: File) {
    if (file.size > 1000000)
      throw new Error("Choose sim/state.json, not an archive or keypair.");
    const parsed = parsePoolSettings(await file.text());
    const canonical = {
      pools: {
        "WSOL/USDC": {
          ...parsed,
          token0Mint: parsed.baseIsToken0
            ? "So11111111111111111111111111111111111111112"
            : "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          token1Mint: parsed.baseIsToken0
            ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
            : "So11111111111111111111111111111111111111112",
        },
      },
      priceUpdate: parsed.priceUpdate,
    };
    localStorage.setItem("rebalancer:pool:v1", JSON.stringify(canonical));
    setPool(parsed);
    toast.success("Public pool configuration loaded");
  }
  return {
    wallet,
    demoMode,
    exists,
    a,
    b,
    price,
    valueA,
    valueB,
    total,
    weight,
    drift,
    interval,
    threshold,
    slippage,
    paused,
    remaining,
    ready,
    enabled,
    locked,
    live,
    error,
    loading,
    pool,
    history,
    activity: demoMode ? demoActivity : liveActivity,
    execute,
    rebalance,
    importPool,
    refresh: () => {
      if (demoMode) toast.info("Demo data is already available.");
      else setRevision((v) => v + 1);
    },
    switchMode: () => {
      setDemoMode((v) => !v);
      setLiveActivity([]);
    },
    clearPool: () => {
      localStorage.removeItem("rebalancer:pool:v1");
      setPool(null);
    },
  };
}
