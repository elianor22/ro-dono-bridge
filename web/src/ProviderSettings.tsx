import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { adminRequest } from './adminApi';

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

const LABELS: Record<string, { title: string; secret: string }> = {
  saweria: { title: 'Saweria', secret: 'Stream key' },
  trakteer: { title: 'Trakteer', secret: 'Webhook token' },
  sociabuzz: { title: 'SociaBuzz', secret: 'Webhook token' },
};

async function requestProviders(path = '', change?: ProviderChange): Promise<ProviderSummary[]> {
  const { providers } = await adminRequest<{ providers: ProviderSummary[] }>(
    `/providers${path}`,
    change
  );
  return providers;
}

function SettingField({
  id,
  platform,
  label,
  isSet,
  type,
  placeholder,
  value,
  onChange,
  onSave,
  canSave,
  action,
}: {
  id: string;
  platform: string;
  label: string;
  isSet: boolean;
  type: 'text' | 'password';
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  canSave: boolean;
  action: string;
}) {
  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    onSave();
  };

  return (
    <form onSubmit={handleSubmit} className="min-w-0 space-y-1.5">
      <div className="flex items-center gap-2 text-xs">
        <label htmlFor={id} className="text-[#6E6D68]">
          <span className="sr-only">{platform} </span>
          {label}
        </label>
        <span className={isSet ? 'font-medium text-emerald-800' : 'text-[#6E6D68]'}>
          {isSet ? 'Saved' : 'Not set'}
        </span>
      </div>
      <div className="flex gap-2">
        <input
          id={id}
          type={type}
          autoComplete={type === 'password' ? 'new-password' : 'off'}
          autoCapitalize="none"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`min-h-9 w-full min-w-0 rounded-md border border-[#D4D2CC] bg-[#FAF9F6] px-3 text-xs text-[#141413] focus:border-[#141413] focus:bg-white focus:outline-none ${
            isSet ? 'placeholder-[#141413]' : 'placeholder-[#6E6D68]'
          }`}
        />
        <button
          type="submit"
          disabled={!canSave}
          className="min-h-9 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-3 text-xs font-medium text-[#141413] transition-colors hover:bg-[#EFECE6] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {action}
        </button>
      </div>
    </form>
  );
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
  const label = LABELS[provider.name] ?? { title: provider.name, secret: 'Webhook secret' };

  const save = async (change: ProviderChange, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      onChange(await requestProviders(`/${provider.name}`, change));
      if (change.secret !== undefined) setSecret('');
      setNotice({ error: false, text: done });
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="space-y-2.5 px-3.5 py-3 sm:px-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#141413]">{label.title}</p>
          <p className="break-all font-mono text-[11px] text-[#6E6D68]">
            {`${window.location.origin}/api/webhook/${provider.name}`}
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
              provider.enabled ? 'Turned off.' : 'Turned on.'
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

      <div className="grid gap-3 sm:grid-cols-2">
        <SettingField
          id={`username-${provider.name}`}
          platform={label.title}
          label="Username"
          isSet={Boolean(provider.username)}
          type="text"
          placeholder="Your public username"
          value={username}
          onChange={setUsername}
          onSave={() => void save({ username: username.trim() }, 'Username saved.')}
          canSave={!busy && username.trim() !== (provider.username ?? '')}
          action="Save"
        />
        <SettingField
          id={`secret-${provider.name}`}
          platform={label.title}
          label={label.secret}
          isSet={provider.hasSecret}
          type="password"
          placeholder={
            provider.hasSecret ? '••••••••••••••••••••' : `Paste your ${label.secret.toLowerCase()}`
          }
          value={secret}
          onChange={setSecret}
          onSave={() => void save({ secret: secret.trim() }, 'Secret saved.')}
          canSave={!busy && Boolean(secret.trim())}
          action={provider.hasSecret ? 'Replace' : 'Save'}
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
    requestProviders().then(setProviders, () => setError('Could not load webhook sources.'));
  }, []);

  useEffect(load, [load]);

  return (
    <section className="overflow-hidden rounded-lg border border-[#E4E2DC] bg-white">
      <div className="flex items-center justify-between gap-3 border-b border-[#E4E2DC] px-3.5 py-3 sm:px-4">
        <h2 className="text-[11px] font-medium uppercase tracking-wider text-[#6E6D68]">
          Webhook sources
        </h2>
        <a
          href="/donate"
          target="_blank"
          rel="noreferrer"
          className="text-xs font-medium text-[#141413] underline underline-offset-2"
        >
          Open donation page
        </a>
      </div>
      {error ? (
        <p role="alert" className="px-4 py-3 text-xs text-red-700">
          {error}{' '}
          <button type="button" onClick={load} className="cursor-pointer underline">
            Retry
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
