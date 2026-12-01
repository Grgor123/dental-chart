import { useEffect, useMemo, useState } from 'react';
import { usePatients, type PatientListItem } from '../../hooks/usePatients';
import { INBOX_REASONS, type ImageInboxApi, type InboxImage } from '../../hooks/useImageInbox';
import { categoryFromModality } from '../../lib/dicom';
import { formatBytes, parseTeeth, prepareFile, XRAY_CATEGORIES } from '../../lib/imageFiles';
import { ConfirmDialog } from '../ui/ConfirmDialog';

// "Nerazvrščeni posnetki" (migration 077): X-rays the imaging helper sent that
// the app couldn't put on a patient. Each one shows a preview, what the file
// says about its patient and why it wasn't assigned; "Dodeli" makes it an
// X-ray of the chosen patient, "Zavrzi" deletes a file exported by mistake.
// Opened from the patient list, or from a patient's Rentgeni tab (that
// patient is then offered first).

interface ImageInboxDialogProps {
  inbox: ImageInboxApi;
  /** Opened from this patient's record — offered first. */
  preferredPatientId?: string;
  onClose: () => void;
  /** After an image was assigned (e.g. to reload the patient's images). */
  onAssigned?: (patientId: string) => void;
}

const INPUT =
  'rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)] outline-none focus:border-[var(--accent,#2e6e62)]';

function formatDate(iso: string | null): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${Number(d)}. ${Number(m)}. ${y}`;
}

function localDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function tokens(value: string | null | undefined): string[] {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

function patientName(p: PatientListItem): string {
  return `${p.firstName} ${p.lastName}`.trim();
}

/** Patients whose name shares a word with the file's name (best first). */
function suggestions(patients: PatientListItem[], item: InboxImage): PatientListItem[] {
  const fileTokens = tokens(item.filePatient?.name);
  if (fileTokens.length === 0) return [];
  return patients
    .map((p) => {
      const own = [...tokens(p.firstName), ...tokens(p.lastName)];
      let score = own.filter((t) => fileTokens.includes(t)).length * 2;
      if (item.filePatient?.birthDate && p.dob === item.filePatient.birthDate) score += 3;
      return { p, score };
    })
    .filter((s) => s.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((s) => s.p);
}

function Preview({ item, inbox }: { item: InboxImage; inbox: ImageInboxApi }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    void (async () => {
      const url = await inbox.fileUrl(item);
      if (!url || cancelled) return;
      if (/^image\/(jpeg|png|webp|bmp)$/.test(item.mimeType)) {
        setSrc(url);
        return;
      }
      if (!item.isDicom || item.sizeBytes > 40 * 1024 * 1024) {
        setFailed(true);
        return;
      }
      try {
        const blob = await (await fetch(url)).blob();
        const prepared = await prepareFile(new File([blob], item.fileName ?? 'posnetek.dcm', { type: item.mimeType }));
        objectUrl = prepared.thumbUrl;
        if (cancelled) return;
        if (prepared.thumbUrl) setSrc(prepared.thumbUrl);
        else setFailed(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // One preview per item; the inbox API object changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  return (
    <div className="flex h-36 w-48 flex-none items-center justify-center overflow-hidden rounded bg-[#1c2624]">
      {src ? (
        <img src={src} alt="" className="h-full w-full object-contain" />
      ) : (
        <span className="px-2 text-center text-xs text-white/70">{failed ? (item.isDicom ? 'DICOM — predogled ni mogoč' : 'Brez predogleda') : 'Nalagam …'}</span>
      )}
    </div>
  );
}

function InboxItem({
  item,
  inbox,
  patients,
  preferredPatientId,
  onAssigned,
}: {
  item: InboxImage;
  inbox: ImageInboxApi;
  patients: PatientListItem[];
  preferredPatientId?: string;
  onAssigned?: (patientId: string) => void;
}) {
  const offered = useMemo(() => {
    const list = suggestions(patients, item);
    const preferred = preferredPatientId ? patients.find((p) => p.patientId === preferredPatientId) : undefined;
    return preferred ? [preferred, ...list.filter((p) => p.patientId !== preferred.patientId)] : list;
  }, [patients, item, preferredPatientId]);
  const [patient, setPatient] = useState<PatientListItem | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>(categoryFromModality(item.modality, item.frames) ?? 'periapical');
  const [takenOn, setTakenOn] = useState(item.studyDate ?? localDate(item.receivedAt));
  const [teeth, setTeeth] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const found = useMemo(() => {
    const q = tokens(query);
    if (q.length === 0) return [];
    return patients.filter((p) => {
      const own = tokens(`${p.firstName} ${p.lastName}`);
      return q.every((t) => own.some((o) => o.startsWith(t)));
    }).slice(0, 8);
  }, [patients, query]);

  async function assign() {
    if (!patient) return;
    setBusy(true);
    const result = await inbox.assign(item.id, {
      patientId: patient.patientId,
      category,
      teeth: parseTeeth(teeth),
      takenOn,
      description,
    });
    setBusy(false);
    if (result.error) setError(result.error);
    else onAssigned?.(patient.patientId);
  }

  async function discard() {
    setConfirmDiscard(false);
    setBusy(true);
    const result = await inbox.discard(item.id);
    setBusy(false);
    if (result.error) setError(result.error);
  }

  const fp = item.filePatient;
  return (
    <li className="flex flex-col gap-3 rounded-md border border-[var(--line,#ccd6d4)] p-3 sm:flex-row">
      <Preview item={item} inbox={inbox} />
      <div className="flex min-w-0 flex-1 flex-col gap-2 text-sm">
        <div className="text-[var(--ink,#1c2624)]">
          <span className="font-semibold">{item.fileName ?? 'posnetek'}</span>{' '}
          <span className="text-xs text-[var(--muted,#6f7c79)]">
            · {new Date(item.receivedAt).toLocaleString('sl-SI', { dateStyle: 'short', timeStyle: 'short' })}
            {item.deviceName ? ` · ${item.deviceName}` : ''} · {formatBytes(item.sizeBytes)}
          </span>
        </div>
        {fp && (
          <div className="text-xs text-[var(--ink-soft,#45524f)]">
            V datoteki: <strong>{fp.name ?? '—'}</strong>
            {fp.birthDate ? `, roj. ${formatDate(fp.birthDate)}` : ''}
            {fp.id ? `, ID ${fp.id}` : ''}
          </div>
        )}
        <div className="text-xs text-[#8a5a00]">{item.note ?? INBOX_REASONS[item.reason]}</div>

        {patient ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#e9f4f1] px-2.5 py-1 text-xs font-semibold text-[var(--accent,#2e6e62)]">
              {patientName(patient)}
              {patient.dob ? ` · ${formatDate(patient.dob)}` : ''}
            </span>
            <button type="button" className="text-xs text-[var(--accent,#2e6e62)] hover:underline" onClick={() => setPatient(null)}>
              Zamenjaj
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {offered.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {offered.map((p) => (
                  <button
                    key={p.patientId}
                    type="button"
                    onClick={() => setPatient(p)}
                    className="rounded-full border border-[var(--accent,#2e6e62)] px-2.5 py-1 text-xs text-[var(--accent,#2e6e62)] hover:bg-[#e9f4f1]"
                  >
                    {patientName(p)}
                    {p.dob ? ` · ${formatDate(p.dob)}` : ''}
                  </button>
                ))}
              </div>
            )}
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Poišči pacienta …" className={INPUT} />
            {found.length > 0 && (
              <ul className="flex flex-col rounded border border-[var(--line,#ccd6d4)]">
                {found.map((p) => (
                  <li key={p.patientId}>
                    <button
                      type="button"
                      onClick={() => {
                        setPatient(p);
                        setQuery('');
                      }}
                      className="w-full px-2 py-1 text-left text-sm hover:bg-[#f1f4f3]"
                    >
                      {patientName(p)} <span className="text-xs text-[var(--muted,#6f7c79)]">{p.dob ? formatDate(p.dob) : ''}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-0.5 text-xs text-[var(--ink-soft,#45524f)]">
            Vrsta
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={INPUT}>
              {XRAY_CATEGORIES.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-0.5 text-xs text-[var(--ink-soft,#45524f)]">
            Datum
            <input type="date" value={takenOn} onChange={(e) => setTakenOn(e.target.value)} className={INPUT} />
          </label>
          <label className="flex flex-col gap-0.5 text-xs text-[var(--ink-soft,#45524f)]">
            Zobje
            <input value={teeth} onChange={(e) => setTeeth(e.target.value)} placeholder="npr. 36, 37" className={`${INPUT} w-28`} />
          </label>
          <label className="flex min-w-[10rem] flex-1 flex-col gap-0.5 text-xs text-[var(--ink-soft,#45524f)]">
            Opis
            <input value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} className={INPUT} />
          </label>
        </div>
        {error && <p className="text-xs text-[var(--danger,#b3261e)]">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!patient || busy}
            onClick={() => void assign()}
            className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            {patient ? `Dodeli: ${patientName(patient)}` : 'Izberite pacienta'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmDiscard(true)}
            className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm text-[var(--danger,#b3261e)] hover:bg-[#fdecea] disabled:opacity-50"
          >
            Zavrzi
          </button>
        </div>
      </div>
      {confirmDiscard && (
        <ConfirmDialog confirmLabel="Zavrzi" onCancel={() => setConfirmDiscard(false)} onConfirm={() => void discard()}>
          Ali res želite zavreči posnetek <strong>{item.fileName ?? ''}</strong>? Datoteka bo izbrisana — uporabite to le za posnetek, ki je
          bil izvožen po pomoti.
        </ConfirmDialog>
      )}
    </li>
  );
}

export function ImageInboxDialog({ inbox, preferredPatientId, onClose, onAssigned }: ImageInboxDialogProps) {
  const { patients } = usePatients();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col gap-3 rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-[var(--ink,#1c2624)]">Nerazvrščeni posnetki</h2>
            <p className="text-sm text-[var(--ink-soft,#45524f)]">
              Posnetki iz rentgenskega programa, ki jih ni bilo mogoče samodejno dodeliti pacientu.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-sm text-[var(--accent,#2e6e62)] hover:underline">
            Zapri
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {inbox.error ? (
            <p className="text-sm text-[var(--danger,#b3261e)]">{inbox.error}</p>
          ) : inbox.items.length === 0 ? (
            <p className="text-sm text-[var(--muted,#6f7c79)]">{inbox.loading ? 'Nalagam …' : 'Ni nerazvrščenih posnetkov.'}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {inbox.items.map((item) => (
                <InboxItem
                  key={item.id}
                  item={item}
                  inbox={inbox}
                  patients={patients}
                  preferredPatientId={preferredPatientId}
                  onAssigned={onAssigned}
                />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
