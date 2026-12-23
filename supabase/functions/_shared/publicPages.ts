// Links to the patient-facing pages on GitHub Pages (docs/*.html — SMS and
// appointment confirm, questionnaire, unsubscribe, marketing consent).
//
// Every link carries this project's ref (?p=…), so the same static pages serve
// development and production: docs/backend.js turns it into the right
// *.supabase.co function URL, but only for projects on its allow-list.
// PUBLIC_PAGES_URL (secret, optional) points at another host for the pages,
// e.g. a practice's own domain later.
const PAGES_BASE = (Deno.env.get('PUBLIC_PAGES_URL') ?? 'https://grgor123.github.io/dental-chart').replace(/\/+$/, '');
const PROJECT_REF = new URL(Deno.env.get('SUPABASE_URL')!).hostname.split('.')[0];

/** e.g. publicPageUrl('sms-consent.html', token) */
export function publicPageUrl(page: string, token: string): string {
  return `${PAGES_BASE}/${page}?token=${encodeURIComponent(token)}&p=${PROJECT_REF}`;
}

// Short links for SMS (Gregor 2026-12-23 — a reminder must fit one SMS):
// https://dental-chart.pages.dev/c/<token> (appointment confirm) and /s/<token>
// (SMS consent). public/_redirects on the app's Cloudflare Pages site forwards
// them to the pages above with this project's ref, so the ref isn't in the
// SMS. That file names ONE project — the dev project today; when production
// gets its own project, main's _redirects must point at it (or set the secret
// SHORT_LINK_BASE per project). Without a short host the long link is used.
const SHORT_LINK_PREFIX: Record<string, string> = { 'appointment-confirm.html': 'c', 'sms-consent.html': 's' };
const SHORT_LINK_BASE = (
  Deno.env.get('SHORT_LINK_BASE') ?? (PROJECT_REF === 'aqubyxhudwxhfkhihgtk' ? 'https://dental-chart.pages.dev' : '')
).replace(/\/+$/, '');

/** The link for an SMS: short when possible, else publicPageUrl(). */
export function smsLinkUrl(page: string, token: string): string {
  const prefix = SHORT_LINK_PREFIX[page];
  if (!prefix || !SHORT_LINK_BASE) return publicPageUrl(page, token);
  return `${SHORT_LINK_BASE}/${prefix}/${encodeURIComponent(token)}`;
}
