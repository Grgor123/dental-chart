import { supabase } from '../../lib/supabase';
import { usePatientLabDevices } from '../../hooks/useLabOrders';

// The patient record → Materiali tab (MDR): custom-made devices from dental
// labs that were fitted on this patient (migration 090) — with the lab, the
// teeth, the lab's materials (LOT / CE) and the signed statement.

function date(iso: string): string {
  return new Date(iso).toLocaleDateString('sl-SI', { timeZone: 'Europe/Ljubljana' });
}

async function openStatement(path: string, number: string) {
  const { data } = await supabase.storage.from('lab-orders').createSignedUrl(path, 300, { download: `izjava-${number}-podpisana.pdf` });
  if (!data?.signedUrl) return;
  const a = document.createElement('a');
  a.href = data.signedUrl;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function PatientLabDevices({ patientId }: { patientId: string }) {
  const { devices, error } = usePatientLabDevices(patientId);
  if (error) return <p className="text-xs text-[var(--danger,#b3261e)]">Pripomočkov iz laboratorija ni mogoče naložiti: {error}</p>;
  if (devices.length === 0) return null;
  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="text-xs font-bold uppercase tracking-wide text-[var(--ink-soft,#45524f)]">Pripomočki po meri (laboratorij)</div>
      {devices.map((d) => (
        <div key={d.orderId} className="rounded border border-[var(--line,#ccd6d4)] p-2.5 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-semibold">
              {d.work.join(', ') || 'Pripomoček po meri'}
              {d.teeth.length > 0 && <span className="font-normal text-[var(--ink-soft,#45524f)]"> · zob {d.teeth.join(', ')}</span>}
            </span>
            <span className="text-xs text-[var(--muted,#6f7c79)]">
              vstavljeno {date(d.fittedAt)} · {d.labName ?? '—'} · {d.number}
            </span>
          </div>
          {d.materials.length > 0 && (
            <div className="mt-1 text-xs text-[var(--ink-soft,#45524f)]">
              {d.materials.map((m, i) => (
                <span key={i}>
                  {i > 0 && ' · '}
                  {m.name}
                  {m.ceMark ? ` (${m.ceMark})` : ''} — LOT <strong>{m.lot ?? '—'}</strong>
                </span>
              ))}
            </div>
          )}
          {d.statement && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-[var(--accent,#2e6e62)]">
                ✓ Izjava podpisana: {d.statement.signerName ?? '—'} ({d.statement.issuerName ?? '—'})
              </span>
              <button type="button" onClick={() => openStatement(d.statement!.signedPath, d.number)} className="font-medium text-[var(--accent,#2e6e62)] hover:underline">
                Prenesi izjavo
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
