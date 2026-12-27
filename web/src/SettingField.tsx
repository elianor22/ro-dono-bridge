import type { FormEvent } from 'react';

/** One saved value with its own save button. Secrets are never filled back in. */
export default function SettingField({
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
  /** Read out before the label, to tell apart fields that look the same. */
  platform?: string;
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
          {platform ? <span className="sr-only">{platform} </span> : null}
          {label}
        </label>
        <span className={isSet ? 'font-medium text-emerald-800' : 'text-[#6E6D68]'}>
          {isSet ? 'Tersimpan' : 'Belum diisi'}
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
