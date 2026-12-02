import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DecodeHintType as DecodeHint } from '@zxing/library';

// Reads a UDI barcode with the device camera (phone/tablet, or a laptop
// webcam): GS1 DataMatrix, GS1-128, QR, and Code 39 for HIBC. The ZXing
// library is loaded only when the camera is opened. Calls onScan once with
// the decoded text (GS1 separators kept as ASCII 29), then stops — or, with
// `continuous` (the phone's Prevzem / Inventura: box after box), keeps going,
// ignoring the same code again within 2.5 s, and shows `status` (the last
// result) under the picture.
export function CameraScanner({
  onScan,
  onClose,
  continuous = false,
  status,
}: {
  onScan: (text: string) => void;
  onClose: () => void;
  continuous?: boolean;
  status?: ReactNode;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    let stop: (() => void) | null = null;
    let cancelled = false;
    let done = false;
    (async () => {
      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import('@zxing/browser'),
          import('@zxing/library'),
        ]);
        if (cancelled || !videoRef.current) return;
        const hints = new Map<DecodeHint, unknown>();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.DATA_MATRIX,
          BarcodeFormat.CODE_128,
          BarcodeFormat.QR_CODE,
          BarcodeFormat.CODE_39,
          BarcodeFormat.AZTEC,
        ]);
        hints.set(DecodeHintType.ASSUME_GS1, true);
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints);
        let controls: { stop: () => void } | null = null;
        let last = { text: '', at: 0 };
        controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
          videoRef.current,
          (result) => {
            if (!result || done) return;
            const text = result.getText();
            if (continuous) {
              if (text === last.text && Date.now() - last.at < 2500) return;
              last = { text, at: Date.now() };
              navigator.vibrate?.(60);
              onScanRef.current(text);
              return;
            }
            done = true;
            controls?.stop();
            onScanRef.current(text);
          }
        );
        stop = () => controls?.stop();
        if (cancelled || done) stop();
        else setStarting(false);
      } catch (e) {
        if (cancelled) return;
        const name = e instanceof Error ? e.name : '';
        setError(
          name === 'NotAllowedError'
            ? 'Dostop do kamere ni dovoljen. Dovolite ga v nastavitvah brskalnika (ikona ob naslovu strani).'
            : name === 'NotFoundError' || name === 'OverconstrainedError'
              ? 'Kamere ni mogoče najti.'
              : `Kamere ni mogoče zagnati${e instanceof Error && e.message ? `: ${e.message}` : '.'}`
        );
        setStarting(false);
      }
    })();
    return () => {
      cancelled = true;
      stop?.();
    };
    // `continuous` is fixed for the life of the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Skeniranje s kamero">
      <div className="w-full max-w-md rounded-md bg-white p-4 shadow-lg">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--ink,#1c2624)]">{continuous ? 'Skenirajte škatlo za škatlo' : 'Skenirajte kodo UDI'}</h2>
          <button type="button" onClick={onClose} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm">
            {continuous ? 'Končaj' : 'Zapri'}
          </button>
        </div>
        {error ? (
          <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>
        ) : (
          <>
            <div className="relative overflow-hidden rounded bg-black">
              <video ref={videoRef} className="block aspect-[4/3] w-full object-cover" muted playsInline />
              <div className="pointer-events-none absolute inset-[22%] rounded border-2 border-white/80" />
            </div>
            <p className="mt-2 text-xs text-[var(--ink-soft,#45524f)]">
              {starting ? 'Zaganjam kamero …' : 'Kodo (kvadratno DataMatrix ali črtno) približajte, da zapolni okvir, in držite mirno.'}
            </p>
            {status && <div className="mt-2">{status}</div>}
          </>
        )}
      </div>
    </div>
  );
}
