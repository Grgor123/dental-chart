import * as dicomParser from 'dicom-parser';

// Reads a 2D DICOM file (an X-ray from CLINIVIEW, a studio, a sensor …) in
// the browser and draws it on a canvas. Handles the common cases:
//   * uncompressed pixel data (implicit / explicit VR little endian),
//     8 / 16 bit, signed or not, MONOCHROME1 / MONOCHROME2 / RGB;
//   * JPEG baseline (8 bit) — decoded by the browser itself.
// JPEG lossless and JPEG 2000 need a decoder we don't ship yet: such a file is
// kept as it is and can be downloaded, just not shown (`DicomUnsupported`).
// Only the first frame of a multi-frame file is drawn. Patient data in the
// file (name, birth date) is never read out — the record says whose it is.

export interface DicomMeta {
  modality: string | null;
  studyDate: string | null; // YYYY-MM-DD
  rows: number;
  columns: number;
  frames: number;
  transferSyntax: string | null;
}

export class DicomUnsupported extends Error {}

const UNCOMPRESSED = new Set(['1.2.840.10008.1.2', '1.2.840.10008.1.2.1']);
const JPEG_BASELINE = new Set(['1.2.840.10008.1.2.4.50', '1.2.840.10008.1.2.4.51']);

/** A quick look at the header: is it DICOM ("DICM" at byte 128)? */
export function looksLikeDicom(bytes: Uint8Array): boolean {
  return bytes.length > 132 && bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d;
}

function parse(bytes: Uint8Array): dicomParser.DataSet {
  try {
    return dicomParser.parseDicom(bytes);
  } catch (e) {
    throw new DicomUnsupported(`Datoteke DICOM ni mogoče prebrati (${e instanceof Error ? e.message : String(e)}).`);
  }
}

function dicomDate(value: string | undefined): string | null {
  const m = value?.trim().match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export function readDicomMeta(bytes: Uint8Array): DicomMeta {
  const ds = parse(bytes);
  return {
    modality: ds.string('x00080060')?.trim() || null,
    studyDate: dicomDate(ds.string('x00080020')) ?? dicomDate(ds.string('x00080022')) ?? dicomDate(ds.string('x00080023')),
    rows: ds.uint16('x00280010') ?? 0,
    columns: ds.uint16('x00280011') ?? 0,
    frames: Number(ds.intString('x00280008') ?? 1) || 1,
    transferSyntax: ds.string('x00020010')?.replace(/\0/g, '').trim() || null,
  };
}

/** Which kind of X-ray the DICOM modality suggests. */
export function categoryFromModality(modality: string | null, frames: number): 'periapical' | 'panoramic' | 'cbct' | null {
  if (modality === 'CT' || frames > 1) return 'cbct';
  if (modality === 'PX') return 'panoramic';
  if (modality === 'IO') return 'periapical';
  return null;
}

/** Draws the first frame on a new canvas (full resolution). */
export async function renderDicom(bytes: Uint8Array): Promise<HTMLCanvasElement> {
  const ds = parse(bytes);
  const ts = ds.string('x00020010')?.replace(/\0/g, '').trim() ?? '1.2.840.10008.1.2';
  const rows = ds.uint16('x00280010') ?? 0;
  const cols = ds.uint16('x00280011') ?? 0;
  const pixel = ds.elements.x7fe00010;
  if (!rows || !cols || !pixel) throw new DicomUnsupported('Datoteka DICOM nima slike.');

  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new DicomUnsupported('Brskalnik ne more risati slike.');

  if (JPEG_BASELINE.has(ts)) {
    const frame = pixel.basicOffsetTable && pixel.basicOffsetTable.length
      ? dicomParser.readEncapsulatedImageFrame(ds, pixel, 0)
      : dicomParser.readEncapsulatedPixelDataFromFragments(ds, pixel, 0, pixel.fragments?.length ?? 1);
    const copy = new Uint8Array(frame.length);
    copy.set(frame);
    const bitmap = await createImageBitmap(new Blob([copy], { type: 'image/jpeg' }));
    ctx.drawImage(bitmap, 0, 0, cols, rows);
    bitmap.close();
    return canvas;
  }
  if (!UNCOMPRESSED.has(ts)) {
    throw new DicomUnsupported('Ta vrsta stisnjene datoteke DICOM se v aplikaciji še ne prikaže — prenesite izvirnik.');
  }

  const bitsAllocated = ds.uint16('x00280100') ?? 16;
  const samples = ds.uint16('x00280002') ?? 1;
  const signed = (ds.uint16('x00280103') ?? 0) === 1;
  const photometric = ds.string('x00280004')?.trim() ?? 'MONOCHROME2';
  const planar = ds.uint16('x00280006') ?? 0;
  const count = rows * cols;
  const offset = pixel.dataOffset;
  const buffer = ds.byteArray.buffer;
  const base = ds.byteArray.byteOffset + offset;
  const image = ctx.createImageData(cols, rows);
  const out = image.data;

  if (samples === 3 && bitsAllocated === 8) {
    const src = new Uint8Array(buffer, base, count * 3);
    for (let i = 0; i < count; i += 1) {
      const [r, g, b] = planar === 1 ? [src[i], src[i + count], src[i + 2 * count]] : [src[i * 3], src[i * 3 + 1], src[i * 3 + 2]];
      out[i * 4] = r;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = b;
      out[i * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }
  if (samples !== 1 || (bitsAllocated !== 8 && bitsAllocated !== 16)) {
    throw new DicomUnsupported('Te oblike slike DICOM aplikacija še ne prikaže — prenesite izvirnik.');
  }

  // Values may sit at an odd byte offset, so read through a DataView.
  const view = new DataView(buffer, base, count * (bitsAllocated / 8));
  const values = new Float32Array(count);
  const slope = Number(ds.floatString('x00281053') ?? 1) || 1;
  const intercept = Number(ds.floatString('x00281052') ?? 0) || 0;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < count; i += 1) {
    let raw: number;
    if (bitsAllocated === 8) raw = signed ? view.getInt8(i) : view.getUint8(i);
    else raw = signed ? view.getInt16(i * 2, true) : view.getUint16(i * 2, true);
    const v = raw * slope + intercept;
    values[i] = v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  // The file's own window if it has one, else the full range.
  const center = Number(ds.floatString('x00281050'));
  const width = Number(ds.floatString('x00281051'));
  let low = min;
  let high = max;
  if (Number.isFinite(center) && Number.isFinite(width) && width > 1) {
    low = center - width / 2;
    high = center + width / 2;
  }
  const span = high - low || 1;
  const invert = photometric === 'MONOCHROME1';
  for (let i = 0; i < count; i += 1) {
    let g = ((values[i] - low) / span) * 255;
    g = g < 0 ? 0 : g > 255 ? 255 : g;
    if (invert) g = 255 - g;
    out[i * 4] = g;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = g;
    out[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
