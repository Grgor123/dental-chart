import { useRef, useState } from 'react';
import type { LabOrder, StatementUploadResult, useLabOrder } from '../../hooks/useLabOrders';

// The statement for a custom-made device (MDR Annex XIII, migration 090) on an
// order. LAB: prepare the PDF → sign it in Acrobat Reader with the qualified
// SIGEN-CA certificate → upload; the app checks the signature and completes
// the order. PRACTICE: who signed, with which certificate, and the PDF.

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString('sl-SI', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Ljubljana' }) : '—';
}

function download(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

interface Props {
  order: LabOrder;
  api: ReturnType<typeof useLabOrder>;
  side: 'clinic' | 'lab';
}

export function StatementSection({ order, api, side }: Props) {
  const signed = order.statements.find((s) => s.verifiedAt);
  const pending = !signed ? order.statements.find((s) => !s.verifiedAt) : undefined;
  const working = order.status === 'accepted' || order.status === 'tryin';
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<StatementUploadResult | null>(null);
  const [sentText, setSentText] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Materials changed after the statement was prepared → prepare it again.
  const lastMaterial = order.materials.reduce<string | null>((m, x) => (!m || x.createdAt > m ? x.createdAt : m), null);
  const outdated = !!pending && !!lastMaterial && lastMaterial > pending.createdAt;

  async function openPdf(path: string, name: string) {
    const url = await api.statementUrl(path, name);
    if (url) download(url);
    else setError('Datoteke ni mogoče prenesti.');
  }

  if (signed) {
    return (
      <div className="flex flex-col gap-2 rounded border border-[#b9dccf] bg-[#e6f4ef] p-3 text-sm">
        <div className="font-semibold text-[var(--accent,#2e6e62)]">✓ Izjava za pripomoček po meri je podpisana</div>
        <div className="grid grid-cols-[130px_1fr] gap-x-2 gap-y-0.5 text-xs">
          <span className="text-[var(--ink-soft,#45524f)]">Podpisnik</span>
          <span className="font-semibold">{signed.signerName ?? '—'}</span>
          <span className="text-[var(--ink-soft,#45524f)]">Izdajatelj potrdila</span>
          <span>{signed.issuerName ?? '—'} (kvalificirano)</span>
          <span className="text-[var(--ink-soft,#45524f)]">Številka potrdila</span>
          <span className="font-mono">{signed.certSerial ?? '—'}</span>
          <span className="text-[var(--ink-soft,#45524f)]">Podpisano</span>
          <span>{when(signed.signedAt)}</span>
        </div>
        <div>
          <button
            type="button"
            onClick={() => openPdf(signed.signedPath!, `izjava-${order.number}-podpisana.pdf`)}
            className="rounded border border-[var(--accent,#2e6e62)] bg-white px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5]"
          >
            Prenesi podpisano izjavo (PDF)
          </button>
          {side === 'clinic' && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                setBusy('send');
                setError(null);
                setSentText(null);
                const r = await api.sendStatementToPatient();
                setBusy(null);
                if (r.error) setError(r.error);
                else setSentText(r.text ?? null);
              }}
              className="ml-2 rounded border border-[var(--accent,#2e6e62)] bg-white px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5] disabled:opacity-50"
            >
              {busy === 'send' ? 'Pošiljam …' : 'Pošlji pacientu po e-pošti'}
            </button>
          )}
        </div>
        {sentText && <p className="text-xs text-[var(--accent,#2e6e62)]">{sentText}</p>}
        {error && <p className="text-xs text-[var(--danger,#b3261e)]">{error}</p>}
      </div>
    );
  }

  if (side === 'clinic') {
    return working ? (
      <p className="rounded bg-[#f7faf9] px-3 py-2 text-xs text-[var(--ink-soft,#45524f)]">
        Izjavo za pripomoček po meri pripravi in s kvalificiranim potrdilom podpiše laboratorij, ko delo zaključi.
      </p>
    ) : null;
  }
  if (!working) return null;

  async function prepare() {
    setBusy('prepare');
    setError(null);
    setResult(null);
    const r = await api.prepareStatement();
    setBusy(null);
    if (r.error) setError(r.error);
    else if (r.url) download(r.url);
  }

  async function upload(file: File) {
    if (!pending) return;
    setBusy('upload');
    setError(null);
    setResult(null);
    const r = await api.uploadStatement(pending.id, file);
    setBusy(null);
    if (fileRef.current) fileRef.current.value = '';
    if (r.error) setError(r.error);
    else setResult(r);
  }

  return (
    <div className="flex flex-col gap-3 rounded border border-[var(--line,#ccd6d4)] p-3 text-sm">
      <div className="text-xs font-bold uppercase tracking-wide text-[var(--ink-soft,#45524f)]">Izjava za pripomoček po meri</div>
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm">
        <li>
          <button
            type="button"
            disabled={busy !== null || order.materials.length === 0}
            onClick={prepare}
            className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy === 'prepare' ? 'Pripravljam …' : pending ? 'Pripravi izjavo znova' : 'Pripravi izjavo (PDF)'}
          </button>
          {order.materials.length === 0 && <span className="ml-2 text-xs text-[var(--muted,#6f7c79)]">najprej vpišite materiale</span>}
          {pending && (
            <button
              type="button"
              onClick={() => openPdf(pending.unsignedPath, `izjava-${order.number}.pdf`)}
              className="ml-3 text-xs font-medium text-[var(--accent,#2e6e62)] hover:underline"
            >
              Prenesi pripravljeno izjavo
            </button>
          )}
          {outdated && <div className="mt-1 text-xs text-[#8a5a00]">Materiali so se spremenili — pripravite izjavo znova.</div>}
        </li>
        <li>
          Odprite jo v <strong>Adobe Acrobat Reader</strong>, kliknite <strong>okvir spodaj levo</strong>, izberite svoje potrdilo{' '}
          <strong>SIGEN-CA</strong>, podpišite in shranite.
        </li>
        <li>
          <label className={`inline-flex items-center gap-2 ${pending ? '' : 'opacity-50'}`}>
            <span className="rounded border border-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5]">
              {busy === 'upload' ? 'Preverjam podpis …' : 'Naloži podpisano izjavo'}
            </span>
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf,.pdf"
              disabled={!pending || busy !== null}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f);
              }}
              className="hidden"
            />
          </label>
          <div className="mt-1 text-xs text-[var(--muted,#6f7c79)]">Aplikacija preveri podpis; nato je nalog zaključen in ordinacija vidi izjavo.</div>
        </li>
      </ol>
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
      {result && !result.ok && (
        <div className="rounded bg-[#fdecea] px-3 py-2 text-sm text-[var(--danger,#b3261e)]">
          <div className="font-semibold">Izjava ni sprejeta:</div>
          <ul className="list-disc pl-5">
            {(result.problems ?? []).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          {result.signerName && (
            <div className="mt-1 text-xs">
              Podpisnik v datoteki: {result.signerName}
              {result.issuerName ? ` (${result.issuerName})` : ''}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
