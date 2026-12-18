import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { CardTabs } from '../../components/ui/CardTabs';
import { UserProfileSection } from '../../components/settings/UserProfileSection';
import { PracticeUsersSection } from '../../components/settings/PracticeUsersSection';
import { useLabInbox, useLabMaterials, useLabSettings, type LabSettings } from '../../hooks/useLabSide';
import { LAB_STATUS_LABEL, STATUS_TONE, formatDue, isOpenStatus, orderIdFromScan, type LabOrderStatus } from '../../lib/labOrderStatus';
import { CameraScanner } from '../../components/materials/CameraScanner';
import { useLabOrdersUnread } from '../../hooks/useLabOrders';
import { LabOrderLabView } from '../../components/lab/LabOrderLabView';
import { UnreadBadge } from '../../components/lab/UnreadBadge';

// The app as a dental LAB sees it (practices.kind = 'lab', migration 090):
// Nalogi (orders practices sent it), Materiali (its list of materials with
// manufacturer + CE), Nastavitve (its details for the statement, own profile,
// users). A lab never sees patients, calendars or invoices of a practice.

type Page = 'nalogi' | 'materiali' | 'nastavitve';
const MENU: { key: Page; label: string }[] = [
  { key: 'nalogi', label: 'Nalogi' },
  { key: 'materiali', label: 'Materiali' },
  { key: 'nastavitve', label: 'Nastavitve' },
];

const INPUT_CLASS = 'rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)]';
const LABEL_CLASS = 'flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]';

export function LabApp({ onSignOut, initialOrderId }: { onSignOut: () => void; initialOrderId?: string | null }) {
  const { practiceName } = usePracticeContext();
  const [page, setPage] = useState<Page>('nalogi');
  const [navCount, setNavCount] = useState(0);
  // The order open in Nalogi (from a row, or the email link ?nalog=…).
  const [openOrderId, setOpenOrderId] = useState<string | null>(initialOrderId ?? null);

  return (
    <div className="min-h-screen bg-[var(--bg,#f4f7f6)]">
      <div className="flex w-full flex-col">
        <div className="flex items-center justify-between bg-[#5CE1E6] px-4 py-2">
          <span className="rounded-full bg-[#C8D1D9] px-3 py-1 text-sm font-semibold text-[var(--ink,#1c2624)]">Laboratorij</span>
          <div className="flex items-center gap-3">
            <span className="text-sm text-white">{practiceName}</span>
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Odjava"
              className="flex h-7 w-7 flex-none items-center justify-center rounded bg-white text-[var(--ink,#1c2624)] hover:opacity-80"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1 border-b border-[var(--line,#ccd6d4)] bg-white px-4 py-2">
          {MENU.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setPage(key);
                setOpenOrderId(null);
                setNavCount((n) => n + 1);
              }}
              className={`rounded-full px-3 py-1.5 text-sm font-medium ${
                key === page ? 'bg-[#C8D1D9] text-[var(--ink,#1c2624)]' : 'text-[var(--ink-soft,#45524f)] hover:text-[var(--accent,#2e6e62)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div key={`${page}-${navCount}`} className="mx-auto flex max-w-[1300px] flex-col gap-5 p-6">
        {page === 'nalogi' &&
          (openOrderId ? (
            <LabOrderLabView key={openOrderId} orderId={openOrderId} onBack={() => setOpenOrderId(null)} />
          ) : (
            <LabOrdersPage onOpen={setOpenOrderId} />
          ))}
        {page === 'materiali' && <LabMaterialsPage />}
        {page === 'nastavitve' && <LabSettingsPage />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Nalogi
type Filter = 'open' | 'new' | 'late' | 'done' | 'all';

function LabOrdersPage({ onOpen }: { onOpen: (id: string) => void }) {
  const { orders, loading, error, reload } = useLabInbox();
  const { unread } = useLabOrdersUnread();
  const unreadKey = Object.entries(unread).map(([k, v]) => `${k}:${v}`).join(',');
  useEffect(() => {
    void reload();
  }, [unreadKey, reload]);
  const [filter, setFilter] = useState<Filter>('open');
  const [clinic, setClinic] = useState('');
  const [camera, setCamera] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const now = Date.now();
  const isLate = (o: { status: LabOrderStatus; dueAt: string | null }) =>
    isOpenStatus(o.status) && o.status !== 'tryin' && !!o.dueAt && new Date(o.dueAt).getTime() < now;

  const clinics = useMemo(() => [...new Set(orders.map((o) => o.clinicName ?? '—'))].sort((a, b) => a.localeCompare(b, 'sl')), [orders]);
  const counts = {
    open: orders.filter((o) => isOpenStatus(o.status)).length,
    new: orders.filter((o) => o.status === 'sent').length,
    late: orders.filter(isLate).length,
    done: orders.filter((o) => !isOpenStatus(o.status)).length,
  };
  const shown = orders
    .filter((o) => !clinic || (o.clinicName ?? '—') === clinic)
    .filter((o) =>
      filter === 'open'
        ? isOpenStatus(o.status)
        : filter === 'new'
          ? o.status === 'sent'
          : filter === 'late'
            ? isLate(o)
            : filter === 'done'
              ? !isOpenStatus(o.status)
              : true
    )
    .sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'));

  const chips: { key: Filter; label: string }[] = [
    { key: 'open', label: `Odprti (${counts.open})` },
    { key: 'new', label: `Novi (${counts.new})` },
    { key: 'late', label: `Zamujajo (${counts.late})` },
    { key: 'done', label: `Zaključeni (${counts.done})` },
    { key: 'all', label: `Vsi (${orders.length})` },
  ];

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ink,#1c2624)]">Nalogi</h1>
          <p className="mt-1.5 text-sm text-[var(--ink-soft,#45524f)]">Laboratorijski nalogi, ki so vam jih poslale ordinacije.</p>
        </div>
        <button
          type="button"
          onClick={() => {
            setScanError(null);
            setCamera(true);
          }}
          className="rounded border border-[var(--accent,#2e6e62)] bg-white px-3 py-2 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5]"
        >
          Skeniraj nalepko
        </button>
      </div>
      {scanError && <p className="text-sm text-[var(--danger,#b3261e)]">{scanError}</p>}
      {camera && (
        <CameraScanner
          onClose={() => setCamera(false)}
          onScan={(text) => {
            setCamera(false);
            const id = orderIdFromScan(text);
            if (id && orders.some((o) => o.id === id)) onOpen(id);
            else setScanError(id ? 'Tega naloga ni med vašimi nalogi.' : 'To ni nalepka laboratorijskega naloga.');
          }}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setFilter(c.key)}
            className={`rounded-full border px-3 py-1 text-sm ${
              filter === c.key
                ? 'border-[var(--accent,#2e6e62)] bg-[var(--accent,#2e6e62)] text-white'
                : 'border-[var(--line,#ccd6d4)] bg-white text-[var(--ink-soft,#45524f)]'
            }`}
          >
            {c.label}
          </button>
        ))}
        {clinics.length > 1 && (
          <select value={clinic} onChange={(e) => setClinic(e.target.value)} className="ml-auto rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-sm">
            <option value="">Vse ordinacije</option>
            {clinics.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
      </div>
      {loading ? (
        <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>
      ) : error ? (
        <p className="text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>
      ) : shown.length === 0 ? (
        <p className="rounded border border-dashed border-[var(--line,#ccd6d4)] bg-white p-6 text-sm text-[var(--muted,#6f7c79)]">
          {orders.length === 0
            ? 'Nalogov še ni. Ko vam ordinacija pošlje nalog, se prikaže tukaj (in prejmete e-pošto).'
            : 'Ni nalogov s tem filtrom.'}
        </p>
      ) : (
        <div className="overflow-x-auto rounded border border-[var(--line,#ccd6d4)] bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#f7faf9] text-xs uppercase text-[var(--ink-soft,#45524f)]">
              <tr>
                <th className="px-3 py-2 font-semibold">Nalog</th>
                <th className="px-3 py-2 font-semibold">Ordinacija</th>
                <th className="px-3 py-2 font-semibold">Pacient</th>
                <th className="px-3 py-2 font-semibold">Delo</th>
                <th className="px-3 py-2 font-semibold">Rok</th>
                <th className="px-3 py-2 font-semibold">Stanje</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => (
                <tr
                  key={o.id}
                  onClick={() => onOpen(o.id)}
                  className="cursor-pointer border-t border-[var(--line,#ccd6d4)] hover:bg-[#f7faf9]"
                >
                  <td className="px-3 py-2">
                    <div className="font-medium">
                      {o.number}
                      <UnreadBadge count={unread[o.id]} />
                    </div>
                    {o.labWorkOrder && <div className="text-xs text-[var(--muted,#6f7c79)]">del. nalog {o.labWorkOrder}</div>}
                  </td>
                  <td className="px-3 py-2">
                    <div>{o.clinicName ?? '—'}</div>
                    {o.prescriberName && <div className="text-xs text-[var(--muted,#6f7c79)]">{o.prescriberName}</div>}
                  </td>
                  <td className="px-3 py-2">
                    {o.patientInitials}
                    <span className="text-xs text-[var(--muted,#6f7c79)]">
                      {o.patientAge != null ? ` · ${o.patientAge} let` : ''}
                      {o.patientSex ? ` · ${o.patientSex === 'F' ? 'Ž' : 'M'}` : ''}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {o.firstItem ?? '—'}
                    {o.itemCount > 1 && <span className="text-xs text-[var(--muted,#6f7c79)]"> +{o.itemCount - 1}</span>}
                    {o.teeth.length > 0 && <div className="text-xs text-[var(--muted,#6f7c79)]">zobje {o.teeth.join(', ')}</div>}
                  </td>
                  <td className={`whitespace-nowrap px-3 py-2 ${isLate(o) ? 'font-semibold text-[var(--danger,#b3261e)]' : ''}`}>
                    {formatDue(o.dueAt)}
                    {isLate(o) && <div className="text-xs">Zamuja</div>}
                  </td>
                  <td className="px-3 py-2">
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[o.status]}`}>
                      {o.status === 'accepted' && o.approvedAt ? 'Potrjeno — pripravite izjavo' : LAB_STATUS_LABEL[o.status]}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Materiali
function LabMaterialsPage() {
  const { materials, loading, error, add, update } = useLabMaterials();
  const [name, setName] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [ce, setCe] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const result = await add(name, manufacturer, ce);
    setMessage(result.error ?? null);
    if (!result.error) {
      setName('');
      setManufacturer('');
      setCe('');
    }
  }

  async function commit(id: string, field: 'name' | 'manufacturer' | 'ceMark', value: string, previous: string) {
    if (value.trim() === previous.trim()) return;
    if (field === 'name' && !value.trim()) return;
    const result = await update(id, { [field]: value });
    setMessage(result.error ?? null);
  }

  const shown = materials.filter((m) => showArchived || !m.archivedAt);

  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold text-[var(--ink,#1c2624)]">Materiali</h1>
        <p className="mt-1.5 text-sm text-[var(--ink-soft,#45524f)]">
          Materiali, ki jih uporabljate. Pri nalogu jih izberete s seznama in dopišete LOT — proizvajalec in oznaka CE se prepišeta
          sama (tudi v izjavo).
        </p>
      </div>
      {loading ? (
        <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>
      ) : error ? (
        <p className="text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>
      ) : (
        <div className="overflow-x-auto rounded border border-[var(--line,#ccd6d4)] bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#f7faf9] text-xs uppercase text-[var(--ink-soft,#45524f)]">
              <tr>
                <th className="px-[21px] py-2 font-semibold">Material</th>
                <th className="px-[21px] py-2 font-semibold">Proizvajalec</th>
                <th className="px-[21px] py-2 font-semibold">Oznaka CE</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => (
                <tr key={m.id} className={`border-t border-[var(--line,#ccd6d4)] ${m.archivedAt ? 'opacity-50' : ''}`}>
                  <td className="px-2 py-1">
                    <input defaultValue={m.name} onBlur={(e) => commit(m.id, 'name', e.target.value, m.name)} className="w-full rounded border border-transparent px-3 py-1.5 text-sm hover:border-[var(--line,#ccd6d4)] focus:border-[var(--accent,#2e6e62)]" />
                  </td>
                  <td className="px-2 py-1">
                    <input
                      defaultValue={m.manufacturer ?? ''}
                      onBlur={(e) => commit(m.id, 'manufacturer', e.target.value, m.manufacturer ?? '')}
                      className="w-full rounded border border-transparent px-3 py-1.5 text-sm hover:border-[var(--line,#ccd6d4)] focus:border-[var(--accent,#2e6e62)]"
                    />
                  </td>
                  <td className="px-2 py-1">
                    <input
                      defaultValue={m.ceMark ?? ''}
                      onBlur={(e) => commit(m.id, 'ceMark', e.target.value, m.ceMark ?? '')}
                      placeholder="CE 0123"
                      className="w-full rounded border border-transparent px-3 py-1.5 text-sm hover:border-[var(--line,#ccd6d4)] focus:border-[var(--accent,#2e6e62)]"
                    />
                  </td>
                  <td className="whitespace-nowrap px-3 py-1 text-right">
                    <button
                      type="button"
                      onClick={() => update(m.id, { archived: !m.archivedAt })}
                      className="text-xs font-medium text-[var(--ink-soft,#45524f)] hover:underline"
                    >
                      {m.archivedAt ? 'Obnovi' : 'Arhiviraj'}
                    </button>
                  </td>
                </tr>
              ))}
              <tr className="border-t border-[var(--line,#ccd6d4)] bg-[#f7faf9]">
                <td className="px-2 py-2">
                  <input form="new-lab-material" value={name} onChange={(e) => setName(e.target.value)} placeholder="+ Nov material (npr. ProBase Cold)" maxLength={160} className={`w-full ${INPUT_CLASS}`} />
                </td>
                <td className="px-2 py-2">
                  <input form="new-lab-material" value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} placeholder="Proizvajalec" maxLength={120} className={`w-full ${INPUT_CLASS}`} />
                </td>
                <td className="px-2 py-2">
                  <input form="new-lab-material" value={ce} onChange={(e) => setCe(e.target.value)} placeholder="CE 0123" maxLength={40} className={`w-full ${INPUT_CLASS}`} />
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="submit"
                    form="new-lab-material"
                    disabled={!name.trim()}
                    className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    Dodaj
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <form id="new-lab-material" onSubmit={submit} />
      {message && <p className="text-sm text-[var(--danger,#b3261e)]">{message}</p>}
      {materials.some((m) => m.archivedAt) && (
        <button type="button" onClick={() => setShowArchived((v) => !v)} className="self-start text-xs text-[var(--ink-soft,#45524f)] hover:underline">
          {showArchived ? 'Skrij arhivirane' : 'Pokaži arhivirane'}
        </button>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Nastavitve
const SETTINGS_TABS = [
  { key: 'podatki', label: 'Podatki laboratorija' },
  { key: 'profil', label: 'Moj profil' },
  { key: 'uporabniki', label: 'Uporabniki' },
];

function LabSettingsPage() {
  const [tab, setTab] = useState('podatki');
  return (
    <>
      <div>
        <h1 className="text-2xl font-semibold text-[var(--ink,#1c2624)]">Nastavitve</h1>
        <p className="mt-1.5 text-sm text-[var(--ink-soft,#45524f)]">Nastavitve laboratorija.</p>
      </div>
      <CardTabs tabs={SETTINGS_TABS} selectedKey={tab} onSelect={setTab}>
        {({ squareTopLeft }) => (
          <div className={`rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-5 ${squareTopLeft ? 'rounded-tl-none' : ''}`}>
            {tab === 'podatki' && <LabDetailsForm />}
            {tab === 'profil' && <UserProfileSection />}
            {tab === 'uporabniki' && <PracticeUsersSection />}
          </div>
        )}
      </CardTabs>
    </>
  );
}

function LabDetailsForm() {
  const { role } = usePracticeContext();
  const { settings, error, save } = useLabSettings();
  const [draft, setDraft] = useState<LabSettings | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (error) return <p className="text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>;
  if (!settings) return <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>;
  const f = draft ?? settings;
  const readOnly = role !== 'owner';
  const set = (key: keyof LabSettings) => (e: { target: { value: string } }) => setDraft({ ...f, [key]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const result = await save(f);
    setBusy(false);
    setMessage(result.error ? { kind: 'error', text: result.error } : { kind: 'ok', text: 'Shranjeno.' });
    if (!result.error) setDraft(null);
  }

  return (
    <form onSubmit={submit} className="flex max-w-3xl flex-col gap-4">
      <p className="text-sm text-[var(--ink-soft,#45524f)]">
        Ti podatki se izpišejo na izjavi za pripomoček po meri (Priloga XIII Uredbe (EU) 2017/745).
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={LABEL_CLASS}>
          Polni naziv laboratorija
          <input value={f.legalName} onChange={set('legalName')} disabled={readOnly} maxLength={200} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          Naslov
          <input value={f.address} onChange={set('address')} disabled={readOnly} maxLength={300} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          Registracijska št. pri JAZMP
          <input value={f.registrationNo} onChange={set('registrationNo')} disabled={readOnly} maxLength={60} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          Odgovorna oseba
          <input value={f.responsiblePerson} onChange={set('responsiblePerson')} disabled={readOnly} maxLength={120} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          Kraj na izjavi
          <input value={f.statementPlace} onChange={set('statementPlace')} disabled={readOnly} maxLength={80} placeholder="npr. Ljubljana" className={INPUT_CLASS} />
        </label>
      </div>
      {!readOnly && (
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={busy || !draft}
            className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Shranjujem …' : 'Shrani podatke'}
          </button>
          {message && (
            <span className={`text-sm ${message.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>{message.text}</span>
          )}
        </div>
      )}
    </form>
  );
}
