import { useMemo, useState } from 'react';
import { usePatients, type PatientListItem } from '../../../hooks/usePatients';
import { useAppointmentsForDay } from '../../../hooks/useAppointments';
import { useOpenVisit } from '../../../hooks/useOpenVisit';
import { usePatientMaterials } from '../../../hooks/useMaterials';
import { toDateIso } from '../../../lib/workingHours';
import { MaterialsPanel } from '../../materials/MaterialsPanel';
import { Card, ScanControls, mobileInput, mobileLabel, secondaryButton } from './parts';

// Skeniraj → "Na pacienta" (MDR): pick the patient (today's appointments
// first, or search), type the teeth, then the patient record's own Materiali
// tab (MaterialsPanel) — the open packages of MDR-tracked products in the
// ordinacija (tap = used in this visit), scanning opens + records, a
// single-use product (implant …) is used up. Recorded on the patient's open
// visit — the same one the chart on the computer works in (useOpenVisit), so
// it's locked once that visit is signed.

const VALID_TEETH = new Set<string>([
  ...[1, 2, 3, 4].flatMap((q) => [1, 2, 3, 4, 5, 6, 7, 8].map((t) => `${q}${t}`)),
  ...[5, 6, 7, 8].flatMap((q) => [1, 2, 3, 4, 5].map((t) => `${q}${t}`)),
]);

function patientLabel(p: { firstName: string; lastName: string }): string {
  return `${p.lastName} ${p.firstName}`;
}

export function PatientMode() {
  const { patients } = usePatients();
  const [patient, setPatient] = useState<PatientListItem | null>(null);
  const [query, setQuery] = useState('');
  const today = useAppointmentsForDay(toDateIso(new Date()));
  const todays = today.appointments.filter((a) => a.status !== 'cancelled' && a.status !== 'no_show');
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return patients.filter((p) => `${p.lastName} ${p.firstName}`.toLowerCase().includes(q) || `${p.firstName} ${p.lastName}`.toLowerCase().includes(q)).slice(0, 10);
  }, [patients, query]);

  if (patient) return <PatientMaterials patient={patient} onChange={() => setPatient(null)} />;

  return (
    <div className="flex flex-col gap-3">
      <Card title="Danes naročeni">
        {todays.length === 0 ? (
          <p className="text-sm italic text-[var(--muted,#6f7c79)]">{today.loading ? 'Nalagam …' : 'Danes ni terminov.'}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-[#e3e8e7]">
            {todays.map((a) => {
              const p = patients.find((x) => x.patientId === a.patientId);
              const start = new Date(a.startsAt);
              return (
                <li key={a.id}>
                  <button
                    type="button"
                    disabled={!p}
                    onClick={() => p && setPatient(p)}
                    className="flex w-full items-center gap-3 py-2.5 text-left active:bg-[var(--bg,#eef2f1)]"
                  >
                    <span className="w-12 flex-none text-sm text-[var(--muted,#6f7c79)]">
                      {String(start.getHours()).padStart(2, '0')}:{String(start.getMinutes()).padStart(2, '0')}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-base text-[var(--ink,#1c2624)]">
                      {a.patientLastName} {a.patientFirstName}
                    </span>
                    {a.service && <span className="max-w-[40%] truncate text-xs text-[var(--muted,#6f7c79)]">{a.service}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <Card title="Drug pacient">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ime ali priimek …" className={mobileInput} />
        {matches.length > 0 && (
          <ul className="flex flex-col divide-y divide-[#e3e8e7]">
            {matches.map((p) => (
              <li key={p.patientId}>
                <button type="button" onClick={() => setPatient(p)} className="flex w-full flex-col py-2.5 text-left active:bg-[var(--bg,#eef2f1)]">
                  <span className="text-base text-[var(--ink,#1c2624)]">{patientLabel(p)}</span>
                  {p.dob && <span className="text-xs text-[var(--muted,#6f7c79)]">roj. {p.dob.split('-').reverse().join('. ')}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function PatientMaterials({ patient, onChange }: { patient: PatientListItem; onChange: () => void }) {
  const visit = useOpenVisit(patient.patientId);
  const materials = usePatientMaterials(patient.patientId);
  const [teeth, setTeeth] = useState<string[]>([]);
  const [teethText, setTeethText] = useState('');

  function addTeeth(text: string) {
    const found = (text.match(/\d{2}/g) ?? []).filter((t) => VALID_TEETH.has(t));
    if (found.length) setTeeth((list) => [...new Set([...list, ...found])].sort());
    setTeethText('');
  }

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-lg font-semibold text-[var(--ink,#1c2624)]">{patientLabel(patient)}</div>
            {patient.dob && <div className="text-xs text-[var(--muted,#6f7c79)]">roj. {patient.dob.split('-').reverse().join('. ')}</div>}
          </div>
          <button type="button" onClick={onChange} className={secondaryButton}>
            Drug pacient
          </button>
        </div>
        <label className={mobileLabel}>
          Zobje (neobvezno)
          <div className="flex gap-2">
            <input
              value={teethText}
              inputMode="numeric"
              onChange={(e) => setTeethText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTeeth(teethText);
                }
              }}
              onBlur={() => teethText.trim() && addTeeth(teethText)}
              placeholder="npr. 36 37"
              className={`${mobileInput} min-w-0 flex-1`}
            />
            <button type="button" onClick={() => addTeeth(teethText)} className={secondaryButton}>
              Dodaj
            </button>
          </div>
        </label>
        {teeth.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {teeth.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTeeth((list) => list.filter((x) => x !== t))}
                className="rounded-full bg-[var(--accent,#2e6e62)]/10 px-3 py-1 text-sm font-medium text-[var(--accent,#2e6e62)]"
              >
                {t} ✕
              </button>
            ))}
          </div>
        )}
      </Card>
      {visit.error && <p className="text-sm text-[var(--danger,#b3261e)]">Obiska ni mogoče odpreti: {visit.error}</p>}
      <Card>
        <MaterialsPanel
          visitId={visit.visitId}
          selectedTeeth={teeth}
          usages={materials.usages}
          visitDates={{}}
          addUsageFromItem={materials.addUsageFromItem}
          removeUsage={materials.removeUsage}
          setUsageTeeth={materials.setUsageTeeth}
          loadError={materials.error}
          renderScan={(onScan, disabled) => <ScanControls onScan={onScan} disabled={disabled} label="Skeniraj paket ali implantat" />}
        />
      </Card>
    </div>
  );
}
