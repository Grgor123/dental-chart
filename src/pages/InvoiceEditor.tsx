import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppNavShell } from '../components/ui/AppNavShell';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { usePracticeContext } from '../contexts/PracticeContext';
import { usePriceList, type Service } from '../hooks/usePriceList';
import { invoiceSettingsComplete, settingsToIssuer, useInvoiceSettings, type InvoiceSettings } from '../hooks/useInvoiceSettings';
import { issuerLabel, useIssuers } from '../hooks/useIssuers';
import {
  ANONYMOUS_BUYER_NAME,
  INVOICE_STATE_META,
  invoiceState,
  newLineKey,
  useInvoice,
  type DraftFields,
  type InvoiceLineDraft,
} from '../hooks/useInvoices';
import { useSaleArticles } from '../hooks/useWarehouse';
import { isBookable, useTherapists } from '../hooks/useTherapists';
import { printHtml } from '../lib/printInvoice';
import { loadPagedScript } from '../lib/pagedScript';
import { InvoicePreview, type RenderPreview } from '../components/invoices/InvoicePreview';
import { fursQrSvg, upnQrSvg } from '../lib/upnQr';
import { fiscalizeInvoice, useFurs } from '../hooks/useFurs';
import { formatIban, paymentReference, upnQrPayload } from '../../supabase/functions/_shared/invoice/payment';
import { InvoiceEmailDialog } from '../components/invoices/InvoiceEmailDialog';
import { useEmailTemplates } from '../hooks/useEmailTemplates';
import { useZzzsSetting } from '../hooks/useZzzs';
import { useChartBilling } from '../hooks/useChartBilling';
import { useAftercareTopics } from '../hooks/useAftercareTopics';
import { renderAftercarePrintHtml } from '../lib/aftercarePrint';
import { logPatientAccess } from '../hooks/useAuditLog';
import type { AftercareSendResult } from '../hooks/useInvoices';
import { ChartBillingDialog, type ChartBillingPick } from '../components/invoices/ChartBillingDialog';
import { ServicePicker, type PickerArticle } from '../components/invoices/ServicePicker';
import { PlanItemsDialog } from '../components/invoices/PlanItemsDialog';
import type { AcceptedPlanItem } from '../hooks/useTreatmentPlans';
import { effectiveChartLink, workItemKey } from '../lib/chartBilling';
import { fillTemplateText } from '../../supabase/functions/_shared/email/templates';
import { TEMPLATE_DEFS, type TemplateKey, type TemplateVars } from '../../supabase/functions/_shared/email/templateDefs';
import { invoiceHtmlToPdfBase64 } from '../lib/invoicePdf';
import {
  formatDateSl,
  materialLabel,
  useInvoiceMaterialCandidates,
  type InvoiceMaterialCandidate,
  type MaterialUsage,
} from '../hooks/useMaterials';
import type { InvoiceMaterial } from '../hooks/useInvoices';
import type { InvoiceBuyer } from '../../supabase/functions/_shared/invoice/render';
import { invoiceTotal, invoiceVat, lineTotal, vatBreakdown } from '../../supabase/functions/_shared/invoice/calc';
import {
  PAYMENT_METHOD_LABELS,
  formatDate,
  formatDateTime,
  formatEur,
  renderInvoiceHtml,
  upnQrInputFor,
  type InvoiceDocument,
  type PaymentMethod,
} from '../../supabase/functions/_shared/invoice/render';

// One invoice — a draft is edited here (lines picked from the price list),
// then issued: issue_invoice() (supabase/migrations/023_add_invoicing.sql)
// gives it its gapless FURS-shaped number and freezes it. An issued invoice
// is read-only: print (A4 or thermal roll), mark a bank transfer paid, or
// cancel it with a credit note (storno). A full page rather than a modal — a
// multi-line invoice is too cramped in one.

interface InvoiceEditorProps {
  invoiceId: string;
  /** Where "back" goes — the patient record or the Računi list. */
  onBack: () => void;
  backLabel: string;
  /** Opened from a patient record: also offer the Računi list. */
  onBackToInvoices?: () => void;
  /** Opens another invoice (the credit note after a storno, or its original). */
  onOpenInvoice: (invoiceId: string) => void;
  onSignOut: () => void;
  onNavigateHome: () => void;
  onNavigateCalendar: () => void;
  onNavigateStoritve: () => void;
  onNavigateEmail: () => void;
  /** Opens Nastavitve on the "Izdajatelji" tab. */
  onNavigateInvoiceSettings: () => void;
  /** Opens Nastavitve on the "Moj profil" tab (the user's tax number for FURS). */
  onNavigateProfileSettings: () => void;
  onNavigateSettings: () => void;
  onNavigateInvoices: () => void;
  /** Opened with "+ Prodaja" (migration 070): a quick sale of articles. */
  sale?: boolean;
}

const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'card', 'transfer'];

// The preview frame: from below the "Predogled (A4)" row to the bottom of the
// window (the top menu, back links and that row take ~205px; min. 560px); the
// A4 sheet inside is scaled to fit it (render.ts), so a one-page invoice is
// seen whole without any scrollbar.
const PREVIEW_HEIGHT = 'h-[max(560px,calc(100vh-223px))]';

const CELL_INPUT =
  'w-full min-w-0 rounded border border-transparent bg-transparent px-1.5 py-1 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--line,#ccd6d4)] focus:border-[var(--accent,#2e6e62)] focus:bg-[var(--surface,#fff)] focus:outline-none';

const EMPTY_PAYER: InvoiceBuyer = { name: '', address: '', postalCode: '', city: '', taxNumber: '' };

const PAYER_INPUT = 'rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm';

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function printFormatLabel(format: 'a4' | 'receipt'): string {
  return format === 'a4' ? 'A4' : 'na trak';
}

function vatLabel(rate: number): string {
  return rate === 0 ? 'oproščeno' : `${String(rate).replace('.', ',')} %`;
}

function toInvoiceMaterial(u: MaterialUsage): InvoiceMaterial {
  return {
    usageId: u.id,
    name: materialLabel(u),
    code: u.productCode,
    lot: u.lot,
    serial: u.serial,
    expiry: u.expiryDate,
    teeth: u.teeth,
  };
}

function sameDraft(a: { fields: DraftFields; lines: InvoiceLineDraft[] }, b: { fields: DraftFields; lines: InvoiceLineDraft[] }) {
  const strip = (lines: InvoiceLineDraft[]) => lines.map(({ key: _key, ...rest }) => rest);
  return JSON.stringify(a.fields) === JSON.stringify(b.fields) && JSON.stringify(strip(a.lines)) === JSON.stringify(strip(b.lines));
}

export function InvoiceEditor(props: InvoiceEditorProps) {
  const { invoiceId, onBack, backLabel, onOpenInvoice } = props;
  const { practiceName } = usePracticeContext();
  const { invoice, loading, error, reload, saveDraft, deleteDraft, issueBill, setPaid, setTherapist, cancel, sendByEmail, sendAftercare } = useInvoice(invoiceId);
  const { therapists } = useTherapists();
  const [therapistError, setTherapistError] = useState<string | null>(null);
  const [therapistId, setTherapistId] = useState<string | null>(null);
  // FURS davčno potrjevanje: on once the premise is registered (Nastavitve →
  // Podatki za račune); cash/card invoices then go to FURS right after issuing.
  const furs = useFurs();
  const [emailOpen, setEmailOpen] = useState(false);
  const { overrides: templateOverrides } = useEmailTemplates();
  // The issuer's details (migration 065); the practice's settings row only as
  // a fallback before that migration.
  const legacySettings = useInvoiceSettings();
  const issuersHook = useIssuers();
  const { reload: reloadLegacySettings } = legacySettings;
  const { reload: reloadIssuers } = issuersHook;

  // Settings may be changed in another browser tab (e.g. the roll width) —
  // pick them up when this one comes back into focus.
  useEffect(() => {
    const onFocus = () => {
      void reloadLegacySettings();
      void reloadIssuers();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reloadLegacySettings, reloadIssuers]);
  const { services: allServices, links, setServiceLink } = usePriceList();
  // Articles for sale (Skladišče, migration 070): picked like price-list items;
  // issuing takes them out of the issuer's stock.
  const saleArticles = useSaleArticles();
  const { reload: reloadSaleArticles } = saleArticles;
  useEffect(() => {
    window.addEventListener('focus', reloadSaleArticles);
    return () => window.removeEventListener('focus', reloadSaleArticles);
  }, [reloadSaleArticles]);
  const articleById = useMemo(() => new Map(saleArticles.articles.map((a) => [a.id, a])), [saleArticles.articles]);
  // "Dodaj iz karte" (migration 033): chart work → performed services → lines.
  const zzzsSetting = useZzzsSetting();
  const [chartOpen, setChartOpen] = useState(false);
  // "Dodaj iz predračuna" (migration 061).
  const [planItemsOpen, setPlanItemsOpen] = useState(false);
  const chart = useChartBilling(invoice?.patientId ?? null, chartOpen);
  // Perio is billed by extent (how many teeth), so its price is checked by hand.
  const perioServiceIds = useMemo(
    () =>
      new Set(
        allServices.filter((s) => effectiveChartLink(s.id, s.zzzsCode, links, zzzsSetting.enabled)?.trigger === 'perio').map((s) => s.id),
      ),
    [allServices, links, zzzsSetting.enabled],
  );

  const [fields, setFields] = useState<DraftFields>({
    issuerId: null,
    serviceDate: todayIso(),
    paymentMethod: 'cash',
    note: '',
    payer: EMPTY_PAYER,
    aftercareTopicIds: null,
    materials: null,
  });

  // The invoice's issuer: chosen on a draft, fixed once issued.
  const issuerId = (invoice?.status === 'draft' ? fields.issuerId : null) ?? invoice?.issuerId ?? null;
  const issuer = issuersHook.issuers.find((i) => i.id === issuerId) ?? (issuerId ? null : issuersHook.defaultIssuer);
  const settings = issuer?.details ?? legacySettings.settings;
  const settingsLoading = legacySettings.loading || issuersHook.loading;
  const liveIssuer = useMemo(() => settingsToIssuer(settings), [settings]);
  const multiIssuer = issuersHook.active.length > 1;
  const allowedMethods = issuer?.paymentMethods ?? PAYMENT_METHODS;
  // Only this issuer's price-list items can go on its invoice.
  // This issuer's price-list items; the other issuers' items may go on the
  // same draft too — issuing then makes one invoice per issuer (migration 067).
  const services = useMemo(() => allServices.filter((s) => !issuer || !s.issuerId || s.issuerId === issuer.id), [allServices, issuer]);
  const [lines, setLines] = useState<InvoiceLineDraft[]>([]);
  const planItemsOnInvoice = useMemo(
    () => new Set(lines.map((l) => l.treatmentPlanItemId).filter((id): id is string => !!id)),
    [lines]
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'issue' | 'delete' | 'cancel' | null>(null);
  // Which invoice of the bill the preview shows ('main' = this one, else a sibling key).
  const [previewTab, setPreviewTab] = useState<string>('main');
  // Payment method per other issuer when the bill is split (issuer id → method).
  const [billMethods, setBillMethods] = useState<Record<string, PaymentMethod>>({});
  const [issueAndPrint, setIssueAndPrint] = useState(false);
  const [printWhenIssued, setPrintWhenIssued] = useState(false);

  // Aftercare instructions (migration 034): topics ticked automatically from
  // the categories of the lines' services, until changed by hand (then
  // fields.aftercareTopicIds holds the explicit choice).
  const aftercare = useAftercareTopics();
  const [aftercareNotice, setAftercareNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const activeTopics = useMemo(() => aftercare.topics.filter((t) => t.isActive), [aftercare.topics]);
  const autoTopicIds = useMemo(() => {
    const categoryIds = new Set(
      lines.map((l) => services.find((s) => s.id === l.serviceId)?.categoryId).filter((id): id is string => !!id)
    );
    return activeTopics.filter((t) => t.categoryIds.some((c) => categoryIds.has(c))).map((t) => t.id);
  }, [lines, services, activeTopics]);
  const tickedTopicIds = fields.aftercareTopicIds ?? autoTopicIds;

  // Materials used (MDR, migration 063): those from the visits the chart lines
  // come from or on the service date are ticked automatically, until changed
  // by hand (then fields.materials holds the explicit choice).
  const materialCandidates = useInvoiceMaterialCandidates(
    invoice?.patientId ?? null,
    lines.map((l) => l.performedServiceId).filter((id): id is string => !!id),
    fields.serviceDate,
    !!invoice && invoice.status === 'draft' && invoice.kind === 'invoice',
  );
  const autoMaterials = useMemo(
    () => materialCandidates.candidates.filter((c) => c.auto).map(toInvoiceMaterial),
    [materialCandidates.candidates],
  );
  const tickedMaterials = fields.materials ?? autoMaterials;

  function toggleMaterial(candidate: InvoiceMaterialCandidate) {
    const ticked = tickedMaterials.some((m) => m.usageId === candidate.id);
    setFields({
      ...fields,
      materials: ticked ? tickedMaterials.filter((m) => m.usageId !== candidate.id) : [...tickedMaterials, toInvoiceMaterial(candidate)],
    });
  }

  function toggleTopic(id: string) {
    const next = tickedTopicIds.includes(id) ? tickedTopicIds.filter((t) => t !== id) : [...tickedTopicIds, id];
    setFields({ ...fields, aftercareTopicIds: next });
  }

  function describeAftercareResult(result: AftercareSendResult): { kind: 'ok' | 'error'; text: string } | null {
    if (result.status === 'sent') return { kind: 'ok', text: `Navodila po posegu so poslana na ${result.to}.` };
    if (result.status === 'failed') return { kind: 'error', text: `Navodil ni bilo mogoče poslati: ${result.error ?? 'neznana napaka'}` };
    switch (result.reason) {
      case 'no_email':
        return { kind: 'error', text: 'Pacient nima e-poštnega naslova — navodila natisnite.' };
      case 'opted_out':
        return { kind: 'error', text: 'Pacient je odjavljen od e-poštnih obvestil — navodila natisnite.' };
      case 'disabled':
        return { kind: 'error', text: 'Pošiljanje navodil ob izdaji je izklopljeno (E-pošta → Navodila po posegu) — navodila natisnite ali jih pošljite ročno.' };
      case 'already_sent':
        return { kind: 'ok', text: 'Navodila so bila že poslana.' };
      default:
        return null;
    }
  }

  async function handleSendAftercare() {
    setBusy(true);
    setAftercareNotice(null);
    const result = await sendAftercare(false);
    setBusy(false);
    setAftercareNotice(describeAftercareResult(result));
  }

  function handlePrintAftercare() {
    if (!invoice) return;
    const ids = invoice.status === 'draft' ? tickedTopicIds : (invoice.aftercareTopicIds ?? []);
    const topics = aftercare.topics.filter((t) => ids.includes(t.id));
    if (topics.length === 0) return;
    if (invoice.patientId) void logPatientAccess(invoice.patientId, 'print', { document: 'navodila' });
    const [y, m, d] = invoice.serviceDate.split('-');
    const issuer = liveIssuer;
    printHtml(
      renderAftercarePrintHtml({
        practiceName: issuer.legalName || practiceName || '',
        practiceLines: [issuer.address, [issuer.postalCode, issuer.city].filter(Boolean).join(' '), issuer.phone, issuer.email],
        patientName: invoice.patientBuyer?.name || invoice.buyer.name,
        date: `${Number(d)}. ${Number(m)}. ${y}`,
        topics: topics.map((t) => ({ title: t.title, body: t.body })),
      })
    );
  }


  // Reset the local draft to what's stored whenever the invoice (re)loads.
  useEffect(() => {
    if (!invoice) return;
    setFields({
      issuerId: invoice.issuerId,
      serviceDate: invoice.serviceDate,
      paymentMethod: invoice.paymentMethod,
      note: invoice.note,
      payer: invoice.buyer,
      aftercareTopicIds: invoice.aftercareTopicIds,
      materials: invoice.materials,
    });
    setLines(invoice.lines);
    setTherapistId(invoice.therapistId);
  }, [invoice]);

  const isDraft = invoice?.status === 'draft';

  // The draft's lines per issuer — more than one group = several invoices on issue.
  const billGroups = useMemo(() => {
    if (!isDraft || invoice?.kind !== 'invoice') return [];
    const groups = new Map<string, InvoiceLineDraft[]>();
    for (const line of lines) {
      const id = (line.articleId ? articleById.get(line.articleId)?.issuerId : allServices.find((s) => s.id === line.serviceId)?.issuerId) ?? issuerId;
      if (!id) continue;
      groups.set(id, [...(groups.get(id) ?? []), line]);
    }
    // The draft's own issuer first.
    return [...groups.entries()]
      .map(([id, groupLines]) => ({ issuerId: id, lines: groupLines }))
      .sort((a, b) => (a.issuerId === issuerId ? -1 : b.issuerId === issuerId ? 1 : 0));
  }, [isDraft, invoice?.kind, lines, allServices, articleById, issuerId]);
  const splitBill = billGroups.length > 1;

  // Every line belongs to one OTHER issuer (e.g. only the zavod's article on
  // the s.p.'s draft): issuing makes it that issuer's invoice anyway, so the
  // draft becomes that issuer's now — its header in the preview, its payment
  // methods, its FURS rules (code review round 9).
  useEffect(() => {
    if (!isDraft || billGroups.length !== 1 || billGroups[0].issuerId === issuerId) return;
    const other = issuersHook.issuers.find((i) => i.id === billGroups[0].issuerId);
    if (!other) return;
    setFields((f) => ({
      ...f,
      issuerId: other.id,
      paymentMethod: other.paymentMethods.includes(f.paymentMethod) ? f.paymentMethod : other.defaultPaymentMethod,
    }));
  }, [isDraft, billGroups, issuerId, issuersHook.issuers]);

  // A draft whose payment method this issuer doesn't accept (e.g. after the
  // settings changed) switches to the issuer's default.
  useEffect(() => {
    if (isDraft && invoice?.kind === 'invoice' && issuer && !issuer.paymentMethods.includes(fields.paymentMethod)) {
      setFields((f) => ({ ...f, paymentMethod: issuer.defaultPaymentMethod }));
    }
  }, [isDraft, invoice?.kind, issuer, fields.paymentMethod]);

  const dirty =
    !!invoice &&
    isDraft &&
    !sameDraft(
      { fields, lines },
      {
        fields: {
          issuerId: invoice.issuerId,
          serviceDate: invoice.serviceDate,
          paymentMethod: invoice.paymentMethod,
          note: invoice.note,
          payer: invoice.buyer,
          aftercareTopicIds: invoice.aftercareTopicIds,
          materials: invoice.materials,
        },
        lines: invoice.lines,
      }
    );

  /** The buyer an issuer's invoice will show: "Končni kupec" for an issuer that
      issues without names (migration 070), unless a company with a tax number. */
  const buyerFor = useCallback(
    (forIssuerId: string | null, payer: InvoiceBuyer): InvoiceBuyer => {
      const anonymous = issuersHook.issuers.find((i) => i.id === forIssuerId)?.anonymousBuyer;
      return anonymous && !payer.taxNumber.trim() ? { ...EMPTY_PAYER, name: ANONYMOUS_BUYER_NAME } : payer;
    },
    [issuersHook.issuers],
  );

  const doc: InvoiceDocument | null = useMemo(() => {
    if (!invoice) return null;
    return {
      status: invoice.status,
      kind: invoice.kind,
      number: invoice.number,
      originalNumber: invoice.originalNumber,
      issuedAt: invoice.issuedAt,
      serviceDate: isDraft ? fields.serviceDate : invoice.serviceDate,
      dueDate: invoice.dueDate,
      paymentMethod: isDraft ? fields.paymentMethod : invoice.paymentMethod,
      paidAt: invoice.paidAt,
      cancelled: !!invoice.cancelledAt,
      // The issue-time snapshot, but always the CURRENT logo (it isn't
      // snapshotted — see migration 024).
      // The issue-time snapshot for everything with legal weight (name, tax
      // numbers, IBAN …); logo, footer and contact lines are presentation and
      // always come from the current settings.
      issuer: {
        ...settingsToIssuer(invoice.issuerSnapshot ?? settings),
        logoDataUrl: liveIssuer.logoDataUrl,
        footerNote: liveIssuer.footerNote,
        phone: liveIssuer.phone,
        email: liveIssuer.email,
        website: liveIssuer.website,
      },
      buyer: isDraft && invoice.kind === 'invoice' ? buyerFor(issuerId, fields.payer) : isDraft ? fields.payer : invoice.buyer,
      // A split draft previews its own issuer's invoice; the others are listed beside the totals.
      lines: isDraft ? (splitBill ? (billGroups[0]?.lines ?? []) : lines) : invoice.lines,
      note: (isDraft ? fields.note : invoice.note) || null,
      fiscal: invoice.furs?.zoi ? { zoi: invoice.furs.zoi, eor: invoice.furs.eor } : null,
      materials: isDraft ? tickedMaterials : invoice.materials,
    };
  }, [invoice, isDraft, fields, lines, settings, liveIssuer, tickedMaterials, buyerFor, issuerId, splitBill, billGroups]);

  // The bill's other invoices (migration 067) as documents: on a split draft
  // the other issuers' future invoices, on an issued one its siblings. Shown,
  // printed and emailed together with this one.
  const otherDocs = useMemo(() => {
    if (!invoice) return [];
    const issuerDetails = (id: string | null) => issuersHook.issuers.find((i) => i.id === id)?.details ?? settings;
    // Legal details from the issue-time snapshot, presentation from the current settings.
    const present = (snapshot: InvoiceSettings | null, id: string | null) => {
      const live = settingsToIssuer(issuerDetails(id));
      return {
        ...settingsToIssuer(snapshot ?? issuerDetails(id)),
        logoDataUrl: live.logoDataUrl,
        footerNote: live.footerNote,
        phone: live.phone,
        email: live.email,
        website: live.website,
      };
    };
    if (isDraft) {
      return billGroups.slice(1).map((g) => ({
        key: g.issuerId,
        invoiceId: null as string | null,
        issuerId: g.issuerId,
        fursQrValue: null as string | null,
        doc: {
          status: 'draft',
          kind: 'invoice',
          number: null,
          originalNumber: null,
          issuedAt: null,
          serviceDate: fields.serviceDate,
          dueDate: null,
          paymentMethod: methodFor(g.issuerId),
          paidAt: null,
          cancelled: false,
          issuer: present(null, g.issuerId),
          buyer: buyerFor(g.issuerId, fields.payer),
          lines: g.lines,
          note: fields.note || null,
          fiscal: null,
          materials: null,
        } as InvoiceDocument,
      }));
    }
    return invoice.billSiblings.map((b) => ({
      key: b.id,
      invoiceId: b.id as string | null,
      issuerId: b.issuerId as string,
      fursQrValue: b.furs?.qr ?? null,
      doc: {
        status: b.status,
        kind: b.kind,
        number: b.number,
        originalNumber: null,
        issuedAt: b.issuedAt,
        serviceDate: b.serviceDate,
        dueDate: b.dueDate,
        paymentMethod: b.paymentMethod,
        paidAt: b.paidAt,
        cancelled: !!b.cancelledAt,
        issuer: present(b.issuerSnapshot, b.issuerId),
        buyer: b.buyer,
        lines: b.lines,
        note: b.note || null,
        fiscal: b.furs?.zoi ? { zoi: b.furs.zoi, eor: b.furs.eor } : null,
        materials: null,
      } as InvoiceDocument,
    }));
    // methodFor reads billMethods/fields/issuers, all listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice, isDraft, billGroups, billMethods, fields, issuersHook.issuers, settings]);

  /** The QR codes of one document (UPN for an unpaid transfer, FURS once confirmed). */
  function qrsFor(document: InvoiceDocument, fursValue: string | null) {
    const upnInput = upnQrInputFor(document);
    return { upnQrSvg: upnInput ? upnQrSvg(upnQrPayload(upnInput)) : null, fursQrSvg: fursValue ? fursQrSvg(fursValue) : null };
  }

  // The FURS QR code of a fiscally verified invoice (null otherwise).
  const fursQr = useMemo(() => (invoice?.furs?.qr ? fursQrSvg(invoice.furs.qr) : null), [invoice]);

  // UPN QR for an unpaid bank-transfer invoice (null otherwise).
  const qrSvg = useMemo(() => {
    const input = doc ? upnQrInputFor(doc) : null;
    return input ? upnQrSvg(upnQrPayload(input)) : null;
  }, [doc]);

  // Paged.js (real A4 sheets, repeated header/footer, page numbers) — loaded
  // once per session; until it arrives the preview shows the plain layout.
  const [pagedScript, setPagedScript] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadPagedScript()
      .then((src) => {
        if (!cancelled) setPagedScript(src);
      })
      .catch(() => {
        // Plain single-flow layout stays as the fallback.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Without a preview id: the attachment preview in the email window.
  const liveHtml = useMemo(
    () => (doc ? renderInvoiceHtml(doc, { format: 'a4' }, { upnQrSvg: qrSvg, fursQrSvg: fursQr, pagedScript: pagedScript ?? undefined }) : ''),
    [doc, qrSvg, fursQr, pagedScript]
  );
  // The live preview (InvoicePreview: renders each update behind the visible
  // one and swaps it in once its pages are laid out).
  const renderPreview = useCallback<RenderPreview>(
    ({ previewId, paged }) =>
      doc
        ? renderInvoiceHtml(doc, { format: 'a4' }, { upnQrSvg: qrSvg, fursQrSvg: fursQr, pagedScript: paged ? (pagedScript ?? undefined) : undefined, previewId })
        : '',
    [doc, qrSvg, fursQr, pagedScript]
  );

  async function run(action: () => Promise<{ error?: string }>) {
    setBusy(true);
    setActionError(null);
    const result = await action();
    setBusy(false);
    if (result.error) setActionError(result.error);
    return !result.error;
  }

  async function handleSave() {
    await run(() => saveDraft(fields, lines));
  }

  /** Leaving the editor (back link, menu, sign-out) saves unsaved draft
      changes first; if saving fails, it stays here and shows the error. */
  function leave(go: () => void) {
    return async () => {
      if (dirty && !(await run(() => saveDraft(fields, lines)))) return;
      go();
    };
  }

  // Closing or reloading the tab can't wait for a save — the browser asks
  // for confirmation instead while the draft has unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  async function handleIssue() {
    setConfirming(null);
    // What's ticked on screen is what the issued invoice keeps (and emails).
    const topicIds = invoice?.patientId ? tickedTopicIds : [];
    setAftercareNotice(null);
    // An issuer without buyer names needs no payer typed in (migration 070).
    const payer = issuer?.anonymousBuyer && !fields.payer.name.trim() ? { ...fields.payer, name: ANONYMOUS_BUYER_NAME } : fields.payer;
    const ok = await run(async () => {
      if (dirty || payer !== fields.payer || fields.aftercareTopicIds === null || fields.materials === null) {
        // The materials on screen are frozen onto the issued invoice.
        const materials = invoice?.kind === 'invoice' && tickedMaterials.length ? tickedMaterials : fields.materials;
        const saved = await saveDraft({ ...fields, payer, aftercareTopicIds: topicIds, materials }, lines);
        if (saved.error) return saved;
      }
      // One invoice per issuer when the draft holds several issuers' items.
      const methods: Record<string, PaymentMethod> = {};
      if (issuerId) methods[issuerId] = fields.paymentMethod;
      for (const g of billGroups) if (g.issuerId !== issuerId) methods[g.issuerId] = methodFor(g.issuerId);
      const issued = await issueBill(methods);
      if (issued.error) return issued;
      // Straight to FURS. A FURS problem doesn't undo the issue — the invoice
      // shows its FURS status, and the retry job re-sends a pending one. (The
      // function skips bank transfers and issuers without a registered premise.)
      // Every invoice of the bill is offered: the function itself decides per
      // invoice (its issuer, method, premise), so none can be left out.
      const ids = issued.ids ?? [invoiceId];
      for (const id of ids) await fiscalizeInvoice(id);
      await reload();
      // Articles left the stock: fresh numbers for the next sale.
      if (lines.some((l) => l.articleId)) reloadSaleArticles();
      // The aftercare email. Its outcome is shown, never undoes the issue.
      if (topicIds.length > 0) setAftercareNotice(describeAftercareResult(await sendAftercare(true)));
      return {};
    });
    if (ok && issueAndPrint) setPrintWhenIssued(true);
  }

  /** The draft's own issuer (its other issuers' items stay — they become
      separate invoices on issue); its default payment method unless the
      current one is accepted. */
  function changeIssuer(nextId: string) {
    const next = issuersHook.issuers.find((i) => i.id === nextId);
    if (!next || next.id === issuerId) return;
    setFields({
      ...fields,
      issuerId: next.id,
      paymentMethod: next.paymentMethods.includes(fields.paymentMethod) ? fields.paymentMethod : next.defaultPaymentMethod,
    });
  }

  // Items of the other (active) issuers, offered in the picker below this
  // issuer's own.
  const otherIssuerServices = useMemo(() => {
    const activeIds = new Set(issuersHook.active.map((i) => i.id));
    return allServices.filter((s) => !!s.issuerId && s.issuerId !== issuer?.id && activeIds.has(s.issuerId));
  }, [allServices, issuer, issuersHook.active]);

  /** Which issuer a draft line goes to: its price-list item's or article's issuer, else the draft's own. */
  function lineIssuerId(line: InvoiceLineDraft): string | null {
    if (line.articleId) return articleById.get(line.articleId)?.issuerId ?? issuerId;
    return allServices.find((s) => s.id === line.serviceId)?.issuerId ?? issuerId;
  }

  // Articles for sale in the picker; another issuer's become a separate invoice.
  const pickerArticles = useMemo<PickerArticle[]>(() => {
    const activeIds = new Set(issuersHook.active.map((i) => i.id));
    return saleArticles.articles
      .filter((a) => activeIds.has(a.issuerId))
      .map((a) => ({
        id: a.id,
        name: a.name,
        code: a.sku,
        ean: a.ean,
        keys: a.keys,
        priceEur: a.salePrice,
        unit: a.unit,
        onHand: a.onHand,
        issuerNote:
          issuersHook.active.length > 1 && a.issuerId !== issuerId
            ? `${issuerLabel(issuersHook.issuers.find((i) => i.id === a.issuerId))} — ločen račun`
            : null,
      }));
  }, [saleArticles.articles, issuersHook.active, issuersHook.issuers, issuerId]);

  /** An article line; the same article again (e.g. scanned twice) adds one to its quantity. */
  function addArticle(picked: PickerArticle) {
    const article = articleById.get(picked.id);
    if (!article) return;
    setLines((prev) => {
      const existing = prev.find((l) => l.articleId === article.id);
      if (existing) return prev.map((l) => (l === existing ? { ...l, quantity: l.quantity + 1 } : l));
      return [
        ...prev,
        {
          key: newLineKey(),
          serviceId: null,
          articleId: article.id,
          code: article.sku,
          name: article.name,
          unit: article.unit,
          vatRate: article.vatRate,
          toothFdi: null,
          quantity: 1,
          unitPriceEur: article.salePrice ?? 0,
          discountPercent: 0,
        },
      ];
    });
  }

  /** "na zalogi 3" — or a warning when this draft sells more than is in stock. */
  function stockNote(line: InvoiceLineDraft): { text: string; warn: boolean } | null {
    if (!line.articleId) return null;
    const article = articleById.get(line.articleId);
    if (!article) return null;
    const onDraft = lines.filter((l) => l.articleId === line.articleId).reduce((n, l) => n + l.quantity, 0);
    const qty = String(article.onHand).replace('.', ',');
    if (onDraft > article.onHand) {
      return {
        warn: true,
        text: `Na zalogi ${qty} ${article.unit} — po izdaji bo zaloga pod ničlo (prevzem tega blaga morda še ni vnesen). Račun lahko vseeno izdate.`,
      };
    }
    return { warn: false, text: `na zalogi ${qty} ${article.unit}` };
  }

  /** A split bill's payment method for another issuer: as chosen, else the draft's when accepted, else its default. */
  function methodFor(otherId: string): PaymentMethod {
    const other = issuersHook.issuers.find((i) => i.id === otherId);
    if (!other) return fields.paymentMethod;
    const chosen = billMethods[otherId];
    if (chosen && other.paymentMethods.includes(chosen)) return chosen;
    return other.paymentMethods.includes(fields.paymentMethod) ? fields.paymentMethod : other.defaultPaymentMethod;
  }

  /** Cash and card invoices go to FURS once the issuer's premise is registered. */
  function needsFurs(method: PaymentMethod): boolean {
    return furs.fursActiveFor(issuerId) && method !== 'transfer';
  }

  async function handleSendToFurs() {
    if (!invoice) return;
    setBusy(true);
    setActionError(null);
    const result = await fiscalizeInvoice(invoice.id);
    await reload();
    setBusy(false);
    if (result.error && result.status !== 'pending' && result.status !== 'failed') setActionError(result.error);
  }

  // "Izdaj in natisni": once the issued invoice has loaded (number, date …),
  // print it in the practice's default format (Nastavitve → Privzeto tiskanje).
  useEffect(() => {
    if (!printWhenIssued || invoice?.status !== 'issued') return;
    setPrintWhenIssued(false);
    printAs(settings.defaultPrintFormat);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printWhenIssued, invoice]);

  /** Checks the draft, then asks for confirmation (issue, or issue + print). */
  function startIssue(andPrint: boolean) {
    // Never a silently disabled button — say what's missing.
    if (!fields.payer.name.trim() && !issuer?.anonymousBuyer) {
      setActionError('Vpišite plačnika (vsaj ime oz. naziv).');
      return;
    }
    if (lines.length === 0) {
      setActionError('Dodajte vsaj eno storitev iz cenika (vrstica »+ Dodaj storitev« v tabeli).');
      return;
    }
    if (needsFurs(fields.paymentMethod) && !furs.profile.taxNumber) {
      setActionError('Za račun, plačan z gotovino ali kartico, vpišite svojo davčno številko (Nastavitve → Moj profil).');
      return;
    }
    setActionError(null);
    setIssueAndPrint(andPrint);
    setConfirming('issue');
  }

  async function handleDelete() {
    setConfirming(null);
    if (await run(deleteDraft)) onBack();
  }

  async function handleCancel() {
    setConfirming(null);
    setBusy(true);
    setActionError(null);
    const result = await cancel();
    // The credit note of a cash/card invoice goes to FURS too.
    if (result.creditNoteId && invoice && needsFurs(invoice.paymentMethod)) await fiscalizeInvoice(result.creditNoteId);
    setBusy(false);
    if (result.error) setActionError(result.error);
    else if (result.creditNoteId) onOpenInvoice(result.creditNoteId);
  }

  async function printAs(format: 'a4' | 'receipt') {
    if (!doc) return;
    // Audit log (migration 056): a printout of a patient's invoice.
    if (invoice?.patientId) void logPatientAccess(invoice.patientId, 'print', { document: 'racun', number: invoice.number ?? '' });
    // This invoice and the rest of its bill (migration 067), one print dialog after another.
    const all = [{ doc, qrs: { upnQrSvg: qrSvg, fursQrSvg: fursQr } }, ...otherDocs.map((o) => ({ doc: o.doc, qrs: qrsFor(o.doc, o.fursQrValue) }))];
    for (const item of all) {
      if (format === 'a4') {
        // With Paged.js the document lays out its pages, then prints itself.
        await printHtml(
          renderInvoiceHtml(item.doc, { format: 'a4' }, { ...item.qrs, pagedScript: pagedScript ?? undefined, autoPrint: true }),
          { selfPrinting: !!pagedScript }
        );
      } else {
        await printHtml(renderInvoiceHtml(item.doc, { format: 'receipt', widthMm: settings.receiptWidthMm }, item.qrs));
      }
    }
  }

  function updateLine(key: string, patch: Partial<InvoiceLineDraft>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function addService(service: Service) {
    setLines((prev) => [
      ...prev,
      {
        key: newLineKey(),
        serviceId: service.id,
        code: service.code,
        name: service.name,
        unit: service.unit,
        vatRate: service.vatRate,
        toothFdi: null,
        quantity: 1,
        unitPriceEur: service.priceEur,
        discountPercent: 0,
      },
    ]);
  }

  // "Dodaj iz predračuna": the accepted items at the agreed price (unit price
  // and discount as on the predračun).
  function addFromPlan(items: AcceptedPlanItem[]) {
    setLines((prev) => [
      ...prev,
      ...items.map((i) => ({
        key: newLineKey(),
        serviceId: i.serviceId,
        code: i.code,
        name: i.name,
        unit: i.unit,
        vatRate: i.vatRate,
        toothFdi: i.toothFdi,
        quantity: i.quantity,
        unitPriceEur: i.unitPriceEur,
        discountPercent: i.discountPercent,
        treatmentPlanItemId: i.id,
      })),
    ]);
  }

  async function addFromChart(picks: ChartBillingPick[]): Promise<{ error?: string }> {
    const result = await chart.recordWork(
      picks.map((p) => ({ item: p.item, serviceId: p.service.id, performedOn: p.performedOn }))
    );
    if (result.error || !result.ids) return { error: result.error ?? 'Shranjevanje ni uspelo.' };
    const ids = result.ids;
    // Picks made from the whole price list, saved as the Cenik link.
    const saved = new Set<string>();
    for (const p of picks) {
      if (!p.saveLink || saved.has(p.service.id)) continue;
      saved.add(p.service.id);
      const linkResult = await setServiceLink(p.service.id, { trigger: p.item.trigger, variant: p.item.variant }, zzzsSetting.enabled);
      if (linkResult.error) return { error: `Povezave v ceniku ni bilo mogoče shraniti: ${linkResult.error}` };
    }
    setLines((prev) => [
      ...prev,
      ...picks.map((p) => ({
        key: newLineKey(),
        serviceId: p.service.id,
        code: p.service.code,
        name: p.service.name,
        unit: p.service.unit,
        vatRate: p.service.vatRate,
        toothFdi: p.item.fdi,
        quantity: 1,
        unitPriceEur: p.service.priceEur,
        discountPercent: 0,
        performedServiceId: ids.get(workItemKey(p.item)) ?? null,
      })),
    ]);
    return {};
  }

  // The email's text comes from the practice's "Račun" / "Dobropis" template
  // (E-pošta page), filled in with this invoice's values. The payment values
  // are left empty unless it's an unpaid bank transfer, so the template's
  // payment paragraph drops out by itself otherwise.
  function emailTemplate() {
    if (!invoice || !doc) return null;
    const key: TemplateKey = invoice.kind === 'credit_note' ? 'credit_note' : 'invoice';
    const payByTransfer = invoice.kind === 'invoice' && invoice.paymentMethod === 'transfer' && !invoice.paidAt && !invoice.cancelledAt;
    const vars: TemplateVars = {
      placnik: invoice.buyer.name,
      stevilka: invoice.number ?? '',
      racun: invoice.originalNumber ?? '',
      // A split bill's email carries every issued invoice of the bill, so the
      // amount is their sum (code review round 9).
      znesek: formatEur(
        otherDocs
          .filter((o) => o.invoiceId && o.doc.status === 'issued')
          .reduce((sum, o) => sum + invoiceTotal(o.doc.lines), invoiceTotal(invoice.lines))
      ),
      rok_placila: payByTransfer && invoice.dueDate ? formatDate(invoice.dueDate) : '',
      iban: payByTransfer && doc.issuer.iban ? formatIban(doc.issuer.iban) : '',
      sklic: payByTransfer ? (paymentReference(invoice.number, invoice.issuedAt) ?? '') : '',
      ordinacija: doc.issuer.legalName,
    };
    return { key, filled: fillTemplateText(key, templateOverrides[key] ?? null, vars) };
  }

  const nav = (
    <AppNavShell
      userLabel={practiceName ?? undefined}
      onSignOut={leave(props.onSignOut)}
      onNavigateHome={leave(props.onNavigateHome)}
      onNavigateCalendar={leave(props.onNavigateCalendar)}
      onNavigateStoritve={leave(props.onNavigateStoritve)}
      onNavigateEmail={leave(props.onNavigateEmail)}
      onNavigateSettings={leave(props.onNavigateSettings)}
      onNavigateInvoices={leave(props.onNavigateInvoices)}
      activeSubmenu="racuni"
    />
  );

  if (loading || settingsLoading) {
    return (
      <>
        {nav}
        <p className="p-6 text-sm text-[var(--ink-soft,#45524f)]">Nalaganje…</p>
      </>
    );
  }
  if (error || !invoice || !doc) {
    return (
      <>
        {nav}
        <p className="p-6 text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju računa: {error ?? 'ni najden'}</p>
      </>
    );
  }

  const state = invoiceState(invoice);
  const shownLines = isDraft ? lines : invoice.lines;
  const breakdown = vatBreakdown(shownLines);
  const settingsOk = invoiceSettingsComplete(settings);
  const kindLabel = invoice.kind === 'credit_note' ? 'Dobropis' : 'Račun';
  const emailTpl = emailOpen ? emailTemplate() : null;
  // "Izvajalec" (migration 097): who the work counts for in reports and
  // commissions — internal, not printed; saved at once, also once issued.
  const therapistChoices = therapists.filter((t) => (isBookable(t) && !t.archived) || t.id === therapistId);
  const therapistSelect = (
    <div className="flex flex-col gap-1">
      {isDraft && <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Izvajalec</span>}
      <select
        value={therapistId ?? ''}
        onChange={async (e) => {
          const previous = therapistId;
          const next = e.target.value || null;
          setTherapistError(null);
          setTherapistId(next);
          const r = await setTherapist(next);
          if (r.error) {
            setTherapistId(previous);
            setTherapistError(r.error);
          }
        }}
        title="Za poročila in provizije — na računu se ne izpiše."
        className="w-fit rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-sm"
      >
        <option value="">— ni določen —</option>
        {therapistChoices.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
      {therapistError && <span className="text-xs text-[var(--danger,#b3261e)]">{therapistError}</span>}
    </div>
  );

  return (
    <>
      {nav}
      <div className="mx-auto flex max-w-[1500px] flex-col gap-4 p-6">
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          {props.onBackToInvoices && (
            <button
              type="button"
              onClick={leave(props.onBackToInvoices)}
              className="w-fit text-sm text-[var(--accent,#2e6e62)] hover:underline"
            >
              ← Nazaj na seznam računov
            </button>
          )}
          <button
            type="button"
            onClick={leave(onBack)}
            className="w-fit text-sm text-[var(--accent,#2e6e62)] hover:underline"
          >
            ← {backLabel}
          </button>
        </div>

        <div className="grid gap-6 min-[1200px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          {/* ---- Left: title, notices, editor (draft) or details (issued) ---- */}
          <div className="flex min-w-0 flex-col gap-4">
          {/* Same height as the "Predogled (A4)" row, so both columns' boxes start level. */}
          <div className="flex min-h-[36px] flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold leading-9 text-[var(--ink,#1c2624)]">
              {isDraft ? (props.sale ? 'Prodaja (osnutek)' : `Nov ${kindLabel.toLowerCase()} (osnutek)`) : `${kindLabel} ${invoice.number}`}
            </h1>
            <span className={`rounded-full px-3 py-1 text-xs font-semibold ${INVOICE_STATE_META[state].className}`}>
              {INVOICE_STATE_META[state].label}
            </span>
            <span className="text-sm text-[var(--ink-soft,#45524f)]">{isDraft ? fields.payer.name : invoice.buyer.name}</span>
          </div>

          {isDraft && !settingsOk && (
            <div className="flex flex-wrap items-center gap-3 rounded border border-[#e0231c] bg-[#fdecea] px-3 py-2 text-sm text-[#8a1c14]">
              Pred izdajo računa izpolnite podatke izdajatelja (vsaj naziv in davčno številko).
              <button type="button" onClick={leave(props.onNavigateInvoiceSettings)} className="font-semibold underline">
                Odpri Nastavitve → Izdajatelji
              </button>
            </div>
          )}
          {isDraft && fields.paymentMethod !== 'transfer' && !furs.loading && !furs.fursActiveFor(issuerId) && (
            <p className="rounded border border-[#EF9F27] bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">
              Davčno potrjevanje (FURS) {multiIssuer ? `za izdajatelja »${issuerLabel(issuer)}« ` : ''}še ni vključeno — poslovni prostor ni
              prijavljen. Računov, plačanih z gotovino ali kartico, zato še ne uporabljajte za resnična plačila.
            </p>
          )}
          {isDraft && needsFurs(fields.paymentMethod) && !furs.loading && !furs.profile.taxNumber && (
            <div className="flex flex-wrap items-center gap-3 rounded border border-[#e0231c] bg-[#fdecea] px-3 py-2 text-sm text-[#8a1c14]">
              Za davčno potrjevanje potrebujemo vašo osebno davčno številko.
              <button type="button" onClick={leave(props.onNavigateProfileSettings)} className="font-semibold underline">
                Odpri Nastavitve → Moj profil
              </button>
            </div>
          )}
          <div className="flex flex-col gap-5 rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-5">
            {isDraft ? (
              <div className="flex flex-wrap gap-6">
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Datum opravljene storitve</span>
                  <input
                    type="date"
                    value={fields.serviceDate}
                    onChange={(e) => e.target.value && setFields({ ...fields, serviceDate: e.target.value })}
                    className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm"
                  />
                </label>
                {multiIssuer && invoice.kind === 'invoice' && (
                  <label className="flex flex-col gap-1">
                    <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Izdajatelj</span>
                    <select
                      value={issuerId ?? ''}
                      onChange={(e) => changeIssuer(e.target.value)}
                      className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm"
                    >
                      {issuersHook.active.map((i) => (
                        <option key={i.id} value={i.id}>
                          {issuerLabel(i)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Način plačila</span>
                  <div className="flex gap-1.5">
                    {PAYMENT_METHODS.filter((m) => allowedMethods.includes(m)).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setFields({ ...fields, paymentMethod: m })}
                        className={`rounded-full px-3 py-1.5 text-sm font-medium ${
                          fields.paymentMethod === m
                            ? 'bg-[var(--accent,#2e6e62)] text-white'
                            : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]'
                        }`}
                      >
                        {m === 'transfer' ? 'Nakazilo' : PAYMENT_METHOD_LABELS[m]}
                      </button>
                    ))}
                  </div>
                </div>
                {therapistSelect}
              </div>
            ) : null}

            {isDraft ? (
              <fieldset className="flex flex-col gap-2 rounded border border-[var(--line,#ccd6d4)] p-3">
                <legend className="flex items-center gap-3 px-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
                  Plačnik
                  {invoice.patientBuyer && JSON.stringify(fields.payer) !== JSON.stringify(invoice.patientBuyer) && (
                    <button
                      type="button"
                      onClick={() => setFields({ ...fields, payer: invoice.patientBuyer! })}
                      className="font-normal text-[var(--accent,#2e6e62)] hover:underline"
                    >
                      Ponastavi na podatke pacienta
                    </button>
                  )}
                </legend>
                {issuer?.anonymousBuyer && invoice.kind === 'invoice' && (
                  <p className="text-xs text-[var(--ink-soft,#45524f)]">
                    Izdajatelj »{issuerLabel(issuer)}« izdaja račune brez imena kupca — na računu bo »{ANONYMOUS_BUYER_NAME}«, račun pa ne
                    bo povezan s kartoteko pacienta. Podjetje z davčno številko ostane navedeno.
                  </p>
                )}
                <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
                  <input
                    value={fields.payer.name}
                    onChange={(e) => setFields({ ...fields, payer: { ...fields.payer, name: e.target.value } })}
                    placeholder="Ime in priimek oz. naziv podjetja"
                    className={PAYER_INPUT}
                  />
                  <input
                    value={fields.payer.taxNumber}
                    onChange={(e) => setFields({ ...fields, payer: { ...fields.payer, taxNumber: e.target.value } })}
                    placeholder="Davčna št. (neobvezno)"
                    className={PAYER_INPUT}
                  />
                  <input
                    value={fields.payer.address}
                    onChange={(e) => setFields({ ...fields, payer: { ...fields.payer, address: e.target.value } })}
                    placeholder="Naslov"
                    className={PAYER_INPUT}
                  />
                  <div className="grid grid-cols-[80px_minmax(0,1fr)] gap-2">
                    <input
                      value={fields.payer.postalCode}
                      onChange={(e) => setFields({ ...fields, payer: { ...fields.payer, postalCode: e.target.value } })}
                      placeholder="Pošta"
                      inputMode="numeric"
                      className={PAYER_INPUT + ' min-w-0'}
                    />
                    <input
                      value={fields.payer.city}
                      onChange={(e) => setFields({ ...fields, payer: { ...fields.payer, city: e.target.value } })}
                      placeholder="Kraj"
                      className={PAYER_INPUT + ' min-w-0'}
                    />
                  </div>
                </div>
              </fieldset>
            ) : (
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm text-[var(--ink,#1c2624)]">
                <dt className="text-[var(--ink-soft,#45524f)]">Izdano</dt>
                <dd>
                  {invoice.issuedAt ? formatDateTime(invoice.issuedAt) : ''}
                  {invoice.issuedByEmail ? ` · ${invoice.issuedByEmail}` : ''}
                </dd>
                {issuersHook.issuers.length > 1 && (
                  <>
                    <dt className="text-[var(--ink-soft,#45524f)]">Izdajatelj</dt>
                    <dd>{issuerLabel(issuer)}</dd>
                  </>
                )}
                {invoice.billSiblings.length > 0 && (
                  <>
                    <dt className="text-[var(--ink-soft,#45524f)]">Izdano skupaj z</dt>
                    <dd className="flex flex-col gap-0.5">
                      {invoice.billSiblings.map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={leave(() => onOpenInvoice(b.id))}
                          className="w-fit text-left text-[var(--accent,#2e6e62)] hover:underline"
                        >
                          {b.number ?? 'račun'} — {issuerLabel(issuersHook.issuers.find((i) => i.id === b.issuerId))}, {formatEur(b.totalEur)} (
                          {PAYMENT_METHOD_LABELS[b.paymentMethod]})
                        </button>
                      ))}
                    </dd>
                  </>
                )}
                <dt className="text-[var(--ink-soft,#45524f)]">Storitev opravljena</dt>
                <dd>{formatDate(invoice.serviceDate)}</dd>
                <dt className="text-[var(--ink-soft,#45524f)]">Način plačila</dt>
                <dd>{PAYMENT_METHOD_LABELS[invoice.paymentMethod]}</dd>
                <dt className="text-[var(--ink-soft,#45524f)]">Izvajalec</dt>
                <dd>{therapistSelect}</dd>
                {(invoice.furs || needsFurs(invoice.paymentMethod)) && (
                  <>
                    <dt className="text-[var(--ink-soft,#45524f)]">Davčno potrjevanje</dt>
                    <dd>
                      {invoice.furs?.status === 'confirmed' ? (
                        <span className="text-[var(--accent,#2e6e62)]">
                          Potrjeno pri FURS · <span className="break-all font-mono text-xs">EOR {invoice.furs.eor}</span>
                        </span>
                      ) : (
                        <span className="flex flex-col items-start gap-1">
                          <span className={invoice.furs?.status === 'failed' ? 'text-[var(--danger,#b3261e)]' : 'text-[#6b4a00]'}>
                            {invoice.furs?.status === 'failed'
                              ? `FURS je zavrnil račun${invoice.furs.error ? `: ${invoice.furs.error}` : '.'}`
                              : invoice.furs?.status === 'pending'
                                ? 'Čaka na potrditev FURS — poslano bo samodejno.'
                                : 'Še ni poslano na FURS.'}
                          </span>
                          {invoice.furs?.status === 'pending' && invoice.furs.error && (
                            <span className="text-xs text-[var(--muted,#6f7c79)]">{invoice.furs.error}</span>
                          )}
                          <button
                            type="button"
                            onClick={handleSendToFurs}
                            disabled={busy}
                            className="text-xs font-semibold text-[var(--accent,#2e6e62)] hover:underline disabled:opacity-60"
                          >
                            {invoice.furs?.status === 'failed' ? 'Poskusi znova' : 'Pošlji zdaj'}
                          </button>
                        </span>
                      )}
                    </dd>
                  </>
                )}
                {invoice.dueDate && invoice.kind === 'invoice' && (
                  <>
                    <dt className="text-[var(--ink-soft,#45524f)]">Rok plačila</dt>
                    <dd>{formatDate(invoice.dueDate)}</dd>
                  </>
                )}
                {invoice.kind === 'invoice' && !invoice.cancelledAt && (
                  <>
                    <dt className="text-[var(--ink-soft,#45524f)]">Plačano</dt>
                    <dd>{invoice.paidAt ? formatDateTime(invoice.paidAt) : 'ne'}</dd>
                  </>
                )}
                {invoice.originalInvoiceId && (
                  <>
                    <dt className="text-[var(--ink-soft,#45524f)]">Dobropis k računu</dt>
                    <dd>
                      <button type="button" onClick={() => onOpenInvoice(invoice.originalInvoiceId!)} className="text-[var(--accent,#2e6e62)] hover:underline">
                        {invoice.originalNumber}
                      </button>
                    </dd>
                  </>
                )}
                {invoice.creditNote && (
                  <>
                    <dt className="text-[var(--ink-soft,#45524f)]">Storniran z dobropisom</dt>
                    <dd>
                      <button type="button" onClick={() => onOpenInvoice(invoice.creditNote!.id)} className="text-[var(--accent,#2e6e62)] hover:underline">
                        {invoice.creditNote.number}
                      </button>
                    </dd>
                  </>
                )}
                {invoice.emailLog.some((e) => e.type !== 'aftercare') && (
                  <>
                    <dt className="text-[var(--ink-soft,#45524f)]">Poslano po e-pošti</dt>
                    <dd className="flex flex-col">
                      {invoice.emailLog.filter((e) => e.type !== 'aftercare').map((e) => (
                        <span key={`${e.to}-${e.sentAt}`} className={e.status === 'failed' || e.status === 'bounced' ? 'text-[var(--danger,#b3261e)]' : ''}>
                          {formatDateTime(e.sentAt)} → {e.to}
                          {e.status === 'failed' ? ' (ni uspelo)' : e.status === 'bounced' ? ' (zavrnjeno)' : ''}
                        </span>
                      ))}
                    </dd>
                  </>
                )}
              </dl>
            )}

            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--ink-soft,#45524f)]">
                  <th className="w-[70px] px-1.5 pb-1 font-semibold">Šifra</th>
                  <th className="px-1.5 pb-1 font-semibold">Storitev</th>
                  <th className="w-[52px] px-1.5 pb-1 font-semibold">Zob</th>
                  <th className="w-[62px] px-1.5 pb-1 text-right font-semibold">Kol.</th>
                  <th className="w-[86px] px-1.5 pb-1 text-right font-semibold">Cena €</th>
                  <th className="w-[66px] px-1.5 pb-1 text-right font-semibold">Popust %</th>
                  <th className="w-[76px] px-1.5 pb-1 font-semibold">DDV</th>
                  <th className="w-[86px] px-1.5 pb-1 text-right font-semibold">Znesek</th>
                  {isDraft && <th className="w-[28px]" />}
                </tr>
              </thead>
              <tbody>
                {shownLines.map((line) =>
                  isDraft ? (
                    <tr key={line.key} className="border-t border-[var(--line,#ccd6d4)]">
                      <td className="px-1.5 py-1 text-[var(--muted,#6f7c79)]">{line.code}</td>
                      <td className="px-1.5 py-1">
                        {line.name}
                        {splitBill && lineIssuerId(line) !== issuerId && (
                          <span className="ml-1.5 whitespace-nowrap rounded-full bg-[#eef3f8] px-2 py-0.5 text-[11px] text-[#2c4a66]">
                            {issuerLabel(issuersHook.issuers.find((i) => i.id === lineIssuerId(line)))} — ločen račun
                          </span>
                        )}
                        {line.serviceId && perioServiceIds.has(line.serviceId) && (
                          <span className="block text-xs text-[#6b4a00]">Cena je odvisna od obsega zdravljenja — preverite jo.</span>
                        )}
                        {(() => {
                          const note = stockNote(line);
                          return note ? (
                            <span className={`block text-xs ${note.warn ? 'text-[#8a5a00]' : 'text-[var(--muted,#6f7c79)]'}`}>{note.text}</span>
                          ) : null;
                        })()}
                        {line.articleId && line.unitPriceEur === 0 && (
                          <span className="block text-xs text-[#8a5a00]">Artikel nima prodajne cene — vpišite jo.</span>
                        )}
                      </td>
                      <td className="p-0.5">
                        {!line.articleId && (
                        <input
                          value={line.toothFdi ?? ''}
                          onChange={(e) => updateLine(line.key, { toothFdi: e.target.value.replace(/\D/g, '').slice(0, 2) || null })}
                          inputMode="numeric"
                          placeholder="—"
                          className={CELL_INPUT + ' text-center placeholder:text-[var(--muted,#6f7c79)]'}
                        />
                        )}
                      </td>
                      <td className="p-0.5">
                        {/* Any positive amount, comma or dot (0,5 from a predračun),
                            read on leaving the field; anything else keeps the old value. */}
                        <input
                          key={`q-${line.key}-${line.quantity}`}
                          defaultValue={String(line.quantity).replace('.', ',')}
                          inputMode="decimal"
                          onBlur={(e) => {
                            const q = Math.round(Number(e.target.value.trim().replace(',', '.')) * 100) / 100;
                            if (Number.isFinite(q) && q > 0 && q !== line.quantity) updateLine(line.key, { quantity: q });
                            else e.target.value = String(line.quantity).replace('.', ',');
                          }}
                          className={CELL_INPUT + ' text-right'}
                        />
                      </td>
                      <td className="p-0.5">
                        <input
                          type="number"
                          min={0}
                          step={0.01}
                          value={line.unitPriceEur}
                          onChange={(e) => updateLine(line.key, { unitPriceEur: Math.max(0, Math.round((Number(e.target.value) || 0) * 100) / 100) })}
                          className={CELL_INPUT + ' text-right'}
                        />
                      </td>
                      <td className="p-0.5">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          value={line.discountPercent}
                          onChange={(e) => updateLine(line.key, { discountPercent: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })}
                          className={CELL_INPUT + ' text-right'}
                        />
                      </td>
                      <td className="px-1.5 py-1 text-[var(--ink-soft,#45524f)]">{vatLabel(line.vatRate)}</td>
                      <td className="px-1.5 py-1 text-right font-medium">{formatEur(lineTotal(line))}</td>
                      <td className="text-center">
                        <button
                          type="button"
                          aria-label="Odstrani postavko"
                          onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                          className="text-[var(--muted,#6f7c79)] hover:text-[var(--danger,#b3261e)]"
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ) : (
                    <tr key={line.key} className="border-t border-[var(--line,#ccd6d4)]">
                      <td className="px-1.5 py-1.5 text-[var(--muted,#6f7c79)]">{line.code}</td>
                      <td className="px-1.5 py-1.5">{line.name}</td>
                      <td className="px-1.5 py-1.5">{line.toothFdi}</td>
                      <td className="px-1.5 py-1.5 text-right">{line.quantity}</td>
                      <td className="px-1.5 py-1.5 text-right">{formatEur(line.unitPriceEur)}</td>
                      <td className="px-1.5 py-1.5 text-right">{line.discountPercent ? `${line.discountPercent} %` : ''}</td>
                      <td className="px-1.5 py-1.5 text-[var(--ink-soft,#45524f)]">{vatLabel(line.vatRate)}</td>
                      <td className="px-1.5 py-1.5 text-right font-medium">{formatEur(lineTotal(line))}</td>
                    </tr>
                  )
                )}
                {isDraft && (
                  <tr className="border-t border-[var(--line,#ccd6d4)]">
                    <td colSpan={9} className="p-0.5">
                      <div className="flex items-center gap-2">
                        <div className="flex-1">
                          <ServicePicker
                            services={services}
                            onPick={addService}
                            autoFocus={props.sale}
                            articles={invoice.kind === 'invoice' && pickerArticles.length ? { items: pickerArticles, onPick: addArticle } : undefined}
                            other={
                              multiIssuer && invoice.kind === 'invoice'
                                ? {
                                    services: otherIssuerServices,
                                    issuerName: (svc) => issuerLabel(issuersHook.issuers.find((i) => i.id === svc.issuerId)),
                                    onPick: addService,
                                  }
                                : undefined
                            }
                          />
                        </div>
                        {invoice.patientId && (
                          <button
                            type="button"
                            onClick={() => setChartOpen(true)}
                            title="Dodaj storitve, ki so bile opravljene na zobni karti"
                            className="whitespace-nowrap rounded border border-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#eaf4f1]"
                          >
                            Dodaj iz karte
                          </button>
                        )}
                        {invoice.patientId && (
                          <button
                            type="button"
                            onClick={() => setPlanItemsOpen(true)}
                            title="Dodaj storitve iz sprejetega predračuna po dogovorjeni ceni"
                            className="whitespace-nowrap rounded border border-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#eaf4f1]"
                          >
                            Dodaj iz predračuna
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

            <div className="flex flex-col items-end gap-1 text-sm text-[var(--ink,#1c2624)]">
              <span className="text-[var(--ink-soft,#45524f)]">
                Skupaj brez DDV: {formatEur(Math.round((invoiceTotal(shownLines) - invoiceVat(shownLines)) * 100) / 100)}
              </span>
              {breakdown.map((r) => (
                <span key={r.rate} className="text-[var(--ink-soft,#45524f)]">
                  DDV {String(r.rate).replace('.', ',')} % (osnova {formatEur(r.net)}): {formatEur(r.vat)}
                </span>
              ))}
              <span className="text-lg font-bold">Skupaj za plačilo: {formatEur(invoiceTotal(shownLines))}</span>
            </div>
            {splitBill && (
              <div className="flex flex-col gap-2 rounded border border-[#9fb8cf] bg-[#f3f7fb] p-3 text-sm text-[var(--ink,#1c2624)]">
                <span className="font-semibold">Ob izdaji nastane {billGroups.length} {billGroups.length === 2 ? 'računa' : 'računi'} — po en za vsakega izdajatelja:</span>
                {billGroups.map((g) => {
                  const groupIssuer = issuersHook.issuers.find((i) => i.id === g.issuerId);
                  const own = g.issuerId === issuerId;
                  return (
                    <div key={g.issuerId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="min-w-[180px] font-medium">
                        {issuerLabel(groupIssuer)}
                        {groupIssuer?.anonymousBuyer && <span className="block text-xs font-normal text-[var(--muted,#6f7c79)]">brez imena kupca</span>}
                      </span>
                      <span>{formatEur(invoiceTotal(g.lines))}</span>
                      {own ? (
                        <span className="text-[var(--ink-soft,#45524f)]">{PAYMENT_METHOD_LABELS[fields.paymentMethod]} (zgoraj)</span>
                      ) : (
                        <select
                          value={methodFor(g.issuerId)}
                          onChange={(e) => setBillMethods({ ...billMethods, [g.issuerId]: e.target.value as PaymentMethod })}
                          className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-sm"
                        >
                          {(groupIssuer?.paymentMethods ?? PAYMENT_METHODS).map((m) => (
                            <option key={m} value={m}>
                              {PAYMENT_METHOD_LABELS[m]}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })}
                <span className="text-xs text-[var(--ink-soft,#45524f)]">
                  Vsak račun dobi svojo številko in se davčno potrdi pod svojim izdajateljem. Predogled desno kaže vse račune;
                  natisnejo in pošljejo se skupaj.
                </span>
              </div>
            )}

            {isDraft ? (
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Opomba na računu (neobvezno)</span>
                <textarea
                  value={fields.note}
                  onChange={(e) => setFields({ ...fields, note: e.target.value })}
                  rows={2}
                  className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm"
                />
              </label>
            ) : (
              invoice.note && <p className="text-sm text-[var(--ink-soft,#45524f)]">Opomba: {invoice.note}</p>
            )}

            {invoice.patientId &&
              invoice.kind === 'invoice' &&
              (isDraft ? materialCandidates.candidates.length > 0 : (invoice.materials?.length ?? 0) > 0) && (
                <div className="flex flex-col gap-2 rounded border border-[var(--line,#ccd6d4)] p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-[var(--ink,#1c2624)]">Uporabljeni materiali na računu</span>
                    {isDraft && fields.materials !== null && (
                      <button
                        type="button"
                        onClick={() => setFields({ ...fields, materials: null })}
                        className="text-xs text-[var(--accent,#2e6e62)] hover:underline"
                      >
                        Označi samodejno po obiskih
                      </button>
                    )}
                  </div>
                  {isDraft ? (
                    <>
                      <div className="flex flex-col gap-1">
                        {materialCandidates.candidates
                          .slice()
                          .reverse()
                          .map((c) => (
                            <label key={c.id} className="flex items-start gap-1.5 text-sm text-[var(--ink,#1c2624)]">
                              <input
                                type="checkbox"
                                className="mt-1"
                                checked={tickedMaterials.some((m) => m.usageId === c.id)}
                                onChange={() => toggleMaterial(c)}
                              />
                              <span>
                                {materialLabel(c)}
                                <span className="text-xs text-[var(--ink-soft,#45524f)]">
                                  {' '}
                                  · {formatDateSl(c.visitDate)}
                                  {c.teeth.length > 0 && ` · zob ${c.teeth.join(', ')}`}
                                  {c.lot && ` · LOT ${c.lot}`}
                                </span>
                              </span>
                            </label>
                          ))}
                      </div>
                      <span className="text-xs text-[var(--muted,#6f7c79)]">
                        Samodejno so označeni materiali iz obiskov, iz katerih so postavke s karte, in z dne storitve.
                      </span>
                    </>
                  ) : (
                    <span className="text-sm text-[var(--ink,#1c2624)]">
                      {(invoice.materials ?? []).map((m) => `${m.name}${m.lot ? ` (LOT ${m.lot})` : ''}`).join(', ')}
                    </span>
                  )}
                </div>
              )}

            {invoice.patientId &&
              invoice.kind === 'invoice' &&
              (isDraft || (invoice.aftercareTopicIds?.length ?? 0) > 0 || invoice.emailLog.some((e) => e.type === 'aftercare')) && (
              <div className="flex flex-col gap-2 rounded border border-[var(--line,#ccd6d4)] p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-[var(--ink,#1c2624)]">Navodila po posegu</span>
                  {isDraft && fields.aftercareTopicIds !== null && (
                    <button
                      type="button"
                      onClick={() => setFields({ ...fields, aftercareTopicIds: null })}
                      className="text-xs text-[var(--accent,#2e6e62)] hover:underline"
                    >
                      Označi samodejno po kategorijah
                    </button>
                  )}
                </div>
                {isDraft ? (
                  <>
                    {activeTopics.length === 0 ? (
                      <span className="text-xs text-[var(--muted,#6f7c79)]">Ni tematik — dodate jih v E-pošta → Navodila po posegu.</span>
                    ) : (
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                        {activeTopics.map((t) => (
                          <label key={t.id} className="flex items-center gap-1.5 text-sm text-[var(--ink,#1c2624)]">
                            <input type="checkbox" checked={tickedTopicIds.includes(t.id)} onChange={() => toggleTopic(t.id)} />
                            {t.title}
                            {t.needsReview && <span className="text-[10px] text-[#6b4a00]">(osnutek)</span>}
                          </label>
                        ))}
                      </div>
                    )}
                    <span className="text-xs text-[var(--muted,#6f7c79)]">
                      {tickedTopicIds.length === 0
                        ? 'Nobena tematika ni označena — navodila ne bodo poslana.'
                        : !invoice.patientEmail
                          ? 'Pacient nima e-poštnega naslova — po izdaji navodila natisnite.'
                          : invoice.patientEmailOptOut
                            ? 'Pacient je odjavljen od e-poštnih obvestil — po izdaji navodila natisnite.'
                            : `Ob izdaji računa bodo navodila poslana na ${invoice.patientEmail}.`}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-sm text-[var(--ink,#1c2624)]">
                      {aftercare.topics
                        .filter((t) => invoice.aftercareTopicIds?.includes(t.id))
                        .map((t) => t.title)
                        .join(' · ') || 'Ni označenih navodil.'}
                    </span>
                    {invoice.emailLog
                      .filter((e) => e.type === 'aftercare')
                      .map((e) => (
                        <span
                          key={`${e.to}-${e.sentAt}`}
                          className={`text-xs ${e.status === 'failed' || e.status === 'bounced' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--ink-soft,#45524f)]'}`}
                        >
                          Poslano {formatDateTime(e.sentAt)} → {e.to}
                          {e.status === 'failed' ? ' (ni uspelo)' : e.status === 'bounced' ? ' (zavrnjeno)' : ''}
                        </span>
                      ))}
                    {(invoice.aftercareTopicIds?.length ?? 0) > 0 && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy || !invoice.patientEmail || invoice.patientEmailOptOut}
                          onClick={handleSendAftercare}
                          title={
                            !invoice.patientEmail
                              ? 'Pacient nima e-poštnega naslova.'
                              : invoice.patientEmailOptOut
                                ? 'Pacient je odjavljen od e-poštnih obvestil.'
                                : undefined
                          }
                          className="rounded border border-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#eaf4f1] disabled:opacity-40"
                        >
                          {invoice.emailLog.some((e) => e.type === 'aftercare' && e.status !== 'failed' && e.status !== 'bounced')
                            ? 'Pošlji znova'
                            : 'Pošlji navodila'}
                        </button>
                        <button
                          type="button"
                          onClick={handlePrintAftercare}
                          className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]"
                        >
                          Natisni navodila
                        </button>
                      </div>
                    )}
                  </>
                )}
                {aftercareNotice && (
                  <span className={`text-sm ${aftercareNotice.kind === 'error' ? 'text-[#8a1c14]' : 'text-[var(--accent,#2e6e62)]'}`}>
                    {aftercareNotice.text}
                  </span>
                )}
              </div>
            )}

            {actionError && <p className="text-sm text-[var(--danger,#b3261e)]">{actionError}</p>}

            <div className="flex flex-wrap gap-2">
              {isDraft ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => startIssue(false)}
                    className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
                  >
                    Izdaj račun
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => startIssue(true)}
                    className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
                  >
                    Izdaj in natisni ({printFormatLabel(settings.defaultPrintFormat)})
                  </button>
                  <button
                    type="button"
                    disabled={busy || !dirty}
                    onClick={handleSave}
                    className="rounded border border-[var(--line,#ccd6d4)] px-4 py-2 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)] disabled:opacity-40"
                  >
                    {dirty ? 'Shrani osnutek' : 'Osnutek shranjen'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirming('delete')}
                    className="ml-auto rounded px-3 py-2 text-sm text-[var(--danger,#b3261e)] hover:underline disabled:opacity-40"
                  >
                    Izbriši osnutek
                  </button>
                </>
              ) : (
                <>
                  {/* The practice's default printout first and filled; the other
                      outlined, so the wrong one isn't clicked by habit. */}
                  {([settings.defaultPrintFormat, settings.defaultPrintFormat === 'a4' ? 'receipt' : 'a4'] as const).map((format, i) => (
                    <button
                      key={format}
                      type="button"
                      onClick={() => printAs(format)}
                      className={
                        i === 0
                          ? 'rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90'
                          : 'rounded border border-[var(--line,#ccd6d4)] px-4 py-2 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]'
                      }
                    >
                      Natisni {printFormatLabel(format)}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEmailOpen(true)}
                    className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
                  >
                    Pošlji po e-pošti
                  </button>
                  {invoice.kind === 'invoice' && !invoice.cancelledAt && invoice.paymentMethod === 'transfer' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(() => setPaid(!invoice.paidAt))}
                      className="rounded border border-[var(--line,#ccd6d4)] px-4 py-2 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)] disabled:opacity-40"
                    >
                      {invoice.paidAt ? 'Označi kot neplačano' : 'Označi kot plačano'}
                    </button>
                  )}
                  {invoice.kind === 'invoice' && !invoice.cancelledAt && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirming('cancel')}
                      className="ml-auto rounded px-3 py-2 text-sm text-[var(--danger,#b3261e)] hover:underline disabled:opacity-40"
                    >
                      Storniraj
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          </div>

          {/* ---- Right: live A4 preview — the same pages "Natisni A4" prints;
                   one tab per invoice of the bill (migration 067) ---- */}
          <div className="flex min-w-0 flex-col gap-4 min-[1200px]:sticky min-[1200px]:top-3 min-[1200px]:self-start">
            <div className="flex min-h-[36px] flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-[var(--ink-soft,#45524f)]">Predogled (A4)</span>
              {otherDocs.length > 0 &&
                [
                  { key: 'main', label: `${issuerLabel(issuer)}${invoice.number ? ` · ${invoice.number}` : ''}` },
                  ...otherDocs.map((o) => ({
                    key: o.key,
                    invoiceId: o.invoiceId,
                    label: `${issuerLabel(issuersHook.issuers.find((x) => x.id === o.issuerId))}${o.doc.number ? ` · ${o.doc.number}` : ' · ob izdaji'}`,
                  })),
                ]
                  // Same order on every invoice of the bill (by issuer), so the
                  // pills don't swap places when another one is opened.
                  .sort((x, y) => x.label.localeCompare(y.label, 'sl'))
                  .map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    // An issued invoice of the bill opens as its own page, so the
                    // details and buttons on the left belong to it too (Gregor,
                    // 2026-12-17); a draft's future invoices are preview only.
                    onClick={'invoiceId' in t && t.invoiceId ? leave(() => onOpenInvoice(t.invoiceId as string)) : () => setPreviewTab(t.key)}
                    className={`rounded-full px-3 py-1 text-xs font-medium ${
                      (previewTab === t.key || (t.key === 'main' && !otherDocs.some((o) => o.key === previewTab)))
                        ? 'bg-[var(--accent,#2e6e62)] text-white'
                        : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
            </div>
            {/* The page is scaled to fit this frame, so a whole A4 sheet is visible without scrolling. */}
            {(() => {
              const other = otherDocs.find((o) => o.key === previewTab);
              return other ? (
                <BillDocPreview key={other.key} doc={other.doc} fursQrValue={other.fursQrValue} pagedScript={pagedScript} />
              ) : (
                <InvoicePreview render={renderPreview} className={PREVIEW_HEIGHT} />
              );
            })()}
          </div>
        </div>
      </div>

      {planItemsOpen && invoice?.patientId && (
        <PlanItemsDialog
          patientId={invoice.patientId}
          onThisInvoice={planItemsOnInvoice}
          invoiceId={invoice.id}
          onAdd={addFromPlan}
          onClose={() => setPlanItemsOpen(false)}
        />
      )}
      {chartOpen && invoice && (
        <ChartBillingDialog
          // Remount once loaded, so the ticks start from the loaded data.
          key={chart.loading ? 'loading' : 'ready'}
          invoiceId={invoice.id}
          visits={chart.visits}
          loading={chart.loading}
          error={chart.error}
          services={services}
          links={links}
          zzzsOn={zzzsSetting.enabled}
          onThisInvoice={new Set(lines.map((l) => l.performedServiceId).filter((id): id is string => !!id))}
          onAdd={addFromChart}
          onClose={() => setChartOpen(false)}
        />
      )}
      {emailOpen && !isDraft && emailTpl && (
        <InvoiceEmailDialog
          initialRecipients={invoice.patientEmail ? [invoice.patientEmail.toLowerCase()] : []}
          initialSubject={emailTpl.filled.subject}
          initialMessage={emailTpl.filled.body}
          heading={emailTpl.filled.heading}
          templateLabel={TEMPLATE_DEFS[emailTpl.key].label}
          filename={`${invoice.kind === 'credit_note' ? 'Dobropis' : 'Racun'}-${invoice.number}.pdf`}
          previewHtml={liveHtml}
          makePdf={async () => {
            const script = pagedScript ?? (await loadPagedScript());
            return invoiceHtmlToPdfBase64(renderInvoiceHtml(doc, { format: 'a4' }, { upnQrSvg: qrSvg, fursQrSvg: fursQr, pagedScript: script }));
          }}
          extraAttachments={otherDocs
            .filter((o) => o.invoiceId && o.doc.status === 'issued')
            .map((o) => ({
              invoiceId: o.invoiceId as string,
              filename: `${o.doc.kind === 'credit_note' ? 'Dobropis' : 'Racun'}-${issuerLabel(issuersHook.issuers.find((x) => x.id === o.issuerId)).replace(/[^\w-]+/g, '_')}-${o.doc.number}.pdf`,
              previewHtml: renderInvoiceHtml(o.doc, { format: 'a4' }, { ...qrsFor(o.doc, o.fursQrValue), pagedScript: pagedScript ?? undefined }),
              makePdf: async () => {
                const script = pagedScript ?? (await loadPagedScript());
                return invoiceHtmlToPdfBase64(renderInvoiceHtml(o.doc, { format: 'a4' }, { ...qrsFor(o.doc, o.fursQrValue), pagedScript: script }));
              },
            }))}
          onSend={async (input) => {
            const result = await sendByEmail(input);
            if (invoice.patientId && 'results' in result) void logPatientAccess(invoice.patientId, 'email', { document: 'racun', number: invoice.number ?? '' });
            return result;
          }}
          onClose={() => setEmailOpen(false)}
        />
      )}
      {confirming === 'issue' && (
        <ConfirmDialog onCancel={() => setConfirming(null)} onConfirm={handleIssue} confirmLabel={issueAndPrint ? 'Izdaj in natisni' : 'Izdaj'}>
          {splitBill ? (
            <>
              Ali res želite izdati {billGroups.length} račune (skupaj <strong>{formatEur(invoiceTotal(lines))}</strong>) —{' '}
              {billGroups.map((g) => `${issuerLabel(issuersHook.issuers.find((i) => i.id === g.issuerId))} ${formatEur(invoiceTotal(g.lines))}`).join(', ')}
              {issueAndPrint ? ` in jih natisniti (${printFormatLabel(settings.defaultPrintFormat)})` : ''}? Po izdaji
              računov ni več mogoče spreminjati — popravek je mogoč le s stornom.
            </>
          ) : (
            <>
              Ali res želite izdati račun za <strong>{formatEur(invoiceTotal(lines))}</strong>
              {issueAndPrint ? ` in ga natisniti (${printFormatLabel(settings.defaultPrintFormat)})` : ''}? Po izdaji računa ni več
              mogoče spreminjati — popravek je mogoč le s stornom.
            </>
          )}
        </ConfirmDialog>
      )}
      {confirming === 'delete' && (
        <ConfirmDialog onCancel={() => setConfirming(null)} onConfirm={handleDelete}>
          Ali res želite izbrisati ta osnutek računa?
        </ConfirmDialog>
      )}
      {confirming === 'cancel' && (
        <ConfirmDialog onCancel={() => setConfirming(null)} onConfirm={handleCancel} confirmLabel="Storniraj">
          Ali res želite stornirati račun <strong>{invoice.number}</strong>? Izdan bo dobropis z negativnimi zneski.
        </ConfirmDialog>
      )}
    </>
  );
}

/** A4 preview of one more invoice of the bill (migration 067) — its own
    component so the render callback only changes when the document does. */
function BillDocPreview({ doc, fursQrValue, pagedScript }: { doc: InvoiceDocument; fursQrValue: string | null; pagedScript: string | null }) {
  const render = useCallback<RenderPreview>(
    ({ previewId, paged }) => {
      const upnInput = upnQrInputFor(doc);
      return renderInvoiceHtml(
        doc,
        { format: 'a4' },
        {
          upnQrSvg: upnInput ? upnQrSvg(upnQrPayload(upnInput)) : null,
          fursQrSvg: fursQrValue ? fursQrSvg(fursQrValue) : null,
          pagedScript: paged ? (pagedScript ?? undefined) : undefined,
          previewId,
        }
      );
    },
    [doc, fursQrValue, pagedScript]
  );
  return <InvoicePreview render={render} className={PREVIEW_HEIGHT} />;
}
