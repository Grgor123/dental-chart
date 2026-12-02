import { useEffect, useState, type ReactNode } from 'react';
import { GS } from '../../../lib/udi';
import { CameraScanner } from '../../materials/CameraScanner';

// Shared pieces of the phone's Skeniraj tab (Gregor, 2026-12-02 — feature
// list row 104): the big camera button (continuous for box-after-box jobs),
// a small field for a typed / pasted code or a Bluetooth scanner, and the
// message cards.

export interface Message {
  text: string;
  tone: 'ok' | 'warn' | 'error';
}

export function MessageCard({ message }: { message: Message | null }) {
  if (!message) return null;
  const cls =
    message.tone === 'ok'
      ? 'bg-[#e6f3ef] text-[var(--accent,#2e6e62)]'
      : message.tone === 'warn'
        ? 'bg-[#fff6e5] text-[#6b4a00]'
        : 'bg-[#fdecea] text-[var(--danger,#b3261e)]';
  return <p className={`rounded-xl px-3 py-2.5 text-sm ${cls}`}>{message.text}</p>;
}

export function Card({ title, children, className = '' }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-2 rounded-xl bg-white p-3 shadow-sm ${className}`}>
      {title && <div className="text-sm font-semibold text-[var(--ink,#1c2624)]">{title}</div>}
      {children}
    </div>
  );
}

export const mobileInput = 'w-full rounded-lg border border-[var(--line,#ccd6d4)] bg-white px-3 py-2.5 text-base text-[var(--ink,#1c2624)]';
export const mobileLabel = 'flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]';
export const primaryButton = 'rounded-full bg-[var(--accent,#2e6e62)] px-4 py-3 text-base font-semibold text-white disabled:opacity-50';
export const secondaryButton = 'rounded-full border border-[var(--line,#ccd6d4)] bg-white px-4 py-2.5 text-sm text-[var(--ink,#1c2624)] disabled:opacity-50';

/**
 * The camera button and, below it, a field for a typed / pasted code (or a
 * Bluetooth scanner, which types and presses Enter). `continuous` keeps the
 * camera open box after box, showing `status` (the last result) under it.
 */
export function ScanControls({
  onScan,
  disabled,
  continuous = false,
  status,
  label = 'Skeniraj',
  closeCamera = false,
}: {
  onScan: (text: string) => void;
  disabled?: boolean;
  continuous?: boolean;
  status?: ReactNode;
  label?: string;
  /** Closes the camera (e.g. an unknown code that needs naming first). */
  closeCamera?: boolean;
}) {
  const [camera, setCamera] = useState(false);
  useEffect(() => {
    if (closeCamera) setCamera(false);
  }, [closeCamera]);
  const [code, setCode] = useState('');
  function submit() {
    const text = code;
    setCode('');
    if (text.trim()) onScan(text);
  }
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setCamera(true)}
        className="flex items-center justify-center gap-3 rounded-2xl bg-[var(--accent,#2e6e62)] py-5 text-lg font-semibold text-white shadow-md active:scale-[0.99] disabled:opacity-50"
      >
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" aria-hidden="true">
          <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M11 8v8M14 8v8M17 8v8" />
        </svg>
        {label}
      </button>
      <div className="flex gap-2">
        <input
          value={code}
          disabled={disabled}
          onChange={(e) => setCode(e.target.value)}
          onPaste={(e) => {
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
              e.preventDefault();
              setCode((c) => c + GS);
            }
          }}
          placeholder="ali vpišite / prilepite kodo"
          aria-label="Koda"
          className={`${mobileInput} min-w-0 flex-1 font-mono text-sm`}
        />
        <button type="button" disabled={disabled || !code.trim()} onClick={submit} className={secondaryButton}>
          Dodaj
        </button>
      </div>
      {camera && (
        <CameraScanner
          continuous={continuous}
          status={status}
          onClose={() => setCamera(false)}
          onScan={(text) => {
            if (!continuous) setCamera(false);
            onScan(text);
          }}
        />
      )}
    </div>
  );
}

/** "3 paketi". */
export function packagesLabel(n: number): string {
  return `${n} ${n === 1 ? 'paket' : n === 2 ? 'paketa' : n === 3 || n === 4 ? 'paketi' : 'paketov'}`;
}
