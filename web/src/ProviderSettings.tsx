import { useCallback, useEffect, useState } from 'react';
import { adminRequest } from './adminApi';
import { isPublic } from './publicAddress';
import SettingField from './SettingField';

interface ProviderSummary {
  name: string;
  enabled: boolean;
  hasSecret: boolean;
  username: string | null;
}

interface ProviderChange {
  enabled?: boolean;
  secret?: string;
  username?: string;
}

const LABELS: Record<string, { title: string; secret: string; steps: string[] }> = {
  saweria: {
    title: 'Saweria',
    secret: 'Stream key',
    steps: [
      'Login di saweria.co, buka saweria.co/admin/integrations, pilih Webhook, lalu tempel alamat webhook dan nyalakan.',
      'Buka saweria.co/overlays, pilih Alert. Stream key adalah teks setelah "streamKey=" di URL overlay-nya.',
      'Simpan username dan stream key di sini, lalu nyalakan Saweria dengan tombol di kanan atas.',
    ],
  },
  trakteer: {
    title: 'Trakteer',
    secret: 'Webhook token',
    steps: [
      'Login di trakteer.id, buka menu Integrasi, pilih Webhook, lalu tempel alamat webhook dan nyalakan.',
      'Salin webhook token yang tampil di halaman itu.',
      'Simpan username dan token di sini, nyalakan Trakteer dengan tombol di kanan atas, lalu tekan Send Webhook Test di Trakteer.',
    ],
  },
  sociabuzz: {
    title: 'SociaBuzz',
    secret: 'Webhook token',
    steps: [
      'Login di sociabuzz.com, buka Edit & Settings pada fitur TRIBE, pilih Integrations, lalu Webhook.',
      'Nyalakan webhook, lalu tempel alamat webhook. Salin webhook token dari halaman itu.',
      'Simpan username dan token di sini, nyalakan SociaBuzz dengan tombol di kanan atas, lalu tekan Test Notification di SociaBuzz.',
    ],
  },
};

async function requestProviders(path = '', change?: ProviderChange): Promise<ProviderSummary[]> {
  const { providers } = await adminRequest<{ providers: ProviderSummary[] }>(
    `/providers${path}`,
    change
  );
  return providers;
}

function ProviderRow({
  provider,
  onChange,
}: {
  provider: ProviderSummary;
  onChange: (providers: ProviderSummary[]) => void;
}) {
  const [secret, setSecret] = useState('');
  const [username, setUsername] = useState(provider.username ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const label = LABELS[provider.name] ?? { title: provider.name, secret: 'Webhook token', steps: [] };
  const webhookUrl = `${window.location.origin}/api/webhook/${provider.name}`;

  const save = async (change: ProviderChange, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      onChange(await requestProviders(`/${provider.name}`, change));
      if (change.secret !== undefined) setSecret('');
      setNotice({ error: false, text: done });
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : 'Permintaan gagal. Coba lagi.' });
    } finally {
      setBusy(false);
    }
  };

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setNotice({ error: false, text: 'Alamat webhook tersalin.' });
    } catch {
      setNotice({ error: true, text: 'Gagal menyalin. Pilih alamatnya, lalu salin sendiri.' });
    }
  };

  return (
    <li className="space-y-2.5 px-3.5 py-3 sm:px-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#141413]">{label.title}</p>
          <p className="text-xs text-[#6E6D68]">
            {provider.enabled
              ? 'Menyala'
              : provider.hasSecret
                ? 'Mati. Donasi belum diterima sampai dinyalakan.'
                : `Mati. Simpan ${label.secret.toLowerCase()} dulu untuk menyalakan.`}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={provider.enabled}
          aria-label={`${label.title} webhook`}
          disabled={busy || (!provider.enabled && !provider.hasSecret)}
          onClick={() =>
            void save(
              { enabled: !provider.enabled },
              provider.enabled ? 'Dimatikan.' : 'Dinyalakan.'
            )
          }
          className={`relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors after:absolute after:-inset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141413] disabled:cursor-not-allowed disabled:opacity-50 ${
            provider.enabled ? 'bg-emerald-700' : 'bg-[#B5B2AA]'
          }`}
        >
          <span
            aria-hidden="true"
            className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none ${
              provider.enabled ? 'translate-x-5' : ''
            }`}
          />
        </button>
      </div>

      {isPublic ? (
        <div className="flex items-center gap-2">
          <p className="min-w-0 break-all font-mono text-[11px] text-[#141413]">{webhookUrl}</p>
          <button
            type="button"
            onClick={() => void copyUrl()}
            className="min-h-9 shrink-0 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-3 text-xs font-medium text-[#141413] transition-colors hover:bg-[#EFECE6]"
          >
            Salin<span className="sr-only"> alamat webhook {label.title}</span>
          </button>
        </div>
      ) : null}

      <details open={!provider.hasSecret} className="text-xs text-[#6E6D68]">
        <summary className="cursor-pointer">Cara menghubungkan</summary>
        <ol className="mt-1.5 list-decimal space-y-1 pl-4">
          {label.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </details>

      <div className="grid gap-3 sm:grid-cols-2">
        <SettingField
          id={`username-${provider.name}`}
          platform={label.title}
          label="Username"
          isSet={Boolean(provider.username)}
          type="text"
          placeholder="Untuk halaman donasi"
          value={username}
          onChange={setUsername}
          onSave={() => void save({ username: username.trim() }, 'Username tersimpan.')}
          canSave={!busy && username.trim() !== (provider.username ?? '')}
          action="Simpan"
        />
        <SettingField
          id={`secret-${provider.name}`}
          platform={label.title}
          label={label.secret}
          isSet={provider.hasSecret}
          type="password"
          placeholder={
            provider.hasSecret ? '••••••••••••••••••••' : `Tempel ${label.secret.toLowerCase()}`
          }
          value={secret}
          onChange={setSecret}
          onSave={() => void save({ secret: secret.trim() }, `${label.secret} tersimpan.`)}
          canSave={!busy && Boolean(secret.trim())}
          action={provider.hasSecret ? 'Ganti' : 'Simpan'}
        />
      </div>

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

export default function ProviderSettings() {
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    requestProviders().then(setProviders, () => setError('Platform donasi gagal dimuat.'));
  }, []);

  useEffect(load, [load]);

  return (
    <section className="overflow-hidden rounded-lg border border-[#E4E2DC] bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-[#E4E2DC] px-3.5 py-3 sm:px-4">
        <h2 className="text-[11px] font-medium uppercase tracking-wider text-[#6E6D68]">
          Platform donasi
        </h2>
        <a
          href="/donate"
          target="_blank"
          rel="noreferrer"
          className="text-xs font-medium text-[#141413] underline underline-offset-2"
        >
          Buka halaman donasi
        </a>
      </div>
      {isPublic ? null : (
        <p className="border-b border-[#E4E2DC] bg-amber-50 px-3.5 py-3 text-xs text-amber-900 sm:px-4">
          Platform donasi belum bisa mengirim ke sini, karena butuh alamat publik HTTPS. Untuk
          mencoba dari komputermu, jalankan <code className="font-mono">npm run dev:tunnel</code>{' '}
          dan salin alamat webhook dari terminal. Untuk dipakai sungguhan, deploy dulu, lalu buka
          halaman ini di alamat online-nya. Alamat webhook akan tampil di sini.
        </p>
      )}
      {error ? (
        <p role="alert" className="px-4 py-3 text-xs text-red-700">
          {error}{' '}
          <button type="button" onClick={load} className="cursor-pointer underline">
            Coba lagi
          </button>
        </p>
      ) : (
        <ul className="divide-y divide-[#E4E2DC]">
          {providers.map((provider) => (
            <ProviderRow key={provider.name} provider={provider} onChange={setProviders} />
          ))}
        </ul>
      )}
    </section>
  );
}
