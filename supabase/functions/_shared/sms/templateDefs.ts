// The automatic SMS messages (menu "SMS", migration 100) — pure data and
// helpers with no Deno APIs, imported by the Edge Functions AND the React app
// (src/pages/SmsTemplates.tsx), like _shared/email/templateDefs.ts. A
// practice's own wording / on-off lives in sms_templates; no row or a null
// body = the default below.

export type SmsTemplateKey = 'sms_consent' | 'sms_reminder' | 'sms_confirm_request';

export const SMS_TEMPLATE_KEYS: SmsTemplateKey[] = ['sms_reminder', 'sms_confirm_request', 'sms_consent'];

export interface SmsTemplateDef {
  key: SmsTemplateKey;
  /** Short name on the tab. */
  tabLabel: string;
  label: string;
  /** What it is, in one or two sentences. */
  description: string;
  /** When it goes out (fixed for now). */
  when: string;
  placeholders: string[];
  defaultBody: string;
}

export const SMS_PLACEHOLDER_LABELS: Record<string, string> = {
  ordinacija: 'ime ordinacije',
  ime: 'ime pacienta',
  priimek: 'priimek pacienta',
  datum: 'datum termina',
  ura: 'ura termina',
  povezava: 'povezava (obvezna)',
};

export const SMS_TEMPLATE_DEFS: Record<SmsTemplateKey, SmsTemplateDef> = {
  sms_reminder: {
    key: 'sms_reminder',
    tabLabel: 'Opomnik',
    label: 'Opomnik na termin',
    description:
      'Opomnik s povezavo »Pridem / Ne pridem«. Pošlje se le, če pacient še ni odgovoril (npr. na opomnik po e-pošti ob 9:00).',
    when: '2 dni pred terminom ob 14:00',
    placeholders: ['ordinacija', 'ime', 'priimek', 'datum', 'ura', 'povezava'],
    defaultBody: '{ordinacija}: opomnik na termin {datum} ob {ura}. Ali pridete? {povezava}',
  },
  sms_confirm_request: {
    key: 'sms_confirm_request',
    tabLabel: 'Potrditev termina',
    label: 'Potrditev termina (na zahtevo)',
    description:
      'Ko pri naročanju označite »Pošlji e-pošto in SMS za potrditev termina«: e-pošta gre takoj, ta SMS pa 2 uri kasneje, če pacient še ni odgovoril.',
    when: '2 uri po naročilu, med 8:00 in 20:00',
    placeholders: ['ordinacija', 'ime', 'priimek', 'datum', 'ura', 'povezava'],
    defaultBody: '{ordinacija}: prosimo, potrdite termin {datum} ob {ura}: {povezava}',
  },
  sms_consent: {
    key: 'sms_consent',
    tabLabel: 'Soglasje za SMS',
    label: 'Prošnja za soglasje za SMS opomnike',
    description:
      'Ko pacientu vpišete ali spremenite telefon, dobi SMS s povezavo, kjer z enim klikom potrdi, da želi SMS opomnike. Če je izklopljeno, se ne pošlje nič in stanje soglasja ostane, kot je.',
    when: 'takoj ob vpisu ali spremembi telefona',
    placeholders: ['ordinacija', 'povezava'],
    defaultBody: '{ordinacija}: za prejemanje SMS opomnikov o terminih potrdite tukaj: {povezava}',
  },
};

/** Longest text a practice may save (before placeholders are filled in). */
export const SMS_MAX_BODY = 400;

/** Problems with a template text; empty = fine. */
export function smsBodyProblems(body: string): string[] {
  const problems: string[] = [];
  if (!body.trim()) problems.push('Besedilo je prazno.');
  if (!body.includes('{povezava}')) problems.push('Besedilo mora vsebovati {povezava}.');
  if (body.length > SMS_MAX_BODY) problems.push(`Besedilo je daljše od ${SMS_MAX_BODY} znakov.`);
  return problems;
}

/** Fills in {placeholders}; an unknown one is left as typed. One line. */
export function renderSms(body: string, values: Record<string, string>): string {
  return body
    .replace(/\{([a-z_]+)\}/g, (whole, key: string) => (key in values ? values[key] : whole))
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** The practice's text if usable, else the default. */
export function smsBodyFor(key: SmsTemplateKey, override: string | null | undefined): string {
  return override && smsBodyProblems(override).length === 0 ? override : SMS_TEMPLATE_DEFS[key].defaultBody;
}

// GSM 03.38 basic set + extension: anything else (č, š, ž …) needs Unicode SMS.
const GSM = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà^{}\\[~]|€'
);

export function smsNeedsUnicode(text: string): boolean {
  for (const ch of text) if (!GSM.has(ch)) return true;
  return false;
}

/** How many SMS the text costs. */
export function smsSegments(text: string): number {
  const unicode = smsNeedsUnicode(text);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

/** "25. 12. 2026" and "10:30" in Ljubljana time. */
export function smsDateTime(iso: string): { datum: string; ura: string } {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat('sl-SI', {
    timeZone: 'Europe/Ljubljana',
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { datum: `${get('day')}. ${get('month')}. ${get('year')}`, ura: `${get('hour')}:${get('minute')}` };
}
