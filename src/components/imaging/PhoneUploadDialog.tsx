import { useEffect, useRef, useState } from 'react';
import type { ImageKind } from '../../lib/imageFiles';
import type { PatientImagesApi, UploadLink } from '../../hooks/usePatientImages';
import { linkQrSvg } from '../../lib/upnQr';
import { publicPageUrl } from '../../lib/publicPages';

// "Slikaj s telefonom": a QR code for the practice phone. The phone opens
// docs/image-upload.html, takes photos, and they land in this patient's
// record (patient-image-upload function, migration 076). The link is valid 30
// minutes and closes with "Zaključi". The window checks every 3 seconds for
// what arrived.

interface PhoneUploadDialogProps {
  kind: ImageKind;
  patientName: string;
  api: PatientImagesApi;
  onClose: () => void;
}

export function PhoneUploadDialog({ kind, patientName, api, onClose }: PhoneUploadDialogProps) {
  const [link, setLink] = useState<UploadLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const openedAt = useRef(Date.now() - 5000);
  const apiRef = useRef(api);
  apiRef.current = api;
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice
    started.current = true;
    void apiRef.current.createUploadLink(kind).then((result) => {
      if (result.error || !result.link) setError(result.error ?? 'Povezave ni bilo mogoče pripraviti.');
      else setLink(result.link);
    });
  }, [kind]);

  useEffect(() => {
    if (!link) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      void apiRef.current.reload();
    }, 3000);
    return () => clearInterval(timer);
  }, [link]);

  const received = api.images.filter((i) => i.source === 'phone' && new Date(i.uploadedAt).getTime() >= openedAt.current);
  const expired = link ? new Date(link.expiresAt).getTime() < now : false;
  const minutesLeft = link ? Math.max(0, Math.ceil((new Date(link.expiresAt).getTime() - now) / 60000)) : 0;
  const url = link ? publicPageUrl('image-upload.html', { token: link.token }) : null;

  async function finish() {
    if (link) await api.closeUploadLink(link.id);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={() => void finish()}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <div>
          <h2 className="text-lg font-semibold text-[var(--ink,#1c2624)]">Slikaj s telefonom</h2>
          <p className="text-sm text-[var(--ink-soft,#45524f)]">{patientName}</p>
        </div>
        {error ? (
          <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>
        ) : !url ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">Pripravljam povezavo …</p>
        ) : expired ? (
          <p className="text-sm text-[#b26a00]">Povezava je potekla. Zaprite okno in odprite novo.</p>
        ) : (
          <div className="flex flex-col items-center gap-3 text-center">
            <div
              className="w-60 max-w-full"
              // Our own QR SVG (lib/upnQr.ts), no user content.
              dangerouslySetInnerHTML={{ __html: linkQrSvg(url) }}
            />
            <p className="text-sm text-[var(--ink,#1c2624)]">
              Kodo skenirajte s kamero telefona ordinacije. Fotografije, ki jih posnamete ali izberete, se shranijo v kartoteko tega pacienta.
            </p>
            <p className="text-xs text-[var(--muted,#6f7c79)]">Povezava velja še {minutesLeft} min. Ne pošiljajte je pacientu.</p>
            <a href={url} target="_blank" rel="noreferrer" className="text-xs text-[var(--accent,#2e6e62)] hover:underline">
              Odpri povezavo na tem računalniku ↗
            </a>
          </div>
        )}

        {received.length > 0 && (
          <div className="rounded-md bg-[#e9f4f1] p-3 text-sm text-[var(--accent,#2e6e62)]">
            ✓ Prejeto: {received.length}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {received.slice(0, 12).map((img) =>
                img.thumbUrl ? <img key={img.id} src={img.thumbUrl} alt="" className="h-12 w-12 rounded object-cover" /> : null,
              )}
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <button type="button" onClick={() => void finish()} className="rounded bg-[var(--accent,#2e6e62)] px-4 py-1.5 text-sm font-semibold text-white hover:opacity-90">
            Zaključi
          </button>
        </div>
      </div>
    </div>
  );
}
