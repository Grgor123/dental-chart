// Shared inline-styled HTML layout + the renderer that turns a template
// (platform default, optionally overridden per practice — see
// templateDefs.ts) into a finished email. Inline styles only — most email
// clients strip or ignore external/`<style>` CSS, so every rule here is
// inline per element, the standard approach for transactional email HTML.
//
// A practice only ever supplies plain text with {placeholders}; this file is
// the one place that turns that into HTML, escaping every value, so a
// practice can't inject markup and can't remove the layout shell or the
// unsubscribe footer.
import {
  PLACEHOLDER_KEYS,
  TEMPLATE_DEFS,
  type PlaceholderKey,
  type TemplateKey,
  type TemplateOverride,
  type TemplateVars,
} from './templateDefs.ts';

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

const ACCENT_COLOR = '#2e6e62'; // same teal used elsewhere (e.g. docs/sms-consent.html's own button)
const TEXT_COLOR = '#222222';
const MUTED_COLOR = '#666666';
const TIME_ZONE = 'Europe/Ljubljana';

function actionButtonHtml(action: { label: string; url: string } | null): string {
  if (!action) return '';
  return `<p style="margin:8px 0 16px;"><a href="${escapeHtml(action.url)}" style="display:inline-block;background:${ACCENT_COLOR};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:6px;">${escapeHtml(action.label)}</a></p>`;
}

function actionLinkHtml(action: { label: string; url: string } | null): string {
  if (!action) return '';
  return `<p style="margin:0 0 16px;line-height:1.5;"><a href="${escapeHtml(action.url)}" style="color:${ACCENT_COLOR};font-weight:600;">${escapeHtml(action.label)}</a></p>`;
}

/** A plain, letter-like email: no coloured header bar, no card, the heading as
 *  a bold first line, signed with the practice's name. */
function wrapPersonalLayout(params: { practiceName: string; heading: string; bodyHtml: string; unsubscribeUrl: string | null }): string {
  return `<!doctype html>
<html lang="sl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:16px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:15px;color:${TEXT_COLOR};">
  <div style="max-width:560px;">
    ${params.heading ? `<p style="margin:0 0 16px;line-height:1.5;font-weight:600;">${escapeHtml(params.heading)}</p>` : ''}
    ${params.bodyHtml}
    <p style="margin:24px 0 0;line-height:1.5;">Lep pozdrav,<br>${escapeHtml(params.practiceName)}</p>
    ${
      params.unsubscribeUrl
        ? `<p style="margin:24px 0 0;color:${MUTED_COLOR};font-size:12px;">Če ne želite več prejemati e-poštnih obvestil, <a href="${params.unsubscribeUrl}" style="color:${MUTED_COLOR};">se odjavite tukaj</a>.</p>`
        : ''
    }
  </div>
</body>
</html>`;
}

export function wrapEmailLayout(params: { practiceName: string; heading: string; bodyHtml: string; unsubscribeUrl: string | null }): string {
  return `<!doctype html>
<html lang="sl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f6f5;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:${TEXT_COLOR};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f5;padding:24px 0;">
    <tr><td align="center">
      <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;max-width:480px;width:100%;">
        <tr><td style="background:${ACCENT_COLOR};padding:20px 24px;">
          <span style="color:#ffffff;font-size:16px;font-weight:600;">${escapeHtml(params.practiceName)}</span>
        </td></tr>
        <tr><td style="padding:24px;">
          <h1 style="margin:0 0 16px;font-size:18px;color:${TEXT_COLOR};">${escapeHtml(params.heading)}</h1>
          ${params.bodyHtml}
        </td></tr>
        ${
          params.unsubscribeUrl
            ? `<tr><td style="padding:16px 24px;border-top:1px solid #eeeeee;">
          <span style="color:${MUTED_COLOR};font-size:12px;">
            Če ne želite več prejemati e-poštnih obvestil,
            <a href="${params.unsubscribeUrl}" style="color:${MUTED_COLOR};">se odjavite tukaj</a>.
          </span>
        </td></tr>`
            : ''
        }
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/**
 * A one-off message typed by staff (e.g. the invoice email): same layout and
 * header as the automatic emails, plain text only (every paragraph escaped,
 * blank line = new paragraph), and no unsubscribe footer — it isn't a
 * notification the patient subscribed to, and it may go to a company.
 */
export function renderPlainEmail(params: { practiceName: string; heading: string; message: string }): string {
  const bodyHtml = params.message
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(paragraphToHtml)
    .join('\n');
  return wrapEmailLayout({ practiceName: params.practiceName, heading: singleLine(params.heading), bodyHtml, unsubscribeUrl: null });
}

/**
 * An account email to a staff member (invitation, password reset): the same
 * layout, plain-text paragraphs and one action button, no unsubscribe footer
 * (it's about their own login, not a notification).
 */
export function renderActionEmail(params: {
  practiceName: string;
  heading: string;
  message: string;
  action: { label: string; url: string };
  /** Shown under the button, e.g. how long the link is valid. */
  footnote?: string;
}): { html: string; text: string } {
  const paragraphs = params.message
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const bodyHtml = [
    ...paragraphs.map(paragraphToHtml),
    actionButtonHtml(params.action),
    params.footnote ? `<p style="margin:0 0 16px;line-height:1.5;color:${MUTED_COLOR};font-size:13px;">${escapeHtml(params.footnote)}</p>` : '',
  ].join('\n');
  const html = wrapEmailLayout({ practiceName: params.practiceName, heading: singleLine(params.heading), bodyHtml, unsubscribeUrl: null });
  const text = `${singleLine(params.heading)}\n\n${paragraphs.join('\n\n')}\n\n${params.action.label}: ${params.action.url}${params.footnote ? `\n\n${params.footnote}` : ''}`;
  return { html, text };
}

/**
 * Fills a template's text for editing before a manual send (the invoice email
 * window): the same substitution as a real send — a paragraph whose known
 * placeholder is empty is dropped — returned as plain text.
 */
export function fillTemplateText(
  key: TemplateKey,
  override: Pick<TemplateOverride, 'subject' | 'heading' | 'body'> | null,
  vars: TemplateVars
): { subject: string; heading: string; body: string } {
  const def = TEMPLATE_DEFS[key];
  return {
    subject: singleLine(substitute(pick(override?.subject, def.defaultSubject), vars).text),
    heading: singleLine(substitute(pick(override?.heading, def.defaultHeading), vars).text),
    body: paragraphsOf(pick(override?.body, def.defaultBody), vars).join('\n\n'),
  };
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('sl-SI', { dateStyle: 'long', timeZone: TIME_ZONE });
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('sl-SI', { hour: '2-digit', minute: '2-digit', timeZone: TIME_ZONE });
}

export interface TemplateVarsInput {
  practiceName: string;
  firstName: string;
  lastName: string;
  startsAt: string; // ISO
  service: string | null;
  therapistName: string | null;
}

export function buildTemplateVars(input: TemplateVarsInput): TemplateVars {
  return {
    ime: input.firstName,
    priimek: input.lastName,
    datum: formatDate(input.startsAt),
    ura: formatTime(input.startsAt),
    storitev: input.service ?? '',
    terapevt: input.therapistName ?? '',
    ordinacija: input.practiceName,
  };
}

const PLACEHOLDER_PATTERN = /\{(\w+)\}/g;

function isKnownPlaceholder(name: string): name is PlaceholderKey {
  return (PLACEHOLDER_KEYS as readonly string[]).includes(name);
}

// Known placeholders are replaced (empty string if the value is empty);
// unknown ones are left as typed so a typo like {imee} is visible in the
// editor preview instead of silently vanishing. `hadEmpty` reports whether
// any KNOWN placeholder resolved to nothing — the body renderer drops a whole
// paragraph in that case ("Storitev: {storitev}" disappears when there's no
// service), instead of leaving a dangling label.
function substitute(template: string, vars: TemplateVars): { text: string; hadEmpty: boolean } {
  let hadEmpty = false;
  const text = template.replace(PLACEHOLDER_PATTERN, (match, name: string) => {
    if (!isKnownPlaceholder(name)) return match;
    const value = vars[name] ?? '';
    if (!value) hadEmpty = true;
    return value;
  });
  return { text, hadEmpty };
}

// A subject/heading is one line. Also the header-injection guard: this string
// ends up in a raw MIME Subject header, and both the template text (practice
// input) and the placeholder values (patient/staff input) are untrusted, so
// no CR/LF may survive.
function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function pick(overrideValue: string | null | undefined, fallback: string): string {
  return overrideValue && overrideValue.trim() ? overrideValue : fallback;
}

function paragraphsOf(template: string, vars: TemplateVars): string[] {
  return template
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((paragraph) => substitute(paragraph, vars))
    .filter((p) => !p.hadEmpty)
    .map((p) => p.text.trim())
    .filter((text) => text.length > 0);
}

// Only markup a practice gets: **bold**. Everything else is escaped text.
function paragraphToHtml(paragraph: string): string {
  const escaped = escapeHtml(paragraph).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
  return `<p style="margin:0 0 16px;line-height:1.5;">${escaped}</p>`;
}

export interface RenderContext {
  practiceName: string;
  unsubscribeUrl: string;
  /** Per-recipient URL for the template's fixed action button (actionLabel). */
  actionUrl?: string;
  /** An action for a template without a fixed one: the confirmation email
      when the booking asked for confirmation (Gregor 2026-12-23) — one
      email instead of the confirmation plus the reminder. The intro is a
      paragraph before the link; the link goes after the body. */
  extraAction?: { label: string; url: string; intro: string };
  /** Titled sections after the body — the aftercare topics. Same plain-text
      format as the body ({placeholders}, blank line = paragraph, **bold**). */
  sections?: { title: string; body: string }[];
}

function sectionHtml(section: { title: string; body: string }, vars: TemplateVars): string {
  const title = `<h2 style="margin:24px 0 8px;font-size:16px;color:${ACCENT_COLOR};">${escapeHtml(singleLine(section.title))}</h2>`;
  return [title, ...paragraphsOf(section.body, vars).map(paragraphToHtml)].join('\n');
}

export function renderTemplate(
  key: TemplateKey,
  override: Pick<TemplateOverride, 'subject' | 'heading' | 'body'> | null,
  vars: TemplateVars,
  context: RenderContext
): EmailContent {
  const def = TEMPLATE_DEFS[key];
  const subject = singleLine(substitute(pick(override?.subject, def.defaultSubject), vars).text);
  const heading = singleLine(substitute(pick(override?.heading, def.defaultHeading), vars).text);
  const paragraphs = paragraphsOf(pick(override?.body, def.defaultBody), vars);

  // The action button goes after the second paragraph (greeting + the ask),
  // so it's visible without scrolling; anything further follows it — or,
  // with actionAtEnd, after the whole body.
  const extra = !def.actionLabel && context.extraAction ? context.extraAction : null;
  const action = def.actionLabel && context.actionUrl ? { label: def.actionLabel, url: context.actionUrl } : extra;
  const paragraphHtml = paragraphs.map(paragraphToHtml);
  if (extra) paragraphHtml.push(paragraphToHtml(extra.intro));
  const buttonAfter = def.actionAtEnd || extra ? paragraphHtml.length : 2;
  const actionHtml = def.personal ? actionLinkHtml(action) : actionButtonHtml(action);
  const sections = context.sections ?? [];
  const bodyHtml = [
    action
      ? [...paragraphHtml.slice(0, buttonAfter), actionHtml, ...paragraphHtml.slice(buttonAfter)].join('\n')
      : paragraphHtml.join('\n'),
    ...sections.map((section) => sectionHtml(section, vars)),
  ].join('\n');

  const unsubscribeUrl = def.noUnsubscribeFooter ? null : context.unsubscribeUrl;
  const html = (def.personal ? wrapPersonalLayout : wrapEmailLayout)({
    practiceName: context.practiceName,
    heading,
    bodyHtml,
    unsubscribeUrl,
  });
  const actionText = action ? `\n\n${action.label}: ${action.url}` : '';
  const unsubscribeText = unsubscribeUrl ? `\n\nOdjava od e-poštnih obvestil: ${unsubscribeUrl}` : '';
  const sectionText = sections
    .map((section) => `\n\n${singleLine(section.title).toUpperCase()}\n\n${paragraphsOf(section.body, vars).map((p) => p.replace(/\*\*/g, '')).join('\n\n')}`)
    .join('');
  const introText = extra ? `\n\n${extra.intro}` : '';
  const signatureText = def.personal ? `\n\nLep pozdrav,\n${context.practiceName}` : '';
  const text = `${heading}\n\n${paragraphs.map((p) => p.replace(/\*\*/g, '')).join('\n\n')}${sectionText}${introText}${actionText}${signatureText}${unsubscribeText}`;

  return { subject, html, text };
}
