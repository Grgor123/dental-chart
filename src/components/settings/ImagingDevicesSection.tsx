import { useEffect, useState, type FormEvent } from 'react';
import { deviceOnline, useImagingDevices, type ImagingDevice } from '../../hooks/useImagingDevices';
import { PAGES_BASE } from '../../lib/publicPages';
import { ConfirmDialog } from '../ui/ConfirmDialog';

// Nastavitve → Slikovne naprave (migration 077, owners): the PCs that send
// X-rays from the imaging software (CLINIVIEW …) into the app. Each one runs
// the small Windows program "Prevzem slik" with its own key — shown once,
// right after the device is added. Revoking a key stops that PC at once.

export const HELPER_DOWNLOAD_URL = `${PAGES_BASE}/imaging-helper/PrevzemSlik.exe`;

const INPUT_CLASS =
  'rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)] outline-none focus:border-[var(--accent,#2e6e62)]';
const LINK_BUTTON = 'text-xs font-medium text-[var(--accent,#2e6e62)] hover:underline disabled:opacity-50';

function formatDateTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString('sl-SI', { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

function Status({ device }: { device: ImagingDevice }) {
  if (device.revokedAt) return <span className="text-xs">Preklicana {formatDateTime(device.revokedAt)}</span>;
  if (deviceOnline(device)) return <span className="text-xs font-semibold text-[var(--accent,#2e6e62)]">● Povezana</span>;
  if (!device.lastSeenAt) return <span className="text-xs text-[#8a5a00]">Še ni bila povezana</span>;
  return <span className="text-xs text-[#8a5a00]">○ Zadnjič {formatDateTime(device.lastSeenAt)}</span>;
}

export function ImagingDevicesSection() {
  const { devices, error, reload, createDevice, revokeDevice } = useImagingDevices();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<ImagingDevice | null>(null);

  // Keep the connection status fresh while the tab is open.
  useEffect(() => {
    const timer = setInterval(() => void reload(), 20000);
    return () => clearInterval(timer);
  }, [reload]);

  async function copyKey(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setCopyNote('Kopirano ✓');
    } catch {
      setCopyNote('Kopiranje ni uspelo — kliknite ključ (označi se v celoti) in pritisnite Ctrl+C.');
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Vpišite ime naprave (npr. »Rentgen — ordinacija 1«).');
      return;
    }
    setBusy(true);
    const result = await createDevice(name);
    setBusy(false);
    setFormError(result.error ?? null);
    if (result.key) {
      setNewKey(result.key);
      setCopyNote(null);
      setName('');
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Slikovne naprave</h3>
        <p className="mt-1 max-w-[900px] text-sm text-[var(--ink-soft,#45524f)]">
          Rentgenske posnetke iz programa CLINIVIEW (ali drugega rentgenskega programa) prenese v kartoteko majhen program »Prevzem slik«
          na računalniku ob rentgenu. Program spremlja mapo, v katero rentgenski program izvaža posnetke, in vsak nov posnetek pošlje sem.
          Posnetek se shrani pacientu, ki na kartoteki čaka (»Prevzemi iz CLINIVIEW« na zavihku Rentgeni), sicer pacientu z enakim imenom
          in datumom rojstva v datoteki DICOM; ostali so v »Nerazvrščeni posnetki«.
        </p>
      </div>
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}

      {newKey && (
        <div className="flex flex-col gap-2 rounded border border-[#e6c34a] bg-[#fff8e1] p-3 text-sm">
          <strong>Naprava je dodana — ključ kopirajte zdaj, pozneje ga ne bo več mogoče videti.</strong>
          <div className="flex flex-wrap items-center gap-2">
            <code className="select-all break-all rounded bg-white px-2 py-1 text-xs">{newKey}</code>
            <button type="button" className={LINK_BUTTON} onClick={() => void copyKey(newKey)}>
              Kopiraj
            </button>
            {copyNote && <span className="text-xs">{copyNote}</span>}
            <button
              type="button"
              className={LINK_BUTTON}
              onClick={() => {
                setNewKey(null);
                setCopyNote(null);
              }}
            >
              Zapri
            </button>
          </div>
          <p className="text-xs">Ključ prilepite v program Prevzem slik na rentgenskem računalniku (navodila spodaj). Ne pošiljajte ga po e-pošti.</p>
        </div>
      )}

      {devices.length > 0 && (
        <div className="overflow-x-auto rounded border border-[var(--line,#ccd6d4)]">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#f7faf9] text-xs uppercase text-[var(--ink-soft,#45524f)]">
              <tr>
                <th className="px-3 py-2 font-semibold">Naprava</th>
                <th className="px-3 py-2 font-semibold">Stanje</th>
                <th className="px-3 py-2 font-semibold">Mapa</th>
                <th className="px-3 py-2 font-semibold">Zadnji posnetek</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id} className={`border-t border-[var(--line,#ccd6d4)] ${d.revokedAt ? 'text-[var(--muted,#6f7c79)]' : ''}`}>
                  <td className="px-3 py-2">
                    {d.name}
                    <div className="font-mono text-[11px] text-[var(--muted,#6f7c79)]">
                      {d.keyPrefix}…{d.helperVersion ? ` · v${d.helperVersion}` : ''}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <Status device={d} />
                  </td>
                  <td className="break-all px-3 py-2 text-xs">{d.watchFolder ?? '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {formatDateTime(d.lastUploadAt)}
                    {d.uploadCount > 0 && <span className="text-xs text-[var(--muted,#6f7c79)]"> ({d.uploadCount}×)</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {!d.revokedAt && (
                      <button type="button" onClick={() => setConfirmRevoke(d)} className="text-xs font-medium text-[var(--danger,#b3261e)] hover:underline">
                        Prekliči ključ
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form onSubmit={handleCreate} className="flex flex-wrap items-end gap-3 rounded border border-dashed border-[var(--line,#ccd6d4)] p-4">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-[var(--ink-soft,#45524f)]">Ime naprave</span>
          <input value={name} maxLength={80} placeholder="npr. Rentgen — ordinacija 1" onChange={(e) => setName(e.target.value)} className={`${INPUT_CLASS} w-72`} />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
        >
          {busy ? 'Dodajam …' : '+ Dodaj napravo'}
        </button>
        {formError && <p className="w-full text-sm text-[var(--danger,#b3261e)]">{formError}</p>}
      </form>

      <details className="rounded border border-[var(--line,#ccd6d4)] p-4 text-sm text-[var(--ink,#1c2624)]" open={devices.length === 0}>
        <summary className="cursor-pointer font-semibold">Navodila za namestitev</summary>
        <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5 text-[var(--ink-soft,#45524f)]">
          <li>Zgoraj dodajte napravo in kopirajte ključ.</li>
          <li>
            Na računalniku, kjer teče CLINIVIEW, prenesite program{' '}
            <a href={HELPER_DOWNLOAD_URL} className="font-semibold text-[var(--accent,#2e6e62)] hover:underline">
              PrevzemSlik.exe
            </a>{' '}
            in ga shranite npr. v mapo Dokumenti. Namestitev ni potrebna. Windows lahko ob prvem zagonu opozori, da program ni podpisan —
            izberite »Več informacij« → »Vseeno zaženi«.
          </li>
          <li>
            Ob zagonu se odpre okno z nastavitvami: prilepite ključ, izberite mapo za izvoz posnetkov (npr. <code>C:\RTG-izvoz</code>) in
            pustite obkljukano »Zaženi ob prijavi v Windows«. Kliknite »Preizkusi povezavo«, nato »Shrani«. Program je odslej ikona ob uri.
          </li>
          <li>
            V CLINIVIEW nastavite izvoz posnetkov v to mapo — najbolje v obliki DICOM (vsebuje ime in datum rojstva pacienta, zato se posnetek
            lahko dodeli sam). Izvoz v JPG prav tako deluje, vendar se dodeli le pacientu, ki čaka.
          </li>
          <li>
            Pri pacientu na zavihku Rentgeni kliknite »Prevzemi iz CLINIVIEW«, nato posnetke izvozite. Prenesene datoteke program premakne v
            podmapo »Poslano«.
          </li>
        </ol>
      </details>

      {confirmRevoke && (
        <ConfirmDialog
          confirmLabel="Prekliči ključ"
          onCancel={() => setConfirmRevoke(null)}
          onConfirm={() => {
            const d = confirmRevoke;
            setConfirmRevoke(null);
            void revokeDevice(d.id);
          }}
        >
          Ali res želite preklicati ključ naprave <strong>{confirmRevoke.name}</strong>? Program Prevzem slik na tem računalniku ne bo več mogel
          pošiljati posnetkov.
        </ConfirmDialog>
      )}
    </div>
  );
}
