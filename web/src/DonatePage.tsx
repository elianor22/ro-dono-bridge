import { QRCodeSVG } from 'qrcode.react';
import { type MouseEvent, useEffect, useRef, useState } from 'react';

interface DonateLink {
  name: string;
  url: string;
  embedUrl?: string;
}

const TITLES: Record<string, string> = {
  saweria: 'Saweria',
  trakteer: 'Trakteer',
  sociabuzz: 'SociaBuzz',
};

/** Opens a small window over this page; without one, the link opens a normal tab instead. */
function openPopup(event: MouseEvent<HTMLAnchorElement>, url: string) {
  const popup = window.open(url, '_blank', 'popup,width=480,height=760');
  if (popup) {
    popup.opener = null;
    event.preventDefault();
  }
}

/** Shows a platform's own donation form on top of this page. */
function DonateDialog({ link, onClose }: { link: DonateLink; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const title = TITLES[link.name] ?? link.name;
  const embedUrl = link.embedUrl ?? link.url;

  useEffect(() => {
    dialogRef.current?.showModal();
    // Trakteer's form has a close button of its own and announces it this way.
    const handleMessage = (event: MessageEvent) => {
      if (
        event.source === frameRef.current?.contentWindow &&
        event.data?.type === 'embed.modalClosed'
      ) {
        dialogRef.current?.close();
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-label={`Donasi di ${title}`}
      className="m-auto h-dvh max-h-[860px] w-full max-w-xl overflow-hidden bg-white p-0 backdrop:bg-black/50 sm:h-[calc(100dvh-2rem)] sm:rounded-lg"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-[#E4E2DC] pl-4 text-sm">
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-[#6E6D68] underline underline-offset-2"
          >
            Form tidak muncul? Buka {title}
          </a>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="min-h-11 cursor-pointer px-4 font-medium text-[#141413] hover:bg-[#EFECE6]"
          >
            Tutup
          </button>
        </div>
        <iframe
          ref={frameRef}
          src={`${embedUrl}?embedId=0&ref=${encodeURIComponent(window.location.href)}`}
          title={`Form donasi ${title}`}
          allow="payment; clipboard-write"
          onLoad={() =>
            frameRef.current?.contentWindow?.postMessage(
              { type: 'embed.openModal' },
              // Not a secret, and paying can move the frame to another site.
              '*'
            )
          }
          className="w-full flex-1 border-0"
        />
      </div>
    </dialog>
  );
}

/** Public page. Payment happens on the platform itself, which then notifies the bridge. */
export default function DonatePage() {
  const [links, setLinks] = useState<DonateLink[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [openLink, setOpenLink] = useState<DonateLink | null>(null);

  useEffect(() => {
    document.title = 'Donasi';
    document.documentElement.lang = 'id';
    fetch('/api/donate-links')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Request failed'))))
      .then((body: { links: DonateLink[] }) => setLinks(body.links))
      .catch(() => setFailed(true));
  }, []);

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-4 py-10 sm:py-16">
      <h1 className="text-center text-2xl font-semibold tracking-tight text-[#141413]">
        Dukung kami
      </h1>
      <p className="mt-2 text-center text-sm text-[#6E6D68]">
        Scan QR atau tekan tombol. Pembayaran diproses oleh platform resminya.
      </p>
      <p className="mt-1 text-center text-sm text-[#6E6D68]">
        Pakai username Roblox kamu sebagai nama, atau tulis @username di pesan, supaya donasimu
        muncul di game.
      </p>

      {failed ? (
        <p role="alert" className="mt-10 text-center text-sm text-red-700">
          Halaman gagal dimuat. Coba muat ulang.
        </p>
      ) : links?.length === 0 ? (
        <p className="mt-10 text-center text-sm text-[#6E6D68]">Donasi belum dibuka.</p>
      ) : (
        <ul className="mt-8 flex flex-wrap justify-center gap-5">
          {links?.map((link) => {
            const { name, url, embedUrl } = link;
            const title = TITLES[name] ?? name;
            return (
              <li
                key={name}
                className="w-full max-w-64 rounded-lg border border-[#E4E2DC] bg-white p-5 text-center"
              >
                <h2 className="text-sm font-semibold text-[#141413]">{title}</h2>
                <QRCodeSVG
                  value={url}
                  title={`QR ke halaman ${title}`}
                  size={176}
                  marginSize={2}
                  className="mx-auto mt-3"
                />
                <p className="mt-2 break-all text-xs text-[#6E6D68]">
                  {url.replace('https://', '')}
                </p>
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(event) => {
                    if (embedUrl) {
                      event.preventDefault();
                      setOpenLink(link);
                    } else {
                      openPopup(event, url);
                    }
                  }}
                  className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-[#141413] px-4 text-sm font-medium text-[#F6F5F2] transition-colors hover:bg-[#2B2B28]"
                >
                  Donasi di {title}
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {openLink ? <DonateDialog link={openLink} onClose={() => setOpenLink(null)} /> : null}
    </main>
  );
}
