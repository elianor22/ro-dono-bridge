import { useState } from 'react';
import clientScript from '../../roblox/DonationAlert.client.luau?raw';
import serverScript from '../../roblox/DonationBridge.server.luau?raw';

const PLACEHOLDER_URL = 'https://your-bridge.example.com';
const isPublic = window.location.protocol === 'https:';

const SCRIPTS = [
  {
    name: 'DonationBridge',
    type: 'Script',
    place: 'ServerScriptService',
    // Studio always uses localhost, so only a public address is worth filling in.
    source: isPublic ? serverScript.replace(PLACEHOLDER_URL, window.location.origin) : serverScript,
  },
  {
    name: 'DonationAlert',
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
      setNotice({ error: false, text: `${name} copied.` });
    } catch {
      setNotice({ error: true, text: 'Could not copy. The scripts are in the roblox folder.' });
    }
  };

  return (
    <section className="rounded-lg border border-[#E4E2DC] bg-white">
      <h2 className="border-b border-[#E4E2DC] px-3.5 py-3 text-[11px] font-medium uppercase tracking-wider text-[#6E6D68] sm:px-4">
        Roblox scripts
      </h2>
      <div className="space-y-3 px-3.5 py-3 text-xs text-[#6E6D68] sm:px-4">
        <p>
          In Studio, open File &gt; Experience Settings &gt; Security and allow HTTP requests. Add a
          secret named <code className="font-mono text-[#141413]">ro_dono_bridge_key</code> with the
          value of <code className="font-mono text-[#141413]">ROBLOX_API_KEY</code> from .env: under
          Local Secrets for Studio, and in the Creator Dashboard under Secrets for the live game.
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
                Copy<span className="sr-only"> {name}</span>
              </button>
            </li>
          ))}
        </ul>
        {isPublic ? null : (
          <p>
            Before publishing the game, set PUBLIC_URL in DonationBridge to your public address, or
            copy it from the dashboard there, which fills it in.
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
