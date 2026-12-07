import { useRef, useState } from 'react';
import { isDeliveryNoteCode, joinDeliveryNote, parseDeliveryNoteCode, type DeliveryNote, type DeliveryNoteLine, type DeliveryNotePart } from '../../lib/deliveryNoteCode';
import {
  dateSl,
  formatQty,
  loadSupplierArticleCodes,
  saveSupplierArticleCode,
  type Article,
  type useArticles,
  type useSuppliers,
} from '../../hooks/useWarehouse';

// Prevzem from a supplier's delivery note code (migration 081, Gregor
// 2026-12-07 — Dentalversender). Scanning the DataMatrix (both halves of a
// long note) fills the delivery note number, the supplier (by our customer
// number with them) and one line per delivered article with quantity, LOT,
// expiry and serial. The supplier's article number is matched to our article
// the first time by hand and remembered (supplier_article_codes). Shared by
// the phone (ReceiptMode) and the computer (ReceiptEditor).

type Tone = 'ok' | 'warn' | 'error';

export interface DeliveryNoteContext {
  practiceId: string | null;
  issuerId: string;
  articlesHook: ReturnType<typeof useArticles>;
  suppliersHook: ReturnType<typeof useSuppliers>;
  supplierId: string | null;
  setSupplierId: (id: string) => void;
  deliveryNoteNumber: string;
  setDeliveryNoteNumber: (value: string) => void;
  /** Adds the delivered quantity of an article (with its LOT / expiry / SN). */
  addLine: (article: Article, line: DeliveryNoteLine) => Promise<void>;
  notify: (text: string, tone: Tone) => void;
}

export type DeliveryNotePending =
  | { kind: 'supplier'; note: DeliveryNote }
  | { kind: 'article'; note: DeliveryNote; supplierId: string; queue: DeliveryNoteLine[]; total: number };

export function useDeliveryNoteReader(context: DeliveryNoteContext) {
  const ctx = useRef(context);
  ctx.current = context;
  const parts = useRef<DeliveryNotePart[]>([]);
  const done = useRef(new Set<string>());
  const [pending, setPending] = useState<DeliveryNotePending | null>(null);
  const [busy, setBusy] = useState(false);

  /** Handles a scan if it is a delivery note code; false otherwise. */
  function handle(text: string): boolean {
    if (!isDeliveryNoteCode(text)) return false;
    const c = ctx.current;
    const part = parseDeliveryNoteCode(text);
    if (!part) {
      c.notify('Kode dobavnice ni mogoče prebrati — poskusite znova.', 'error');
      return true;
    }
    if (done.current.has(part.id)) {
      c.notify('Ta dobavnica je že prebrana na tem prevzemu.', 'warn');
      return true;
    }
    if (parts.current[0] && parts.current[0].id !== part.id) parts.current = [];
    if (!parts.current.some((p) => p.part === part.part)) parts.current = [...parts.current, part];
    const note = joinDeliveryNote(parts.current);
    if (!note) {
      const got = parts.current.map((p) => p.part).sort((a, b) => a - b);
      c.notify(
        `Dobavnica: prebrana koda ${got.join(', ')} od ${part.total} — skenirajte še ${part.total - got.length === 1 ? 'drugo kodo' : 'ostale kode'} (na naslednji strani dobavnice).`,
        'warn',
      );
      return true;
    }
    parts.current = [];
    if (pending) {
      c.notify('Najprej dokončajte prejšnjo dobavnico spodaj.', 'warn');
      return true;
    }
    const bySupplier = note.customerNumber
      ? c.suppliersHook.suppliers.find((s) => !s.archived && s.customerNumber === note.customerNumber)
      : undefined;
    if (bySupplier) {
      if (c.supplierId && c.supplierId !== bySupplier.id) {
        const chosen = c.suppliersHook.suppliers.find((s) => s.id === c.supplierId)?.name ?? 'drug dobavitelj';
        c.notify(`Dobavnica je od dobavitelja ${bySupplier.name}, na tem prevzemu pa je izbran ${chosen}.`, 'error');
        return true;
      }
      void apply(note, bySupplier.id);
    } else if (!note.customerNumber && c.supplierId) {
      void apply(note, c.supplierId);
    } else {
      setPending({ kind: 'supplier', note });
    }
    return true;
  }

  /** The supplier picked for a note whose customer number we didn't know yet. */
  async function chooseSupplier(supplierId: string) {
    if (pending?.kind !== 'supplier') return;
    const c = ctx.current;
    const note = pending.note;
    setBusy(true);
    if (note.customerNumber) {
      const r = await c.suppliersHook.update(supplierId, { customerNumber: note.customerNumber });
      if (r.error) {
        setBusy(false);
        c.notify(r.error, 'error');
        return;
      }
    }
    setPending(null);
    setBusy(false);
    await apply(note, supplierId);
  }

  async function apply(note: DeliveryNote, supplierId: string) {
    const c = ctx.current;
    setBusy(true);
    if (c.supplierId !== supplierId) c.setSupplierId(supplierId);
    if (note.deliveryNote) {
      const current = c.deliveryNoteNumber.trim();
      if (!current) c.setDeliveryNoteNumber(note.deliveryNote);
      else if (!current.split(/[,\s]+/).includes(note.deliveryNote)) c.setDeliveryNoteNumber(`${current}, ${note.deliveryNote}`);
    }
    const { codes, error } = await loadSupplierArticleCodes(supplierId);
    if (error) {
      setBusy(false);
      c.notify(error, 'error');
      return;
    }
    done.current.add(note.id);
    const queue: DeliveryNoteLine[] = [];
    let added = 0;
    for (const line of note.lines) {
      const articleId = codes.get(line.supplierCode);
      const article = articleId ? c.articlesHook.articles.find((a) => a.id === articleId && !a.archived && a.issuerId === c.issuerId) : undefined;
      if (article) {
        await ctx.current.addLine(article, line);
        added++;
      } else queue.push(line);
    }
    setBusy(false);
    const head = `Dobavnica ${note.deliveryNote ?? ''}`.trim();
    if (queue.length) {
      setPending({ kind: 'article', note, supplierId, queue, total: queue.length });
      c.notify(
        `${head}: ${added ? `dodanih ${added} vrstic, ` : ''}${queue.length} ${queue.length === 1 ? 'artikla' : 'artiklov'} še ne poznam — izberite ${queue.length === 1 ? 'ga' : 'jih'} spodaj (prvič, nato si jih zapomnim).`,
        'warn',
      );
    } else {
      c.notify(`✓ ${head}: dodanih ${added} vrstic. Preverite količine in cene.`, 'ok');
    }
  }

  function next(state: Extract<DeliveryNotePending, { kind: 'article' }>) {
    const queue = state.queue.slice(1);
    if (queue.length) setPending({ ...state, queue });
    else {
      setPending(null);
      ctx.current.notify(`✓ Dobavnica ${state.note.deliveryNote ?? ''} je prebrana. Preverite količine in cene.`, 'ok');
    }
  }

  /** The current unknown line is this article of ours — remembered for the supplier. */
  async function pickArticle(article: Article): Promise<string | null> {
    if (pending?.kind !== 'article') return null;
    const c = ctx.current;
    const line = pending.queue[0];
    const r = await saveSupplierArticleCode(c.practiceId, pending.supplierId, line.supplierCode, article.id);
    if (r.error) return r.error;
    await c.addLine(article, line);
    next(pending);
    return null;
  }

  /** The current unknown line as a new article (kept by quantity). */
  async function createArticle(name: string): Promise<string | null> {
    if (pending?.kind !== 'article') return null;
    const c = ctx.current;
    const r = await c.articlesHook.create(c.issuerId, { name, unit: 'kos', forSale: false, consumable: true, trackMdr: false, singleUse: false });
    if (r.error || !r.article) return r.error ?? 'Artikla ni mogoče shraniti.';
    return pickArticle(r.article);
  }

  function skip() {
    if (pending?.kind === 'article') next(pending);
    else setPending(null);
  }

  return { handle, pending, busy, chooseSupplier, pickArticle, createArticle, skip };
}

export type DeliveryNoteReader = ReturnType<typeof useDeliveryNoteReader>;

export function deliveryLineText(line: DeliveryNoteLine): string {
  return [
    `${formatQty(line.quantity)}×`,
    line.lot ? `LOT ${line.lot}` : null,
    line.expiry ? `rok ${dateSl(line.expiry)}` : null,
    line.serial ? `SN ${line.serial}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The question for an unknown supplier / article of a scanned delivery note. */
export function DeliveryNoteCard({
  reader,
  articles,
  suppliers,
  inputClass,
  primaryClass,
  secondaryClass,
}: {
  reader: DeliveryNoteReader;
  /** The issuer's active articles. */
  articles: Article[];
  suppliers: { id: string; name: string; archived: boolean }[];
  inputClass: string;
  primaryClass: string;
  secondaryClass: string;
}) {
  const pending = reader.pending;
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!pending) return null;

  const frame = 'flex flex-col gap-2 rounded-xl border-2 border-[var(--accent,#2e6e62)] bg-white p-3';
  if (pending.kind === 'supplier') {
    return (
      <div className={frame}>
        <div className="text-sm font-semibold text-[var(--ink,#1c2624)]">Dobavnica {pending.note.deliveryNote ?? ''} — od katerega dobavitelja je?</div>
        <p className="text-xs text-[var(--ink-soft,#45524f)]">
          {pending.note.customerNumber
            ? `Na kodi je naša številka kupca ${pending.note.customerNumber}. Izberite dobavitelja — naslednjič ga prepoznam sam.`
            : 'Izberite dobavitelja.'}
        </p>
        <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inputClass}>
          <option value="">— izberite —</option>
          {suppliers
            .filter((s) => !s.archived)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </select>
        <p className="text-xs text-[var(--muted,#6f7c79)]">Novega dobavitelja najprej dodajte zgoraj (»+ Nov dobavitelj«).</p>
        <div className="flex gap-2">
          <button type="button" disabled={!supplierId || reader.busy} onClick={() => void reader.chooseSupplier(supplierId)} className={`${primaryClass} flex-1`}>
            Nadaljuj
          </button>
          <button type="button" onClick={reader.skip} className={secondaryClass}>
            Prekliči
          </button>
        </div>
      </div>
    );
  }

  const line = pending.queue[0];
  const index = pending.total - pending.queue.length + 1;
  const q = query.trim().toLowerCase();
  const matches = q.length >= 2 ? articles.filter((a) => `${a.sku ?? ''} ${a.name}`.toLowerCase().includes(q)).slice(0, 8) : [];
  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    const e = await action();
    setBusy(false);
    setError(e);
    if (!e) {
      setQuery('');
      setName('');
    }
  };

  return (
    <div className={frame}>
      <div className="text-sm font-semibold text-[var(--ink,#1c2624)]">
        Dobavnica {pending.note.deliveryNote ?? ''} — neznan artikel {pending.total > 1 ? `${index} od ${pending.total}` : ''}
      </div>
      <div className="rounded-lg bg-[var(--bg,#eef2f1)] px-3 py-2 text-sm">
        Št. artikla dobavitelja <strong className="font-mono">{line.supplierCode}</strong>
        <div className="text-xs text-[var(--ink-soft,#45524f)]">{deliveryLineText(line)}</div>
        <div className="text-xs text-[var(--muted,#6f7c79)]">Naziv je na dobavnici ob tej številki (MatNr).</div>
      </div>
      <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
        Artikel, ki ga že imate
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Naziv ali šifra …" className={inputClass} autoFocus />
      </label>
      {matches.map((a) => (
        <button
          key={a.id}
          type="button"
          disabled={busy}
          onClick={() => void run(() => reader.pickArticle(a))}
          className="rounded-lg px-2 py-1.5 text-left text-sm text-[var(--ink,#1c2624)] hover:bg-[var(--bg,#eef2f1)] active:bg-[var(--bg,#eef2f1)]"
        >
          {a.name}
          {a.sku && <span className="text-xs text-[var(--muted,#6f7c79)]"> · {a.sku}</span>}
          <span className="text-xs text-[var(--accent,#2e6e62)]"> — to je ta</span>
        </button>
      ))}
      <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
        Ali nov artikel — naziv
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="npr. Oxygenal 6 1 l" className={inputClass} />
      </label>
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !name.trim()} onClick={() => void run(() => reader.createArticle(name.trim()))} className={`${primaryClass} flex-1`}>
          Dodaj nov artikel
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError(null);
            reader.skip();
          }}
          className={secondaryClass}
        >
          Preskoči
        </button>
      </div>
    </div>
  );
}
