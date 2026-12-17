import { useEffect, useRef, useState } from 'react';
import type { CaptureSession, PatientImagesApi } from '../../hooks/usePatientImages';
import type { ImageInboxApi } from '../../hooks/useImageInbox';
import { deviceOnline, useImagingDevices } from '../../hooks/useImagingDevices';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { parseTeeth, XRAY_CATEGORIES } from '../../lib/imageFiles';

// "Prevzemi iz CLINIVIEW" (migration 077): the practice's next X-rays exported
// from the imaging software go to this patient. The helper "Prevzem slik" on
// the X-ray PC picks them up from the export folder; this window shows what
// arrived (checked every 3 seconds). One patient waits at a time — starting
// here closes whatever the practice was waiting for before. Valid 30
// minutes; "Zaključi" ends it — and so does leaving the window any other way
// ("Preglej", closing it, leaving the patient): otherwise the practice kept
// waiting for this patient with no window showing it (Gregor 2026-12-17).

interface DeviceCaptureDialogProps {
  patientName: string;
  api: PatientImagesApi;
  inbox: ImageInboxApi;
  /** Teeth selected on the chart — the default for the new X-rays. */
  selectedTeeth: string[];
  onOpenInbox: () => void;
  onClose: () => void;
}

const INPUT =
  'rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)] outline-none focus:border-[var(--accent,#2e6e62)]';

export function DeviceCaptureDialog({ patientName, api, inbox, selectedTeeth, onOpenInbox, onClose }: DeviceCaptureDialogProps) {
  const { role } = usePracticeContext();
  const { devices, loading: devicesLoading, reload: reloadDevices } = useImagingDevices();
  const [category, setCategory] = useState('periapical');
  const [teeth, setTeeth] = useState(selectedTeeth.join(', '));
  const [session, setSession] = useState<CaptureSession | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const startedAt = useRef(0);
  const latest = useRef({ api, inbox, reloadDevices });
  latest.current = { api, inbox, reloadDevices };

  const active = devices.filter((d) => !d.revokedAt);
  const online = active.filter(deviceOnline);

  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      void latest.current.api.reload();
      void latest.current.inbox.reload();
      void latest.current.reloadDevices();
    }, 3000);
    return () => clearInterval(timer);
  }, [session]);

  async function start() {
    setStarting(true);
    setError(null);
    const result = await api.startCapture(category, parseTeeth(teeth));
    setStarting(false);
    if (result.error || !result.session) {
      setError(result.error ?? 'Prevzema ni bilo mogoče začeti.');
      return;
    }
    startedAt.current = Date.now() - 5000;
    setSession(result.session);
  }

  // The waiting ends with the window, however it is left.
  const openSessionId = useRef<string | null>(null);
  openSessionId.current = session?.id ?? null;
  useEffect(
    () => () => {
      if (openSessionId.current) void latest.current.api.closeCapture(openSessionId.current);
    },
    [],
  );

  async function finish() {
    if (session) await api.closeCapture(session.id);
    openSessionId.current = null;
    onClose();
  }

  const received = session
    ? api.images.filter((i) => i.kind === 'xray' && i.source === 'device' && new Date(i.uploadedAt).getTime() >= startedAt.current)
    : [];
  const sentAside = session ? inbox.items.filter((i) => new Date(i.receivedAt).getTime() >= startedAt.current) : [];
  const expired = session ? new Date(session.expiresAt).getTime() < now : false;
  const minutesLeft = session ? Math.max(0, Math.ceil((new Date(session.expiresAt).getTime() - now) / 60000)) : 0;
  const folders = [...new Set(active.map((d) => d.watchFolder).filter((f): f is string => !!f))];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={() => void finish()}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <div>
          <h2 className="text-lg font-semibold text-[var(--ink,#1c2624)]">Prevzemi iz CLINIVIEW</h2>
          <p className="text-sm text-[var(--ink-soft,#45524f)]">{patientName}</p>
        </div>

        {!devicesLoading && active.length === 0 ? (
          <p className="text-sm text-[#8a5a00]">
            Ni nastavljene slikovne naprave. {role === 'owner' ? 'Dodajte jo v Nastavitve → Slikovne naprave.' : 'Prosite lastnika ordinacije, da jo doda v Nastavitvah.'}
          </p>
        ) : !session ? (
          <>
            <p className="text-sm text-[var(--ink,#1c2624)]">
              Posnetki, ki jih nato izvozite iz rentgenskega programa, se shranijo v kartoteko tega pacienta.
            </p>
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
                Zobje
                <input value={teeth} onChange={(e) => setTeeth(e.target.value)} placeholder="npr. 36, 37" className={`${INPUT} w-32`} />
              </label>
            </div>
            <p className="text-xs text-[var(--muted,#6f7c79)]">
              Če je v datoteki DICOM vrsta posnetka (npr. OPG), velja ta. Vrsto in zobe lahko pozneje popravite pri posnetku.
            </p>
            {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
          </>
        ) : expired ? (
          <p className="text-sm text-[#b26a00]">Čakanje je poteklo. Zaprite okno in začnite znova.</p>
        ) : (
          <div className="flex flex-col gap-2 text-sm text-[var(--ink,#1c2624)]">
            {session.replacedPatient && (
              <p className="rounded bg-[#fff8e6] p-2 text-xs text-[#8a5a00]">Prej je ordinacija čakala na posnetke za: {session.replacedPatient} — to je zdaj zaključeno.</p>
            )}
            <p className="flex items-center gap-2 font-semibold">
              <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--accent,#2e6e62)]" />
              Čakam na posnetke …
            </p>
            <p>
              V CLINIVIEW posnetke izvozite{folders.length ? ' v mapo ' : '.'}
              {folders.length > 0 && <code className="break-all rounded bg-[#f1f4f3] px-1 text-xs">{folders.join(' ali ')}</code>}
            </p>
            <p className="text-xs text-[var(--muted,#6f7c79)]">Čakanje velja še {minutesLeft} min.</p>
          </div>
        )}

        {active.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs">
            {active.map((d) => (
              <li key={d.id} className={deviceOnline(d) ? 'text-[var(--accent,#2e6e62)]' : 'text-[#b26a00]'}>
                {deviceOnline(d) ? '● ' : '○ '}
                {d.name} — {deviceOnline(d) ? 'povezan' : 'ni povezan (ali je program Prevzem slik na rentgenskem računalniku zagnan?)'}
              </li>
            ))}
          </ul>
        )}

        {received.length > 0 && (
          <div className="rounded-md bg-[#e9f4f1] p-3 text-sm text-[var(--accent,#2e6e62)]">
            ✓ Prejeto: {received.length}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {received.slice(0, 12).map((img) =>
                img.thumbUrl ? (
                  <img key={img.id} src={img.thumbUrl} alt="" className="h-12 w-12 rounded object-cover" />
                ) : (
                  <span key={img.id} className="flex h-12 w-12 items-center justify-center rounded bg-[#1c2624] text-[10px] text-white/70">
                    {img.isDicom ? 'DICOM' : 'slika'}
                  </span>
                ),
              )}
            </div>
          </div>
        )}
        {sentAside.length > 0 && (
          <div className="rounded-md bg-[#fff8e6] p-3 text-sm text-[#8a5a00]">
            {sentAside.length === 1 ? '1 posnetek ni bil dodeljen' : `${sentAside.length} posnetkov ni bilo dodeljenih`} temu pacientu — podatki v
            datoteki se ne ujemajo.{' '}
            <button type="button" onClick={onOpenInbox} className="font-semibold underline">
              Preglej
            </button>
          </div>
        )}

        <div className="flex justify-end gap-2">
          {!session ? (
            <>
              <button type="button" onClick={onClose} className="rounded border border-[var(--line,#ccd6d4)] px-4 py-1.5 text-sm text-[var(--ink,#1c2624)]">
                Prekliči
              </button>
              <button
                type="button"
                disabled={starting || active.length === 0}
                onClick={() => void start()}
                className="rounded bg-[var(--accent,#2e6e62)] px-4 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {starting ? 'Začenjam …' : online.length === 0 && active.length > 0 ? 'Vseeno začni' : 'Začni prevzem'}
              </button>
            </>
          ) : (
            <button type="button" onClick={() => void finish()} className="rounded bg-[var(--accent,#2e6e62)] px-4 py-1.5 text-sm font-semibold text-white hover:opacity-90">
              Zaključi
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
