import { useState } from 'react';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { createSaleDraft } from '../../hooks/useInvoices';
import { issuerLabel, type Issuer } from '../../hooks/useIssuers';

// "+ Prodaja" (Skladišče phase 2, migration 070): a quick sale without a
// patient — a draft of the issuer for "Končni kupec", opened in the invoice
// editor with the item search focused (scan EAN → quantity → payment → Izdaj
// in natisni). Several issuers that sell → pick one first.
export function SaleButton({
  issuers,
  onOpen,
  className,
}: {
  /** The issuers that can sell (have articles for sale). */
  issuers: Issuer[];
  onOpen: (invoiceId: string) => void;
  className?: string;
}) {
  const { practiceId } = usePracticeContext();
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start(issuerId: string) {
    setBusy(true);
    setError(null);
    const result = await createSaleDraft(practiceId, issuerId);
    setBusy(false);
    if (result.error || !result.id) {
      setError(result.error ?? 'Prodaje ni bilo mogoče začeti.');
      return;
    }
    setChoosing(false);
    onOpen(result.id);
  }

  const none = issuers.length === 0;
  return (
    <div className="relative">
      <button
        type="button"
        disabled={busy || none}
        title={none ? 'Ni artiklov za prodajo — v Skladišče → Artikli označite »za prodajo«.' : 'Hitra prodaja izdelkov brez pacienta'}
        onClick={() => (issuers.length === 1 ? void start(issuers[0].id) : setChoosing((c) => !c))}
        className={
          className ??
          'rounded-full border border-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-semibold text-[var(--accent,#2e6e62)] hover:bg-[#eaf4f1] disabled:opacity-40'
        }
      >
        + Prodaja
      </button>
      {choosing && (
        <div className="absolute right-0 top-full z-20 mt-2 flex w-[260px] flex-col gap-1 rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-2 shadow-lg">
          <span className="px-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">Kdo prodaja?</span>
          {issuers.map((i) => (
            <button
              key={i.id}
              type="button"
              disabled={busy}
              onClick={() => void start(i.id)}
              className="rounded px-2 py-1.5 text-left text-sm hover:bg-[#f7faf9]"
            >
              {issuerLabel(i)}
            </button>
          ))}
        </div>
      )}
      {error && <span className="absolute right-0 top-full mt-1 w-[260px] text-xs text-[var(--danger,#b3261e)]">{error}</span>}
    </div>
  );
}
