import { useState } from 'react';
import clientScript from '../../roblox/InfoAlert.client.luau?raw';
import serverScript from '../../roblox/InfoBridge.server.luau?raw';
import { isPublic } from './publicAddress';

const PLACEHOLDER_URL = 'https://your-bridge.example.com';
const ROBLOX_RULES_URL = 'https://about.roblox.com/community-standards';

const SCRIPTS = [
  {
    name: 'InfoBridge',
    type: 'Script',
    place: 'ServerScriptService',
    // Studio always uses localhost, so only a public address is worth filling in.
    source: isPublic ? serverScript.replace(PLACEHOLDER_URL, window.location.origin) : serverScript,
  },
  {
    name: 'InfoAlert',
    type: 'LocalScript',
    place: 'StarterPlayer > StarterPlayerScripts',
    source: clientScript,
  },
];

export default function RobloxScripts() {
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);

  const copy = async (name: string, source: string) => {
    try {
      await navigator.clipboard.writeText(source);
      setNotice({ error: false, text: `${name} tersalin.` });
    } catch {
      setNotice({ error: true, text: 'Gagal menyalin. Script-nya ada di folder roblox.' });
    }
  };

  return (
    <section className="rounded-lg border border-[#E4E2DC] bg-white">
      <h2 className="border-b border-[#E4E2DC] px-3.5 py-3 text-[11px] font-medium uppercase tracking-wider text-[#6E6D68] sm:px-4">
        Script Roblox
      </h2>
      <p className="border-b border-[#E4E2DC] bg-amber-50 px-3.5 py-3 text-xs text-amber-900 sm:px-4">
        <strong className="font-semibold">Pahami risikonya sebelum memasang.</strong> Menampilkan
        donasi dari luar Roblox di dalam game bisa dianggap melanggar{' '}
        <a
          href={ROBLOX_RULES_URL}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2"
        >
          aturan Roblox
        </a>
        , dan game atau akunmu bisa kena sanksi. Aplikasi ini hanya perantara dan tidak disetujui
        oleh Roblox. Jangan memberi imbalan untuk donasi, dan jangan menaruh link, QR, atau nama
        platform donasi di dalam game.
      </p>
      <div className="space-y-3 px-3.5 py-3 text-xs text-[#6E6D68] sm:px-4">
        <p>
          Di Studio, buka File &gt; Experience Settings &gt; Security, lalu aktifkan Allow HTTP
          Requests. Di halaman yang sama, tambahkan Local Secret bernama{' '}
          <code className="font-mono text-[#141413]">ro_dono_bridge_key</code> berisi key dari{' '}
          <a href="#settings" className="text-[#141413] underline underline-offset-2">
            Pengaturan
          </a>
          . Untuk game yang sudah live, tambahkan juga di Creator Dashboard &gt; game kamu &gt;
          Secrets{isPublic ? `, dengan domain ${window.location.hostname}` : ''}. Lalu salin kedua
          script ini:
        </p>
        <ul className="divide-y divide-[#EFECE6]">
          {SCRIPTS.map(({ name, type, place, source }) => (
            <li key={name} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-medium text-[#141413]">
                  {name} ({type})
                </p>
                <p>{place}</p>
              </div>
              <button
                type="button"
                onClick={() => void copy(name, source)}
                className="min-h-9 shrink-0 cursor-pointer rounded-md border border-[#D4D2CC] bg-white px-3 text-xs font-medium text-[#141413] transition-colors hover:bg-[#EFECE6]"
              >
                Salin<span className="sr-only"> {name}</span>
              </button>
            </li>
          ))}
        </ul>
        {isPublic ? null : (
          <p>
            Script ini baru bisa dipakai di Studio. Sebelum game dirilis, deploy aplikasi ini, lalu
            salin ulang InfoBridge dari dashboard versi online. Alamatnya terisi otomatis di sana.
          </p>
        )}
        {notice ? (
          <p
            role={notice.error ? 'alert' : 'status'}
            className={notice.error ? 'text-red-700' : 'text-emerald-800'}
          >
            {notice.text}
          </p>
        ) : null}
      </div>
    </section>
  );
}
