import { useEffect, useState } from 'react';
import { adminRequest } from './adminApi';
import type { SettingsSummary } from './Settings';

const BUTTON =
  'min-h-9 shrink-0 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-3 text-xs font-medium text-[#141413] transition-colors hover:bg-[#EFECE6] disabled:cursor-not-allowed disabled:opacity-50';

export default function RobloxTest() {
  const [username, setUsername] = useState('');
  // Without both settings, only polling can deliver a test.
  const [canPush, setCanPush] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);

  // Starts with the username saved in Settings, unless something was typed already.
  useEffect(() => {
    adminRequest<{ settings: SettingsSummary }>('/settings').then(
      ({ settings }) => {
        setUsername((typed) => typed || (settings.testUsername ?? ''));
        setCanPush(Boolean(settings.universeId) && settings.hasOpenCloudKey);
      },
      () => {}
    );
  }, []);

  const player = username.trim().replace(/^@/, '');

  const sendTest = async (via: 'push' | 'poll') => {
    setBusy(true);
    setNotice(null);
    try {
      await adminRequest('/roblox/test', { username: player, via });
      setNotice({
        error: false,
        text:
          via === 'push'
            ? `Diterima Roblox. Alert tampil kalau ${player} sedang ada di game yang live.`
            : `Terkirim. Alert tampil sekitar 10 detik lagi, atau saat ${player} masuk ke game.`,
      });
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : 'Permintaan gagal. Coba lagi.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-[#E4E2DC] bg-white">
      <h2 className="border-b border-[#E4E2DC] px-3.5 py-3 text-[11px] font-medium uppercase tracking-wider text-[#6E6D68] sm:px-4">
        Tes alert
      </h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendTest('poll');
        }}
        className="space-y-1.5 px-3.5 py-3 sm:px-4"
      >
        <label htmlFor="roblox-username" className="block text-xs text-[#6E6D68]">
          Username Roblox pemain yang sedang ada di game (boleh lewat Play di Studio)
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            id="roblox-username"
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="min-h-9 w-full min-w-0 rounded-md border border-[#D4D2CC] bg-[#FAF9F6] px-3 text-xs text-[#141413] focus:border-[#141413] focus:bg-white focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || !player}
            className={BUTTON}
          >
            Kirim tes
          </button>
          {canPush ? (
            <button
              type="button"
              disabled={busy || !player}
              onClick={() => void sendTest('push')}
              className={BUTTON}
            >
              Tes jalur cepat (game live)
            </button>
          ) : null}
        </div>
        {notice ? (
          <p
            role={notice.error ? 'alert' : 'status'}
            className={`text-xs ${notice.error ? 'text-red-700' : 'text-emerald-800'}`}
          >
            {notice.text}
          </p>
        ) : null}
      </form>
    </section>
  );
}
