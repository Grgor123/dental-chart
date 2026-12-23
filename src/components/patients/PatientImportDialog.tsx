import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import type { ImportPatientRow, PatientListItem } from '../../hooks/usePatients';
import { downloadText, readSpreadsheet } from '../../lib/spreadsheet';
import { buildPatientPreview, patientTemplateCsv, type ImportPreviewRow } from '../../lib/patientImport';

// Patient list → "Uvozi paciente" (migration 098, owners): patients from
// another program or Excel. Pick a CSV / Excel file → preview (new / already
// in the practice / error, with what's left out and why) → "Uvozi". Nothing
// is saved before that; all or nothing; no SMS consent requests unless
// ticked. Existing patients are never changed.

const SHOWN = 300;

interface Props {
  patients: PatientListItem[];
  onImport: (rows: ImportPatientRow[], requestSmsConsent: boolean) => Promise<{ imported?: number; error?: string }>;
  onClose: () => void;
}

const STATUS_LABEL: Record<ImportPreviewRow['status'], string> = {
  new: 'nov',
  duplicate: 'že obstaja',
  error: 'napaka',
};

function sloDate(iso: string | null): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d}. ${m}. ${y}`;
}

export function PatientImportDialog({ patients, onImport, onClose }: Props) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<ImportPreviewRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requestConsent, setRequestConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  // The consent SMS switched off in menu SMS (migration 100): nothing would
  // be sent, so the option isn't offered.
  const [smsAutomatic, setSmsAutomatic] = useState(true);
  useEffect(() => {
    void supabase
      .from('sms_templates')
      .select('enabled')
      .eq('template_key', 'sms_consent')
      .maybeSingle()
      .then(({ data, error: e }) => {
        if (!e && data?.enabled === false) setSmsAutomatic(false);
      });
  }, []);

  const counts = useMemo(() => {
    const list = rows ?? [];
    return {
      new: list.filter((r) => r.status === 'new').length,
      duplicate: list.filter((r) => r.status === 'duplicate').length,
      error: list.filter((r) => r.status === 'error').length,
      withPhone: list.filter((r) => r.status === 'new' && r.data.phone).length,
      warnings: list.filter((r) => r.status === 'new' && r.problems.length > 0).length,
    };
  }, [rows]);

  async function pick(file: File) {
    setError(null);
    setDone(null);
    setRows(null);
    setFileName(file.name);
    try {
      const sheet = await readSpreadsheet(file);
      const preview = buildPatientPreview(
        sheet,
        patients.map((p) => ({ firstName: p.firstName, lastName: p.lastName, dob: p.dob ?? null, phone: p.phone ?? null }))
      );
      if (preview.error) setError(preview.error);
      else setRows(preview.rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Datoteke ni mogoče prebrati.');
    }
  }

  async function runImport() {
    if (!rows) return;
    setBusy(true);
    setError(null);
    const r = await onImport(
      rows.filter((x) => x.status === 'new').map((x) => x.data),
      requestConsent
    );
    setBusy(false);
    if (r.error) setError(r.error);
    else setDone(r.imported ?? 0);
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
          <h3 className="text-base font-bold text-[var(--ink,#1c2624)]">Uvoz pacientov</h3>
          <button type="button" onClick={onClose} disabled={busy} className="text-lg leading-none text-[var(--muted,#6f7c79)]" aria-label="Zapri">
            ×
          </button>
        </div>

        {done !== null ? (
          <div className="flex flex-col gap-3">
            <p className="rounded bg-[#e6f4ef] px-3 py-2 text-sm text-[var(--accent,#2e6e62)]">
              ✓ Uvoženih pacientov: <strong>{done}</strong>.
              {requestConsent && counts.withPhone > 0 ? ` Prošnja za SMS soglasje je poslana ${counts.withPhone} pacientom.` : ''}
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
              Datoteka CSV ali Excel (.xlsx) s pacienti iz drugega programa ali seznama. Prva vrstica so imena stolpcev — prepoznam
              ime, priimek (ali »ime in priimek«), datum rojstva, spol, telefon, e-pošto, naslov, pošto, kraj, št. zdravstvene kartice
              in št. interne evidence. Pred uvozom vidite predogled; pacienti, ki že obstajajo, se ne spremenijo.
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
                onClick={() => downloadText('predloga-pacienti.csv', patientTemplateCsv())}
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
                    {counts.warnings > 0 && <span className="text-[#8a5a00]"> ({counts.warnings} z opozorilom)</span>}
                  </span>
                  <span>
                    <strong>{counts.duplicate}</strong> že obstaja (preskočeni)
                  </span>
                  <span>
                    <strong className={counts.error ? 'text-[var(--danger,#b3261e)]' : ''}>{counts.error}</strong> z napako (preskočeni)
                  </span>
                </div>
                <div className="min-h-0 flex-1 overflow-auto rounded border border-[var(--line,#ccd6d4)]">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-[#f7faf9] uppercase text-[var(--ink-soft,#45524f)]">
                      <tr>
                        <th className="px-2 py-1.5">Vrst.</th>
                        <th className="px-2 py-1.5">Stanje</th>
                        <th className="px-2 py-1.5">Priimek in ime</th>
                        <th className="px-2 py-1.5">Rojen</th>
                        <th className="px-2 py-1.5">Spol</th>
                        <th className="px-2 py-1.5">Telefon</th>
                        <th className="px-2 py-1.5">E-pošta</th>
                        <th className="px-2 py-1.5">Naslov</th>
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
                          <td className="px-2 py-1">{`${r.data.last_name} ${r.data.first_name}`.trim() || '—'}</td>
                          <td className="px-2 py-1">{sloDate(r.data.dob)}</td>
                          <td className="px-2 py-1">{r.data.sex === 'F' ? 'Ž' : r.data.sex ?? ''}</td>
                          <td className="px-2 py-1">{r.data.phone ?? ''}</td>
                          <td className="px-2 py-1">{r.data.email ?? ''}</td>
                          <td className="px-2 py-1">{[r.data.address, [r.data.postal_code, r.data.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</td>
                          <td className={`px-2 py-1 ${r.status === 'new' ? 'text-[#8a5a00]' : ''}`}>{r.problems.join('; ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {rows.length > SHOWN && (
                    <p className="px-2 py-1.5 text-xs text-[var(--muted,#6f7c79)]">… in še {rows.length - SHOWN} vrstic (uvozijo se vse nove).</p>
                  )}
                </div>

                {counts.withPhone > 0 && smsAutomatic && (
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" checked={requestConsent} onChange={(e) => setRequestConsent(e.target.checked)} className="mt-0.5" />
                    <span>
                      Pošlji prošnjo za SMS soglasje vsem uvoženim s telefonom ({counts.withPhone} SMS).
                      <span className="block text-xs text-[var(--muted,#6f7c79)]">
                        Brez tega pacienti ne prejemajo SMS opomnikov, dokler soglasja ne zabeležite (ali pošljete) na kartoteki. Če
                        imate njihova soglasja že na papirju, prošnje ne pošiljajte.
                      </span>
                    </span>
                  </label>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || counts.new === 0}
                    onClick={() => void runImport()}
                    className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {busy ? 'Uvažam …' : `Uvozi ${counts.new} ${counts.new === 1 ? 'pacienta' : 'pacientov'}`}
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
