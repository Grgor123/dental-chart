import { useMemo, useRef, useState } from 'react';
import type { Service } from '../../hooks/usePriceList';
import { codeKey } from '../../hooks/useWarehouse';
import { formatEur } from '../../../supabase/functions/_shared/invoice/render';

// Shared by the invoice draft and the predračun editor.
const CELL_INPUT =
  'w-full min-w-0 rounded border border-transparent bg-transparent px-1.5 py-1 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--line,#ccd6d4)] focus:border-[var(--accent,#2e6e62)] focus:bg-[var(--surface,#fff)] focus:outline-none';

/** An article for sale offered in the picker (Skladišče, migration 070). */
export interface PickerArticle {
  id: string;
  name: string;
  code: string | null;
  ean: string | null;
  /** Every code it's found by, normalised (codeKey — EAN, HIBC / GS1, extra codes). */
  keys: string[];
  priceEur: number | null;
  unit: string;
  onHand: number;
  /** "Zavod — ločen račun" when it belongs to another issuer than the draft's. */
  issuerNote: string | null;
}

type Entry = { kind: 'service'; service: Service } | { kind: 'article'; article: PickerArticle };

// The permanent last row: type a name or code, pick a price-list service
// (click, or arrows + Enter) and it becomes a line; the box clears for the next.
// `other` (invoice with several issuers, migrations 065/067): the OTHER
// issuers' items are listed below the draft's own, named with their issuer —
// picking one adds it; on issue it becomes a separate invoice of that issuer.
// `articles` (migration 070): Skladišče articles for sale, listed after the
// services; a scanned EAN (or an exact šifra) + Enter adds that article at once.
export function ServicePicker({
  services,
  onPick,
  other,
  articles,
  autoFocus = false,
}: {
  services: Service[];
  onPick: (service: Service) => void;
  other?: { services: Service[]; issuerName: (service: Service) => string; onPick: (service: Service) => void };
  articles?: { items: PickerArticle[]; onPick: (article: PickerArticle) => void };
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [notFound, setNotFound] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const entries = useMemo<Entry[]>(() => {
    const q = query.trim().toLowerCase();
    const active = services.filter((s) => s.isActive);
    const found = q ? active.filter((s) => s.name.toLowerCase().includes(q) || (s.code ?? '').toLowerCase().includes(q)) : active;
    const arts = (articles?.items ?? []).filter(
      (a) => !q || a.name.toLowerCase().includes(q) || (a.code ?? '').toLowerCase().includes(q) || (a.ean ?? '').includes(q),
    );
    return [
      ...found.slice(0, 8).map((service) => ({ kind: 'service' as const, service })),
      ...arts.slice(0, 8).map((article) => ({ kind: 'article' as const, article })),
    ];
  }, [services, articles, query]);

  const otherMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!other) return [];
    return other.services
      .filter((s) => s.isActive && (!q || s.name.toLowerCase().includes(q) || (s.code ?? '').toLowerCase().includes(q)))
      .slice(0, 6);
  }, [other, query]);

  // The other issuers' matches follow this issuer's in the keyboard order
  // (arrows / Enter), as they do in the list (code review round 9).
  function pickOther(s: Service) {
    if (!other) return;
    other.onPick(s);
    setQuery('');
    setOpen(false);
  }

  function reset() {
    setQuery('');
    setHighlight(0);
    setNotFound(null);
    inputRef.current?.focus();
  }

  function pick(entry: Entry) {
    if (entry.kind === 'service') onPick(entry.service);
    else articles?.onPick(entry.article);
    reset();
  }

  /** A scanned barcode (or a typed šifra) that names exactly one article. */
  function exactArticle(): PickerArticle | null {
    const q = query.trim();
    if (!q || !articles) return null;
    const key = codeKey(q);
    return articles.items.find((a) => (key && a.keys.includes(key)) || (a.code ?? '').toLowerCase() === q.toLowerCase()) ?? null;
  }

  const firstArticle = entries.findIndex((e) => e.kind === 'article');

  return (
    <div className="relative">
      <input
        ref={inputRef}
        autoFocus={autoFocus}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setHighlight(0);
          setNotFound(null);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHighlight((h) => Math.min(h + 1, entries.length + otherMatches.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHighlight((h) => Math.max(h - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const exact = exactArticle();
            if (exact) pick({ kind: 'article', article: exact });
            else if (entries[highlight]) pick(entries[highlight]);
            else if (otherMatches[highlight - entries.length]) pickOther(otherMatches[highlight - entries.length]);
            else if (query.trim()) setNotFound(query.trim());
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        placeholder={articles ? '+ Dodaj storitev ali izdelek (ime, šifra ali skeniraj EAN) …' : '+ Dodaj storitev iz cenika (ime ali šifra) …'}
        className={CELL_INPUT + ' placeholder:font-semibold placeholder:text-[var(--accent,#2e6e62)]'}
      />
      {notFound && (
        <p className="px-1.5 pt-1 text-xs text-[var(--danger,#b3261e)]">
          »{notFound}« ni med storitvami ne med artikli za prodajo (Skladišče → Artikli, »za prodajo«).
        </p>
      )}
      {open && (
        <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-80 overflow-y-auto rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] shadow-lg">
          {entries.length === 0 && otherMatches.length === 0 && (
            <li className="px-3 py-2 text-sm italic text-[var(--muted,#6f7c79)]">
              {services.length === 0 && !articles?.items.length ? 'Cenik je prazen — storitve dodajte v Nastavitve → Cenik.' : 'Ni zadetkov.'}
            </li>
          )}
          {entries.map((entry, i) => (
            <li key={entry.kind === 'service' ? entry.service.id : `a-${entry.article.id}`}>
              {i === firstArticle && (
                <div className="border-t border-[var(--line,#ccd6d4)] px-3 pb-1 pt-2 text-xs text-[var(--muted,#6f7c79)]">Izdelki (Skladišče):</div>
              )}
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(entry)}
                className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm ${
                  i === highlight ? 'bg-[#eef6f4]' : 'hover:bg-[#f7faf9]'
                }`}
              >
                {entry.kind === 'service' ? (
                  <>
                    <span>
                      {entry.service.code && <span className="mr-2 text-[var(--muted,#6f7c79)]">{entry.service.code}</span>}
                      {entry.service.name}
                    </span>
                    <span className="whitespace-nowrap text-[var(--ink-soft,#45524f)]">{formatEur(entry.service.priceEur)}</span>
                  </>
                ) : (
                  <>
                    <span>
                      {entry.article.code && <span className="mr-2 text-[var(--muted,#6f7c79)]">{entry.article.code}</span>}
                      {entry.article.name}
                      {entry.article.issuerNote && <span className="text-xs text-[var(--muted,#6f7c79)]"> — {entry.article.issuerNote}</span>}
                      <span className={`ml-2 text-xs ${entry.article.onHand > 0 ? 'text-[var(--muted,#6f7c79)]' : 'text-[#8a5a00]'}`}>
                        zaloga {String(entry.article.onHand).replace('.', ',')} {entry.article.unit}
                      </span>
                    </span>
                    <span className="whitespace-nowrap text-[var(--ink-soft,#45524f)]">
                      {entry.article.priceEur != null ? formatEur(entry.article.priceEur) : 'brez cene'}
                    </span>
                  </>
                )}
              </button>
            </li>
          ))}
          {other && otherMatches.length > 0 && (
            <>
              <li className="border-t border-[var(--line,#ccd6d4)] px-3 pb-1 pt-2 text-xs text-[var(--muted,#6f7c79)]">
                Drugi izdajatelji — ob izdaji nastane ločen račun:
              </li>
              {otherMatches.map((s, j) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pickOther(s)}
                    className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm ${
                      entries.length + j === highlight ? 'bg-[#eef6f4]' : 'hover:bg-[#f7faf9]'
                    }`}
                  >
                    <span>
                      {s.code && <span className="mr-2 text-[var(--muted,#6f7c79)]">{s.code}</span>}
                      {s.name} <span className="text-xs text-[var(--muted,#6f7c79)]">— {other.issuerName(s)}</span>
                    </span>
                    <span className="whitespace-nowrap">{formatEur(s.priceEur)}</span>
                  </button>
                </li>
              ))}
            </>
          )}
        </ul>
      )}
    </div>
  );
}
