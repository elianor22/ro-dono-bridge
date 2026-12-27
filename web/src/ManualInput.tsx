import { type ChangeEvent, type FormEvent, useLayoutEffect, useRef, useState } from 'react';
import { adminRequest } from './adminApi';
import FixNames from './FixNames';

const MAX_AMOUNT_DIGITS = 10;
const MAX_MESSAGE_LENGTH = 200;

const FIELD =
  'w-full min-w-0 rounded-md border border-[#D4D2CC] bg-[#FAF9F6] px-3 text-xs text-[#141413] placeholder-[#6E6D68] focus:border-[#141413] focus:bg-white focus:outline-none';

/** 1500000 -> "1.500.000" */
function formatRupiah(digits: string): string {
  return digits ? Number(digits).toLocaleString('id-ID') : '';
}

/** Keeps the digits of what was typed or pasted. "Rp 10.000,00" is 10000: the comma starts cents. */
function parseRupiah(text: string): string {
  return text
    .replace(/,\d{0,2}\s*$/, '')
    .replace(/\D/g, '')
    .replace(/^0+/, '')
    .slice(0, MAX_AMOUNT_DIGITS);
}

function RupiahInput({
  id,
  digits,
  onChange,
}: {
  id: string;
  digits: string;
  onChange: (digits: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  // How many digits follow the cursor. Adding dots moves the text, so the cursor is put back.
  const digitsAfterCursor = useRef<number | null>(null);
  const formatted = formatRupiah(digits);

  useLayoutEffect(() => {
    if (digitsAfterCursor.current === null) return;
    let position = formatted.length;
    for (let left = digitsAfterCursor.current; left > 0 && position > 0; position -= 1) {
      if (formatted[position - 1] !== '.') left -= 1;
    }
    digitsAfterCursor.current = null;
    inputRef.current?.setSelectionRange(position, position);
  });

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const { value, selectionStart } = e.target;
    digitsAfterCursor.current = value.slice(selectionStart ?? value.length).replace(/\D/g, '').length;
    onChange(parseRupiah(value));
  };

  return (
    <div className="flex min-h-9 items-center rounded-md border border-[#D4D2CC] bg-[#FAF9F6] text-xs text-[#141413] focus-within:border-[#141413] focus-within:bg-white">
      <span aria-hidden="true" className="pl-3 font-medium">
        Rp
      </span>
      <input
        ref={inputRef}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="10.000"
        value={formatted}
        onChange={handleChange}
        className="min-h-9 w-full min-w-0 bg-transparent pr-3 pl-1.5 tabular-nums placeholder-[#6E6D68] focus:outline-none"
      />
    </div>
  );
}

function ManualDonation({ onAdded }: { onAdded: () => void }) {
  const [username, setUsername] = useState('');
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const player = username.trim().replace(/^@/, '');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      await adminRequest('/donations', { username: player, amount: Number(amount), message });
      setNotice({
        error: false,
        text: `Rp ${formatRupiah(amount)} dari ${player} ditambahkan. Alert tampil sekitar 10 detik lagi kalau ia ada di game, atau saat ia masuk.`,
      });
      setUsername('');
      setAmount('');
      setMessage('');
      onAdded();
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : 'Permintaan gagal. Coba lagi.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-[#E4E2DC] bg-white">
      <h2 className="border-b border-[#E4E2DC] px-3.5 py-3 text-[11px] font-medium uppercase tracking-wider text-[#6E6D68] sm:px-4">
        Tambah donasi
      </h2>
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-3 px-3.5 py-3 text-xs text-[#6E6D68] sm:px-4"
      >
        <p>
          Untuk donasi yang tidak lewat platform, misalnya transfer bank. Kalau donasinya sudah ada di
          daftar bawah, betulkan namanya di sana saja supaya tidak terhitung dua kali.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="manual-username" className="block">
              Username Roblox
            </label>
            <input
              id="manual-username"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="BudiGamer"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={`${FIELD} min-h-9`}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="manual-amount" className="block">
              Jumlah
            </label>
            <RupiahInput id="manual-amount" digits={amount} onChange={setAmount} />
          </div>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="manual-message" className="block">
            Pesan (opsional)
          </label>
          <textarea
            id="manual-message"
            rows={2}
            maxLength={MAX_MESSAGE_LENGTH}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className={`${FIELD} py-2`}
          />
        </div>
        <button
          type="submit"
          disabled={busy || !player || !amount}
          className="min-h-9 cursor-pointer rounded-md border border-[#141413] bg-[#141413] px-3 text-xs font-medium text-[#F6F5F2] transition-colors hover:bg-[#2E2D2B] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Tambah donasi
        </button>
        {notice ? (
          <p
            role={notice.error ? 'alert' : 'status'}
            className={notice.error ? 'text-red-700' : 'text-emerald-800'}
          >
            {notice.text}
          </p>
        ) : null}
      </form>
    </section>
  );
}

export default function ManualInput({ refreshKey }: { refreshKey: string }) {
  const [added, setAdded] = useState(0);

  return (
    <div className="max-w-3xl space-y-5">
      <ManualDonation onAdded={() => setAdded((count) => count + 1)} />
      <FixNames refreshKey={`${refreshKey}:${added}`} />
    </div>
  );
}
