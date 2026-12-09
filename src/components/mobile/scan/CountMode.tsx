import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppNav } from '../../../contexts/AppNavContext';
import { parseUdi } from '../../../lib/udi';
import {
  createStockDocument,
  dateSl,
  decimalText,
  findArticleByCode,
  findPackagedByOtherCode,
  scanUdiMessage,
  formatQty,
  loadCountLines,
  loadWarehousePackages,
  parseDecimal,
  saveCountDraft,
  todayLjubljana,
  useStockDocuments,
  useWarehouses,
  type Article,
  type StockPackage,
  type useArticles,
} from '../../../hooks/useWarehouse';
import { issuerLabel, type Issuer } from '../../../hooks/useIssuers';
import { usePracticeContext } from '../../../contexts/PracticeContext';
import { Card, MessageCard, ScanControls, mobileInput, mobileLabel, primaryButton, type Message } from './parts';

// Skeniraj → "Inventura": counting by scanning, into the same count document
// as Skladišče → Inventura (CountEditor.tsx), same rules: an article kept by
// quantity counts +1 per scan (the number can be typed too), a packaged (UDI)
// article's packages are found one by one by LOT / SN / expiry. Blind, like
// the printed count sheet — the expected quantity isn't shown. NOT autosaved
// (Gregor 2026-12-08): kept only by "Shrani in zapri", and leaving with
// unsaved counts asks first; "Potrdi inventuro" (booking the differences) is
// done on the computer.

type ArticlesHook = ReturnType<typeof useArticles>;

interface CountState {
  documentId: string | null;
  warehouseId: string;
  docDate: string;
  note: string;
}

export function CountMode({ issuers, articlesHook }: { issuers: Issuer[]; articlesHook: ArticlesHook }) {
  const [issuerId, setIssuerId] = useState<string | null>(null);
  const issuer = issuers.find((i) => i.id === issuerId) ?? issuers.find((i) => i.isDefault) ?? issuers[0] ?? null;
  const { warehouses } = useWarehouses();
  const issuerWarehouses = warehouses.filter((w) => w.issuerId === issuer?.id && !w.archived);
  const docs = useStockDocuments(issuer?.id ?? null);
  const inProgress = docs.documents.filter((d) => d.kind === 'inventory' && d.status === 'draft');
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [session, setSession] = useState<CountState | null>(null);
  const [message, setMessage] = useState<Message | null>(null);

  if (!issuer) return <p className="text-sm text-[var(--muted,#6f7c79)]">Ni izdajatelja.</p>;
  if (session) {
    return (
      <CountSession
        key={session.documentId ?? 'new'}
        issuer={issuer}
        articlesHook={articlesHook}
        initial={session}
        warehouseName={warehouses.find((w) => w.id === session.warehouseId)?.name ?? ''}
        onDone={(text) => {
          setSession(null);
          docs.reload();
          setMessage(text ? { text, tone: 'ok' } : null);
        }}
      />
    );
  }
  const chosen = warehouseId && issuerWarehouses.some((w) => w.id === warehouseId) ? warehouseId : (issuerWarehouses[0]?.id ?? null);

  return (
    <div className="flex flex-col gap-3">
      <MessageCard message={message} />
      {issuers.length > 1 && (
        <label className={mobileLabel}>
          Izdajatelj
          <select value={issuer.id} onChange={(e) => setIssuerId(e.target.value)} className={mobileInput}>
            {issuers.map((i) => (
              <option key={i.id} value={i.id}>
                {issuerLabel(i)}
              </option>
            ))}
          </select>
        </label>
      )}
      {inProgress.length > 0 && (
        <Card title="Inventura v teku">
          {inProgress.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => setSession({ documentId: d.id, warehouseId: d.warehouseId, docDate: d.docDate, note: d.note ?? '' })}
              className={primaryButton}
            >
              Nadaljuj — {warehouses.find((w) => w.id === d.warehouseId)?.name ?? 'skladišče'}, {dateSl(d.docDate)}
            </button>
          ))}
        </Card>
      )}
      {inProgress.length > 0 ? (
        <p className="px-1 text-xs text-[var(--muted,#6f7c79)]">
          Nove inventure ni mogoče začeti, dokler ta ni dokončana — nadaljujte jo zgoraj; potrdite ali izbrišite jo na računalniku (Skladišče →
          Inventura).
        </p>
      ) : (
        <Card title="Nova inventura">
          {issuerWarehouses.length > 1 && (
            <label className={mobileLabel}>
              Skladišče
              <select value={chosen ?? ''} onChange={(e) => setWarehouseId(e.target.value)} className={mobileInput}>
                {issuerWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            disabled={!chosen}
            onClick={() => chosen && setSession({ documentId: null, warehouseId: chosen, docDate: todayLjubljana(), note: '' })}
            className={primaryButton}
          >
            Začni inventuro
          </button>
        </Card>
      )}
    </div>
  );
}

function CountSession({
  issuer,
  articlesHook,
  initial,
  warehouseName,
  onDone,
}: {
  issuer: Issuer;
  articlesHook: ArticlesHook;
  initial: CountState;
  warehouseName: string;
  onDone: (message: string | null) => void;
}) {
  const { practiceId } = usePracticeContext();
  const [documentId, setDocumentId] = useState(initial.documentId);
  const [counts, setCounts] = useState<Map<string, number>>(new Map());
  const [found, setFound] = useState<Map<string, Set<string>>>(new Map());
  const [packages, setPackages] = useState<Map<string, StockPackage[]>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [order, setOrder] = useState<string[]>([]); // counted articles, last scanned first
  const [current, setCurrent] = useState<string | null>(null);
  const [qtyText, setQtyText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const stateRef = useRef({ counts, found });
  stateRef.current = { counts, found };

  const articleById = useMemo(() => new Map(articlesHook.articles.map((a) => [a.id, a])), [articlesHook.articles]);
  const issuerArticles = useMemo(() => articlesHook.articles.filter((a) => a.issuerId === issuer.id && !a.archived), [articlesHook.articles, issuer.id]);

  useEffect(() => {
    if (articlesHook.loading) return;
    let cancelled = false;
    void Promise.all([loadWarehousePackages(initial.warehouseId), initial.documentId ? loadCountLines(initial.documentId) : Promise.resolve([])]).then(
      ([p, lines]) => {
        if (cancelled) return;
        setPackages(p);
        const c = new Map<string, number>();
        const f = new Map<string, Set<string>>();
        for (const l of lines) {
          if (l.itemId) f.set(l.articleId, new Set([...(f.get(l.articleId) ?? []), l.itemId]));
          else if (articleById.get(l.articleId)?.productCode) f.set(l.articleId, f.get(l.articleId) ?? new Set());
          else c.set(l.articleId, l.counted ?? 0);
        }
        setCounts(c);
        setFound(f);
        setOrder([...new Set([...c.keys(), ...f.keys()])]);
        setLoaded(true);
      }
    );
    return () => {
      cancelled = true;
    };
    // Loaded once the articles are there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articlesHook.loading]);

  async function save(): Promise<boolean> {
    setSaving(true);
    let id = documentId;
    if (!id) {
      const created = await createStockDocument(practiceId, issuer.id, initial.warehouseId, 'inventory');
      if (created.error || !created.id) {
        setSaving(false);
        setMessage({ text: created.error ?? 'Inventure ni mogoče shraniti.', tone: 'error' });
        return false;
      }
      id = created.id;
      setDocumentId(id);
    }
    const { counts: c, found: f } = stateRef.current;
    const lines: { articleId: string; itemId: string | null; counted: number | null }[] = [];
    for (const [articleId, set] of f) {
      lines.push({ articleId, itemId: null, counted: set.size });
      for (const itemId of set) lines.push({ articleId, itemId, counted: null });
    }
    for (const [articleId, n] of c) lines.push({ articleId, itemId: null, counted: Math.max(0, n) });
    const r = await saveCountDraft(id, { warehouseId: initial.warehouseId, docDate: initial.docDate, note: initial.note }, lines);
    setSaving(false);
    if (r.error) {
      setMessage({ text: r.error, tone: 'error' });
      return false;
    }
    setDirty(false);
    return true;
  }

  // Not autosaved (Gregor 2026-12-08, like Prevzem): the count is kept only by
  // "Shrani in zapri"; leaving with unsaved counts asks first.
  const { setLeaveGuard } = useAppNav();
  useEffect(() => {
    if (!dirty) return;
    setLeaveGuard?.(() => true);
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => {
      setLeaveGuard?.(null);
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty, setLeaveGuard]);

  function touch(articleId: string) {
    setOrder((o) => [articleId, ...o.filter((x) => x !== articleId)]);
    setCurrent(articleId);
    setDirty(true);
  }

  function setCount(articleId: string, n: number) {
    setCounts((m) => new Map(m).set(articleId, Math.max(0, n)));
    setQtyText(decimalText(Math.max(0, n)));
    touch(articleId);
  }

  function handleScan(text: string) {
    const scan = parseUdi(text);
    if (scan) {
      const packaged = issuerArticles.find((a) => a.codeType === scan.codeType && a.productCode === scan.productCode);
      if (packaged) {
        const already = found.get(packaged.id) ?? new Set<string>();
        const match = (packages.get(packaged.id) ?? []).find(
          (p) =>
            !already.has(p.id) && (!scan.lot || p.lot === scan.lot) && (!scan.serial || p.serial === scan.serial) && (!scan.expiry || p.expiryDate === scan.expiry)
        );
        if (match) {
          setFound((m) => new Map(m).set(packaged.id, new Set([...already, match.id])));
          touch(packaged.id);
          setMessage({ text: `✓ ${packaged.name}: paket LOT ${match.lot ?? '—'} (${already.size + 1} najdenih)`, tone: 'ok' });
        } else {
          setMessage({
            text: `${packaged.name}${scan.lot ? ` LOT ${scan.lot}` : ''}: tega paketa ni v evidenci zaloge (ali je že preštet). Če je res tu, ga vnesite s prevzemom.`,
            tone: 'warn',
          });
        }
        return;
      }
    }
    const article = findArticleByCode(issuerArticles, text);
    if (article) {
      const next = (counts.get(article.id) ?? 0) + 1;
      setCount(article.id, next);
      setMessage({ text: `✓ ${article.name}: ${formatQty(next)} ${article.unit}`, tone: 'ok' });
      return;
    }
    const byOtherCode = findPackagedByOtherCode(issuerArticles, text);
    if (byOtherCode) {
      setMessage({ text: scanUdiMessage(byOtherCode), tone: 'warn' });
      return;
    }
    setMessage({ text: scan || /^\d{8,14}$/.test(text.replace(/\s/g, '')) ? 'Te kode ni med artikli tega izdajatelja.' : 'To ni koda UDI ali EAN.', tone: 'error' });
  }

  const currentArticle: Article | undefined = current ? articleById.get(current) : undefined;
  const countedLabel = (a: Article) => (a.productCode ? `${found.get(a.id)?.size ?? 0} paketov` : `${formatQty(counts.get(a.id) ?? 0)} ${a.unit}`);

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <div className="text-base font-semibold text-[var(--ink,#1c2624)]">Inventura{documentId ? ' (v teku)' : ''}</div>
        <div className="text-xs text-[var(--muted,#6f7c79)]">
          {issuerLabel(issuer)} · {warehouseName} · {dateSl(initial.docDate)}
        </div>
      </Card>
      <ScanControls onScan={handleScan} continuous disabled={!loaded} label="Skeniraj za štetje" status={<MessageCard message={message} />} />
      <MessageCard message={message} />
      {currentArticle && !currentArticle.productCode && (
        <Card title={currentArticle.name}>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setCount(currentArticle.id, (counts.get(currentArticle.id) ?? 0) - 1)} className="h-11 w-11 rounded-full border border-[var(--line,#ccd6d4)] text-xl">
              −
            </button>
            <input
              value={qtyText}
              inputMode="decimal"
              onChange={(e) => {
                setQtyText(e.target.value);
                const v = parseDecimal(e.target.value);
                if (v !== null && v >= 0) {
                  setCounts((m) => new Map(m).set(currentArticle.id, v));
                  setDirty(true);
                }
              }}
              className={`${mobileInput} w-24 text-center text-xl font-semibold`}
            />
            <button type="button" onClick={() => setCount(currentArticle.id, (counts.get(currentArticle.id) ?? 0) + 1)} className="h-11 w-11 rounded-full border border-[var(--line,#ccd6d4)] text-xl">
              +
            </button>
            <span className="text-sm text-[var(--muted,#6f7c79)]">{currentArticle.unit}</span>
          </div>
          <p className="text-xs text-[var(--muted,#6f7c79)]">Vsako skeniranje doda 1 — ali vpišite število, če jih je več v škatli.</p>
        </Card>
      )}
      <Card title={`Prešteto (${order.length})`}>
        {order.length === 0 ? (
          <p className="text-sm italic text-[var(--muted,#6f7c79)]">{loaded ? 'Še nič.' : 'Nalagam …'}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-[#e3e8e7]">
            {order.map((id) => {
              const a = articleById.get(id);
              if (!a) return null;
              return (
                <li key={id}>
                  <button
                    type="button"
                    onClick={() => {
                      setCurrent(id);
                      setQtyText(decimalText(counts.get(id) ?? 0));
                    }}
                    className="flex w-full items-center justify-between gap-2 py-2 text-left"
                  >
                    <span className="min-w-0 truncate text-sm text-[var(--ink,#1c2624)]">{a.name}</span>
                    <span className="flex-none text-sm font-semibold text-[var(--ink,#1c2624)]">{countedLabel(a)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <p className="px-1 text-xs text-[var(--muted,#6f7c79)]">
        {saving ? 'Shranjujem …' : dirty ? 'Ni shranjeno — shranite z »Shrani in zapri«.' : documentId ? 'Shranjeno.' : ''} Šteje se le to, kar preštejete. »Potrdi
        inventuro« (knjiženje razlik) naredite na računalniku: Skladišče → Inventura.
      </p>
      <button
        type="button"
        disabled={saving || !loaded}
        onClick={async () => {
          if (!dirty && !documentId) {
            onDone(null);
            return;
          }
          if (dirty && !(await save())) return;
          onDone(`✓ Inventura je shranjena (${order.length} artiklov) — potrdite jo na računalniku.`);
        }}
        className={primaryButton}
      >
        Shrani in zapri
      </button>
    </div>
  );
}
