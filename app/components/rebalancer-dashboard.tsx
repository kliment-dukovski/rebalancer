"use client";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
  type FormEvent,
} from "react";
import { ThemeToggle } from "./theme-toggle";
import { useCluster } from "./cluster-context";
import {
  usePortfolio,
  type Activity,
  type Action,
} from "../lib/rebalancer/use-portfolio";
import { formatUnits, type OpenValues } from "../lib/rebalancer/client";
import { parseTransactionError } from "../lib/errors";
import { VAULT_PROGRAM_ADDRESS } from "../generated/vault";

const money = (n: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(n);
const count = (n: number, max = 4) =>
  new Intl.NumberFormat("en-US", { maximumFractionDigits: max }).format(n);
const short = (s: string) => `${s.slice(0, 5)}…${s.slice(-4)}`;
type Page = "overview" | "activity" | "settings";
const shapes: Record<string, ReactNode> = {
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  activity: <path d="M3 12h4l3-8 4 16 3-8h4" />,
  settings: (
    <>
      <path d="M4 7h16M4 17h16" />
      <circle cx="9" cy="7" r="3" />
      <circle cx="16" cy="17" r="3" />
    </>
  ),
  wallet: (
    <>
      <path d="M20 8V5a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h14v11H6a3 3 0 0 1-3-3V6" />
      <path d="M20 12h-5v5h5M17 14.5h.01" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  swap: <path d="M4 7h15l-4-4M20 17H5l4 4" />,
  out: <path d="M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  check: <path d="m5 12 4 4L19 6" />,
  refresh: (
    <>
      <path d="M20 7v5h-5M4 17v-5h5" />
      <path d="M6 6a8 8 0 0 1 13 2M18 18A8 8 0 0 1 5 16" />
    </>
  ),
  chevron: <path d="m9 5 7 7-7 7" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7h.01" />
    </>
  ),
  shield: (
    <>
      <path d="m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6l8-4Z" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
};
function Icon({ name, size = 20 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shapes[name] ?? shapes.info}
    </svg>
  );
}
function Brand() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32">
        <path d="M6 7h17l-5 6H1L6 7Z" fill="currentColor" />
        <path d="M9 19h22l-5 6H4l5-6Z" fill="currentColor" opacity=".55" />
      </svg>
    </span>
  );
}
function Coin({ sol = false }: { sol?: boolean }) {
  return (
    <span className={`coin ${sol ? "sol" : "usdc"}`} aria-hidden="true">
      {sol ? (
        <svg viewBox="0 0 24 24">
          <path
            d="m6 5 13 0-3 3H3zm-3 6h13l3 3H6zm3 6h13l-3 3H3z"
            fill="currentColor"
          />
        </svg>
      ) : (
        "$"
      )}
    </span>
  );
}
function Modal({
  title,
  close,
  locked,
  children,
}: {
  title: string;
  close: () => void;
  locked?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !locked) close();
      }}
      aria-label={title}
    >
      <div className="modal-heading">
        <div>
          <span className="eyebrow">YOUR POSITION</span>
          <h2>{title}</h2>
        </div>
        <button
          className="icon-button"
          aria-label="Close dialog"
          onClick={close}
          disabled={locked}
        >
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
function AllocationBar({
  value,
  purple = false,
}: {
  value: number | null;
  purple?: boolean;
}) {
  return (
    <div className="allocation-cell">
      <span className="mono">
        {value === null ? "—" : `${count(value, 1)}%`}
      </span>
      <div className={`allocation-track ${purple ? "purple" : ""}`}>
        <i style={{ width: `${value ?? 0}%` }} />
      </div>
    </div>
  );
}
function ActivityTable({
  events,
  explorer,
}: {
  events: Activity[];
  explorer: (path: string) => string;
}) {
  return (
    <div className="table-scroll">
      <table className="activity-table">
        <thead>
          <tr>
            <th>Action</th>
            <th>Details</th>
            <th>Time</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {events.map((item) => (
            <tr key={item.id}>
              <td>
                <span className="event-label">
                  <span
                    className={`event-icon ${item.action === "Rebalance" ? "purple" : ""}`}
                  >
                    <Icon
                      name={
                        item.action === "Rebalance"
                          ? "swap"
                          : item.action === "Withdrawal"
                            ? "out"
                            : "plus"
                      }
                      size={16}
                    />
                  </span>
                  {item.action}
                </span>
              </td>
              <td>{item.detail}</td>
              <td className="mono">{item.time}</td>
              <td>
                {item.signature ? (
                  <a
                    className="status-tag"
                    href={explorer(`/tx/${item.signature}`)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Icon name="check" size={13} />
                    Confirmed
                  </a>
                ) : (
                  <span className="status-tag muted-tag">Simulated</span>
                )}
              </td>
            </tr>
          ))}
          {!events.length && (
            <tr>
              <td colSpan={4} className="empty-table">
                No transactions in this session. Confirmed actions will appear
                here.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function RebalancerDashboard() {
  const m = usePortfolio();
  const { getExplorerUrl } = useCluster();
  const [page, setPage] = useState<Page>("overview");
  const [range, setRange] = useState("1W");
  const [walletOpen, setWalletOpen] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [form, setForm] = useState<OpenValues>({
    sol: "1",
    usdc: "142.8",
    interval: 120,
    drift: 5,
    slippage: 1,
  });
  const [formError, setFormError] = useState("");
  const [poolError, setPoolError] = useState("");
  function open(next: Action) {
    setFormError("");
    setAction(next);
    setForm((prev) => ({
      ...prev,
      sol: next === "withdraw" ? "0" : "1",
      usdc: next === "withdraw" ? "0" : "142.8",
    }));
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError("");
    try {
      if (action) await m.execute(action, form);
      setAction(null);
    } catch (error) {
      setFormError(parseTransactionError(error));
    }
  }
  function switchMode() {
    m.switchMode();
    setPage("overview");
    setAction(null);
  }
  const countdown = m.remaining
    ? `${Math.floor(m.remaining / 60)}m ${Math.floor(m.remaining % 60)}s`
    : "Interval elapsed";
  const empty = m.exists && m.a === 0n && m.b === 0n;
  const primaryAction: Action = empty
    ? "close"
    : m.exists
      ? "withdraw"
      : "open";
  const unavailable = !m.demoMode && (!m.wallet.wallet || !m.live);
  const hasAllocation =
    m.exists &&
    !unavailable &&
    m.price !== null &&
    m.total !== null &&
    m.total > 0;
  const displayedTotal = unavailable
    ? "—"
    : m.exists && m.total !== null
      ? money(m.total)
      : m.exists
        ? "—"
        : "$0.00";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setPage("overview");
          }}
        >
          <Brand />
          <span>
            rebalancer<span className="brand-period">.</span>
          </span>
        </a>
        <div className="workspace-label">YOUR WORKSPACE</div>
        <nav aria-label="Main navigation">
          {(
            [
              ["overview", "grid", "Overview"],
              ["activity", "activity", "Activity"],
              ["settings", "settings", "Position settings"],
            ] as const
          ).map(([key, icon, text]) => (
            <button
              key={key}
              className={`nav-item ${page === key ? "active" : ""}`}
              aria-current={page === key ? "page" : undefined}
              onClick={() => setPage(key)}
            >
              <Icon name={icon} />
              <span>{text}</span>
              {page === key && <span className="nav-active-line" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="network-card">
            <span className="network-symbol">
              <Icon name="shield" />
            </span>
            <div>
              <strong>
                {m.demoMode ? "Demo environment" : "Local simulation"}
              </strong>
              <span>
                {m.demoMode
                  ? "Explore with sample data"
                  : "Surfpool · localhost:8899"}
              </span>
            </div>
          </div>
          <a
            className="sidebar-docs"
            href="https://github.com/kliment-dukovski/rebalancer"
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="info" size={17} />
            Project & documentation
          </a>
          <div className="sidebar-foot">
            BUILT ON SOLANA<span>Turbin3 capstone</span>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumb">
            Workspace <span>/</span>
            <strong>
              {page === "overview"
                ? "Overview"
                : page === "activity"
                  ? "Activity"
                  : "Position settings"}
            </strong>
          </div>
          <div className="header-actions">
            <span className="network-pill">
              <span />
              Localnet
            </span>
            <ThemeToggle />
            <button
              className="wallet-trigger"
              disabled={m.locked}
              onClick={() => setWalletOpen(true)}
            >
              <Icon name="wallet" size={17} />
              {m.wallet.wallet
                ? short(m.wallet.wallet.account.address)
                : "Connect wallet"}
            </button>
          </div>
        </header>
        <main className="dashboard-main">
          <div className="demo-banner">
            <div>
              <span className={`mode-indicator ${m.demoMode ? "" : "live"}`} />
              <strong>{m.demoMode ? "Demo mode" : "Localnet mode"}</strong>
              <span>
                {m.demoMode
                  ? "Sample data. Explore the full position lifecycle without a wallet."
                  : "Read and transact against your local Surfpool validator."}
              </span>
            </div>
            <button onClick={switchMode} disabled={m.locked}>
              {m.demoMode ? "Use localnet" : "Explore demo"}
              <Icon name="chevron" size={14} />
            </button>
          </div>
          <div className="page-heading">
            <div>
              <span className="eyebrow">
                {page === "overview"
                  ? "KEEP YOUR PORTFOLIO IN BALANCE"
                  : page === "activity"
                    ? "EVERY MOVE, IN ONE PLACE"
                    : "YOUR STRATEGY, DEFINED"}
              </span>
              <h1>
                {page === "overview"
                  ? "Portfolio overview"
                  : page === "activity"
                    ? "Position activity"
                    : "Position settings"}
              </h1>
              <p>
                {page === "overview"
                  ? "A little less watching the market. A little more balance."
                  : page === "activity"
                    ? "Track the actions in your current dashboard session."
                    : "Understand your strategy and connect your local simulation."}
              </p>
            </div>
            <div className="heading-actions">
              <button
                className="icon-button"
                aria-label="Refresh portfolio"
                title="Refresh portfolio"
                onClick={m.refresh}
                disabled={m.locked || m.loading}
              >
                <Icon name="refresh" />
              </button>
              <button
                className="button primary"
                disabled={m.locked || !m.enabled}
                onClick={() => open(primaryAction)}
              >
                <Icon
                  name={empty ? "close" : m.exists ? "out" : "plus"}
                  size={17}
                />
                {empty
                  ? "Close position"
                  : m.exists
                    ? "Withdraw"
                    : "Open position"}
              </button>
            </div>
          </div>
          {!m.demoMode && !m.wallet.wallet && (
            <div className="connection-panel">
              <Icon name="wallet" size={28} />
              <div>
                <h3>Connect your wallet to see your position</h3>
                <p>Your localnet WSOL/USDC position will appear here.</p>
              </div>
              <button
                className="button secondary"
                onClick={() => setWalletOpen(true)}
              >
                Connect wallet
              </button>
            </div>
          )}
          {!m.demoMode && m.error && (
            <div className="error-panel" role="alert">
              <Icon name="info" />
              <div>
                <strong>Couldn’t refresh your local portfolio</strong>
                <p>{m.error} Check that Surfpool is running on port 8899.</p>
              </div>
              <button className="button secondary" onClick={m.refresh}>
                Retry
              </button>
            </div>
          )}
          {!m.demoMode && m.live && !m.live.programReady && (
            <div className="error-panel">
              <Icon name="info" />
              <div>
                <strong>Vault program not deployed locally</strong>
                <p>
                  Deploy the shared vault program to Surfpool before opening a
                  position.
                </p>
              </div>
            </div>
          )}
          {page === "overview" && (
            <>
              <section className="summary-grid" aria-label="Portfolio summary">
                <div className="summary-card">
                  <div className="summary-label">
                    Total portfolio value
                    <Icon name="wallet" size={18} />
                  </div>
                  <div className="stat-value">{displayedTotal}</div>
                  <div className="stat-sub">
                    <span className="tiny-mint" />
                    {m.demoMode
                      ? "Illustrative valuation · $142.80 / SOL"
                      : m.loading
                        ? "Loading local accounts…"
                        : m.price
                          ? `SOL ${money(m.price)} · USDC $1.00`
                          : "Waiting for a valid oracle price"}
                  </div>
                </div>
                <div className="summary-card">
                  <div className="summary-label">
                    Target allocation
                    <Icon name="swap" size={18} />
                  </div>
                  <div className="stat-value allocation-stat">
                    50<span>/</span>50<span className="stat-unit">%</span>
                  </div>
                  <div className="stat-sub">
                    WSOL
                    <span className="sub-divider" />
                    USDC
                    <span className="sub-divider" />
                    Equal market value
                  </div>
                </div>
                <div className="summary-card">
                  <div className="summary-label">
                    Current drift
                    <Icon name="activity" size={18} />
                  </div>
                  <div className="stat-value">
                    {m.exists && m.price ? count(m.drift, 2) : "—"}
                    <span className="stat-unit">%</span>
                    <span className={`drift-label ${m.ready ? "amber" : ""}`}>
                      {!m.exists
                        ? "No position"
                        : empty
                          ? "Empty position"
                          : !m.price
                            ? "Price unavailable"
                            : m.drift >= m.threshold
                              ? "Above threshold"
                              : "In balance"}
                    </span>
                  </div>
                  <div className="stat-sub">
                    Rebalance threshold <strong>{count(m.threshold)}%</strong>
                  </div>
                </div>
              </section>
              <div className="overview-grid">
                <section className="panel portfolio-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>
                        {m.demoMode
                          ? "Portfolio performance"
                          : "Portfolio value"}
                      </h2>
                      <span>
                        {m.demoMode
                          ? "Illustrative chart · not trading returns"
                          : "Observed values in this session"}
                      </span>
                    </div>
                    {m.demoMode && (
                      <div className="range-tabs" aria-label="Chart period">
                        {["1D", "1W", "1M"].map((item) => (
                          <button
                            key={item}
                            className={range === item ? "selected" : ""}
                            aria-pressed={range === item}
                            onClick={() => setRange(item)}
                          >
                            {item}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <PriceChart
                    demo={m.demoMode}
                    range={range}
                    history={m.history}
                    active={m.exists && !empty}
                  />
                  <div className="chart-footer">
                    <span className="legend-square" />
                    {m.demoMode
                      ? "Example portfolio value"
                      : "Current position value"}
                    <span>USD</span>
                  </div>
                </section>
                <section className="panel allocation-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Asset allocation</h2>
                      <span>Current weights by market value</span>
                    </div>
                    <span className="small-tag">2 assets</span>
                  </div>
                  <div className="allocation-visual">
                    <div
                      className={`allocation-donut ${!m.exists || !m.price ? "no-allocation" : ""}`}
                      style={{ "--weight": `${m.weight}%` } as CSSProperties}
                    >
                      <div>
                        <span>{m.exists ? "PORTFOLIO" : "NO POSITION"}</span>
                        <strong>{m.exists ? "50 / 50" : "—"}</strong>
                        <small>target allocation</small>
                      </div>
                    </div>
                  </div>
                  <div className="allocation-legend">
                    <div>
                      <span className="legend-dot purple-dot" />
                      WSOL
                      <strong>
                        {m.exists && m.price ? `${count(m.weight, 1)}%` : "—"}
                      </strong>
                    </div>
                    <div>
                      <span className="legend-dot mint-dot" />
                      USDC
                      <strong>
                        {m.exists && m.price
                          ? `${count(100 - m.weight, 1)}%`
                          : "—"}
                      </strong>
                    </div>
                  </div>
                </section>
              </div>
              <section className="panel holdings-panel">
                <div className="panel-heading">
                  <div>
                    <h2>Your holdings</h2>
                    <span>
                      {m.exists
                        ? "Assets held in your position vaults"
                        : "Open a position to start your strategy"}
                    </span>
                  </div>
                  <span className="small-tag">
                    {m.demoMode
                      ? "Demo position"
                      : m.live?.position
                        ? short(m.live.addresses.position)
                        : "WSOL / USDC"}
                  </span>
                </div>
                <div className="table-scroll">
                  <table className="holdings-table">
                    <thead>
                      <tr>
                        <th>Asset</th>
                        <th>Balance</th>
                        <th>Price</th>
                        <th>Value</th>
                        <th>Allocation</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>
                          <div className="asset-name">
                            <Coin sol />
                            <div>
                              <strong>Wrapped SOL</strong>
                              <span>WSOL</span>
                            </div>
                          </div>
                        </td>
                        <td className="mono">
                          {unavailable ? "—" : count(Number(m.a) / 1e9, 6)}{" "}
                          <span className="cell-muted">WSOL</span>
                        </td>
                        <td className="mono">
                          {m.price ? money(m.price) : "—"}
                        </td>
                        <td className="mono strong-cell">
                          {m.valueA !== null && !unavailable
                            ? money(m.valueA)
                            : "—"}
                        </td>
                        <td>
                          <AllocationBar
                            value={hasAllocation ? m.weight : null}
                            purple
                          />
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <div className="asset-name">
                            <Coin />
                            <div>
                              <strong>USD Coin</strong>
                              <span>USDC</span>
                            </div>
                          </div>
                        </td>
                        <td className="mono">
                          {unavailable ? "—" : count(Number(m.b) / 1e6, 2)}{" "}
                          <span className="cell-muted">USDC</span>
                        </td>
                        <td className="mono">
                          $1.00{" "}
                          <span className="cell-muted assumption">assumed</span>
                        </td>
                        <td className="mono strong-cell">
                          {unavailable ? "—" : money(m.valueB)}
                        </td>
                        <td>
                          <AllocationBar
                            value={hasAllocation ? 100 - m.weight : null}
                          />
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>
              <section className="strategy-banner">
                <span className="strategy-icon">
                  <Icon name="swap" size={23} />
                </span>
                <div className="strategy-description">
                  <span className="eyebrow">REBALANCE STRATEGY</span>
                  <h3>
                    {!m.exists
                      ? "Your next position starts here"
                      : empty
                        ? "Both assets have been withdrawn"
                        : m.paused
                          ? "Position is paused"
                          : !hasAllocation
                            ? "Price unavailable"
                            : m.ready
                              ? "Your portfolio is ready to rebalance"
                              : m.remaining
                                ? "Let your strategy do the waiting"
                                : "Your allocation is within its target band"}
                  </h3>
                  <p>
                    {!m.exists
                      ? "Deposit both assets and set the limits for your strategy."
                      : empty
                        ? "Close the empty position to reclaim rent and open a new strategy."
                        : `Minimum interval ${m.interval < 60 ? `${m.interval}s` : `${count(m.interval / 60, 1)} min`} · ${count(m.threshold)}% drift threshold · ${count(m.slippage)}% maximum slippage`}
                  </p>
                </div>
                {m.exists && !empty && (
                  <div className="strategy-timer">
                    <Icon name="clock" size={16} />
                    {countdown}
                  </div>
                )}
                <button
                  className="button primary"
                  disabled={
                    m.locked ||
                    (m.exists && !empty
                      ? !(m.ready && m.enabled && (m.demoMode || m.pool))
                      : !m.enabled)
                  }
                  onClick={() =>
                    empty
                      ? open("close")
                      : m.exists
                        ? void m.rebalance()
                        : open("open")
                  }
                >
                  <Icon name={m.exists ? "swap" : "plus"} size={17} />
                  {m.locked
                    ? "Confirming…"
                    : empty
                      ? "Close position"
                      : m.exists
                        ? "Rebalance now"
                        : "Open position"}
                </button>
              </section>
              {!m.demoMode && m.exists && (!m.price || !m.pool) && (
                <p className="inline-note">
                  <Icon name="info" size={16} />
                  {!m.pool ? (
                    <span>
                      Import your simulation’s state.json in{" "}
                      <button onClick={() => setPage("settings")}>
                        Position settings
                      </button>{" "}
                      to enable manual rebalancing.
                    </span>
                  ) : (
                    m.live?.oracleNote
                  )}
                </p>
              )}
              <section className="panel activity-panel">
                <div className="panel-heading">
                  <div>
                    <h2>Recent activity</h2>
                    <span>
                      {m.demoMode
                        ? "Sample events and your simulated actions"
                        : "Confirmed transactions from this dashboard session"}
                    </span>
                  </div>
                  <button
                    className="text-button"
                    onClick={() => setPage("activity")}
                  >
                    View all activity
                    <Icon name="chevron" size={14} />
                  </button>
                </div>
                <ActivityTable
                  events={m.activity.slice(0, 3)}
                  explorer={getExplorerUrl}
                />
              </section>
            </>
          )}
          {page === "activity" && (
            <section className="panel activity-panel">
              <div className="panel-heading">
                <div>
                  <h2>{m.demoMode ? "Demo activity" : "Session activity"}</h2>
                  <span>
                    {m.demoMode
                      ? "Simulated actions are never sent to a wallet."
                      : "This list starts fresh when you reload or change modes."}
                  </span>
                </div>
                <span className="small-tag">{m.activity.length} events</span>
              </div>
              <ActivityTable events={m.activity} explorer={getExplorerUrl} />
            </section>
          )}
          {page === "settings" && (
            <div className="settings-grid">
              <section className="panel settings-panel">
                <div className="panel-heading">
                  <div>
                    <h2>Strategy parameters</h2>
                    <span>Set when a position is opened</span>
                  </div>
                  <Icon name="settings" />
                </div>
                <dl className="settings-list">
                  {[
                    ["Asset pair", "WSOL / USDC"],
                    ["Target allocation", "50% / 50%"],
                    ["Minimum interval", `${m.interval} seconds`],
                    ["Drift threshold", `${count(m.threshold)}%`],
                    ["Maximum slippage", `${count(m.slippage)}%`],
                    [
                      "Position status",
                      !m.exists ? "Not opened" : m.paused ? "Paused" : "Active",
                    ],
                  ].map(([key, value]) => (
                    <div key={key}>
                      <dt>{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="settings-note">
                  The current program has no instruction to edit settings or
                  toggle pause. Withdraw, close, and reopen to choose new
                  settings.
                </p>
                <button
                  className="button danger-outline"
                  onClick={() => open("close")}
                  disabled={
                    !m.exists ||
                    m.a !== 0n ||
                    m.b !== 0n ||
                    m.locked ||
                    !m.enabled
                  }
                >
                  Close empty position
                </button>
                <p className="settings-note">
                  Withdraw both assets first. Closing returns account rent to
                  your wallet.
                </p>
              </section>
              <section className="panel settings-panel">
                <div className="panel-heading">
                  <div>
                    <h2>Local simulation</h2>
                    <span>Connect the dashboard to your keeper setup</span>
                  </div>
                  <Icon name="shield" />
                </div>
                <div className="endpoint">
                  <span>RPC ENDPOINT</span>
                  <code>http://127.0.0.1:8899</code>
                </div>
                <p className="settings-note">
                  Import <code>sim/state.json</code> after simulator setup. Only
                  public pool addresses are stored in this browser.
                </p>
                <label className="upload-zone">
                  <Icon name="plus" />
                  <strong>
                    {m.pool
                      ? "Replace simulation configuration"
                      : "Import simulation configuration"}
                  </strong>
                  <span>Choose state.json · public addresses only</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    aria-label="Import simulation state JSON"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      setPoolError("");
                      try {
                        await m.importPool(file);
                      } catch (error) {
                        setPoolError(parseTransactionError(error));
                      }
                    }}
                  />
                </label>
                {poolError && (
                  <p className="form-error" role="alert">
                    {poolError}
                  </p>
                )}
                {m.pool && (
                  <div className="pool-loaded">
                    <Icon name="check" size={17} />
                    <div>
                      <strong>WSOL/USDC pool loaded</strong>
                      <code>{short(m.pool.poolState)}</code>
                    </div>
                    <button className="text-button" onClick={m.clearPool}>
                      Remove
                    </button>
                  </div>
                )}
                <p className="settings-note">
                  Oracle:{" "}
                  {m.demoMode
                    ? "simulated demo price"
                    : (m.live?.oracleNote ??
                      "connect a wallet to inspect the local update")}
                </p>
                <div className="endpoint">
                  <span>VAULT PROGRAM</span>
                  <code>{VAULT_PROGRAM_ADDRESS}</code>
                </div>
              </section>
            </div>
          )}
          <footer className="dashboard-footer">
            <span>
              <Brand />
              Designed for balance. Built on Solana.
            </span>
            <span>
              {m.demoMode
                ? "Demo portfolio · No real funds"
                : "Localnet portfolio · Local validator"}
            </span>
          </footer>
        </main>
      </div>
      {walletOpen && (
        <Modal
          title={m.wallet.wallet ? "Connected wallet" : "Connect a wallet"}
          close={() => setWalletOpen(false)}
        >
          <p className="modal-description">
            {m.wallet.wallet
              ? m.wallet.wallet.account.address
              : "Use a wallet that supports your local Solana validator. Your keys stay in your wallet."}
          </p>
          {m.wallet.wallet ? (
            <button
              className="button secondary full-width"
              onClick={() => {
                void m.wallet.disconnect();
                setWalletOpen(false);
              }}
            >
              Disconnect wallet
            </button>
          ) : (
            <div className="wallet-list">
              {m.wallet.connectors.map((c) => (
                <button
                  className="wallet-choice"
                  key={c.id}
                  disabled={m.wallet.status === "connecting"}
                  onClick={() => void m.wallet.connect(c.id)}
                >
                  <Icon name="wallet" />
                  {c.name}
                  <Icon name="chevron" size={16} />
                </button>
              ))}
              {!m.wallet.connectors.length && (
                <p className="empty-wallet">
                  No compatible wallet detected. Open the app in a browser with
                  your Solana wallet extension, or explore demo mode.
                </p>
              )}
            </div>
          )}
          {m.wallet.error != null && (
            <p className="form-error" role="alert">
              {parseTransactionError(m.wallet.error)}
            </p>
          )}
          <p className="settings-note">
            Connecting a wallet doesn’t switch modes or send a transaction.
          </p>
        </Modal>
      )}
      {action && (
        <Modal
          title={
            action === "open"
              ? "Open a position"
              : action === "withdraw"
                ? "Withdraw assets"
                : "Close your position"
          }
          close={() => setAction(null)}
          locked={m.locked}
        >
          <form onSubmit={submit}>
            <p className="modal-description">
              {action === "open"
                ? "Deposit both assets and define your 50/50 strategy."
                : action === "withdraw"
                  ? "Return tokens to your wallet. Your WSOL stays wrapped."
                  : "Close your empty vaults and position, and return their rent lamports to your wallet."}
            </p>
            {action !== "close" && (
              <>
                {(["sol", "usdc"] as const).map((key) => (
                  <div className="amount-input" key={key}>
                    <label htmlFor={`${key}-amount`}>
                      <Coin sol={key === "sol"} />
                      {key === "sol" ? "WSOL" : "USDC"}
                      <span>
                        {action === "withdraw"
                          ? `Available: ${count(Number(key === "sol" ? m.a : m.b) / (key === "sol" ? 1e9 : 1e6), key === "sol" ? 6 : 2)}`
                          : key === "sol"
                            ? "Wrapped SOL"
                            : "USD Coin"}
                      </span>
                    </label>
                    <div>
                      <input
                        id={`${key}-amount`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={form[key]}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            [key]: e.target.value,
                          }))
                        }
                        required
                      />
                      {action === "withdraw" && (
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              [key]: formatUnits(
                                key === "sol" ? m.a : m.b,
                                key === "sol" ? 9 : 6,
                              ),
                            }))
                          }
                        >
                          MAX
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </>
            )}
            {action === "open" && (
              <>
                <div className="form-settings">
                  <label htmlFor="interval">
                    Rebalance interval
                    <select
                      id="interval"
                      value={form.interval}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          interval: Number(e.target.value),
                        }))
                      }
                    >
                      {[
                        [1, "1 second · replay demo"],
                        [60, "1 minute"],
                        [120, "2 minutes"],
                        [300, "5 minutes"],
                        [900, "15 minutes"],
                        [3600, "1 hour"],
                      ].map(([value, text]) => (
                        <option key={value} value={value}>
                          {text}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label htmlFor="drift">
                    Drift threshold (%)
                    <input
                      id="drift"
                      type="number"
                      min="0.01"
                      max="50"
                      step="0.01"
                      value={form.drift}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          drift: Number(e.target.value),
                        }))
                      }
                      required
                    />
                  </label>
                  <label htmlFor="slippage">
                    Max slippage (%)
                    <input
                      id="slippage"
                      type="number"
                      min="0.01"
                      max="10"
                      step="0.01"
                      value={form.slippage}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          slippage: Number(e.target.value),
                        }))
                      }
                      required
                    />
                  </label>
                </div>
                <p className="settings-note">
                  Both deposits must be positive. Available native SOL is
                  wrapped as needed in localnet mode; leave SOL for account rent
                  and fees.
                </p>
              </>
            )}
            {action === "withdraw" && (
              <button
                type="button"
                className="text-button withdraw-all"
                onClick={() =>
                  setForm((prev) => ({
                    ...prev,
                    sol: formatUnits(m.a, 9),
                    usdc: formatUnits(m.b, 6),
                  }))
                }
              >
                Withdraw all available assets
              </button>
            )}
            {action === "close" && (
              <div className="close-summary">
                <div>
                  <span>WSOL remaining</span>
                  <strong>{formatUnits(m.a, 9)}</strong>
                </div>
                <div>
                  <span>USDC remaining</span>
                  <strong>{formatUnits(m.b, 6)}</strong>
                </div>
                <p>
                  {m.a === 0n && m.b === 0n
                    ? "Both vaults are empty. You can close this position."
                    : "Withdraw all remaining assets before closing."}
                </p>
              </div>
            )}
            {formError && (
              <p className="form-error" role="alert">
                {formError}
              </p>
            )}
            <div className="modal-footer">
              <span>
                {m.demoMode
                  ? "Demo action · no transaction"
                  : "Requires wallet confirmation"}
              </span>
              <button
                className="button primary full-width"
                type="submit"
                disabled={
                  m.locked || (action === "close" && (m.a !== 0n || m.b !== 0n))
                }
              >
                {m.locked
                  ? "Waiting for confirmation…"
                  : `${m.demoMode ? "Simulate " : ""}${action === "open" ? "open position" : action === "withdraw" ? "withdrawal" : "close position"}`}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function PriceChart({
  demo,
  range,
  history,
  active,
}: {
  demo: boolean;
  range: string;
  history: { time: string; value: number }[];
  active: boolean;
}) {
  const sample =
    range === "1D"
      ? [
        33, 34, 31, 36, 34, 40, 39, 45, 41, 48, 46, 54, 50, 61, 57, 64, 61,
        69, 64, 73, 70, 78,
      ]
      : range === "1M"
        ? [
          15, 22, 19, 36, 32, 26, 30, 40, 35, 45, 38, 52, 44, 58, 48, 60, 54,
          72, 62, 77, 68, 82,
        ]
        : [
          25, 24, 32, 27, 36, 35, 30, 45, 38, 47, 42, 53, 51, 58, 48, 62, 58,
          71, 65, 75, 70, 80,
        ];
  const raw = demo ? sample : history.map((p) => p.value);
  if (!active || raw.length < 2)
    return (
      <div className="chart-empty">
        <Icon name="activity" size={30} />
        <span>
          {!active
            ? "Your portfolio starts with a position"
            : "Collecting session values"}
        </span>
        <small>
          {!active
            ? "Deposit both assets to see your allocation."
            : "Values appear as local accounts refresh."}
        </small>
      </div>
    );
  const min = Math.min(...raw),
    max = Math.max(...raw),
    spread = max - min || 1;
  const coords = raw.map((n, i) => [
    (i / (raw.length - 1)) * 620,
    172 - ((n - min) / spread) * 138,
  ]);
  const line = coords
    .map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`)
    .join(" ");
  const labels = demo
    ? range === "1D"
      ? ["00:00", "04:00", "08:00", "12:00", "16:00", "20:00"]
      : range === "1M"
        ? ["Day 1", "Day 6", "Day 12", "Day 18", "Day 24", "Day 30"]
        : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    : [history[0]?.time, history.at(-1)?.time];
  return (
    <div className="chart-wrap">
      <div className="chart-y-labels">
        {(demo
          ? [16000, 15000, 14000, 13000]
          : [max, min + (spread * 2) / 3, min + spread / 3, min]
        ).map((n, i) => (
          <span key={i}>{money(n).replace(".00", "")}</span>
        ))}
      </div>
      <svg
        className="value-chart"
        viewBox="0 0 620 200"
        preserveAspectRatio="none"
        role="img"
        aria-label={
          demo
            ? "Illustrative portfolio value chart using sample data"
            : "Observed portfolio value during this session"
        }
      >
        <defs>
          <linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a78bfa" stopOpacity=".22" />
            <stop offset="100%" stopColor="#a78bfa" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[22, 72, 122, 172].map((y) => (
          <line key={y} x1="0" y1={y} x2="620" y2={y} className="chart-grid" />
        ))}
        <path d={`${line} L620,200 L0,200 Z`} fill="url(#chart-fill)" />
        <path
          d={line}
          fill="none"
          stroke="#a78bfa"
          strokeWidth="2.5"
          vectorEffect="non-scaling-stroke"
        />
        <circle
          cx={coords.at(-1)![0]}
          cy={coords.at(-1)![1]}
          r="4"
          fill="#c4b5fd"
        />
      </svg>
      <div className="chart-x-labels">
        {labels.map((label, i) => (
          <span key={i}>{label}</span>
        ))}
      </div>
    </div>
  );
}
