import { useMemo, useState } from 'react';
import type { PatientListItem } from '../../hooks/usePatients';
import type { Therapist } from '../../hooks/useTherapists';
import { importAppointments, loadAppointmentStartKeys } from '../../hooks/useAppointments';
import { downloadText, readSpreadsheet, type Sheet } from '../../lib/spreadsheet';
import { appointmentTemplateCsv, buildAppointmentPreview, type AppointmentPreviewRow } from '../../lib/appointmentImport';

// Koledar → "Uvozi termine" (migration 099, owners): booked future
// appointments from another program. Patients must already be in the app
// (Uvozi paciente first). Preview → "Uvozi". No confirmation emails; the
// usual reminders 2 days before still go out; all or nothing.

const SHOWN = 300;

interface Props {
  patients: PatientListItem[];
  therapists: Therapist[];
  onImported: () => void;
  onClose: () => void;
}

const STATUS_LABEL: Record<AppointmentPreviewRow['status'], string> = { new: 'nov', skip: 'preskočen', error: 'napaka' };

function when(d: Date | null, end: Date | null): string {
  if (!d) return '';
  const date = d.toLocaleDateString('sl-SI', { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' });
  const t = (x: Date) => x.toLocaleTimeString('sl-SI', { hour: '2-digit', minute: '2-digit' });
  return `${date} ${t(d)}${end ? `–${t(end)}` : ''}`;
}

export function AppointmentImportDialog({ patients, therapists, onImported, onClose }: Props) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<AppointmentPreviewRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  const counts = useMemo(() => {
    const list = rows ?? [];
    return {
      new: list.filter((r) => r.status === 'new').length,
      skip: list.filter((r) => r.status === 'skip').length,
      error: list.filter((r) => r.status === 'error').length,
      unassigned: list.filter((r) => r.status === 'new' && !r.data?.therapist_id).length,
    };
  }, [rows]);

  function preview(sheet: Sheet, keys: Set<string>) {
    return buildAppointmentPreview(
      sheet,
      patients.map((p) => ({
        id: p.patientId,
        firstName: p.firstName,
        lastName: p.lastName,
        dob: p.dob || null,
        internalRecordNumber: p.internalRecordNumber ?? null,
      })),
      therapists.filter((t) => !t.archived).map((t) => ({ id: t.id, name: t.name, title: t.title })),
      keys
    );
  }

  async function pick(file: File) {
    setError(null);
    setDone(null);
    setRows(null);
    setFileName(file.name);
    try {
      const sheet = await readSpreadsheet(file);
      const first = preview(sheet, new Set());
      if (first.error) {
        setError(first.error);
        return;
      }
      // What's already booked in the file's date range, so it isn't imported twice.
      const starts = first.rows.map((r) => r.start).filter((d): d is Date => !!d);
      let keys = new Set<string>();
      if (starts.length > 0) {
        const min = new Date(Math.min(...starts.map((d) => d.getTime())));
        const max = new Date(Math.max(...starts.map((d) => d.getTime())));
        const loaded = await loadAppointmentStartKeys(min.toISOString(), max.toISOString());
        if (loaded.error) setError(loaded.error);
        keys = loaded.keys;
      }
      setRows(preview(sheet, keys).rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Datoteke ni mogoče prebrati.');
    }
  }

  async function runImport() {
    if (!rows) return;
    setBusy(true);
    setError(null);
    const r = await importAppointments(rows.filter((x) => x.status === 'new' && x.data).map((x) => x.data!));
    setBusy(false);
    if (r.error) setError(r.error);
    else {
      setDone(r.imported ?? 0);
      onImported();
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={busy ? undefined : onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[92vh] w-full max-w-5xl flex-col gap-3 overflow-hidden rounded-lg bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-bold text-[var(--ink,#1c2624)]">Uvoz terminov</h3>
          <button type="button" onClick={onClose} disabled={busy} className="text-lg leading-none text-[var(--muted,#6f7c79)]" aria-label="Zapri">
            ×
          </button>
        </div>

        {done !== null ? (
          <div className="flex flex-col gap-3">
            <p className="rounded bg-[#e6f4ef] px-3 py-2 text-sm text-[var(--accent,#2e6e62)]">
              ✓ Uvoženih terminov: <strong>{done}</strong>. Potrditvenih e-sporočil ni bilo; opomniki 2 dni pred terminom gredo kot običajno.
            </p>
            <div>
              <button type="button" onClick={onClose} className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-white">
                Zapri
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="text-sm text-[var(--ink-soft,#45524f)]">
              Prihodnji termini iz drugega programa (CSV ali Excel .xlsx). Vsak termin mora imeti pacienta, ki je že v aplikaciji
              (najprej <strong>Uvozi paciente</strong>) — prepoznam ga po št. interne evidence ali po imenu in priimku (in datumu
              rojstva, če je ime večkrat), datum, uro začetka ter konec ali trajanje; po želji zobozdravnika (po imenu iz ekipe),
              storitev in opombo. Pacienti ne dobijo potrditvenega e-sporočila.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <label className="cursor-pointer rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90">
                Izberi datoteko
                <input
                  type="file"
                  accept=".csv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void pick(f);
                    e.target.value = '';
                  }}
                />
              </label>
              {fileName && <span className="text-sm text-[var(--ink-soft,#45524f)]">{fileName}</span>}
              <button
                type="button"
                onClick={() => downloadText('predloga-termini.csv', appointmentTemplateCsv())}
                className="text-xs font-semibold text-[var(--accent,#2e6e62)] hover:underline"
              >
                Prenesi predlogo (CSV)
              </button>
            </div>

            {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}

            {rows && (
              <>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  <span>
                    <strong className="text-[var(--accent,#2e6e62)]">{counts.new}</strong> novih
                    {counts.unassigned > 0 && <span className="text-[#8a5a00]"> ({counts.unassigned} brez zobozdravnika — Nedodeljen)</span>}
                  </span>
                  <span>
                    <strong>{counts.skip}</strong> preskočenih (pretekli ali že v koledarju)
                  </span>
                  <span>
                    <strong className={counts.error ? 'text-[var(--danger,#b3261e)]' : ''}>{counts.error}</strong> z napako
                  </span>
                </div>
                <div className="min-h-0 flex-1 overflow-auto rounded border border-[var(--line,#ccd6d4)]">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-[#f7faf9] uppercase text-[var(--ink-soft,#45524f)]">
                      <tr>
                        <th className="px-2 py-1.5">Vrst.</th>
                        <th className="px-2 py-1.5">Stanje</th>
                        <th className="px-2 py-1.5">Pacient</th>
                        <th className="px-2 py-1.5">Termin</th>
                        <th className="px-2 py-1.5">Zobozdravnik</th>
                        <th className="px-2 py-1.5">Storitev</th>
                        <th className="px-2 py-1.5">Opombe</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.slice(0, SHOWN).map((r) => (
                        <tr key={r.line} className={`border-t border-[var(--line,#ccd6d4)] ${r.status === 'new' ? '' : 'text-[var(--muted,#6f7c79)]'}`}>
                          <td className="px-2 py-1 tabular-nums">{r.line}</td>
                          <td
                            className={`px-2 py-1 font-semibold ${
                              r.status === 'new' ? 'text-[var(--accent,#2e6e62)]' : r.status === 'error' ? 'text-[var(--danger,#b3261e)]' : ''
                            }`}
                          >
                            {STATUS_LABEL[r.status]}
                          </td>
                          <td className="px-2 py-1">{r.patientLabel}</td>
                          <td className="px-2 py-1 whitespace-nowrap">{when(r.start, r.end)}</td>
                          <td className="px-2 py-1">{r.therapistLabel}</td>
                          <td className="px-2 py-1">{r.service}</td>
                          <td className={`px-2 py-1 ${r.status === 'new' ? 'text-[#8a5a00]' : ''}`}>{r.problems.join('; ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {rows.length > SHOWN && (
                    <p className="px-2 py-1.5 text-xs text-[var(--muted,#6f7c79)]">… in še {rows.length - SHOWN} vrstic (uvozijo se vsi novi).</p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || counts.new === 0}
                    onClick={() => void runImport()}
                    className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {busy ? 'Uvažam …' : `Uvozi ${counts.new} ${counts.new === 1 ? 'termin' : 'terminov'}`}
                  </button>
                  <button type="button" disabled={busy} onClick={onClose} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm">
                    Prekliči
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
