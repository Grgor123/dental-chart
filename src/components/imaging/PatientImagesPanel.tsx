import { useEffect, useRef, useState, type DragEvent } from 'react';
import { logPatientAccess } from '../../hooks/useAuditLog';
import type { PatientImage, PatientImagesApi } from '../../hooks/usePatientImages';
import { useImageInbox } from '../../hooks/useImageInbox';
import { categoryLabel, prepareFile, STAGE_LABELS, type ImageKind, type PreparedFile } from '../../lib/imageFiles';
import { DeviceCaptureDialog } from './DeviceCaptureDialog';
import { ImageInboxDialog } from './ImageInboxDialog';
import { ImageUploadDialog } from './ImageUploadDialog';
import { ImageViewer } from './ImageViewer';
import { PhoneUploadDialog } from './PhoneUploadDialog';

// Patient record → Frame 3 → "Rentgeni" / "Fotografije" (migration 076): the
// patient's images of that kind, newest first, as a grid of previews. "+ Dodaj"
// (or drop files here) uploads; "Slikaj s telefonom" opens the QR code;
// "Galerija" or a click opens the full-screen viewer. X-rays also have
// "Prevzemi iz CLINIVIEW" (the next exports from the X-ray PC come here) and
// "Nerazvrščeni" — files from the X-ray PC that matched no patient
// (migration 077). Images that arrived without a preview (from the X-ray PC)
// get one drawn here, once.

interface PatientImagesPanelProps {
  kind: ImageKind;
  patientId: string;
  patientName: string;
  api: PatientImagesApi;
  /** Teeth selected on the chart (default for new images). */
  selectedTeeth: string[];
}

const ACCEPT = {
  xray: 'image/*,.dcm,.dicom,application/dicom,.zip,application/pdf',
  photo: 'image/*',
} as const;

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${Number(d)}. ${Number(m)}. ${y}`;
}

function Tile({ image, onOpen }: { image: PatientImage; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="group flex flex-col gap-1 text-left">
      <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-md bg-[#1c2624]">
        {image.thumbUrl ? (
          <img src={image.thumbUrl} alt="" className="h-full w-full object-cover transition group-hover:opacity-90" />
        ) : (
          <span className="text-xs font-semibold uppercase text-white/70">
            {image.category === 'cbct' ? 'CBCT' : image.isDicom ? 'DICOM' : (image.fileName?.split('.').pop() ?? 'datoteka')}
          </span>
        )}
        {image.stage && (
          <span className="absolute left-1 top-1 rounded bg-[var(--accent,#2e6e62)] px-1.5 text-[10px] font-bold uppercase text-white">{STAGE_LABELS[image.stage]}</span>
        )}
        {image.archivedAt && <span className="absolute right-1 top-1 rounded bg-[#b26a00] px-1.5 text-[10px] font-bold text-white">Arhivirano</span>}
      </div>
      <span className="truncate text-xs font-semibold text-[var(--ink,#1c2624)]">{categoryLabel(image.kind, image.category)}</span>
      <span className="truncate text-xs text-[var(--muted,#6f7c79)]">
        {formatDate(image.takenOn)}
        {image.teeth.length ? ` · ${image.teeth.join(', ')}` : ''}
      </span>
    </button>
  );
}

export function PatientImagesPanel({ kind, patientId, patientName, api, selectedTeeth }: PatientImagesPanelProps) {
  const [showArchived, setShowArchived] = useState(false);
  const [prepared, setPrepared] = useState<PreparedFile[] | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const viewLogged = useRef(false);
  const inbox = useImageInbox();

  const ofKind = api.images.filter((i) => i.kind === kind);
  const archivedCount = ofKind.filter((i) => i.archivedAt).length;
  const shown = ofKind.filter((i) => showArchived || !i.archivedAt);

  // Draw missing previews one at a time (ensureThumb tries each image once).
  const apiRef = useRef(api);
  apiRef.current = api;
  const missingThumbs = shown
    .filter((i) => !i.thumbPath)
    .map((i) => i.id)
    .join(',');
  useEffect(() => {
    if (!missingThumbs) return;
    let cancelled = false;
    void (async () => {
      for (const id of missingThumbs.split(',')) {
        if (cancelled) return;
        const image = apiRef.current.images.find((i) => i.id === id);
        if (image) await apiRef.current.ensureThumb(image);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [missingThumbs]);

  async function pickFiles(list: FileList | File[]) {
    const files = Array.from(list).slice(0, 50);
    if (!files.length) return;
    setPreparing(true);
    const result: PreparedFile[] = [];
    for (const f of files) result.push(await prepareFile(f));
    setPreparing(false);
    setPrepared(result);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length) void pickFiles(e.dataTransfer.files);
  }

  function openViewer(id: string) {
    setViewerId(id);
    if (!viewLogged.current) {
      viewLogged.current = true;
      void logPatientAccess(patientId, 'view', { document: kind === 'xray' ? 'rentgenski posnetki' : 'fotografije' });
    }
  }

  const button =
    'rounded-full border border-[var(--ink,#1c2624)] px-3 py-1 text-xs font-semibold text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)] hover:text-[var(--accent,#2e6e62)] disabled:opacity-50';

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col gap-2 rounded-md ${dragOver ? 'outline-dashed outline-2 outline-[var(--accent,#2e6e62)]' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <div className="flex flex-none flex-wrap items-center gap-1.5">
        <button type="button" className={button} disabled={preparing} onClick={() => input.current?.click()}>
          {preparing ? 'Pripravljam …' : '+ Dodaj'}
        </button>
        {kind === 'photo' && (
          <button type="button" className={button} onClick={() => setPhoneOpen(true)}>
            Slikaj s telefonom
          </button>
        )}
        {kind === 'xray' && (
          <button type="button" className={button} onClick={() => setCaptureOpen(true)}>
            Prevzemi iz CLINIVIEW
          </button>
        )}
        {kind === 'xray' && inbox.items.length > 0 && (
          <button
            type="button"
            onClick={() => setInboxOpen(true)}
            className="rounded-full border border-[#f0d38a] bg-[#fff8e6] px-3 py-1 text-xs font-semibold text-[#8a5a00] hover:border-[#8a5a00]"
          >
            Nerazvrščeni ({inbox.items.length})
          </button>
        )}
        <button type="button" className={button} disabled={shown.length === 0} onClick={() => shown[0] && openViewer(shown[0].id)}>
          Galerija
        </button>
        {archivedCount > 0 && (
          <label className="ml-auto flex items-center gap-1 text-xs text-[var(--muted,#6f7c79)]">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Arhivirane ({archivedCount})
          </label>
        )}
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT[kind]}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void pickFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {api.error ? (
          <p className="text-sm text-[var(--danger,#b3261e)]">Slik ni bilo mogoče naložiti: {api.error}</p>
        ) : api.loading ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">
            {kind === 'xray'
              ? 'Ni rentgenskih posnetkov. Dodajte jih z »+ Dodaj« ali jih povlecite sem (DICOM, JPG, PNG, PDF izvid, ZIP s CBCT).'
              : 'Ni fotografij. Dodajte jih z »+ Dodaj«, jih povlecite sem ali slikajte s telefonom.'}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {shown.map((img) => (
              <Tile key={img.id} image={img} onOpen={() => openViewer(img.id)} />
            ))}
          </div>
        )}
      </div>

      {prepared && (
        <ImageUploadDialog
          kind={kind}
          files={prepared}
          defaultTeeth={selectedTeeth}
          onUpload={(files, onProgress) => api.upload(kind, files, onProgress)}
          onClose={() => setPrepared(null)}
        />
      )}
      {viewerId && shown.length > 0 && (
        <ImageViewer
          images={shown}
          startId={viewerId}
          api={api}
          title={`${patientName} — ${kind === 'xray' ? 'rentgenski posnetki' : 'fotografije'}`}
          onClose={() => setViewerId(null)}
        />
      )}
      {phoneOpen && <PhoneUploadDialog kind={kind} patientName={patientName} api={api} onClose={() => setPhoneOpen(false)} />}
      {captureOpen && (
        <DeviceCaptureDialog
          patientName={patientName}
          api={api}
          inbox={inbox}
          selectedTeeth={selectedTeeth}
          onOpenInbox={() => {
            setCaptureOpen(false);
            setInboxOpen(true);
          }}
          onClose={() => setCaptureOpen(false)}
        />
      )}
      {inboxOpen && (
        <ImageInboxDialog
          inbox={inbox}
          preferredPatientId={patientId}
          onAssigned={(assignedTo) => {
            if (assignedTo === patientId) void api.reload();
          }}
          onClose={() => setInboxOpen(false)}
        />
      )}
    </div>
  );
}
