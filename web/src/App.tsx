import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import ManualInput from './ManualInput';
import ProviderSettings from './ProviderSettings';
import RobloxScripts from './RobloxScripts';
import RobloxTest from './RobloxTest';
import Settings from './Settings';
import SetupChecklist from './SetupChecklist';
import { supabase } from './supabase';
import { useLiveChanges } from './useLiveChanges';

type LogKind = 'donation' | 'security';
type LogFilter = 'all' | LogKind;

// The page lives in the URL hash, so reload and the back button keep working without a router.
const PAGES = [
  { hash: '', label: 'Dashboard' },
  { hash: '#manual', label: 'Input manual' },
  { hash: '#integration', label: 'Integrasi' },
];

// Opened from the top bar instead of the page tabs.
const SETTINGS_HASH = '#settings';

// Values of `provider` on an event. An empty value shows all of them.
const SOURCES = [
  { value: '', label: 'Semua sumber' },
  { value: 'saweria', label: 'Saweria' },
  { value: 'trakteer', label: 'Trakteer' },
  { value: 'sociabuzz', label: 'SociaBuzz' },
  { value: 'manual', label: 'Input manual' },
  { value: 'test', label: 'Tes alert' },
];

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
  storage?: { mode: 'database' | 'memory'; dialect: 'pg' | 'mysql2' | null; retentionDays: number | null };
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

// Only a fallback: Supabase Realtime reports changes right away. Rejected webhooks are the exception,
// because the server keeps those in memory.
const POLL_INTERVAL_MS = 60_000;
const CLOCK_INTERVAL_MS = 10_000;
// The most events the API returns at once.
const MAX_EVENTS = 200;
const PAGE_SIZES = [10, 25, 50, 100];

function parseOverviewPayload(raw: unknown): Overview | null {
  if (!isRecord(raw) || Array.isArray(raw)) {
    return null;
  }

  const rawStatus = isRecord(raw.status) ? (raw.status as OverviewStatus) : null;
  const rawLogs: unknown[] = Array.isArray(raw.logs) ? raw.logs : [];

  const safeLogs = rawLogs
    .filter(isRecord)
    .filter((item) => typeof item.id === 'string')
    .slice(0, MAX_EVENTS)
    .map((item): LogEntry => ({
      kind: item.kind === 'donation' ? 'donation' : 'security',
      id: String(item.id).slice(0, 160),
      provider: typeof item.provider === 'string' ? item.provider.slice(0, 32) : 'unknown',
      donorName: typeof item.donorName === 'string' ? item.donorName.slice(0, 50) : 'Anonim',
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
  if (days > 0) return `${days} hari ${hours} jam`;
  if (hours > 0) return `${hours} jam ${mins} mnt`;
  if (mins > 0) return `${mins} mnt`;
  return `${seconds} dtk`;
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
  if (diffSec < 60) return `${diffSec} dtk lalu`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} jam lalu`;
  return new Date(ts).toLocaleDateString('id-ID', { day: '2-digit', month: 'short' });
}

function formatClockTime(iso: string): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

const STATUS_META: Record<string, { label: string; dot: string; text: string }> = {
  queued: { label: 'Menunggu', dot: 'bg-amber-600', text: 'text-amber-800' },
  in_flight: { label: 'Dikirim', dot: 'bg-blue-600', text: 'text-blue-800' },
  acknowledged: { label: 'Tampil', dot: 'bg-emerald-600', text: 'text-emerald-800' },
  duplicate_blocked: { label: 'Ganda', dot: 'bg-neutral-500', text: 'text-neutral-700' },
  name_corrected: { label: 'Nama diganti', dot: 'bg-emerald-600', text: 'text-emerald-800' },
  test_received: { label: 'Tes berhasil', dot: 'bg-emerald-600', text: 'text-emerald-800' },
  rejected: { label: 'Ditolak', dot: 'bg-red-600', text: 'text-red-700' },
  rejected_queue_full: { label: 'Antrean penuh', dot: 'bg-red-600', text: 'text-red-700' },
};

function StatusIndicator({ status }: { status: string }) {
  const meta = STATUS_META[status] || {
    label: status || 'Tidak diketahui',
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
  // undefined until the stored session has been checked, null when signed out.
  const [userEmail, setUserEmail] = useState<string | null | undefined>(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [hash, setHash] = useState(window.location.hash);
  const [status, setStatus] = useState<OverviewStatus | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [source, setSource] = useState('');
  const [query, setQuery] = useState('');
  const [pageSize, setPageSize] = useState(10);
  const [pageIndex, setPageIndex] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setUserEmail(session ? (session.user.email ?? session.user.id) : null);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    const syncHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  const endSession = useCallback((message = '') => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus(null);
    setLogs([]);
    setLoading(false);
    setError(message);
    void supabase.auth.signOut({ scope: 'local' });
  }, []);

  const fetchDashboard = useCallback(async () => {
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
      // Refreshes the access token first if it has expired.
      const { data: auth } = await supabase.auth.getSession();
      if (seq !== requestSeqRef.current) return;
      if (!auth.session) {
        endSession('Sesi berakhir. Login lagi.');
        return;
      }

      // Filtered by the server, which returns only the newest events: older ones of a quiet platform
      // would otherwise be missing.
      const params = new URLSearchParams({ limit: String(MAX_EVENTS) });
      if (source) params.set('provider', source);
      const res = await fetch(`/api/admin/overview?${params}`, {
        headers: { Authorization: `Bearer ${auth.session.access_token}` },
        signal: controller.signal,
      });

      if (seq !== requestSeqRef.current) return;

      if (res.status === 401) {
        endSession('Sesi berakhir. Login lagi.');
        return;
      }

      if (res.status === 403) {
        endSession('Akun ini bukan admin.');
        return;
      }

      if (res.status === 429) {
        setError('Terlalu banyak permintaan. Tunggu sebentar.');
        return;
      }

      if (!res.ok) {
        setError('Data gagal dimuat dari server.');
        return;
      }

      const data: unknown = await res.json();
      if (seq !== requestSeqRef.current) return;

      const parsed = parseOverviewPayload(data);
      if (!parsed) {
        setError('Jawaban server tidak dikenali.');
        return;
      }

      setStatus(parsed.status);
      setLogs(parsed.logs);
      setLastSyncedAt(
        new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
    } catch (err) {
      if ((err instanceof Error && err.name === 'AbortError') || seq !== requestSeqRef.current) return;
      setError('Server tidak bisa dihubungi. Cek koneksi internet, dan pastikan aplikasinya menyala.');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [endSession, source]);

  useEffect(() => {
    if (!userEmail) return undefined;
    fetchDashboard();
    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [userEmail, fetchDashboard]);

  useEffect(() => {
    if (!userEmail || !autoRefresh) return undefined;
    const timer = setInterval(() => {
      fetchDashboard();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [userEmail, autoRefresh, fetchDashboard]);

  const live = useLiveChanges(Boolean(userEmail) && autoRefresh, fetchDashboard);

  // Keeps "5s ago" correct between refreshes.
  const [, updateClock] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const timer = setInterval(updateClock, CLOCK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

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

  const pageCount = Math.max(1, Math.ceil(filteredLogs.length / pageSize));
  // A refresh can return fewer events than before, so stay within the last page.
  const currentPage = Math.min(pageIndex, pageCount - 1);
  const pageStart = currentPage * pageSize;
  const pageLogs = filteredLogs.slice(pageStart, pageStart + pageSize);

  const handleSignIn = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSigningIn(true);
    setError('');
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    setSigningIn(false);
    setPassword('');
    if (signInError) {
      setError(
        signInError.code === 'invalid_credentials'
          ? 'Email atau password salah.'
          : `Login gagal: ${signInError.message}`
      );
    }
  };

  if (userEmail === undefined) {
    return null;
  }

  if (!userEmail) {
    return (
      <main className="min-h-screen px-4 pt-16 pb-10 sm:pt-28">
        <div className="mx-auto w-full max-w-sm">
          <div className="border-b border-[#E4E2DC] pb-4">
            <h1 className="font-mono text-base font-semibold tracking-tight text-[#141413]">
              ro-dono-bridge
            </h1>
            <p className="mt-1 text-xs text-[#6E6D68]">
              Login untuk melihat dan mengatur donasi di game kamu.
            </p>
          </div>

          <form onSubmit={handleSignIn} className="mt-6 space-y-4">
            <div>
              <label htmlFor="email" className="text-xs font-medium text-[#141413]">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1.5 min-h-11 w-full rounded-md border border-[#D4D2CC] bg-white px-3 text-sm text-[#141413] focus:border-[#141413] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="password" className="text-xs font-medium text-[#141413]">
                Password
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1.5 min-h-11 w-full rounded-md border border-[#D4D2CC] bg-white px-3 text-sm text-[#141413] focus:border-[#141413] focus:outline-none"
              />
            </div>

            {error ? (
              <p role="alert" className="text-xs font-medium text-red-700">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={signingIn}
              className="min-h-11 w-full cursor-pointer rounded-md bg-[#141413] px-4 text-sm font-medium text-[#F6F5F2] transition-colors hover:bg-[#2B2B28] active:bg-black disabled:opacity-50"
            >
              {signingIn ? 'Memproses...' : 'Login'}
            </button>

            <p className="text-[11px] leading-relaxed text-[#6E6D68]">
              Kamu perlu login lagi setelah tab ini ditutup.
            </p>
          </form>
        </div>
      </main>
    );
  }

  const activeHash =
    hash === SETTINGS_HASH || PAGES.some((item) => item.hash === hash) ? hash : '';

  const storageLabel =
    status?.storage?.mode === 'database'
      ? status?.storage?.dialect === 'pg'
        ? 'PostgreSQL'
        : 'MySQL'
      : status
        ? 'Memori sementara'
        : '-';

  const blockedTotal = status?.counters
    ? status.counters.totalDuplicates + status.counters.totalRejected
    : '-';

  const retentionDays = status?.storage?.retentionDays;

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
                title={
                  error
                    ? 'Ada masalah'
                    : live
                      ? 'Diperbarui langsung'
                      : autoRefresh
                        ? 'Diperbarui tiap menit'
                        : 'Pembaruan otomatis dijeda'
                }
              />
            </div>
            <p className="truncate text-[11px] tabular-nums text-[#6E6D68]">
              {status ? `Menyala ${formatUptime(status.uptimeSeconds)}` : 'Menghubungkan'}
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
              {live ? 'Live' : autoRefresh ? 'Auto' : 'Jeda'}
            </button>
            <button
              type="button"
              onClick={() => fetchDashboard()}
              disabled={loading}
              className="min-h-9 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-2.5 text-xs font-medium text-[#141413] transition-colors hover:bg-[#EFECE6] disabled:opacity-50"
            >
              {loading ? '...' : 'Muat'}
            </button>
            <a
              href={SETTINGS_HASH}
              aria-label="Pengaturan"
              title="Pengaturan"
              aria-current={activeHash === SETTINGS_HASH ? 'page' : undefined}
              className={`flex size-9 items-center justify-center rounded-md border transition-colors ${
                activeHash === SETTINGS_HASH
                  ? 'border-[#141413] bg-[#141413] text-[#F6F5F2]'
                  : 'border-[#D4D2CC] bg-white text-[#141413] hover:bg-[#EFECE6]'
              }`}
            >
              <svg
                viewBox="0 0 24 24"
                className="size-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
                <circle cx="16" cy="7" r="3" />
                <circle cx="8" cy="17" r="3" />
              </svg>
            </a>
            <button
              type="button"
              onClick={() => endSession()}
              className="min-h-9 cursor-pointer rounded-md border border-transparent px-2 text-xs font-medium text-[#6E6D68] transition-colors hover:text-red-700"
            >
              Keluar
            </button>
          </div>
        </div>

        <nav aria-label="Halaman" className="mx-auto flex max-w-5xl gap-5 px-4 sm:px-6">
          {PAGES.map((item) => (
            <a
              key={item.label}
              href={item.hash || '#'}
              aria-current={item.hash === activeHash ? 'page' : undefined}
              className={`-mb-px flex min-h-10 items-center border-b-2 text-xs font-medium transition-colors ${
                item.hash === activeHash
                  ? 'border-[#141413] text-[#141413]'
                  : 'border-transparent text-[#6E6D68] hover:text-[#141413]'
              }`}
            >
              {item.label}
            </a>
          ))}
        </nav>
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

        {activeHash === SETTINGS_HASH ? (
          <Settings />
        ) : activeHash === '#manual' ? (
          <ManualInput refreshKey={lastSyncedAt} />
        ) : activeHash === '#integration' ? (
          <div className="max-w-3xl space-y-5">
            <RobloxScripts />
            <RobloxTest />
            <ProviderSettings />

            <details className="rounded-lg border border-[#E4E2DC] bg-white px-3.5 py-3 sm:px-4">
              <summary className="cursor-pointer text-xs text-[#6E6D68]">Info teknis</summary>
              <dl className="mt-2 divide-y divide-[#EFECE6]">
                <SystemRow label="Login sebagai" value={userEmail} />
                <SystemRow label="Penyimpanan" value={storageLabel} />
                <SystemRow
                  label="Platform aktif"
                  value={(status?.providers || []).join(', ') || 'Belum ada'}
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
            </details>
          </div>
        ) : (
          <>
            {status ? (
              <SetupChecklist
                hasDelivered={Boolean(status.counters?.totalAcknowledged)}
                hasPlatform={Boolean(status.providers?.length)}
              />
            ) : null}

            {/* Hairline KPI Grid: 2x2 on phones, 4-col on tablet/desktop */}
            <section aria-label="Ringkasan donasi" className="overflow-hidden rounded-lg border border-[#E4E2DC] bg-white">
              <dl className="grid grid-cols-2 divide-x divide-y divide-[#E4E2DC] md:grid-cols-4 md:divide-y-0">
                <MetricCell
                  label="Menunggu"
                  value={status?.queue?.pending ?? '-'}
                  sub={
                    status?.queue
                      ? 'pemain belum masuk game'
                      : undefined
                  }
                />
                <MetricCell
                  label="Sedang dikirim"
                  value={status?.queue?.inFlight ?? '-'}
                  sub={status ? 'ke server game' : undefined}
                />
                <MetricCell
                  label="Sudah tampil"
                  value={status?.counters?.totalAcknowledged ?? '-'}
                  sub={status?.counters ? `dari ${status.counters.totalReceived} diterima` : undefined}
                />
                <MetricCell
                  label="Ditolak"
                  value={blockedTotal}
                  sub={
                    status?.counters
                      ? `${status.counters.totalDuplicates} ganda · ${status.counters.totalRejected} tidak sah`
                      : undefined
                  }
                />
              </dl>
            </section>

            {/* Activity Stream */}
            <section className="overflow-hidden rounded-lg border border-[#E4E2DC] bg-white">
              {/* Filter & Search Bar */}
              <div className="space-y-2.5 border-b border-[#E4E2DC] p-3 sm:flex sm:items-center sm:justify-between sm:space-y-0 sm:px-4">
                <div className="grid grid-cols-3 gap-1 rounded-md bg-[#F2F0EB] p-1 sm:inline-grid">
                  {([
                    { id: 'all', label: 'Semua', count: counts.all },
                    { id: 'donation', label: 'Donasi', count: counts.donation },
                    { id: 'security', label: 'Sistem', count: counts.security },
                  ] satisfies { id: LogFilter; label: string; count: number }[]).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                          setFilter(tab.id);
                          setPageIndex(0);
                        }}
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

                <div className="flex gap-2">
                  <select
                    value={source}
                    onChange={(e) => {
                      setSource(e.target.value);
                      // Not the rows of the previous source while the new ones load.
                      setLogs([]);
                      setPageIndex(0);
                    }}
                    aria-label="Sumber donasi"
                    className="min-h-9 shrink-0 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-2 text-xs text-[#141413] focus:border-[#141413] focus:outline-none"
                  >
                    {SOURCES.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="search"
                    maxLength={100}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value.slice(0, 100));
                      setPageIndex(0);
                    }}
                    placeholder="Cari nama atau pesan"
                    aria-label="Cari donasi"
                    className="min-h-9 w-full rounded-md border border-[#D4D2CC] bg-[#FAF9F6] px-3 text-xs text-[#141413] placeholder-[#8C8A83] focus:border-[#141413] focus:bg-white focus:outline-none sm:w-48"
                  />
                </div>
              </div>

              {/* Desktop Column Header (hidden on mobile) */}
              <div className="hidden border-b border-[#E4E2DC] bg-[#FAF9F6] px-4 py-2 text-[11px] font-medium uppercase tracking-wider text-[#6E6D68] md:grid md:grid-cols-[110px_1fr_84px_110px_76px] md:gap-3">
                <span>Status</span>
                <span>Donasi</span>
                <span>Sumber</span>
                <span className="text-right">Jumlah</span>
                <span className="text-right">Waktu</span>
              </div>

              {filteredLogs.length === 0 ? (
                <div className="px-4 py-12 text-center text-xs text-[#6E6D68]">
                  {logs.length > 0
                    ? 'Tidak ada yang cocok.'
                    : loading
                      ? 'Memuat.'
                      : source
                        ? 'Belum ada donasi dari sumber ini.'
                        : 'Belum ada donasi.'}
                </div>
              ) : (
                <ul className="divide-y divide-[#E4E2DC]">
                  {pageLogs.map((entry) => {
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
                              {isDonation ? entry.donorName : 'Catatan sistem'}
                            </span>
                            <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-[#141413]">
                              {isDonation ? formatAmount(entry.amount, entry.currency) : '—'}
                            </span>
                          </div>

                          <p className="break-words text-xs leading-relaxed text-[#454440]">
                            {isDonation ? entry.message || 'Tanpa pesan' : entry.detail || '—'}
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
                              {isDonation ? entry.donorName : 'Catatan sistem'}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-[#6E6D68]">
                              {isDonation ? entry.message || 'Tanpa pesan' : entry.detail || '—'}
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

              {filteredLogs.length > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[#E4E2DC] px-3.5 py-2.5 text-xs text-[#6E6D68] sm:px-4">
                  <label className="flex items-center gap-2">
                    Baris per halaman
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setPageIndex(0);
                      }}
                      className="min-h-9 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-2 text-xs text-[#141413] focus:border-[#141413] focus:outline-none"
                    >
                      {PAGE_SIZES.map((size) => (
                        <option key={size} value={size}>
                          {size}
                        </option>
                      ))}
                    </select>
                  </label>

                  <nav aria-label="Halaman donasi" className="flex items-center gap-2">
                    <span className="tabular-nums" aria-live="polite">
                      {pageStart + 1}–{pageStart + pageLogs.length} dari {filteredLogs.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPageIndex(currentPage - 1)}
                      disabled={currentPage === 0}
                      className="min-h-9 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-2.5 font-medium text-[#141413] transition-colors hover:bg-[#EFECE6] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Sebelumnya
                    </button>
                    <button
                      type="button"
                      onClick={() => setPageIndex(currentPage + 1)}
                      disabled={currentPage === pageCount - 1}
                      className="min-h-9 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-2.5 font-medium text-[#141413] transition-colors hover:bg-[#EFECE6] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Berikutnya
                    </button>
                  </nav>
                </div>
              ) : null}
            </section>

            {retentionDays ? (
              <p className="text-xs text-[#6E6D68]">
                Donasi yang lebih lama dari {retentionDays} hari dihapus otomatis, termasuk yang belum
                tampil di game.
              </p>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}
