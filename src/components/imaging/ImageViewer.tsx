import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import type { ImageDetails, PatientImage, PatientImagesApi } from '../../hooks/usePatientImages';
import { renderDicom } from '../../lib/dicom';
import { categoryLabel, formatBytes, parseTeeth, PHOTO_CATEGORIES, STAGE_LABELS, XRAY_CATEGORIES } from '../../lib/imageFiles';

// The full-screen viewer ("Galerija", or a click on a picture): zoom (wheel,
// +/−), pan (drag), brightness / contrast / negative, the image's details
// (editable), download of the original, archiving; a strip of the other
// images below. "Primerjaj" puts a second image beside it (side by side, or
// one over the other with a slider) — for before / after.

type Source =
  | { state: 'loading' }
  | { state: 'image'; url: string }
  | { state: 'pdf'; url: string }
  | { state: 'none'; message: string };

const SOURCE_CACHE = new Map<string, Source>();

/** What to show for an image: an <img> URL (a drawn DICOM becomes a PNG blob). */
function useImageSource(image: PatientImage | null, api: PatientImagesApi): Source {
  const [source, setSource] = useState<Source>({ state: 'loading' });
  // The api object and the image row are new on every render / reload; only
  // the image id decides what to load.
  const latest = useRef({ image, api });
  latest.current = { image, api };
  const imageId = image?.id ?? null;
  useEffect(() => {
    const { image, api } = latest.current;
    if (!image || !imageId) return;
    const cached = SOURCE_CACHE.get(image.id);
    if (cached) {
      setSource(cached);
      return;
    }
    let cancelled = false;
    setSource({ state: 'loading' });
    (async () => {
      let result: Source;
      const url = await api.originalUrl(image);
      if (!url) result = { state: 'none', message: 'Datoteke ni bilo mogoče naložiti.' };
      else if (image.isDicom) {
        try {
          const response = await fetch(url);
          const canvas = await renderDicom(new Uint8Array(await response.arrayBuffer()));
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
          result = blob ? { state: 'image', url: URL.createObjectURL(blob) } : { state: 'none', message: 'Slike ni bilo mogoče narisati.' };
        } catch (e) {
          result = { state: 'none', message: e instanceof Error ? e.message : 'Slike ni bilo mogoče prikazati.' };
        }
      } else if (image.mimeType === 'application/pdf') result = { state: 'pdf', url };
      else if (image.mimeType.startsWith('image/') && image.mimeType !== 'image/heic' && image.mimeType !== 'image/heif') result = { state: 'image', url };
      else result = { state: 'none', message: image.category === 'cbct' ? 'CBCT — odprite ga v programu za CBCT (prenesite izvirnik).' : 'Za to vrsto datoteke ni predogleda — prenesite izvirnik.' };
      // Signed URLs expire; keep only drawn DICOMs (blob URLs) for the session.
      if (result.state === 'image' && image.isDicom) SOURCE_CACHE.set(image.id, result);
      if (!cancelled) setSource(result);
    })();
    return () => {
      cancelled = true;
    };
  }, [imageId]);
  return source;
}

interface ViewTransform {
  scale: number;
  x: number;
  y: number;
}
const FIT: ViewTransform = { scale: 1, x: 0, y: 0 };

function Pane({
  image,
  api,
  filter,
  transform,
  onTransform,
  label,
}: {
  image: PatientImage;
  api: PatientImagesApi;
  filter: string;
  transform: ViewTransform;
  onTransform?: (t: ViewTransform) => void;
  label?: string;
}) {
  const source = useImageSource(image, api);
  const drag = useRef<{ x: number; y: number; start: ViewTransform } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  function onWheel(e: ReactWheelEvent) {
    if (!onTransform || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
    const scale = Math.min(20, Math.max(0.5, transform.scale * factor));
    const k = scale / transform.scale;
    onTransform({ scale, x: cx - (cx - transform.x) * k, y: cy - (cy - transform.y) * k });
  }
  function onPointerDown(e: ReactPointerEvent) {
    if (!onTransform) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, start: transform };
  }
  function onPointerMove(e: ReactPointerEvent) {
    if (!drag.current || !onTransform) return;
    const d = drag.current;
    onTransform({ ...d.start, x: d.start.x + e.clientX - d.x, y: d.start.y + e.clientY - d.y });
  }

  return (
    <div
      ref={box}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => (drag.current = null)}
      className={`relative flex h-full min-h-0 w-full items-center justify-center overflow-hidden bg-black ${onTransform ? 'cursor-grab active:cursor-grabbing' : ''}`}
    >
      {source.state === 'loading' && <span className="text-sm text-white/60">Nalagam …</span>}
      {source.state === 'none' && <span className="max-w-sm px-4 text-center text-sm text-white/70">{source.message}</span>}
      {source.state === 'pdf' && (
        <a href={source.url} target="_blank" rel="noreferrer" className="rounded bg-white px-4 py-2 text-sm font-semibold text-[var(--accent,#2e6e62)]">
          Odpri PDF ↗
        </a>
      )}
      {source.state === 'image' && (
        <img
          src={source.url}
          alt=""
          draggable={false}
          className="max-h-full max-w-full select-none object-contain"
          style={{ filter, transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`, transformOrigin: 'center' }}
        />
      )}
      {label && <span className="absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs font-semibold text-white">{label}</span>}
    </div>
  );
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${Number(d)}. ${Number(m)}. ${y}`;
}

function imageLabel(image: PatientImage): string {
  return [formatDate(image.takenOn), image.stage ? STAGE_LABELS[image.stage] : null, image.teeth.length ? `zob ${image.teeth.join(', ')}` : null]
    .filter(Boolean)
    .join(' · ');
}

const FIELD = 'rounded border border-[var(--line,#ccd6d4)] bg-white px-2 py-1 text-sm text-[var(--ink,#1c2624)]';

function DetailsForm({ image, api }: { image: PatientImage; api: PatientImagesApi }) {
  const [draft, setDraft] = useState<ImageDetails & { teethText: string }>({
    category: image.category,
    stage: image.stage,
    teeth: image.teeth,
    teethText: image.teeth.join(', '),
    takenOn: image.takenOn,
    description: image.description ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const categories = image.kind === 'xray' ? XRAY_CATEGORIES : PHOTO_CATEGORIES;
  const teeth = parseTeeth(draft.teethText);
  const dirty =
    draft.category !== image.category ||
    draft.stage !== image.stage ||
    draft.takenOn !== image.takenOn ||
    draft.description.trim() !== (image.description ?? '') ||
    teeth.join(',') !== image.teeth.join(',');

  async function save() {
    setBusy(true);
    const result = await api.updateDetails(image.id, { ...draft, teeth });
    setBusy(false);
    setMessage(result.error ? { text: result.error, error: true } : { text: '✓ Shranjeno.', error: false });
  }

  async function toggleArchive() {
    if (!image.archivedAt && !window.confirm('Arhiviram sliko? Ostane shranjena, a se ne prikazuje več med slikami pacienta.')) return;
    setBusy(true);
    const result = await api.setArchived(image.id, !image.archivedAt);
    setBusy(false);
    if (result.error) setMessage({ text: result.error, error: true });
  }

  async function download() {
    const url = await api.originalUrl(image, true);
    if (url) window.location.href = url;
  }

  return (
    <div className="flex flex-col gap-2 text-xs text-[var(--ink-soft,#45524f)]">
      <label className="flex flex-col gap-1">
        Vrsta
        <select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} className={FIELD}>
          {categories.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Datum posnetka
        <input type="date" value={draft.takenOn} onChange={(e) => setDraft({ ...draft, takenOn: e.target.value })} className={FIELD} />
      </label>
      <label className="flex flex-col gap-1">
        Zobje
        <input value={draft.teethText} onChange={(e) => setDraft({ ...draft, teethText: e.target.value })} placeholder="npr. 16, 17" className={FIELD} />
      </label>
      {image.kind === 'photo' && (
        <label className="flex flex-col gap-1">
          Pred / po posegu
          <select
            value={draft.stage ?? ''}
            onChange={(e) => setDraft({ ...draft, stage: (e.target.value || null) as ImageDetails['stage'] })}
            className={FIELD}
          >
            <option value="">—</option>
            <option value="before">Pred</option>
            <option value="after">Po</option>
          </select>
        </label>
      )}
      <label className="flex flex-col gap-1">
        Opis
        <textarea value={draft.description} maxLength={500} rows={3} onChange={(e) => setDraft({ ...draft, description: e.target.value })} className={FIELD} />
      </label>
      <button
        type="button"
        disabled={!dirty || busy}
        onClick={() => void save()}
        className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
      >
        Shrani
      </button>
      {message && <span className={message.error ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}>{message.text}</span>}

      <div className="mt-2 border-t border-[var(--line,#ccd6d4)] pt-2 leading-relaxed">
        <div className="truncate" title={image.fileName ?? ''}>
          {image.fileName ?? 'datoteka'} · {formatBytes(image.sizeBytes)}
          {image.isDicom ? ' · DICOM' : ''}
          {image.width && image.height ? ` · ${image.width} × ${image.height}` : ''}
        </div>
        <div>
          Naloženo {formatDate(image.uploadedAt)}
          {image.uploadedByName ? ` · ${image.uploadedByName}` : ''}
          {image.source === 'phone' ? ' · s telefonom' : ''}
        </div>
        {image.archivedAt && (
          <div className="text-[#b26a00]">
            Arhivirano {formatDate(image.archivedAt)}
            {image.archivedByName ? ` · ${image.archivedByName}` : ''}
          </div>
        )}
      </div>
      <button type="button" onClick={() => void download()} className="rounded border border-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-semibold text-[var(--accent,#2e6e62)]">
        Prenesi izvirnik
      </button>
      <button type="button" disabled={busy} onClick={() => void toggleArchive()} className="text-left text-xs font-semibold text-[var(--ink-soft,#45524f)] hover:text-[var(--danger,#b3261e)]">
        {image.archivedAt ? 'Obnovi (prikaži med slikami)' : 'Arhiviraj'}
      </button>
    </div>
  );
}

interface ImageViewerProps {
  images: PatientImage[];
  startId: string;
  api: PatientImagesApi;
  title: string;
  onClose: () => void;
}

export function ImageViewer({ images, startId, api, title, onClose }: ImageViewerProps) {
  const [currentId, setCurrentId] = useState(startId);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [slider, setSlider] = useState<number | null>(null);
  const [transform, setTransform] = useState<ViewTransform>(FIT);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [invert, setInvert] = useState(false);

  const current = images.find((i) => i.id === currentId) ?? images[0] ?? null;
  const compare = compareId ? (images.find((i) => i.id === compareId) ?? null) : null;
  const filter = `brightness(${brightness}%) contrast(${contrast}%)${invert ? ' invert(1)' : ''}`;

  const go = useCallback(
    (step: number) => {
      if (!current || images.length < 2) return;
      const index = images.findIndex((i) => i.id === current.id);
      setCurrentId(images[(index + step + images.length) % images.length].id);
      setTransform(FIT);
    },
    [current, images],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea, select')) return;
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);

  if (!current) return null;

  function pick(id: string) {
    if (picking) {
      if (id !== current?.id) setCompareId(id);
      setPicking(false);
      return;
    }
    setCurrentId(id);
    setTransform(FIT);
  }

  const toolButton = 'rounded border border-white/30 px-2 py-1 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-40';

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#111]">
      {/* Top bar */}
      <div className="flex flex-none flex-wrap items-center gap-2 border-b border-white/10 px-4 py-2 text-white">
        <span className="mr-2 font-semibold">{title}</span>
        <span className="text-sm text-white/70">
          {categoryLabel(current.kind, current.category)} · {imageLabel(current)}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {!compare && (
            <>
              <button type="button" className={toolButton} onClick={() => setTransform({ ...transform, scale: Math.max(0.5, transform.scale / 1.25) })}>
                −
              </button>
              <span className="w-12 text-center text-xs text-white/70">{Math.round(transform.scale * 100)} %</span>
              <button type="button" className={toolButton} onClick={() => setTransform({ ...transform, scale: Math.min(20, transform.scale * 1.25) })}>
                +
              </button>
              <button type="button" className={toolButton} onClick={() => setTransform(FIT)}>
                Prilagodi
              </button>
            </>
          )}
          <label className="flex items-center gap-1 text-xs text-white/80">
            Svetlost
            <input type="range" min={40} max={200} value={brightness} onChange={(e) => setBrightness(Number(e.target.value))} className="w-20" />
          </label>
          <label className="flex items-center gap-1 text-xs text-white/80">
            Kontrast
            <input type="range" min={40} max={250} value={contrast} onChange={(e) => setContrast(Number(e.target.value))} className="w-20" />
          </label>
          <button type="button" className={`${toolButton} ${invert ? 'bg-white/20' : ''}`} onClick={() => setInvert(!invert)}>
            Negativ
          </button>
          <button
            type="button"
            className={toolButton}
            onClick={() => {
              setBrightness(100);
              setContrast(100);
              setInvert(false);
              setTransform(FIT);
            }}
          >
            Ponastavi
          </button>
          {compare ? (
            <>
              <button type="button" className={`${toolButton} ${slider !== null ? 'bg-white/20' : ''}`} onClick={() => setSlider(slider === null ? 50 : null)}>
                {slider === null ? 'Drsnik' : 'Drug ob drugem'}
              </button>
              <button
                type="button"
                className={toolButton}
                onClick={() => {
                  setCompareId(null);
                  setSlider(null);
                }}
              >
                Konec primerjave
              </button>
            </>
          ) : (
            <button type="button" className={`${toolButton} ${picking ? 'bg-white/20' : ''}`} disabled={images.length < 2} onClick={() => setPicking(!picking)}>
              {picking ? 'Izberite sliko spodaj …' : 'Primerjaj'}
            </button>
          )}
          <button type="button" onClick={onClose} className="ml-2 text-xl leading-none text-white/80 hover:text-white" aria-label="Zapri">
            ✕
          </button>
        </div>
      </div>

      {/* Image(s) + details */}
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1">
          {!compare ? (
            <>
              <Pane image={current} api={api} filter={filter} transform={transform} onTransform={setTransform} />
              {images.length > 1 && (
                <>
                  <button type="button" onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-2 text-xl text-white hover:bg-black/70" aria-label="Prejšnja">
                    ‹
                  </button>
                  <button type="button" onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 px-3 py-2 text-xl text-white hover:bg-black/70" aria-label="Naslednja">
                    ›
                  </button>
                </>
              )}
            </>
          ) : slider === null ? (
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
              <Pane image={current} api={api} filter={filter} transform={FIT} label={imageLabel(current)} />
              <Pane image={compare} api={api} filter={filter} transform={FIT} label={imageLabel(compare)} />
            </div>
          ) : (
            <div className="relative min-w-0 flex-1">
              <div className="absolute inset-0">
                <Pane image={current} api={api} filter={filter} transform={FIT} label={imageLabel(current)} />
              </div>
              <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${slider}%)` }}>
                <Pane image={compare} api={api} filter={filter} transform={FIT} />
                <span className="absolute right-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs font-semibold text-white">{imageLabel(compare)}</span>
              </div>
              <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white" style={{ left: `${slider}%` }} />
              <input
                type="range"
                min={0}
                max={100}
                value={slider}
                onChange={(e) => setSlider(Number(e.target.value))}
                className="absolute bottom-4 left-1/2 w-2/3 -translate-x-1/2"
                aria-label="Drsnik primerjave"
              />
            </div>
          )}
        </div>
        <aside className="w-64 flex-none overflow-y-auto bg-[var(--surface,#fff)] p-3">
          <DetailsForm key={current.id} image={current} api={api} />
        </aside>
      </div>

      {/* Strip */}
      <div className="flex flex-none gap-2 overflow-x-auto border-t border-white/10 bg-black px-3 py-2">
        {images.map((img) => (
          <button
            key={img.id}
            type="button"
            onClick={() => pick(img.id)}
            title={`${categoryLabel(img.kind, img.category)} · ${imageLabel(img)}`}
            className={`relative h-16 w-20 flex-none overflow-hidden rounded border-2 ${
              img.id === current.id ? 'border-[var(--accent-light,#5CE1E6)]' : img.id === compareId ? 'border-[#f0b429]' : 'border-transparent'
            } ${picking && img.id !== current.id ? 'ring-2 ring-[#f0b429]/60' : ''}`}
          >
            {img.thumbUrl ? (
              <img src={img.thumbUrl} alt="" className="h-full w-full object-cover" />
            ) : (
              <span className="flex h-full w-full items-center justify-center bg-[#333] text-[10px] font-semibold uppercase text-white/70">
                {img.category === 'cbct' ? 'CBCT' : img.isDicom ? 'DICOM' : (img.fileName?.split('.').pop() ?? 'datoteka')}
              </span>
            )}
            {img.stage && <span className="absolute bottom-0 left-0 bg-black/70 px-1 text-[10px] font-semibold text-white">{STAGE_LABELS[img.stage]}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
