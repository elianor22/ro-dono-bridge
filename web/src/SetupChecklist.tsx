import { useEffect, useState } from 'react';
import { adminRequest } from './adminApi';
import type { SettingsSummary } from './Settings';

/** What is left to do before the first donation can show in the game. Hidden once all is done. */
export default function SetupChecklist({
  hasDelivered,
  hasPlatform,
}: {
  /** The game has shown a donation or a test alert, so the scripts and the key work. */
  hasDelivered: boolean;
  hasPlatform: boolean;
}) {
  const [hasKey, setHasKey] = useState<boolean | null>(null);

  useEffect(() => {
    adminRequest<{ settings: SettingsSummary }>('/settings').then(
      ({ settings }) => setHasKey(settings.hasRobloxKey),
      () => {}
    );
  }, []);

  const steps = [
    {
      done: hasKey,
      href: '#settings',
      title: 'Buat key Roblox',
      text: 'Dipakai game kamu untuk mengambil donasi.',
    },
    {
      done: hasDelivered,
      href: '#integration',
      title: 'Pasang script dan kirim tes alert',
      text: 'Salin dua script ke Roblox Studio, tekan Play, lalu kirim tes.',
    },
    {
      done: hasPlatform,
      href: '#integration',
      title: 'Hubungkan platform donasi',
      text: 'Saweria, Trakteer, atau SociaBuzz. Cukup salah satu.',
    },
  ];

  if (hasKey === null || steps.every((step) => step.done)) {
    return null;
  }

  return (
    <section className="rounded-lg border border-[#E4E2DC] bg-white">
      <h2 className="border-b border-[#E4E2DC] px-3.5 py-3 text-sm font-semibold text-[#141413] sm:px-4">
        Langkah memulai
      </h2>
      <ol className="divide-y divide-[#EFECE6]">
        {steps.map(({ done, href, title, text }, index) => (
          <li key={title}>
            <a
              href={href}
              className="flex items-start gap-3 px-3.5 py-3 transition-colors hover:bg-[#FAF9F6] sm:px-4"
            >
              <span
                aria-hidden="true"
                className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                  done ? 'bg-emerald-700 text-white' : 'border border-[#D4D2CC] text-[#141413]'
                }`}
              >
                {done ? '✓' : index + 1}
              </span>
              <span className="min-w-0">
                <span
                  className={`block text-sm font-medium ${done ? 'text-[#6E6D68]' : 'text-[#141413]'}`}
                >
                  {title}
                  {done ? <span className="sr-only"> (selesai)</span> : null}
                </span>
                <span className="mt-0.5 block text-xs text-[#6E6D68]">{text}</span>
              </span>
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}
