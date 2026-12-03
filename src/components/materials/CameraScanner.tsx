import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DecodeHintType as DecodeHint } from '@zxing/library';

// Reads a UDI barcode with the device camera (phone/tablet, or a laptop
// webcam): GS1 DataMatrix, GS1-128, QR, and Code 39 for HIBC. The ZXing
// library is loaded only when the camera is opened. Calls onScan once with
// the decoded text (GS1 separators kept as ASCII 29), then stops — or, with
// `continuous` (the phone's Prevzem / Inventura: box after box), keeps going,
// ignoring the same code again within 2.5 s, and shows `status` (the last
// result) under the picture.
// The Barcode Detection API isn't in TypeScript's DOM types yet.
interface DetectedBarcode {
  rawValue: string;
}
interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorClass {
  new (options: { formats: string[] }): NativeBarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
}

const NATIVE_FORMATS = ['data_matrix', 'code_128', 'qr_code', 'code_39', 'aztec'];

/** The browser's own barcode reader, if it can read DataMatrix; else null. */
async function nativeDetector(): Promise<NativeBarcodeDetector | null> {
  const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;
  if (!Detector) return null;
  try {
    const supported = await Detector.getSupportedFormats();
    if (!supported.includes('data_matrix')) return null;
    return new Detector({ formats: NATIVE_FORMATS.filter((f) => supported.includes(f)) });
  } catch {
    return null;
  }
}

/** Continuous autofocus where the camera offers it (small codes up close). */
async function improveFocus(stream: MediaStream): Promise<void> {
  const track = stream.getVideoTracks()[0];
  if (!track?.getCapabilities) return;
  try {
    const caps = track.getCapabilities() as MediaTrackCapabilities & { focusMode?: string[] };
    if (caps.focusMode?.includes('continuous')) {
      await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] });
    }
  } catch {
    // not supported — the camera's default focus stays
  }
}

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
    let last = { text: '', at: 0 };
    // Shared handling of a decoded code; returns true when scanning should stop.
    const handle = (text: string): boolean => {
      if (done || !text) return false;
      if (continuous) {
        if (text === last.text && Date.now() - last.at < 2500) return false;
        last = { text, at: Date.now() };
        navigator.vibrate?.(60);
        onScanRef.current(text);
        return false;
      }
      done = true;
      navigator.vibrate?.(60);
      onScanRef.current(text);
      return true;
    };
    (async () => {
      try {
        // 1. The browser's own reader (Chrome on Android: Google's barcode
        //    scanner) — far better than ZXing at small / shiny DataMatrix UDI
        //    codes. ZXing below is the fallback (desktop Chrome, Safari, Firefox).
        const native = await nativeDetector();
        if (cancelled) return;
        if (native && videoRef.current) {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
            audio: false,
          });
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          await improveFocus(stream);
          const video = videoRef.current;
          video.srcObject = stream;
          await video.play().catch(() => undefined);
          let timer: number | null = null;
          let busy = false;
          stop = () => {
            if (timer !== null) window.clearInterval(timer);
            stream.getTracks().forEach((t) => t.stop());
          };
          timer = window.setInterval(async () => {
            if (busy || done || video.readyState < 2) return;
            busy = true;
            try {
              const codes = await native.detect(video);
              const text = codes[0]?.rawValue ?? '';
              if (text && handle(text)) stop?.();
            } catch {
              // a frame that can't be read — try the next one
            } finally {
              busy = false;
            }
          }, 150);
          setStarting(false);
          return;
        }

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
        controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } },
          videoRef.current,
          (result) => {
            if (!result) return;
            if (handle(result.getText())) controls?.stop();
          }
        );
        const src = videoRef.current.srcObject;
        if (src instanceof MediaStream) await improveFocus(src);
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
