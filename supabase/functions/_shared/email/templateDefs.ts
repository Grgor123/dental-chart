// Platform defaults + metadata for every email template. Pure data — NO Deno
// APIs and no imports — because it's shared by both sides: the Edge
// Functions render from it, and the El. pošta editor
// (src/pages/EmailTemplates.tsx) imports this same file directly for labels,
// default wording, allowed placeholders and timing fields, so there's exactly
// one source of truth and nothing to keep in sync.
//
// A practice's edits live in the `email_templates` table
// (supabase/migrations/019_add_email_templates.sql) and only ever OVERRIDE
// these defaults — no row, or a null column, means "use the default".

// The SMS reminder (send-appointment-reminders): this many days before the
// appointment, at this Europe/Ljubljana hour. The reminder email must go out
// BEFORE it (Gregor, 2026-11-11): the SMS is only sent when the email's
// "Pridem / Ne pridem" link hasn't been answered. Also enforced by the
// database (migration 053) — change both together.
export const SMS_REMINDER_DAYS_BEFORE = 2;
export const SMS_REMINDER_HOUR = 14;

/** Is a reminder email at `daysBefore` days, `hour` o'clock, sent before the SMS? */
export function reminderEmailBeforeSms(daysBefore: number, hour: number): boolean {
  return daysBefore > SMS_REMINDER_DAYS_BEFORE || (daysBefore === SMS_REMINDER_DAYS_BEFORE && hour < SMS_REMINDER_HOUR);
}

export const TEMPLATE_KEYS = [
  'appointment_confirmation',
  'appointment_reminder',
  'appointment_cancelled',
  'appointment_rescheduled',
  'post_visit',
  'recall',
  'health_questionnaire',
  'patient_consent',
  'treatment_plan',
  'invoice',
  'credit_note',
  'aftercare',
] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export const PLACEHOLDER_KEYS = [
  'ime',
  'priimek',
  'datum',
  'ura',
  'storitev',
  'terapevt',
  'ordinacija',
  // Invoice email (invoice / credit_note):
  'placnik',
  'stevilka',
  'racun',
  'znesek',
  'rok_placila',
  'iban',
  'sklic',
] as const;
export type PlaceholderKey = (typeof PLACEHOLDER_KEYS)[number];
// Partial: each email only fills the placeholders it uses. A missing value is
// an empty one, so a paragraph built around it is dropped (see templates.ts).
export type TemplateVars = Partial<Record<PlaceholderKey, string>>;

export const PLACEHOLDER_LABELS: Record<PlaceholderKey, string> = {
  ime: 'Ime pacienta',
  priimek: 'Priimek pacienta',
  datum: 'Datum termina',
  ura: 'Ura termina',
  storitev: 'Predvidena storitev',
  terapevt: 'Terapevt',
  ordinacija: 'Ime ordinacije',
  placnik: 'Plačnik (ime ali naziv)',
  stevilka: 'Številka računa',
  racun: 'Številka izvirnega računa',
  znesek: 'Znesek',
  rok_placila: 'Rok plačila (samo nakazilo)',
  iban: 'IBAN (samo nakazilo)',
  sklic: 'Sklicna številka (samo nakazilo)',
};

/** Shown in the editor preview / test send. */
export const SAMPLE_VARS: TemplateVars = {
  ime: 'Ana',
  priimek: 'Novak',
  datum: '15. oktober 2026',
  ura: '10:30',
  storitev: 'Kontrolni pregled',
  terapevt: 'Monika Goslar',
  ordinacija: 'Vaša ordinacija',
  placnik: 'Ana Novak',
  stevilka: 'P1-B1-14',
  racun: 'P1-B1-12',
  znesek: '45,00 €',
  rok_placila: '14. 10. 2026',
  iban: 'SI56 0400 0027 9667 334',
  sklic: 'SI00 1-2026-14',
};

/** What the timing number means for a template — also the unit its
    `timing_value` column is stored in. */
export type TimingUnit = 'days_before' | 'hours_after' | 'months_after';

export interface TimingSpec {
  unit: TimingUnit;
  default: number;
  min: number;
  max: number;
}

export interface TemplateDef {
  key: TemplateKey;
  /** Editor list label (Slovene). */
  label: string;
  /** Shorter name for the E-pošta page's tab; the card title keeps `label`. */
  tabLabel?: string;
  /** One line under the label in the editor. */
  description: string;
  defaultSubject: string;
  defaultHeading: string;
  defaultBody: string;
  placeholders: readonly PlaceholderKey[];
  /** Whether the email carries a calendar attachment, and which kind. */
  ics: 'request' | 'cancel' | null;
  /** Null = sent immediately on an event, nothing for the practice to set. */
  timing: TimingSpec | null;
  /** Europe/Ljubljana hour this type sends at, or null if it isn't a
      time-of-day send. */
  sendHourDefault: number | null;
  /** A fixed button the layout adds under the body (e.g. the questionnaire
      link) — its label isn't practice-editable, the URL is per recipient. */
  actionLabel: string | null;
  /** The button goes after the whole body instead of after the second
      paragraph (the reminder: date and service first, then the ask). */
  actionAtEnd?: boolean;
  /** Sent only by hand (no automatic trigger), so there's no on/off switch. */
  manualOnly?: boolean;
  /** No unsubscribe footer — a business document (an invoice), not a
      notification the recipient subscribed to; it may go to a company. Also
      the appointment emails (service messages, Gregor 2026-12-23). */
  noUnsubscribeFooter?: boolean;
  /** Plain, letter-like layout (no coloured header, a text link instead of a
      button, signed with the practice's name) — so Gmail files it as a
      personal message, not a promotion (Gregor 2026-12-23). */
  personal?: boolean;
}

const APPOINTMENT_PLACEHOLDERS = PLACEHOLDER_KEYS;

export const TEMPLATE_DEFS: Record<TemplateKey, TemplateDef> = {
  appointment_confirmation: {
    key: 'appointment_confirmation',
    label: 'Potrditev termina',
    tabLabel: 'Potrditev',
    description: 'Takoj, ko je termin ustvarjen.',
    defaultSubject: 'Termin potrjen — {datum} ob {ura}',
    defaultHeading: 'Termin je potrjen',
    defaultBody:
      'Pozdravljeni {ime},\n\nvaš termin pri {ordinacija} je naročen za:\n\n**{datum} ob {ura}**\n\nStoritev: {storitev}\n\nV priponki je vabilo za vaš koledar (.ics).',
    placeholders: APPOINTMENT_PLACEHOLDERS,
    ics: 'request',
    timing: null,
    sendHourDefault: null,
    actionLabel: null,
    noUnsubscribeFooter: true,
    personal: true,
  },
  appointment_reminder: {
    key: 'appointment_reminder',
    label: 'Opomnik na termin',
    tabLabel: 'Opomnik',
    description: 'Nekaj dni pred terminom.',
    defaultSubject: 'Opomnik na termin — {datum} ob {ura}',
    defaultHeading: 'Opomnik na termin',
    defaultBody:
      'Pozdravljeni {ime},\n\nspomnimo vas na vaš termin pri {ordinacija}:\n\n**{datum} ob {ura}**\n\nStoritev: {storitev}\n\nProsimo, sporočite nam, ali boste prišli:',
    placeholders: APPOINTMENT_PLACEHOLDERS,
    ics: null,
    // min 2: never after the SMS reminder (reminderEmailBeforeSms above).
    timing: { unit: 'days_before', default: 2, min: 2, max: 14 },
    sendHourDefault: 9,
    // Same "Pridem / Ne pridem" page as the SMS reminder (Gregor, 2026-11-11).
    actionLabel: 'Potrdite ali odpovejte termin',
    noUnsubscribeFooter: true,
    personal: true,
    actionAtEnd: true,
  },
  appointment_cancelled: {
    key: 'appointment_cancelled',
    label: 'Odpoved termina',
    tabLabel: 'Odpoved',
    description: 'Takoj, ko je termin odpovedan.',
    defaultSubject: 'Termin odpovedan — {datum} ob {ura}',
    defaultHeading: 'Termin je odpovedan',
    defaultBody:
      'Pozdravljeni {ime},\n\nvaš termin pri {ordinacija} ({datum} ob {ura}) je odpovedan.\n\nČe želite nov termin, nas prosimo kontaktirajte.',
    placeholders: APPOINTMENT_PLACEHOLDERS,
    ics: 'cancel',
    timing: null,
    sendHourDefault: null,
    actionLabel: null,
    noUnsubscribeFooter: true,
    personal: true,
  },
  appointment_rescheduled: {
    key: 'appointment_rescheduled',
    label: 'Sprememba termina',
    tabLabel: 'Sprememba',
    description: 'Takoj, ko je termin prestavljen na drug čas.',
    defaultSubject: 'Termin prestavljen — {datum} ob {ura}',
    defaultHeading: 'Termin je prestavljen',
    defaultBody:
      'Pozdravljeni {ime},\n\nvaš termin pri {ordinacija} je prestavljen na:\n\n**{datum} ob {ura}**\n\nStoritev: {storitev}\n\nV priponki je posodobljeno vabilo za vaš koledar (.ics).',
    placeholders: APPOINTMENT_PLACEHOLDERS,
    ics: 'request',
    timing: null,
    sendHourDefault: null,
    actionLabel: null,
    noUnsubscribeFooter: true,
    personal: true,
  },
  post_visit: {
    key: 'post_visit',
    label: 'Zahvala po obisku',
    tabLabel: 'Zahvala',
    description: 'Po koncu opravljenega termina.',
    defaultSubject: 'Hvala za obisk — {ordinacija}',
    defaultHeading: 'Hvala za obisk',
    defaultBody:
      'Pozdravljeni {ime},\n\nhvala, ker ste nas obiskali. Če imate po posegu kakršnakoli vprašanja ali težave, nas kontaktirajte.\n\nLep pozdrav,\n{ordinacija}',
    placeholders: APPOINTMENT_PLACEHOLDERS,
    ics: null,
    timing: { unit: 'hours_after', default: 1, min: 0, max: 24 },
    sendHourDefault: null,
    actionLabel: null,
  },
  recall: {
    key: 'recall',
    label: 'Vabilo na kontrolni pregled',
    tabLabel: 'Kontrolni pregled',
    description: 'Nekaj mesecev po zadnjem obisku, če pacient nima novega termina.',
    defaultSubject: 'Čas je za kontrolni pregled — {ordinacija}',
    defaultHeading: 'Čas je za kontrolni pregled',
    defaultBody:
      'Pozdravljeni {ime},\n\nod vašega zadnjega obiska pri {ordinacija} je minilo že nekaj časa (zadnji obisk: {datum}). Priporočamo redne kontrolne preglede, zato vas vabimo, da se naročite na nov termin.\n\nLep pozdrav,\n{ordinacija}',
    // {datum} is the date of the LAST visit here; there's no meaningful
    // upcoming time, service or therapist for a recall.
    placeholders: ['ime', 'priimek', 'datum', 'ordinacija'],
    ics: null,
    timing: { unit: 'months_after', default: 6, min: 1, max: 36 },
    sendHourDefault: 10,
    actionLabel: null,
  },
  health_questionnaire: {
    key: 'health_questionnaire',
    label: 'Vprašalnik o zdravju',
    tabLabel: 'Vprašalnik',
    description:
      'Ko je termin potrjen, če pacient v zadnjih 12 mesecih še ni izpolnil vprašalnika — ali ročno z gumbom »Pošlji vprašalnik« na kartoteki pacienta.',
    defaultSubject: 'Vprašalnik o zdravju — {ordinacija}',
    defaultHeading: 'Vprašalnik o zdravju',
    defaultBody:
      'Pozdravljeni {ime},\n\nda bi za vas lahko ustrezno poskrbeli, vas prosimo, da pred obiskom izpolnite kratek vprašalnik o zdravju. Podatki so zaupni in jih bo zobozdravnik uporabil izključno v zdravstvene namene.\n\nPovezava je veljavna 30 dni.',
    // No appointment details: a manual send isn't tied to any appointment.
    placeholders: ['ime', 'priimek', 'ordinacija'],
    ics: null,
    timing: null,
    sendHourDefault: null,
    actionLabel: 'Izpolnite vprašalnik',
  },
  patient_consent: {
    key: 'patient_consent',
    label: 'Soglasje k posegu',
    tabLabel: 'Soglasje',
    description:
      'Ročno — »Pošlji po e-pošti« pri podpisu soglasja na kartoteki pacienta, ko je zobozdravnik poseg že pojasnil. Pacient soglasje prebere in podpiše doma.',
    defaultSubject: 'Soglasje k posegu — {ordinacija}',
    defaultHeading: 'Soglasje k posegu',
    defaultBody:
      'Pozdravljeni {ime},\n\nkot smo se dogovorili, vam pošiljamo soglasje k predvidenemu posegu. Prosimo, da ga v miru preberete in podpišete. Če imate kakršnokoli vprašanje, nas pred podpisom pokličite ali nam pišite — z veseljem vam bomo vse pojasnili.\n\nPovezava je veljavna 30 dni.',
    placeholders: ['ime', 'priimek', 'ordinacija'],
    ics: null,
    timing: null,
    sendHourDefault: null,
    actionLabel: 'Preberite in podpišite soglasje',
    manualOnly: true,
  },
  treatment_plan: {
    key: 'treatment_plan',
    label: 'Predračun',
    description:
      'Ročno — »Pošlji po e-pošti« pri predračunu; predračun je v priponki (PDF). Z gumbom v e-pošti pacient izbere možnost in predračun potrdi.',
    defaultSubject: 'Predračun — {ordinacija}',
    defaultHeading: 'Predračun za zdravljenje',
    defaultBody:
      'Pozdravljeni {ime},\n\nv priponki vam pošiljamo predračun za predlagano zdravljenje, o katerem smo se pogovorili. Prosimo, da ga v miru preberete. Če se z njim strinjate, kliknite spodnji gumb, izberite možnost, ki vam ustreza, in predračun potrdite.\n\nČe imate kakršnokoli vprašanje, nas pokličite ali nam odgovorite na to sporočilo.',
    placeholders: ['ime', 'priimek', 'ordinacija'],
    ics: null,
    timing: null,
    sendHourDefault: null,
    actionLabel: 'Potrdite predračun',
    manualOnly: true,
  },
  invoice: {
    key: 'invoice',
    label: 'Račun',
    description:
      'Ročno — gumb »Pošlji po e-pošti« na izdanem računu, račun je v priponki (PDF). Besedilo lahko pred pošiljanjem še spremenite.',
    defaultSubject: 'Račun {stevilka} — {ordinacija}',
    defaultHeading: 'Račun št. {stevilka}',
    // The payment paragraph only has values for an unpaid bank-transfer
    // invoice; otherwise it's dropped automatically.
    defaultBody:
      'Pozdravljeni,\n\nv priponki vam pošiljamo račun št. {stevilka} v znesku {znesek}.\n\nProsimo, da ga poravnate do {rok_placila} na TRR {iban}, sklic {sklic}. Za plačilo lahko uporabite tudi UPN QR kodo na računu.\n\nLep pozdrav,\n{ordinacija}',
    placeholders: ['placnik', 'stevilka', 'znesek', 'rok_placila', 'iban', 'sklic', 'ordinacija'],
    ics: null,
    timing: null,
    sendHourDefault: null,
    actionLabel: null,
    manualOnly: true,
    noUnsubscribeFooter: true,
  },
  credit_note: {
    key: 'credit_note',
    label: 'Dobropis',
    description:
      'Ročno — gumb »Pošlji po e-pošti« na dobropisu (storno računa), dobropis je v priponki (PDF). Besedilo lahko pred pošiljanjem še spremenite.',
    defaultSubject: 'Dobropis {stevilka} — {ordinacija}',
    defaultHeading: 'Dobropis št. {stevilka}',
    defaultBody:
      'Pozdravljeni,\n\nv priponki vam pošiljamo dobropis št. {stevilka} k računu št. {racun} v znesku {znesek}.\n\nLep pozdrav,\n{ordinacija}',
    placeholders: ['placnik', 'stevilka', 'racun', 'znesek', 'ordinacija'],
    ics: null,
    timing: null,
    sendHourDefault: null,
    actionLabel: null,
    manualOnly: true,
    noUnsubscribeFooter: true,
  },
  aftercare: {
    key: 'aftercare',
    label: 'Navodila po posegu',
    tabLabel: 'Navodila',
    description:
      'Ob izdaji računa, če so na njem označena navodila (tematike) — ali ročno z gumbom »Pošlji znova« na izdanem računu. Pod tem uvodom sledijo označene tematike.',
    defaultSubject: 'Navodila po obisku — {ordinacija}',
    defaultHeading: 'Navodila po obisku',
    // The ticked topics follow this text as sections (templates.ts).
    defaultBody:
      'Pozdravljeni {ime},\n\nhvala za vaš obisk dne {datum}. Spodaj so navodila za čas po posegu — prosimo, preberite jih in jih upoštevajte.\n\nČe imate kakršnakoli vprašanja ali težave, nas pokličite.',
    // {datum} is the invoice's service date.
    placeholders: ['ime', 'priimek', 'datum', 'ordinacija'],
    ics: null,
    timing: null,
    sendHourDefault: null,
    actionLabel: null,
  },
};

/** Row shape of `email_templates` — a practice's overrides. */
export interface TemplateOverride {
  subject: string | null;
  heading: string | null;
  body: string | null;
  enabled: boolean;
  timing_value: number | null;
  send_hour: number | null;
}

export interface EffectiveTemplateSettings {
  enabled: boolean;
  timingValue: number | null;
  sendHour: number | null;
}

/** Override-or-default for the fields the crons and send helper gate on. */
export function effectiveSettings(key: TemplateKey, override: TemplateOverride | null): EffectiveTemplateSettings {
  const def = TEMPLATE_DEFS[key];
  return {
    enabled: override?.enabled ?? true,
    timingValue: def.timing ? (override?.timing_value ?? def.timing.default) : null,
    sendHour: def.sendHourDefault !== null ? (override?.send_hour ?? def.sendHourDefault) : null,
  };
}
