import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

type LogKind = 'donation' | 'security';
type LogFilter = 'all' | LogKind;

interface LogEntry {
  kind: LogKind;
  id: string;
  provider: string;
  donorName: string;
  amount: number;
  currency: string;
  message: string;
  detail: string;
  status: string;
  timestamp: string;
  updatedAt: string;
}

/** Mirrors `status` in the GET /api/admin/overview response. */
interface OverviewStatus {
  storage?: { mode: 'database' | 'memory'; dialect: 'pg' | 'mysql2' | null };
  providers?: string[];
  idempotency?: { size: number; maxSize: number; ttlMs: number };
  uptimeSeconds?: number;
  queue?: {
    total: number;
    pending: number;
    inFlight: number;
    maxQueueSize: number;
    leaseMs: number;
  };
  counters?: {
    totalReceived: number;
    totalAcknowledged: number;
    totalDuplicates: number;
    totalRejected: number;
  };
}

interface Overview {
  status: OverviewStatus | null;
  logs: LogEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

const SESSION_KEY = 'ro_dono_admin_key';
const POLL_INTERVAL_MS = 10_000;
const API_KEY_RE = /^[\x21-\x7E]{32,512}$/;

function isValidApiKey(value: unknown): value is string {
  return typeof value === 'string' && API_KEY_RE.test(value);
}

function readStoredToken(): string {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY) || '';
    if (isValidApiKey(raw)) return raw;
    if (raw) sessionStorage.removeItem(SESSION_KEY);
    return '';
  } catch {
    return '';
  }
}

function parseOverviewPayload(raw: unknown): Overview | null {
  if (!isRecord(raw) || Array.isArray(raw)) {
    return null;
  }

  const rawStatus = isRecord(raw.status) ? (raw.status as OverviewStatus) : null;
  const rawLogs: unknown[] = Array.isArray(raw.logs) ? raw.logs : [];

  const safeLogs = rawLogs
    .filter(isRecord)
    .filter((item) => typeof item.id === 'string')
    .slice(0, 200)
    .map((item): LogEntry => ({
      kind: item.kind === 'donation' ? 'donation' : 'security',
      id: String(item.id).slice(0, 160),
      provider: typeof item.provider === 'string' ? item.provider.slice(0, 32) : 'unknown',
      donorName: typeof item.donorName === 'string' ? item.donorName.slice(0, 50) : 'Anonymous',
      amount: Number.isFinite(Number(item.amount)) ? Number(item.amount) : 0,
      currency: typeof item.currency === 'string' ? item.currency.slice(0, 10) : 'IDR',
      message: typeof item.message === 'string' ? item.message.slice(0, 200) : '',
      detail: typeof item.detail === 'string' ? item.detail.slice(0, 200) : '',
      status: typeof item.status === 'string' ? item.status.slice(0, 32) : 'unknown',
      timestamp: typeof item.timestamp === 'string' ? item.timestamp.slice(0, 40) : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt.slice(0, 40) : '',
    }));

  return { status: rawStatus, logs: safeLogs };
}

function formatUptime(totalSeconds: number | undefined): string {
  const seconds = Math.max(0, Number(totalSeconds) || 0);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function formatAmount(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: currency || 'IDR',
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${amount} ${currency || ''}`.trim();
  }
}

function formatRelativeTime(iso: string): string {
  if (!iso) return '-';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '-';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString('id-ID', { day: '2-digit', month: 'short' });
}

function formatClockTime(iso: string): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

const STATUS_META: Record<string, { label: string; dot: string; text: string }> = {
  queued: { label: 'Queued', dot: 'bg-amber-600', text: 'text-amber-800' },
  in_flight: { label: 'In-flight', dot: 'bg-blue-600', text: 'text-blue-800' },
  acknowledged: { label: 'Delivered', dot: 'bg-emerald-600', text: 'text-emerald-800' },
  duplicate_blocked: { label: 'Duplicate', dot: 'bg-neutral-500', text: 'text-neutral-700' },
  rejected: { label: 'Rejected', dot: 'bg-red-600', text: 'text-red-700' },
  rejected_queue_full: { label: 'Queue full', dot: 'bg-red-600', text: 'text-red-700' },
};

function StatusIndicator({ status }: { status: string }) {
  const meta = STATUS_META[status] || {
    label: status || 'Unknown',
    dot: 'bg-neutral-400',
    text: 'text-neutral-700',
  };

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.text}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`} aria-hidden="true" />
      {meta.label}
    </span>
  );
}

interface MetricCellProps {
  label: string;
  value: ReactNode;
  sub?: string;
  className?: string;
}

function MetricCell({ label, value, sub, className = '' }: MetricCellProps) {
  return (
    <div className={`px-3.5 py-3 sm:px-4 sm:py-3.5 ${className}`}>
      <dt className="text-[11px] font-medium uppercase tracking-wider text-[#6E6D68]">{label}</dt>
      <dd className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#141413] sm:text-2xl">
        {value}
      </dd>
      {sub ? <p className="mt-0.5 text-[11px] tabular-nums text-[#6E6D68]">{sub}</p> : null}
    </div>
  );
}

interface SystemRowProps {
  label: string;
  value: ReactNode;
  mono?: boolean;
}

function SystemRow({ label, value, mono = false }: SystemRowProps) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-xs">
      <dt className="text-[#6E6D68]">{label}</dt>
      <dd className={`text-right font-medium text-[#141413] ${mono ? 'font-mono tabular-nums' : ''}`}>
        {value}
      </dd>
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState(readStoredToken);
  const [tokenInput, setTokenInput] = useState('');
  const [showKey, setShowKey] = useState(false);

  const [status, setStatus] = useState<OverviewStatus | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [query, setQuery] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const handleLogout = useCallback(() => {
    requestSeqRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    sessionStorage.removeItem(SESSION_KEY);
    setToken('');
    setStatus(null);
    setLogs([]);
    setLoading(false);
    setError('');
  }, []);

  const fetchDashboard = useCallback(async (activeToken: string) => {
    if (!activeToken) return;

    // Cancel any prior in-flight request to prevent out-of-order response races.
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setError('');

    try {
      const res = await fetch('/api/admin/overview?limit=100', {
        headers: { Authorization: `Bearer ${activeToken}` },
        signal: controller.signal,
      });

      if (seq !== requestSeqRef.current) return;

      if (res.status === 401) {
        sessionStorage.removeItem(SESSION_KEY);
        setToken('');
        setStatus(null);
        setLogs([]);
        setError('Admin API key rejected.');
        return;
      }

      if (res.status === 429) {
        setError('Rate limit reached. Retrying shortly.');
        return;
      }

      if (!res.ok) {
        setError('Unable to reach admin API.');
        return;
      }

      const data: unknown = await res.json();
      if (seq !== requestSeqRef.current) return;

      const parsed = parseOverviewPayload(data);
      if (!parsed) {
        setError('Received unexpected response format from server.');
        return;
      }

      setStatus(parsed.status);
      setLogs(parsed.logs);
      setLastSyncedAt(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
    } catch (err) {
      if ((err instanceof Error && err.name === 'AbortError') || seq !== requestSeqRef.current) return;
      setError('Network error while contacting server.');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!token) return undefined;
    fetchDashboard(token);
    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [token, fetchDashboard]);

  useEffect(() => {
    if (!token || !autoRefresh) return undefined;
    const timer = setInterval(() => {
      fetchDashboard(token);
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [token, autoRefresh, fetchDashboard]);

  const counts = useMemo(() => {
    let donations = 0;
    let security = 0;
    for (const entry of logs) {
      if (entry.kind === 'donation') donations += 1;
      else security += 1;
    }
    return { all: logs.length, donation: donations, security };
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((entry) => {
      if (filter !== 'all' && entry.kind !== filter) return false;
      if (!q) return true;
      const haystack = [
        entry.donorName,
        entry.message,
        entry.detail,
        entry.provider,
        entry.status,
        entry.id,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [logs, filter, query]);

  const handleConnect = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    if (!isValidApiKey(cleaned)) {
      setError('Key must be 32–512 printable ASCII characters with no spaces.');
      return;
    }
    sessionStorage.setItem(SESSION_KEY, cleaned);
    setToken(cleaned);
    setTokenInput('');
    setShowKey(false);
  };

  if (!token) {
    return (
      <main className="min-h-screen px-4 pt-16 pb-10 sm:pt-28">
        <div className="mx-auto w-full max-w-sm">
          <div className="border-b border-[#E4E2DC] pb-4">
            <h1 className="font-mono text-base font-semibold tracking-tight text-[#141413]">
              ro-dono-bridge
            </h1>
            <p className="mt-1 text-xs text-[#6E6D68]">
              Enter your admin key to view queue state and event logs.
            </p>
          </div>

          <form onSubmit={handleConnect} className="mt-6 space-y-4">
            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="admin-key" className="text-xs font-medium text-[#141413]">
                  ADMIN_API_KEY
                </label>
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  className="cursor-pointer text-xs text-[#6E6D68] underline-offset-2 hover:text-[#141413] hover:underline"
                >
                  {showKey ? 'Hide' : 'Show'}
                </button>
              </div>
              <input
                id="admin-key"
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck="false"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste 64-char hex secret"
                className="mt-1.5 min-h-11 w-full rounded-md border border-[#D4D2CC] bg-white px-3 font-mono text-sm text-[#141413] placeholder-[#9B9992] focus:border-[#141413] focus:outline-none"
              />
            </div>

            {error ? (
              <p role="alert" className="text-xs font-medium text-red-700">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              className="min-h-11 w-full cursor-pointer rounded-md bg-[#141413] px-4 text-sm font-medium text-[#F6F5F2] transition-colors hover:bg-[#2B2B28] active:bg-black"
            >
              Sign in
            </button>

            <p className="text-[11px] leading-relaxed text-[#6E6D68]">
              Kept in browser sessionStorage only. Cleared when this tab closes or on sign out.
            </p>
          </form>
        </div>
      </main>
    );
  }

  const storageLabel =
    status?.storage?.mode === 'database'
      ? status?.storage?.dialect === 'pg'
        ? 'PostgreSQL'
        : 'MySQL'
      : status
        ? 'In-Memory'
        : '-';

  const blockedTotal = status?.counters
    ? status.counters.totalDuplicates + status.counters.totalRejected
    : '-';

  return (
    <div className="min-h-screen pb-12">
      {/* Compact sticky mobile-first bar */}
      <header className="sticky top-0 z-20 border-b border-[#E4E2DC] bg-[#F6F5F2]/95">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-2 px-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate font-mono text-sm font-semibold tracking-tight text-[#141413]">
                ro-dono-bridge
              </h1>
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  error ? 'bg-red-600' : autoRefresh ? 'bg-emerald-600' : 'bg-[#9B9992]'
                }`}
                title={error ? 'Error' : autoRefresh ? 'Auto-sync active' : 'Auto-sync paused'}
              />
            </div>
            <p className="truncate text-[11px] tabular-nums text-[#6E6D68]">
              {status ? `Up ${formatUptime(status.uptimeSeconds)}` : 'Connecting'}
              {lastSyncedAt ? ` · ${lastSyncedAt}` : ''}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              aria-pressed={autoRefresh}
              className={`min-h-9 cursor-pointer rounded-md border px-2.5 text-xs font-medium transition-colors ${
                autoRefresh
                  ? 'border-[#141413] bg-[#141413] text-[#F6F5F2]'
                  : 'border-[#D4D2CC] bg-white text-[#141413] hover:bg-[#EFECE6]'
              }`}
            >
              {autoRefresh ? 'Auto 10s' : 'Paused'}
            </button>
            <button
              type="button"
              onClick={() => fetchDashboard(token)}
              disabled={loading}
              className="min-h-9 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-2.5 text-xs font-medium text-[#141413] transition-colors hover:bg-[#EFECE6] disabled:opacity-50"
            >
              {loading ? '...' : 'Sync'}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="min-h-9 cursor-pointer rounded-md border border-transparent px-2 text-xs font-medium text-[#6E6D68] transition-colors hover:text-red-700"
            >
              Exit
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 pt-4 sm:px-6 sm:pt-6">
        {error ? (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
          >
            {error}
          </div>
        ) : null}

        {/* Hairline KPI Grid: 2x2 on phones, 4-col on tablet/desktop */}
        <section aria-label="Queue metrics" className="overflow-hidden rounded-lg border border-[#E4E2DC] bg-white">
          <dl className="grid grid-cols-2 divide-x divide-y divide-[#E4E2DC] md:grid-cols-4 md:divide-y-0">
            <MetricCell
              label="Pending"
              value={status?.queue?.pending ?? '-'}
              sub={
                status?.queue
                  ? `${status.queue.total} / ${status.queue.maxQueueSize} cap`
                  : undefined
              }
            />
            <MetricCell
              label="In-flight"
              value={status?.queue?.inFlight ?? '-'}
              sub={status?.queue ? `${Math.round(status.queue.leaseMs / 1000)}s lease` : undefined}
            />
            <MetricCell
              label="Delivered"
              value={status?.counters?.totalAcknowledged ?? '-'}
              sub={status?.counters ? `${status.counters.totalReceived} received` : undefined}
            />
            <MetricCell
              label="Blocked"
              value={blockedTotal}
              sub={
                status?.counters
                  ? `${status.counters.totalDuplicates} dup · ${status.counters.totalRejected} rej`
                  : undefined
              }
            />
          </dl>
        </section>

        {/* Responsive workspace: Activity first on mobile, side-by-side with System rail on desktop */}
        <div className="grid gap-5 lg:grid-cols-[1fr_260px] lg:items-start">
          {/* Activity Stream */}
          <section className="overflow-hidden rounded-lg border border-[#E4E2DC] bg-white">
            {/* Filter & Search Bar */}
            <div className="space-y-2.5 border-b border-[#E4E2DC] p-3 sm:flex sm:items-center sm:justify-between sm:space-y-0 sm:px-4">
              <div className="grid grid-cols-3 gap-1 rounded-md bg-[#F2F0EB] p-1 sm:inline-grid">
                {([
                  { id: 'all', label: 'All', count: counts.all },
                  { id: 'donation', label: 'Donations', count: counts.donation },
                  { id: 'security', label: 'Security', count: counts.security },
                ] satisfies { id: LogFilter; label: string; count: number }[]).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`min-h-8 cursor-pointer rounded px-2.5 text-xs font-medium transition-colors ${
                      filter === tab.id
                        ? 'bg-white text-[#141413] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                        : 'text-[#6E6D68] hover:text-[#141413]'
                    }`}
                  >
                    {tab.label}{' '}
                    <span className="font-mono text-[11px] opacity-70">{tab.count}</span>
                  </button>
                ))}
              </div>

              <input
                type="search"
                maxLength={100}
                value={query}
                onChange={(e) => setQuery(e.target.value.slice(0, 100))}
                placeholder="Filter donor, message, id..."
                aria-label="Filter activity"
                className="min-h-9 w-full rounded-md border border-[#D4D2CC] bg-[#FAF9F6] px-3 text-xs text-[#141413] placeholder-[#8C8A83] focus:border-[#141413] focus:bg-white focus:outline-none sm:w-56"
              />
            </div>

            {/* Desktop Column Header (hidden on mobile) */}
            <div className="hidden border-b border-[#E4E2DC] bg-[#FAF9F6] px-4 py-2 text-[11px] font-medium uppercase tracking-wider text-[#6E6D68] md:grid md:grid-cols-[110px_1fr_84px_110px_76px] md:gap-3">
              <span>Status</span>
              <span>Event</span>
              <span>Source</span>
              <span className="text-right">Amount</span>
              <span className="text-right">Time</span>
            </div>

            {filteredLogs.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs text-[#6E6D68]">
                {logs.length === 0 ? 'No events recorded yet.' : 'No matching events.'}
              </div>
            ) : (
              <ul className="divide-y divide-[#E4E2DC]">
                {filteredLogs.map((entry) => {
                  const isDonation = entry.kind === 'donation';
                  const timestamp = entry.updatedAt || entry.timestamp;

                  return (
                    <li
                      key={entry.id}
                      className="px-3.5 py-3 transition-colors hover:bg-[#FAF9F6] sm:px-4"
                    >
                      {/* Mobile-first stacked layout (< md) */}
                      <div className="space-y-1.5 md:hidden">
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="truncate text-sm font-semibold text-[#141413]">
                            {isDonation ? entry.donorName : 'Security rule'}
                          </span>
                          <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-[#141413]">
                            {isDonation ? formatAmount(entry.amount, entry.currency) : '—'}
                          </span>
                        </div>

                        <p className="break-words text-xs leading-relaxed text-[#454440]">
                          {isDonation ? entry.message || 'No message' : entry.detail || '—'}
                        </p>

                        <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-[#6E6D68]">
                          <div className="flex items-center gap-2.5">
                            <StatusIndicator status={entry.status} />
                            <span className="font-mono uppercase">{entry.provider}</span>
                          </div>
                          <time dateTime={timestamp} className="font-mono tabular-nums">
                            {formatRelativeTime(timestamp)}
                          </time>
                        </div>
                      </div>

                      {/* Desktop structured row (>= md) */}
                      <div className="hidden items-baseline gap-3 md:grid md:grid-cols-[110px_1fr_84px_110px_76px]">
                        <div>
                          <StatusIndicator status={entry.status} />
                        </div>

                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-[#141413]">
                            {isDonation ? entry.donorName : 'Security rule'}
                          </p>
                          <p className="mt-0.5 truncate text-xs text-[#6E6D68]">
                            {isDonation ? entry.message || 'No message' : entry.detail || '—'}
                          </p>
                        </div>

                        <span className="font-mono text-xs uppercase text-[#6E6D68]">
                          {entry.provider}
                        </span>

                        <span className="text-right font-mono text-xs font-medium tabular-nums text-[#141413]">
                          {isDonation ? formatAmount(entry.amount, entry.currency) : '—'}
                        </span>

                        <time
                          dateTime={timestamp}
                          title={timestamp}
                          className="text-right font-mono text-xs tabular-nums text-[#6E6D68]"
                        >
                          {formatClockTime(timestamp)}
                        </time>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Compact System Summary Rail */}
          <aside className="rounded-lg border border-[#E4E2DC] bg-white px-4 py-3">
            <h2 className="text-[11px] font-medium uppercase tracking-wider text-[#6E6D68]">
              System
            </h2>
            <dl className="mt-2 divide-y divide-[#EFECE6]">
              <SystemRow label="Storage" value={storageLabel} />
              <SystemRow
                label="Providers"
                value={(status?.providers || []).join(', ') || 'None'}
                mono
              />
              <SystemRow
                label="Idempotency"
                value={
                  status?.idempotency
                    ? `${status.idempotency.size} / ${status.idempotency.maxSize}`
                    : '-'
                }
                mono
              />
              <SystemRow
                label="Replay TTL"
                value={
                  status?.idempotency?.ttlMs
                    ? `${Math.round(status.idempotency.ttlMs / 3600000)}h`
                    : '-'
                }
                mono
              />
              <SystemRow
                label="Lease window"
                value={status?.queue ? `${Math.round(status.queue.leaseMs / 1000)}s` : '-'}
                mono
              />
            </dl>
          </aside>
        </div>
      </main>
    </div>
  );
}
