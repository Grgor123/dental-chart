import { categoryFromModality, DicomUnsupported, looksLikeDicom, readDicomMeta, renderDicom, type DicomMeta } from './dicom';

// Prepares a picked file for the image library (patient_images, migration
// 076): is it DICOM, its size, a small JPEG preview, and what its header
// suggests (date, kind of X-ray). Nothing is uploaded here.

export type ImageKind = 'xray' | 'photo';

export const XRAY_CATEGORIES = [
  ['periapical', 'Zobni (lokalni) posnetek'],
  ['bitewing', 'Bitewing'],
  ['panoramic', 'Panoramski (OPG)'],
  ['cephalometric', 'Telerentgen'],
  ['cbct', 'CBCT'],
  ['other', 'Drugo'],
] as const;

export const PHOTO_CATEGORIES = [
  ['intraoral', 'Intraoralna'],
  ['extraoral', 'Ekstraoralna (obraz)'],
  ['smile', 'Nasmeh'],
  ['model', 'Model / odtis'],
  ['other', 'Drugo'],
] as const;

export function categoryLabel(kind: ImageKind, category: string): string {
  const list: readonly (readonly [string, string])[] = kind === 'xray' ? XRAY_CATEGORIES : PHOTO_CATEGORIES;
  return list.find(([key]) => key === category)?.[1] ?? 'Drugo';
}

export const STAGE_LABELS: Record<'before' | 'after', string> = { before: 'Pred', after: 'Po' };

export interface PreparedFile {
  file: File;
  isDicom: boolean;
  dicomMeta: DicomMeta | null;
  /** JPEG preview (max 400 px), or null for a file that can't be drawn. */
  thumb: Blob | null;
  /** Object URL of the preview, for the upload dialog. */
  thumbUrl: string | null;
  width: number | null;
  height: number | null;
  /** The date the file suggests (DICOM study date), else null. */
  suggestedDate: string | null;
  suggestedCategory: string | null;
  note: string | null;
}

const THUMB_MAX = 400;

export async function canvasThumb(source: CanvasImageSource, width: number, height: number): Promise<Blob | null> {
  const scale = Math.min(1, THUMB_MAX / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.82));
}

export function isDicomName(name: string): boolean {
  return /\.(dcm|dicom)$/i.test(name);
}

export async function prepareFile(file: File): Promise<PreparedFile> {
  const base: PreparedFile = {
    file,
    isDicom: false,
    dicomMeta: null,
    thumb: null,
    thumbUrl: null,
    width: null,
    height: null,
    suggestedDate: null,
    suggestedCategory: null,
    note: null,
  };
  const head = new Uint8Array(await file.slice(0, 132).arrayBuffer());
  if (isDicomName(file.name) || looksLikeDicom(head)) {
    base.isDicom = true;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const meta = readDicomMeta(bytes);
      base.dicomMeta = meta;
      base.suggestedDate = meta.studyDate;
      base.suggestedCategory = categoryFromModality(meta.modality, meta.frames);
      base.width = meta.columns || null;
      base.height = meta.rows || null;
      const canvas = await renderDicom(bytes);
      base.thumb = await canvasThumb(canvas, canvas.width, canvas.height);
    } catch (e) {
      base.note = e instanceof DicomUnsupported ? e.message : 'Predogleda ni mogoče narediti — datoteka bo shranjena.';
    }
  } else if (file.type.startsWith('image/')) {
    try {
      const bitmap = await createImageBitmap(file);
      base.width = bitmap.width;
      base.height = bitmap.height;
      base.thumb = await canvasThumb(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
    } catch {
      base.note = 'Brskalnik te slike ne zna prikazati (npr. HEIC) — datoteka bo shranjena, prikaz ni mogoč.';
    }
  } else if (/\.zip$/i.test(file.name)) {
    base.suggestedCategory = 'cbct';
    base.note = 'Arhiv (npr. CBCT) — shranjen bo, ogled v programu za CBCT.';
  } else if (file.type === 'application/pdf') {
    base.note = 'PDF (npr. izvid) — shranjen bo, odpre se v novem zavihku.';
  }
  if (base.thumb) base.thumbUrl = URL.createObjectURL(base.thumb);
  return base;
}

/** The type stored with the file. */
export function mimeOf(prepared: PreparedFile): string {
  if (prepared.isDicom) return 'application/dicom';
  if (prepared.file.type) return prepared.file.type;
  if (/\.zip$/i.test(prepared.file.name)) return 'application/zip';
  return 'application/octet-stream';
}

export function extensionOf(prepared: PreparedFile): string {
  if (prepared.isDicom) return 'dcm';
  const m = prepared.file.name.match(/\.([a-z0-9]{1,8})$/i);
  return m ? m[1].toLowerCase() : 'bin';
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} kB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2).replace('.', ',')} GB`;
}

/** "16, 17 21" → ['16','17','21'] (valid FDI numbers only, no duplicates). */
export function parseTeeth(text: string): string[] {
  const out: string[] = [];
  for (const t of text.split(/[\s,;]+/)) {
    if (/^[1-8][1-8]$/.test(t) && !out.includes(t)) out.push(t);
  }
  return out;
}
