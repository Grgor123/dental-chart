import { useMemo, useState } from 'react';
import { parseUdi, type ParsedUdi } from '../../../lib/udi';
import { addArticleCode, articleCodeList, canAttachToPackaged, findArticleByCode, formatQty, loadArticleBalances, scanCodeOf, useWarehouses, type Article } from '../../../hooks/useWarehouse';
import { formatDateSl, isExpired, isoInDays, useMaterialSettings, type MaterialItem } from '../../../hooks/useMaterials';
import { useRooms } from '../../../hooks/useRooms';
import { issuerLabel, type Issuer } from '../../../hooks/useIssuers';
import { usePracticeContext } from '../../../contexts/PracticeContext';
import { Card, MessageCard, ScanControls, mobileInput, mobileLabel, packagesLabel, type Message } from './parts';
import { NewArticleCard, type ArticlesHook, type NewArticleRequest } from './ReceiptMode';

// Skeniraj → "Poglej artikel": scan any box → what it is, its LOT / expiry,
// how much is in stock and where it's open. An unknown code shows everything
// read from it and can be named as a new article here (Gregor, 2026-12-03) —
// the same card as Prevzem; stock comes only with a receipt.

interface Result {
  article: Article;
  scan: ParsedUdi | null;
  balances: { warehouseId: string; quantity: number }[] | null;
}

export function LookupMode({
  articlesHook,
  issuers,
  stockItems,
  mdrEnabled,
}: {
  articlesHook: ArticlesHook;
  issuers: Issuer[];
  stockItems: MaterialItem[];
  mdrEnabled: boolean;
}) {
  const articles = articlesHook.articles;
  const { practiceId } = usePracticeContext();
  const [newArticle, setNewArticle] = useState<NewArticleRequest | null>(null);
  const [issuerId, setIssuerId] = useState<string | null>(null);
  const issuer = issuers.find((i) => i.id === issuerId) ?? issuers.find((i) => i.isDefault) ?? issuers[0] ?? null;
  const { warehouses } = useWarehouses();
  const { rooms } = useRooms();
  const warnDays = useMaterialSettings().settings.warnDays;
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState<Message | null>(null);

  async function handleScan(text: string) {
    setMessage(null);
    setNewArticle(null);
    const scan = parseUdi(text);
    const article =
      (scan && articles.find((a) => a.codeType === scan.codeType && a.productCode === scan.productCode && !a.archived)) ||
      findArticleByCode(articles, text, true);
    if (!article) {
      setResult(null);
      const digits = text.replace(/\s/g, '');
      if (scan) setNewArticle({ scan, ean: null });
      else if (/^\d{8,14}$/.test(digits)) setNewArticle({ scan: null, ean: digits });
      else setMessage({ text: `To ni koda UDI ali EAN: ${text.slice(0, 80)}`, tone: 'error' });
      return;
    }
    await show(article, scan);
  }

  async function show(article: Article, scan: ParsedUdi | null) {
    const balances = article.productCode ? null : await loadArticleBalances(article.id);
    // Package details only when the scanned code IS this article's UDI (not its EAN).
    const ownUdi = !!scan && !!article.productCode && scan.codeType === article.codeType && scan.productCode === article.productCode;
    setResult({ article, scan: ownUdi ? scan : null, balances });
  }

  const packages = useMemo(
    () => (result?.article.productCode ? stockItems.filter((i) => i.productId === result.article.id) : []),
    [result, stockItems]
  );
  const inStock = packages.filter((p) => p.status === 'in_stock');
  const open = packages.filter((p) => p.status === 'open');
  const scan = result?.scan ?? null;
  const sameLot = scan ? inStock.filter((p) => p.lot === scan.lot) : [];
  const earlier = scan?.expiry ? inStock.filter((p) => p.expiryDate && p.expiryDate < scan.expiry! && !isExpired(p.expiryDate)) : [];
  const expiryTone = (d: string | null) =>
    !d ? '' : isExpired(d) ? 'font-semibold text-[var(--danger,#b3261e)]' : d <= isoInDays(warnDays) ? 'font-semibold text-[#b26a00]' : '';
  const roomName = (id: string | null) => rooms.find((r) => r.id === id)?.name ?? (id ? 'neznana ordinacija' : 'brez ordinacije');
  const warehouseName = (id: string) => warehouses.find((w) => w.id === id)?.name ?? 'skladišče';
  const total = result?.balances?.reduce((s, b) => s + b.quantity, 0) ?? inStock.length;
  const belowMin = result?.article.minStock != null && total < result.article.minStock;

  return (
    <div className="flex flex-col gap-3">
      <ScanControls onScan={(t) => void handleScan(t)} />
      <MessageCard message={message} />
      {newArticle && issuer && (
        <NewArticleCard
          key={newArticle.scan?.raw ?? newArticle.ean ?? ''}
          request={newArticle}
          mdrEnabled={mdrEnabled}
          detailed
          saveLabel="Dodaj artikel"
          cancelLabel="Prekliči"
          existing={articles.filter((a) => a.issuerId === issuer.id && !a.archived && (!a.productCode || canAttachToPackaged(newArticle.scan)))}
          extra={
            <>
              <p className="text-sm text-[var(--ink,#1c2624)]">Te kode še ni med artikli. Dodajte jo — na zalogo pride s prevzemom.</p>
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
            </>
          }
          onCancel={() => setNewArticle(null)}
          onAttach={async (article) => {
            const r = await addArticleCode(practiceId, article.id, newArticle.scan?.raw ?? newArticle.ean ?? '');
            if (r.error) return r.error;
            articlesHook.reload();
            setNewArticle(null);
            setMessage({ text: `✓ Koda dodana artiklu ${article.name}.`, tone: 'ok' });
            await show(article, null);
            return null;
          }}
          onCreate={async ({ name, byQuantity, trackMdr, singleUse }) => {
            const fields = { name, unit: 'kos', forSale: !newArticle.scan, consumable: !!newArticle.scan, trackMdr, singleUse };
            const r =
              newArticle.scan && !byQuantity
                ? await articlesHook.createFromScan(issuer.id, newArticle.scan.codeType, newArticle.scan.productCode, fields)
                : await articlesHook.create(
                    issuer.id,
                    newArticle.scan
                      ? { ...fields, trackMdr: false, singleUse: false, scanCode: scanCodeOf(newArticle.scan) }
                      : { ...fields, ean: newArticle.ean, trackMdr: false, singleUse: false }
                  );
            if (r.error || !r.article) return r.error ?? 'Artikla ni mogoče shraniti.';
            const scan = byQuantity ? null : newArticle.scan;
            setNewArticle(null);
            setMessage({ text: `✓ Artikel ${r.article.name} je dodan. Na zalogo pride s prevzemom.`, tone: 'ok' });
            await show(r.article, scan);
            return null;
          }}
        />
      )}
      {result && (
        <Card>
          <div className="text-lg font-semibold text-[var(--ink,#1c2624)]">{result.article.name}</div>
          <div className="text-xs text-[var(--muted,#6f7c79)]">
            {[result.article.sku, articleCodeList(result.article)[0], result.article.location ? `lokacija ${result.article.location}` : null]
              .filter(Boolean)
              .join(' · ')}
            {issuers.length > 1 && ` · ${issuerLabel(issuers.find((i) => i.id === result.article.issuerId))}`}
          </div>
          {scan && (
            <div className="rounded-lg bg-[var(--bg,#eef2f1)] px-3 py-2 text-sm text-[var(--ink,#1c2624)]">
              Ta paket: LOT <strong>{scan.lot ?? '—'}</strong>
              {scan.serial && <>, SN {scan.serial}</>}
              {scan.expiry && (
                <>
                  , rok <span className={expiryTone(scan.expiry)}>{formatDateSl(scan.expiry)}</span>
                  {isExpired(scan.expiry) && <strong className="text-[var(--danger,#b3261e)]"> — potekel, ne uporabljajte</strong>}
                </>
              )}
            </div>
          )}
          {result.article.productCode ? (
            <>
              <div className="text-sm text-[var(--ink,#1c2624)]">
                Na zalogi: <strong>{packagesLabel(inStock.length)}</strong>
                {scan && inStock.length > 0 && ` (od tega ta LOT: ${sameLot.length})`}
                {belowMin && <span className="font-semibold text-[var(--danger,#b3261e)]"> — pod minimalno zalogo ({formatQty(result.article.minStock)})</span>}
              </div>
              {earlier.length > 0 && (
                <p className="rounded-lg bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">
                  Na zalogi je {packagesLabel(earlier.length)} s krajšim rokom (najprej {formatDateSl(earlier.map((p) => p.expiryDate!).sort()[0])}) —
                  porabite najprej te.
                </p>
              )}
              {open.length > 0 && (
                <div className="text-sm text-[var(--ink-soft,#45524f)]">
                  Odprto:
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {open.map((p) => (
                      <li key={p.id}>
                        {roomName(p.roomId)} — LOT {p.lot ?? '—'}
                        {p.expiryDate && (
                          <>
                            , rok <span className={expiryTone(p.expiryDate)}>{formatDateSl(p.expiryDate)}</span>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {inStock.length > 0 && (
                <div className="text-sm text-[var(--ink-soft,#45524f)]">
                  Na zalogi po rokih:
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {[...new Map(inStock.map((p) => [`${p.lot}|${p.expiryDate}`, p])).values()].map((p) => (
                      <li key={`${p.lot}|${p.expiryDate}`}>
                        LOT {p.lot ?? '—'}
                        {p.expiryDate && (
                          <>
                            , rok <span className={expiryTone(p.expiryDate)}>{formatDateSl(p.expiryDate)}</span>
                          </>
                        )}{' '}
                        — {inStock.filter((x) => x.lot === p.lot && x.expiryDate === p.expiryDate).length}×
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <div className="text-sm text-[var(--ink,#1c2624)]">
              Na zalogi: <strong>{formatQty(total)} {result.article.unit}</strong>
              {belowMin && <span className="font-semibold text-[var(--danger,#b3261e)]"> — pod minimalno zalogo ({formatQty(result.article.minStock)})</span>}
              {result.balances && result.balances.length > 1 && (
                <ul className="mt-1 text-[var(--ink-soft,#45524f)]">
                  {result.balances.map((b) => (
                    <li key={b.warehouseId}>
                      {warehouseName(b.warehouseId)}: {formatQty(b.quantity)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
