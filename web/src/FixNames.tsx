import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { adminRequest } from './adminApi';

interface WaitingDonation {
  id: string;
  provider: string;
  donorName: string;
  amount: number;
  currency: string;
  message: string;
  receivedAt: string;
}

interface WaitingResponse {
  donations: WaitingDonation[];
}

const INPUT =
  'min-h-9 w-full min-w-0 rounded-md border border-[#D4D2CC] bg-[#FAF9F6] px-3 text-xs text-[#141413] placeholder-[#6E6D68] focus:border-[#141413] focus:bg-white focus:outline-none';

function formatAmount({ amount, currency }: WaitingDonation): string {
  return `${currency === 'IDR' ? 'Rp' : currency} ${amount.toLocaleString('id-ID')}`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
}

function DonationRow({
  donation,
  onChange,
}: {
  donation: WaitingDonation;
  onChange: (donations: WaitingDonation[]) => void;
}) {
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const player = username.trim().replace(/^@/, '');
  const inputId = `fix-${donation.id}`;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const result = await adminRequest<WaitingResponse>('/donations/name', {
        id: donation.id,
        username: player,
      });
      setUsername('');
      setNotice({
        error: false,
        text: `Tersimpan. Alert tampil sekitar 10 detik lagi kalau ${player} ada di game, atau saat ia masuk.`,
      });
      onChange(result.donations);
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : 'Permintaan gagal. Coba lagi.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="space-y-2.5 px-3.5 py-3 sm:px-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 break-words text-sm font-semibold text-[#141413]">
          {donation.donorName}
        </p>
        <p className="shrink-0 font-mono text-sm font-semibold tabular-nums text-[#141413]">
          {formatAmount(donation)}
        </p>
      </div>
      <p className="break-words text-xs text-[#454440]">{donation.message || 'Tanpa pesan'}</p>
      <p className="text-[11px] text-[#6E6D68]">
        <span className="font-mono uppercase">{donation.provider}</span> ·{' '}
        {formatDate(donation.receivedAt)}
      </p>
      <form onSubmit={(e) => void handleSubmit(e)} className="flex gap-2 sm:max-w-md">
        <label htmlFor={inputId} className="sr-only">
          Username Roblox untuk donasi dari {donation.donorName}
        </label>
        <input
          id={inputId}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="Username Roblox yang benar"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className={INPUT}
        />
        <button
          type="submit"
          disabled={busy || !player}
          className="min-h-9 shrink-0 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-3 text-xs font-medium text-[#141413] transition-colors hover:bg-[#EFECE6] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Simpan
        </button>
      </form>
      {notice ? (
        <p
          role={notice.error ? 'alert' : 'status'}
          className={`text-xs ${notice.error ? 'text-red-700' : 'text-emerald-800'}`}
        >
          {notice.text}
        </p>
      ) : null}
    </li>
  );
}

/** Lets an admin correct the name on donations that no player in the game matches. */
export default function FixNames({ refreshKey }: { refreshKey: string }) {
  const [donations, setDonations] = useState<WaitingDonation[] | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => {
    adminRequest<WaitingResponse>('/donations/waiting').then(
      (result) => {
        setDonations(result.donations);
        setError('');
      },
      () => setError('Donasi gagal dimuat.')
    );
  }, []);

  // `refreshKey` changes whenever the dashboard has loaded new events.
  useEffect(load, [load, refreshKey]);

  const search = query.trim().toLowerCase();
  const visible = (donations ?? []).filter((donation) =>
    `${donation.donorName} ${donation.message} ${donation.amount} ${donation.provider}`
      .toLowerCase()
      .includes(search)
  );

  return (
    <section className="rounded-lg border border-[#E4E2DC] bg-white">
      <div className="space-y-2.5 border-b border-[#E4E2DC] px-3.5 py-3 sm:px-4">
        <h2 className="text-[11px] font-medium uppercase tracking-wider text-[#6E6D68]">
          Belum tampil di game
        </h2>
        <p className="text-xs text-[#6E6D68]">
          Donasi ini menunggu sampai pemain dengan username itu masuk ke game. Kalau donatur menulis
          nama asli, isi username Roblox-nya. Kalau username-nya sudah benar, biarkan saja.
        </p>
        <input
          type="search"
          maxLength={100}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Cari nama, pesan, atau jumlah"
          aria-label="Cari donasi yang menunggu"
          className={`${INPUT} sm:max-w-md`}
        />
      </div>
      {error ? (
        <p role="alert" className="px-4 py-3 text-xs text-red-700">
          {error}{' '}
          <button type="button" onClick={load} className="cursor-pointer underline">
            Coba lagi
          </button>
        </p>
      ) : null}
      {donations && visible.length === 0 ? (
        <p className="px-4 py-12 text-center text-xs text-[#6E6D68]">
          {donations.length === 0 ? 'Semua donasi sudah tampil.' : 'Tidak ada donasi yang cocok.'}
        </p>
      ) : (
        <ul className="divide-y divide-[#E4E2DC]">
          {visible.map((donation) => (
            <DonationRow key={donation.id} donation={donation} onChange={setDonations} />
          ))}
        </ul>
      )}
    </section>
  );
}
