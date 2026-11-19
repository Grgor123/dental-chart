import { useEffect, useImperativeHandle, useRef, useState, forwardRef, type ReactNode } from 'react';
import { GS, type ParsedUdi } from '../../lib/udi';
import { formatDateSl, isExpired, type MaterialProduct, type ShorterShelfLife } from '../../hooks/useMaterials';
import type { Room } from '../../hooks/useRooms';
import { CameraScanner } from './CameraScanner';

// Shared pieces of the material screens (stock + MDR traceability, migration
// 063): the scan field (handheld scanner + camera), the confirmation card
// shown for a new product / an expired package / a package with a longer
// shelf life than one still in stock (FEFO) / the ordinacija an opened
// package goes to, and the room picker.

export interface ScanFieldHandle {
  focus: () => void;
}

export const ScanField = forwardRef<
  ScanFieldHandle,
  { disabled?: boolean; placeholder: string; onScan: (text: string) => void; autoFocus?: boolean }
>(function ScanField({ disabled, placeholder, onScan, autoFocus }, ref) {
  const [code, setCode] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }), []);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  function submit() {
    const text = code;
    setCode('');
    if (text.trim()) onScan(text);
  }

  return (
    <>
      <input
        ref={inputRef}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onPaste={(e) => {
          // A pasted code goes in at once (a scanner sends Enter itself).
          const text = e.clipboardData.getData('text');
          if (!code.trim() && text.trim()) {
            e.preventDefault();
            onScan(text);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submit();
          } else if (e.ctrlKey && (e.key === ']' || e.code === 'BracketRight')) {
            // Many scanners type the GS1 separator as Ctrl+] — keep it.
            e.preventDefault();
            setCode((c) => c + GS);
          }
        }}
        disabled={disabled}
        placeholder={placeholder}
        aria-label="Koda UDI"
        className="min-w-[220px] flex-1 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 font-mono text-sm"
      />
      <button
        type="button"
        onClick={submit}
        disabled={disabled || !code.trim()}
        className="rounded border border-[var(--line,#ccd6d4)] px-2.5 py-1.5 text-xs disabled:opacity-50"
      >
        Dodaj
      </button>
      <button
        type="button"
        onClick={() => setCameraOpen(true)}
        disabled={disabled}
        className="flex items-center gap-1.5 rounded border border-[var(--line,#ccd6d4)] px-2.5 py-1.5 text-xs disabled:opacity-50"
      >
        <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <path d="M3 8V6a2 2 0 0 1 2-2h2M17 4h2a2 2 0 0 1 2 2v2M21 16v2a2 2 0 0 1-2 2h-2M7 20H5a2 2 0 0 1-2-2v-2" />
          <path d="M7 8v8M10 8v8M13 8v8M16 8v8" />
        </svg>
        Kamera
      </button>
      {cameraOpen && (
        <CameraScanner
          onClose={() => setCameraOpen(false)}
          onScan={(text) => {
            setCameraOpen(false);
            onScan(text);
          }}
        />
      )}
    </>
  );
});

function Detail({ label, value, danger }: { label: string; value: string | null; danger?: boolean }) {
  if (!value) return null;
  return (
    <span className={danger ? 'font-semibold text-[var(--danger,#b3261e)]' : undefined}>
      {label} {value}
    </span>
  );
}

/** LOT · SN · Rok · UDI-DI line. */
export function PackageDetails({
  pkg,
}: {
  pkg: { lot: string | null; serial: string | null; expiryDate: string | null; productCode: string };
}) {
  const expired = isExpired(pkg.expiryDate);
  return (
    <span className="flex flex-wrap gap-x-3 text-xs text-[var(--ink-soft,#45524f)]">
      <Detail label="LOT" value={pkg.lot} />
      <Detail label="SN" value={pkg.serial} />
      <Detail
        label="Rok"
        value={pkg.expiryDate ? `${formatDateSl(pkg.expiryDate)}${expired ? ' — potekel' : ''}` : null}
        danger={expired}
      />
      <span className="text-[var(--muted,#6f7c79)]">UDI-DI {pkg.productCode}</span>
    </span>
  );
}

export interface PendingScan {
  scan: ParsedUdi;
  product: MaterialProduct | null;
  shorter: ShorterShelfLife[];
}

export interface NewProductFlags {
  trackMdr: boolean;
  singleUse: boolean;
}

/**
 * Asks before a scan is used: names a new product (whether MDR data is
 * tracked for it, and whether it's single use), warns about an expired
 * package and about a package of the same product with a shorter shelf life
 * still in stock (FEFO), and — when opening in a clinic with several
 * ordinacije — asks where the package will be used.
 */
export function PendingScanCard({
  pending,
  busy,
  confirmLabel,
  extra,
  mdrEnabled,
  defaultTrackMdr = true,
  room,
  onConfirm,
  onCancel,
}: {
  pending: PendingScan;
  busy: boolean;
  confirmLabel: string;
  extra?: ReactNode;
  /** The practice's MDR switch — off hides the MDR tick. */
  mdrEnabled: boolean;
  defaultTrackMdr?: boolean;
  /** Where an opened package will be used (shown with several rooms). */
  room?: { rooms: Room[]; value: string | null; onChange: (id: string) => void };
  onConfirm: (newName: string, flags: NewProductFlags) => void;
  onCancel: () => void;
}) {
  const [newName, setNewName] = useState('');
  const [trackMdr, setTrackMdr] = useState(mdrEnabled && defaultTrackMdr);
  const [singleUse, setSingleUse] = useState(false);
  const flags = { trackMdr: mdrEnabled && trackMdr, singleUse: mdrEnabled && trackMdr && singleUse };
  const expired = isExpired(pending.scan.expiry);
  const warn = expired || pending.shorter.length > 0;
  const needsName = !pending.product;
  const canConfirm = !busy && (!needsName || !!newName.trim());
  const label = warn ? `Vseeno — ${confirmLabel.toLowerCase()}` : confirmLabel;

  return (
    <div
      className={`flex flex-col gap-2 rounded border p-3 ${
        expired
          ? 'border-[var(--danger,#b3261e)] bg-[var(--danger-bg,#fdecea)]'
          : pending.shorter.length
            ? 'border-[#d99a00] bg-[#fff6e0]'
            : 'border-[var(--line,#ccd6d4)] bg-[#f6f8f7]'
      }`}
    >
      {expired && (
        <p className="text-sm font-semibold text-[var(--danger,#b3261e)]">
          Rok uporabnosti je potekel {formatDateSl(pending.scan.expiry)}. Paketa ne uporabljajte.
        </p>
      )}
      {pending.shorter.length > 0 && (
        <div className="text-sm text-[#7a4f00]">
          <p className="font-semibold">Na zalogi je isti izdelek s krajšim rokom uporabe — najprej porabite tega:</p>
          <ul className="mt-1 list-disc pl-5">
            {pending.shorter.map((s) => (
              <li key={`${s.lot}|${s.expiryDate}`}>
                LOT {s.lot ?? '—'}, rok {formatDateSl(s.expiryDate)} ({s.count}{' '}
                {s.count === 1 ? 'paket' : s.count === 2 ? 'paketa' : s.count < 5 ? 'paketi' : 'paketov'})
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="text-sm text-[var(--ink,#1c2624)]">
        {pending.product ? <strong>{pending.product.name}</strong> : <strong>Nov izdelek — prvič skeniran</strong>}
        <div>
          <PackageDetails
            pkg={{
              lot: pending.scan.lot,
              serial: pending.scan.serial,
              expiryDate: pending.scan.expiry,
              productCode: pending.scan.productCode,
            }}
          />
        </div>
        {!pending.scan.fullyParsed && (
          <p className="text-xs text-[#8a5a00]">
            Kode ni bilo mogoče v celoti preveriti (manjkajoč ločilni znak ali napačna kontrolna številka) — primerjajte LOT in rok z
            embalažo.
          </p>
        )}
      </div>
      {needsName && (
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
            Naziv izdelka (zapomnimo si ga za naslednjič)
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canConfirm) {
                  e.preventDefault();
                  onConfirm(newName, flags);
                }
              }}
              placeholder="npr. Filtek Supreme XTE A2"
              className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]"
            />
          </label>
          {mdrEnabled && (
            <label className="flex items-center gap-2 text-xs text-[var(--ink-soft,#45524f)]">
              <input type="checkbox" checked={trackMdr} onChange={(e) => setTrackMdr(e.target.checked)} />
              <span>
                <strong className="text-[var(--ink,#1c2624)]">Sledi podatkom MDR za ta izdelek</strong> — uporaba se beleži pri pacientu
                (LOT, SN, zob)
              </span>
            </label>
          )}
          {mdrEnabled && trackMdr && (
            <label className="ml-5 flex items-center gap-2 text-xs text-[var(--ink-soft,#45524f)]">
              <input type="checkbox" checked={singleUse} onChange={(e) => setSingleUse(e.target.checked)} />
              En paket za enega pacienta (implantat, kostni nadomestek, membrana …)
            </label>
          )}
        </div>
      )}
      {room && room.rooms.length > 1 && (
        <RoomPicker rooms={room.rooms} value={room.value} onChange={room.onChange} label="Paket bo uporabljen v:" />
      )}
      {extra}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!canConfirm}
          onClick={() => onConfirm(newName, flags)}
          className={`rounded px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
            expired ? 'bg-[var(--danger,#b3261e)]' : pending.shorter.length ? 'bg-[#b26a00]' : 'bg-[var(--accent,#2e6e62)]'
          }`}
        >
          {label}
        </button>
        <button type="button" onClick={onCancel} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-xs">
          Prekliči
        </button>
      </div>
    </div>
  );
}

/** Room picker (hidden when the practice has no rooms). */
export function RoomPicker({
  rooms,
  value,
  onChange,
  label = 'Ordinacija',
}: {
  rooms: Room[];
  value: string | null;
  onChange: (id: string) => void;
  label?: string;
}) {
  if (rooms.length === 0) return null;
  return (
    <label className="flex items-center gap-1.5 text-xs text-[var(--ink-soft,#45524f)]">
      {label}
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        className="rounded border border-[var(--line,#ccd6d4)] px-1.5 py-1 text-xs text-[var(--ink,#1c2624)]"
      >
        {rooms.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export const roomName = (rooms: Room[], id: string | null) => (id ? (rooms.find((r) => r.id === id)?.name ?? 'Neznana ordinacija') : '');
