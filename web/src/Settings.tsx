import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { adminRequest } from './adminApi';
import SettingField from './SettingField';

/** Mirrors `settings` in the /api/admin/settings responses. */
export interface SettingsSummary {
  hasRobloxKey: boolean;
  universeId: string | null;
  hasOpenCloudKey: boolean;
  testUsername: string | null;
}

interface SettingsChange {
  universeId?: string;
  openCloudKey?: string;
  testUsername?: string;
}

type Notice = { error: boolean; text: string } | null;

const BUTTON =
  'min-h-9 shrink-0 cursor-pointer rounded-md border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50';
const PRIMARY = `${BUTTON} border-[#141413] bg-[#141413] text-[#F6F5F2] hover:bg-[#2E2D2B]`;
const SECONDARY = `${BUTTON} border-[#D4D2CC] bg-white text-[#141413] hover:bg-[#EFECE6]`;

function failure(err: unknown): Notice {
  return { error: true, text: err instanceof Error ? err.message : 'Permintaan gagal. Coba lagi.' };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-[#E4E2DC] bg-white">
      <h2 className="border-b border-[#E4E2DC] px-3.5 py-3 text-[11px] font-medium uppercase tracking-wider text-[#6E6D68] sm:px-4">
        {title}
      </h2>
      <div className="space-y-3 px-3.5 py-3 text-xs text-[#6E6D68] sm:px-4">{children}</div>
    </section>
  );
}

function NoticeText({ notice }: { notice: Notice }) {
  return notice ? (
    <p
      role={notice.error ? 'alert' : 'status'}
      className={notice.error ? 'text-red-700' : 'text-emerald-800'}
    >
      {notice.text}
    </p>
  ) : null;
}

function RobloxKey({ isSet, onChange }: { isSet: boolean; onChange: (s: SettingsSummary) => void }) {
  const [newKey, setNewKey] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const generate = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await adminRequest<{ key: string; settings: SettingsSummary }>(
        '/settings/roblox-key',
        {}
      );
      setNewKey(result.key);
      onChange(result.settings);
    } catch (err) {
      setNotice(failure(err));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(newKey);
      setNotice({ error: false, text: 'Key tersalin.' });
    } catch {
      setNotice({ error: true, text: 'Gagal menyalin. Pilih key-nya, lalu salin sendiri.' });
    }
  };

  return (
    <Section title="Key Roblox">
      <p>
        Game kamu memakai key ini untuk mengambil donasi. Tambahkan sebagai secret bernama{' '}
        <code className="font-mono text-[#141413]">ro_dono_bridge_key</code>. Di Studio: File &gt;
        Experience Settings &gt; Security &gt; Local Secrets. Untuk game yang sudah live: Creator
        Dashboard &gt; game kamu &gt; Secrets.
      </p>
      {newKey ? (
        <div className="space-y-1.5">
          <label htmlFor="roblox-key" className="block font-medium text-[#141413]">
            Salin key sekarang. Key tidak ditampilkan lagi.
          </label>
          <div className="flex gap-2">
            <input
              id="roblox-key"
              type="text"
              readOnly
              value={newKey}
              onFocus={(e) => e.target.select()}
              className="min-h-9 w-full min-w-0 rounded-md border border-[#D4D2CC] bg-[#FAF9F6] px-3 font-mono text-xs text-[#141413] focus:border-[#141413] focus:outline-none"
            />
            <button type="button" onClick={() => void copy()} className={PRIMARY}>
              Salin
            </button>
          </div>
          <p>
            Setelah disalin, lanjut{' '}
            <a href="#integration" className="text-[#141413] underline underline-offset-2">
              pasang script di game kamu
            </a>
            .
          </p>
        </div>
      ) : null}
      {confirming ? (
        <div className="space-y-2">
          <p className="font-medium text-[#141413]">
            Key yang lama berhenti berfungsi. Donasi menunggu sampai kamu mengganti secret di Studio
            dan di game yang sudah live.
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => void generate()} className={PRIMARY}>
              Ganti key
            </button>
            <button type="button" onClick={() => setConfirming(false)} className={SECONDARY}>
              Batal
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => (isSet ? setConfirming(true) : void generate())}
            className={isSet ? SECONDARY : PRIMARY}
          >
            {isSet ? 'Buat key baru' : 'Buat key'}
          </button>
          <span className={isSet ? 'font-medium text-emerald-800' : ''}>
            {isSet ? 'Key sudah dibuat' : 'Belum dibuat'}
          </span>
        </div>
      )}
      <NoticeText notice={notice} />
    </Section>
  );
}

/** Mounted once the settings are loaded, so the fields start with the saved values. */
function SettingsForm({ initial }: { initial: SettingsSummary }) {
  const [settings, setSettings] = useState(initial);
  const [universeId, setUniverseId] = useState(initial.universeId ?? '');
  const [openCloudKey, setOpenCloudKey] = useState('');
  const [testUsername, setTestUsername] = useState(initial.testUsername ?? '');
  const [busy, setBusy] = useState(false);
  const [pushNotice, setPushNotice] = useState<Notice>(null);
  const [testNotice, setTestNotice] = useState<Notice>(null);

  const save = async (change: SettingsChange, setNotice: (notice: Notice) => void) => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await adminRequest<{ settings: SettingsSummary }>('/settings', change);
      setSettings(result.settings);
      setNotice({ error: false, text: 'Tersimpan.' });
      return true;
    } catch (err) {
      setNotice(failure(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const player = testUsername.trim().replace(/^@/, '');

  return (
    <>
      <RobloxKey isSet={settings.hasRobloxKey} onChange={setSettings} />

      <Section title="Alert lebih cepat (opsional)">
        <p>
          Tanpa ini, game mengecek donasi setiap 10 detik. Kalau keduanya diisi, donasi langsung
          dikirim ke game. Di{' '}
          <a
            href="https://create.roblox.com/dashboard/creations"
            target="_blank"
            rel="noreferrer"
            className="text-[#141413] underline underline-offset-2"
          >
            Creator Dashboard
          </a>
          , salin Universe ID dari menu game kamu, lalu buat API key dengan izin{' '}
          <code className="font-mono text-[#141413]">universe-messaging-service:publish</code>.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <SettingField
            id="universe-id"
            label="Universe ID"
            isSet={Boolean(settings.universeId)}
            type="text"
            placeholder="Hanya angka"
            value={universeId}
            onChange={setUniverseId}
            onSave={() => void save({ universeId: universeId.trim() }, setPushNotice)}
            canSave={!busy && universeId.trim() !== (settings.universeId ?? '')}
            action="Simpan"
          />
          <SettingField
            id="open-cloud-key"
            label="Open Cloud key"
            isSet={settings.hasOpenCloudKey}
            type="password"
            placeholder={settings.hasOpenCloudKey ? '••••••••••••••••••••' : 'Tempel API key'}
            value={openCloudKey}
            onChange={setOpenCloudKey}
            onSave={() =>
              void save({ openCloudKey: openCloudKey.trim() }, setPushNotice).then((saved) => {
                if (saved) setOpenCloudKey('');
              })
            }
            canSave={!busy && Boolean(openCloudKey.trim())}
            action={settings.hasOpenCloudKey ? 'Ganti' : 'Simpan'}
          />
        </div>
        <NoticeText notice={pushNotice} />
      </Section>

      <Section title="Tes alert">
        <p>
          Username ini otomatis terisi di bagian Tes alert pada halaman{' '}
          <a href="#integration" className="text-[#141413] underline underline-offset-2">
            Integrasi
          </a>
          .
        </p>
        <SettingField
          id="test-username"
          label="Username Roblox"
          isSet={Boolean(settings.testUsername)}
          type="text"
          placeholder="Akun yang kamu pakai untuk tes"
          value={testUsername}
          onChange={setTestUsername}
          onSave={() => void save({ testUsername: player }, setTestNotice)}
          canSave={!busy && player !== (settings.testUsername ?? '')}
          action="Simpan"
        />
        <NoticeText notice={testNotice} />
      </Section>
    </>
  );
}

export default function Settings() {
  const [settings, setSettings] = useState<SettingsSummary | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    adminRequest<{ settings: SettingsSummary }>('/settings').then(
      (result) => setSettings(result.settings),
      () => setError('Pengaturan gagal dimuat.')
    );
  }, []);

  useEffect(load, [load]);

  return (
    <div className="max-w-2xl space-y-5">
      <h2 className="text-base font-semibold text-[#141413]">Pengaturan</h2>
      {error ? (
        <p role="alert" className="text-xs text-red-700">
          {error}{' '}
          <button type="button" onClick={load} className="cursor-pointer underline">
            Coba lagi
          </button>
        </p>
      ) : null}
      {settings ? <SettingsForm initial={settings} /> : null}
    </div>
  );
}
