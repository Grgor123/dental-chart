import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DecodeHintType as DecodeHint } from '@zxing/library';

// Reads a UDI barcode with the device camera (phone/tablet, or a laptop
// webcam): GS1 DataMatrix, GS1-128, QR, and Code 39 / DataMatrix for HIBC.
// Full screen, like a phone's scanner app (Gregor, 2026-12-03: the small
// window couldn't read a HIBC DataMatrix his scanner app reads at once):
//   - the MAIN back camera (Samsung phones often hand the browser the
//     ultra-wide one, which can't focus up close),
//   - zoom (2× to start, slider) so the code fills the frame from a distance
//     the camera can focus at; flashlight; tap the picture to refocus,
//   - the browser's own reader (Chrome on Android: Google's barcode scanner)
//     where it can read DataMatrix, ZXing (loaded only then) elsewhere.
// Calls onScan once with the decoded text (GS1 separators kept as ASCII 29),
// then stops — or, with `continuous` (the phone's Prevzem / Inventura: box
// after box), keeps going, ignoring the same code until it has left the picture, and
// shows `status` (the last result) at the bottom.

// The Barcode Detection API isn't in TypeScript's DOM types yet.
interface DetectedBarcode {
  rawValue: string;
  format?: string;
}
interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorClass {
  new (options: { formats: string[] }): NativeBarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
}
type CameraCaps = MediaTrackCapabilities & {
  focusMode?: string[];
  zoom?: { min: number; max: number; step?: number };
  torch?: boolean;
};

// UDI (DataMatrix, GS1-128, HIBC Code 39, QR) and the ordinary retail
// barcodes (EAN-13 / EAN-8 / UPC, ITF-14 on outer boxes) — Gregor, 2026-12-04.
const NATIVE_FORMATS = ['data_matrix', 'code_128', 'qr_code', 'code_39', 'aztec', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf'];
const START_ZOOM = 2;

// 2D codes and Code 128 / 39 carry the UDI and have strong error checks: when
// the picture has one, it wins over a 1D retail barcode.
const PREFERRED_FORMATS = ['data_matrix', 'qr_code', 'aztec', 'code_128', 'code_39'];

/** GS1 mod-10 check digit of a numeric code (EAN, UPC, ITF-14). */
function gs1CheckOk(digits: string): boolean {
  if (!/^\d{8,14}$/.test(digits)) return false;
  const body = digits.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

/** Is this read believable? ITF has almost no error checking, so the camera
 *  "sees" short ITF numbers in a DataMatrix or printed text (Gregor
 *  2026-12-08: Dekaseptol's UDI came out as "To ni koda UDI ali EAN"). Only
 *  a real ITF-14 with a valid check digit is kept; EAN / UPC need theirs too. */
function plausibleRead(format: string | undefined, text: string): boolean {
  const f = (format ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (f === 'itf') return text.length === 14 && gs1CheckOk(text);
  if (f === 'ean13' || f === 'ean8' || f === 'upca' || f === 'upce') return f === 'upce' || gs1CheckOk(text);
  return true;
}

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

const VIDEO_SIZE = { width: { ideal: 1920 }, height: { ideal: 1080 } };

/** The back camera, switched to the main one when the phone lists several
 *  (Android labels them "camera2 0, facing back", "camera2 2, facing back" —
 *  the lowest number is the main camera). */
async function openBackCamera(): Promise<MediaStream> {
  let stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, ...VIDEO_SIZE },
    audio: false,
  });
  try {
    // Labels are only readable once permission is granted (above).
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const back = devices
      .filter((d) => /back|rear|environment|zadnj/i.test(d.label))
      .map((d) => ({ d, n: Number(/(\d+)/.exec(d.label)?.[1] ?? 999) }))
      .sort((a, b) => a.n - b.n);
    const main = back[0]?.d;
    const current = stream.getVideoTracks()[0]?.getSettings().deviceId;
    if (back.length > 1 && main && main.deviceId && main.deviceId !== current) {
      stream.getTracks().forEach((t) => t.stop());
      stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: main.deviceId }, ...VIDEO_SIZE },
        audio: false,
      });
    }
  } catch {
    // keep whichever camera we got
  }
  return stream;
}

async function applyAdvanced(track: MediaStreamTrack, set: Record<string, unknown>): Promise<void> {
  try {
    await track.applyConstraints({ advanced: [set as MediaTrackConstraintSet] });
  } catch {
    // the camera doesn't support it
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
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number; step: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [hasTorch, setHasTorch] = useState(false);
  const [torch, setTorch] = useState(false);
  const [engine, setEngine] = useState('');
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    let stop: (() => void) | null = null;
    let cancelled = false;
    let done = false;
    // `seen` = when the last code was last in the picture. The same code counts
    // again only after it has been out of the picture for 1.5 s — holding the
    // camera on one box must not add it again and again (Gregor, 2026-12-03:
    // one box counted 3×).
    let last = { text: '', seen: 0 };
    // Shared handling of a decoded code; returns true when scanning should stop.
    const handle = (text: string): boolean => {
      if (done || !text) return false;
      if (continuous) {
        const now = Date.now();
        if (text === last.text && now - last.seen < 1500) {
          last.seen = now;
          return false;
        }
        last = { text, seen: now };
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
        const stream = await openBackCamera();
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) {
          // Nothing to show it in — release the camera, or it stays on.
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        trackRef.current = track;
        let timer: number | null = null;
        let zxingStop: (() => void) | null = null;
        stop = () => {
          if (timer !== null) window.clearInterval(timer);
          zxingStop?.();
          stream.getTracks().forEach((t) => t.stop());
        };

        // Focus, zoom, flashlight — whatever this camera offers.
        const caps = (track.getCapabilities?.() ?? {}) as CameraCaps;
        if (caps.focusMode?.includes('continuous')) await applyAdvanced(track, { focusMode: 'continuous' });
        if (caps.zoom && caps.zoom.max > caps.zoom.min) {
          const range = { min: caps.zoom.min, max: Math.min(caps.zoom.max, 8), step: caps.zoom.step || 0.1 };
          const start = Math.min(Math.max(START_ZOOM, range.min), range.max);
          await applyAdvanced(track, { zoom: start });
          setZoomRange(range);
          setZoom(start);
        }
        setHasTorch(caps.torch === true);

        const native = await nativeDetector();
        if (cancelled) return;
        if (native) {
          setEngine('sistemski bralnik');
          video.srcObject = stream;
          await video.play().catch(() => undefined);
          let busy = false;
          timer = window.setInterval(async () => {
            if (busy || done || video.readyState < 2) return;
            busy = true;
            try {
              const codes = (await native.detect(video)).filter((c) => c.rawValue && plausibleRead(c.format, c.rawValue));
              const best = codes.find((c) => PREFERRED_FORMATS.includes(c.format ?? '')) ?? codes[0];
              const text = best?.rawValue ?? '';
              if (text && handle(text)) stop?.();
            } catch {
              // a frame that can't be read — try the next one
            } finally {
              busy = false;
            }
          }, 120);
        } else {
          setEngine('ZXing');
          const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
            import('@zxing/browser'),
            import('@zxing/library'),
          ]);
          if (cancelled) return;
          const hints = new Map<DecodeHint, unknown>();
          hints.set(DecodeHintType.POSSIBLE_FORMATS, [
            BarcodeFormat.DATA_MATRIX,
            BarcodeFormat.CODE_128,
            BarcodeFormat.QR_CODE,
            BarcodeFormat.CODE_39,
            BarcodeFormat.AZTEC,
            BarcodeFormat.EAN_13,
            BarcodeFormat.EAN_8,
            BarcodeFormat.UPC_A,
            BarcodeFormat.UPC_E,
            BarcodeFormat.ITF,
          ]);
          hints.set(DecodeHintType.ASSUME_GS1, true);
          hints.set(DecodeHintType.TRY_HARDER, true);
          const reader = new BrowserMultiFormatReader(hints);
          const controls = await reader.decodeFromStream(stream, video, (result) => {
            if (!result) return;
            if (!plausibleRead(BarcodeFormat[result.getBarcodeFormat()], result.getText())) return;
            if (handle(result.getText())) stop?.();
          });
          zxingStop = () => controls.stop();
        }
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
      trackRef.current = null;
      stop?.();
    };
    // `continuous` is fixed for the life of the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeZoom = (value: number) => {
    setZoom(value);
    if (trackRef.current) void applyAdvanced(trackRef.current, { zoom: value });
  };
  const toggleTorch = () => {
    const next = !torch;
    setTorch(next);
    if (trackRef.current) void applyAdvanced(trackRef.current, { torch: next });
  };
  // Tap the picture: ask the camera to focus again.
  const refocus = () => {
    const track = trackRef.current;
    if (!track) return;
    const caps = (track.getCapabilities?.() ?? {}) as CameraCaps;
    if (caps.focusMode?.includes('single-shot')) {
      void applyAdvanced(track, { focusMode: 'single-shot' }).then(() =>
        caps.focusMode?.includes('continuous') ? applyAdvanced(track, { focusMode: 'continuous' }) : undefined
      );
    } else if (caps.focusMode?.includes('continuous')) {
      void applyAdvanced(track, { focusMode: 'continuous' });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label="Skeniranje s kamero">
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <h2 className="text-sm font-semibold">{continuous ? 'Skenirajte škatlo za škatlo' : 'Skenirajte kodo UDI'}</h2>
        <div className="flex items-center gap-2">
          {hasTorch && (
            <button
              type="button"
              onClick={toggleTorch}
              aria-pressed={torch}
              className={`rounded border px-3 py-1.5 text-sm ${torch ? 'border-yellow-300 bg-yellow-300 text-black' : 'border-white/60'}`}
            >
              Luč
            </button>
          )}
          {!continuous && (
            <button type="button" onClick={onClose} className="rounded border border-white/60 px-3 py-1.5 text-sm font-semibold">
              Zapri
            </button>
          )}
        </div>
      </div>

      {error ? (
        <p className="m-4 rounded bg-white p-3 text-sm text-[var(--danger,#b3261e)]">{error}</p>
      ) : (
        <>
          <div className="relative min-h-0 flex-1 overflow-hidden" onClick={refocus}>
            <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" muted playsInline />
            <div className="pointer-events-none absolute left-1/2 top-1/2 aspect-square w-[78%] max-w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-lg border-2 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
          </div>
          <div className="space-y-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
            {zoomRange && (
              <label className="flex items-center gap-3 text-sm">
                <span className="w-14 shrink-0">Zoom {zoom.toFixed(1)}×</span>
                <input
                  type="range"
                  min={zoomRange.min}
                  max={zoomRange.max}
                  step={zoomRange.step}
                  value={zoom}
                  onChange={(e) => changeZoom(Number(e.target.value))}
                  className="w-full"
                />
              </label>
            )}
            <p className="text-xs text-white/80">
              {starting
                ? 'Zaganjam kamero …'
                : 'Kodo spravite v okvir. Če je neostra, odmaknite telefon in povečajte zoom; tapnite sliko za ostrenje.'}
              {engine && <span className="text-white/50"> · {engine}</span>}
            </p>
            {status && <div className="rounded bg-white p-2 text-[var(--ink,#1c2624)]">{status}</div>}
            {continuous && (
              // Box after box: done scanning → back to the list (Gregor: "Končaj"
              // at the top was confusing).
              <button type="button" onClick={onClose} className="w-full rounded-full bg-[var(--accent,#2e6e62)] py-3.5 text-base font-semibold text-white">
                Potrdi skeniranje
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
