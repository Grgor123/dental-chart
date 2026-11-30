import { useEffect, useMemo, useState } from 'react';
import { formatBytes, parseTeeth, PHOTO_CATEGORIES, XRAY_CATEGORIES, type ImageKind, type PreparedFile } from '../../lib/imageFiles';
import type { ImageDetails } from '../../hooks/usePatientImages';

// "+ Dodaj" in Rentgeni / Fotografije: the picked files with their previews,
// one set of details for all of them (type, date, teeth, description, before /
// after), then "Naloži". Nothing is saved before that.

interface ImageUploadDialogProps {
  kind: ImageKind;
  files: PreparedFile[];
  /** Teeth selected on the chart, offered as the default. */
  defaultTeeth: string[];
  onUpload: (files: { prepared: PreparedFile; details: ImageDetails }[], onProgress: (done: number) => void) => Promise<{ uploaded: number; errors: string[] }>;
  onClose: () => void;
}

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const FIELD = 'rounded border border-[var(--line,#ccd6d4)] bg-white px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]';

export function ImageUploadDialog({ kind, files, defaultTeeth, onUpload, onClose }: ImageUploadDialogProps) {
  const categories = kind === 'xray' ? XRAY_CATEGORIES : PHOTO_CATEGORIES;
  const suggested = files.find((f) => f.suggestedCategory)?.suggestedCategory;
  const [category, setCategory] = useState<string>(
    suggested && categories.some(([k]) => k === suggested) ? suggested : kind === 'xray' ? 'periapical' : 'intraoral',
  );
  const fileDates = useMemo(() => files.filter((f) => f.suggestedDate).length, [files]);
  const [useFileDates, setUseFileDates] = useState(fileDates > 0);
  const [takenOn, setTakenOn] = useState(files.find((f) => f.suggestedDate)?.suggestedDate ?? todayIso());
  const [teethText, setTeethText] = useState(defaultTeeth.join(', '));
  const [description, setDescription] = useState('');
  const [stage, setStage] = useState<'before' | 'after' | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);

  // Free the preview object URLs when the dialog closes.
  useEffect(() => () => files.forEach((f) => f.thumbUrl && URL.revokeObjectURL(f.thumbUrl)), [files]);

  const teeth = parseTeeth(teethText);
  const badTeeth = teethText.trim() !== '' && teethText.split(/[\s,;]+/).filter(Boolean).length !== teeth.length;

  async function submit() {
    setBusy(true);
    setErrors([]);
    const base: ImageDetails = { category, stage, teeth, takenOn, description };
    const result = await onUpload(
      files.map((prepared) => ({
        prepared,
        details: { ...base, takenOn: useFileDates && prepared.suggestedDate ? prepared.suggestedDate : takenOn },
      })),
      setDone,
    );
    setBusy(false);
    if (result.errors.length) setErrors(result.errors);
    else onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={busy ? undefined : onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col gap-4 overflow-y-auto rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <h2 className="text-lg font-semibold text-[var(--ink,#1c2624)]">
          {kind === 'xray' ? 'Dodaj rentgenske posnetke' : 'Dodaj fotografije'} ({files.length})
        </h2>

        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {files.map((f, i) => (
            <li key={i} className="flex flex-col gap-1 text-xs">
              <div className="flex aspect-square items-center justify-center overflow-hidden rounded bg-[#1c2624] text-[10px] font-semibold uppercase text-white/70">
                {f.thumbUrl ? <img src={f.thumbUrl} alt="" className="h-full w-full object-contain" /> : f.isDicom ? 'DICOM' : f.file.name.split('.').pop()}
              </div>
              <span className="truncate text-[var(--ink,#1c2624)]" title={f.file.name}>
                {f.file.name}
              </span>
              <span className="text-[var(--muted,#6f7c79)]">
                {formatBytes(f.file.size)}
                {f.isDicom ? ' · DICOM' : ''}
                {f.suggestedDate && useFileDates ? ` · ${f.suggestedDate.split('-').reverse().join('. ')}` : ''}
              </span>
              {f.note && <span className="text-[#b26a00]">{f.note}</span>}
            </li>
          ))}
        </ul>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
            Vrsta
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={FIELD}>
              {categories.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
            Datum posnetka
            <input type="date" value={takenOn} onChange={(e) => setTakenOn(e.target.value)} className={FIELD} />
            {fileDates > 0 && (
              <span className="flex items-center gap-1.5 text-[var(--ink,#1c2624)]">
                <input type="checkbox" checked={useFileDates} onChange={(e) => setUseFileDates(e.target.checked)} />
                Datum iz datoteke DICOM, kjer je ({fileDates})
              </span>
            )}
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
            Zobje (npr. 16, 17)
            <input value={teethText} onChange={(e) => setTeethText(e.target.value)} placeholder="neobvezno" className={FIELD} />
            {badTeeth && <span className="text-[var(--danger,#b3261e)]">Nekatere številke niso zobje — upoštevani bodo le {teeth.join(', ') || 'nobeni'}.</span>}
          </label>
          {kind === 'photo' && (
            <div className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
              Pred / po posegu
              <div className="flex gap-1">
                {(
                  [
                    [null, '—'],
                    ['before', 'Pred'],
                    ['after', 'Po'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setStage(value)}
                    className={`rounded-full border px-3 py-1 text-sm font-semibold ${
                      stage === value
                        ? 'border-[var(--accent,#2e6e62)] bg-[var(--accent,#2e6e62)] text-white'
                        : 'border-[var(--line,#ccd6d4)] text-[var(--ink-soft,#45524f)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)] sm:col-span-2">
            Opis
            <input value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} placeholder="neobvezno, npr. kontrola po zdravljenju kanala" className={FIELD} />
          </label>
        </div>

        {errors.length > 0 && (
          <div className="rounded bg-[#fdecea] p-2 text-sm text-[var(--danger,#b3261e)]">
            {errors.map((e, i) => (
              <div key={i}>{e}</div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-end gap-2">
          {busy && (
            <span className="mr-auto text-sm text-[var(--muted,#6f7c79)]">
              Nalagam {Math.min(done + 1, files.length)} od {files.length} …
            </span>
          )}
          <button type="button" onClick={onClose} disabled={busy} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm font-semibold text-[var(--ink-soft,#45524f)] disabled:opacity-50">
            {errors.length ? 'Zapri' : 'Prekliči'}
          </button>
          <button type="button" onClick={() => void submit()} disabled={busy || files.length === 0 || errors.length > 0} className="rounded bg-[var(--accent,#2e6e62)] px-4 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50">
            Naloži
          </button>
        </div>
      </div>
    </div>
  );
}
