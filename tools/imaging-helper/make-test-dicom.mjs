// Makes a small test DICOM X-ray (256 × 256, 16 bit, uncompressed) with the
// patient data you give — for trying "Prevzem slik" without CLINIVIEW.
//
//   node tools/imaging-helper/make-test-dicom.mjs --name "Novak^Ana" --dob 1980-03-12 --out C:\RTG-izvoz\test.dcm
//
// Options: --name "Priimek^Ime" (DICOM order), --dob YYYY-MM-DD, --id <record no.>,
// --modality IO|PX|DX (default IO), --date YYYY-MM-DD (study date, default today),
// --out <file> (default ./test-<time>.dcm). Leave --name out for a file with no
// patient data (it then goes only to a waiting patient, or to "Nerazvrščeni").
import { writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1] ?? '';

const today = new Date();
const iso = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
const dicomDate = (v) => (v ? v.replace(/-/g, '') : '');
const uid = () => `2.25.${Array.from({ length: 30 }, () => randomInt(10)).join('').replace(/^0+/, '1')}`;

const ROWS = 256;
const COLS = 256;
const studyUid = uid();
const seriesUid = uid();
const instanceUid = uid();
const SOP_CLASS = '1.2.840.10008.5.1.4.1.1.1.3'; // Digital Intra-Oral X-Ray Image Storage — For Presentation
const TS = '1.2.840.10008.1.2.1'; // explicit VR little endian

const LONG_VRS = new Set(['OB', 'OW', 'OF', 'SQ', 'UT', 'UN']);

function element(group, el, vr, value) {
  let data;
  if (Buffer.isBuffer(value)) data = value;
  else if (vr === 'US') {
    data = Buffer.alloc(2);
    data.writeUInt16LE(value);
  } else if (vr === 'UL') {
    data = Buffer.alloc(4);
    data.writeUInt32LE(value);
  } else data = Buffer.from(String(value), 'utf8');
  if (data.length % 2) data = Buffer.concat([data, Buffer.from([vr === 'UI' || vr === 'OB' ? 0 : 0x20])]);
  const head = Buffer.alloc(LONG_VRS.has(vr) ? 12 : 8);
  head.writeUInt16LE(group, 0);
  head.writeUInt16LE(el, 2);
  head.write(vr, 4, 'ascii');
  if (LONG_VRS.has(vr)) head.writeUInt32LE(data.length, 8);
  else head.writeUInt16LE(data.length, 6);
  return Buffer.concat([head, data]);
}

// A fake intra-oral picture: a bright "tooth" on a darker gradient.
const pixels = Buffer.alloc(ROWS * COLS * 2);
for (let y = 0; y < ROWS; y += 1) {
  for (let x = 0; x < COLS; x += 1) {
    let v = 600 + Math.round((x + y) * 2);
    const dx = (x - 128) / 55;
    const dy = (y - 110) / 95;
    if (dx * dx + dy * dy < 1) v = 3200 - Math.round(Math.abs(dx) * 600);
    if (Math.abs(x - 128) < 6 && y > 150 && y < 240) v = 900; // canal
    pixels.writeUInt16LE(Math.min(4095, v), (y * COLS + x) * 2);
  }
}

const meta = Buffer.concat([
  element(0x0002, 0x0001, 'OB', Buffer.from([0, 1])),
  element(0x0002, 0x0002, 'UI', SOP_CLASS),
  element(0x0002, 0x0003, 'UI', instanceUid),
  element(0x0002, 0x0010, 'UI', TS),
  element(0x0002, 0x0012, 'UI', '2.25.1'),
]);
const dataset = [
  element(0x0008, 0x0005, 'CS', 'ISO_IR 192'),
  element(0x0008, 0x0016, 'UI', SOP_CLASS),
  element(0x0008, 0x0018, 'UI', instanceUid),
  element(0x0008, 0x0020, 'DA', dicomDate(args.date) || iso(today)),
  element(0x0008, 0x0060, 'CS', args.modality || 'IO'),
];
if (args.name) dataset.push(element(0x0010, 0x0010, 'PN', args.name));
if (args.id) dataset.push(element(0x0010, 0x0020, 'LO', args.id));
if (args.dob) dataset.push(element(0x0010, 0x0030, 'DA', dicomDate(args.dob)));
dataset.push(
  element(0x0020, 0x000d, 'UI', studyUid),
  element(0x0020, 0x000e, 'UI', seriesUid),
  element(0x0028, 0x0002, 'US', 1),
  element(0x0028, 0x0004, 'CS', 'MONOCHROME2'),
  element(0x0028, 0x0010, 'US', ROWS),
  element(0x0028, 0x0011, 'US', COLS),
  element(0x0028, 0x0100, 'US', 16),
  element(0x0028, 0x0101, 'US', 12),
  element(0x0028, 0x0102, 'US', 11),
  element(0x0028, 0x0103, 'US', 0),
  element(0x7fe0, 0x0010, 'OW', pixels),
);

const file = Buffer.concat([
  Buffer.alloc(128),
  Buffer.from('DICM', 'ascii'),
  element(0x0002, 0x0000, 'UL', meta.length),
  meta,
  ...dataset,
]);
const out = args.out || `test-${Date.now()}.dcm`;
writeFileSync(out, file);
console.log(`${out} (${file.length} B)${args.name ? ` — ${args.name}${args.dob ? `, ${args.dob}` : ''}` : ' — brez podatkov o pacientu'}`);
