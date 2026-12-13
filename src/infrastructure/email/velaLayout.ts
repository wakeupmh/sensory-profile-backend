/**
 * Shared Vela email layout. Table-based and inline-styled so it survives
 * email clients that strip <style> and block SVG: the mark is text only.
 */
export interface VelaEmailInput {
  /** Short heading shown on the card. Plain text; escaped here. */
  heading: string;
  /** Paragraphs of plain text; each is escaped here. */
  paragraphs: string[];
  /** Optional plain-text list items; escaped here. */
  items?: string[];
  /** Optional plain-text paragraphs after the list; escaped here. */
  outro?: string[];
  /** Optional single primary action. */
  button?: { label: string; url: string };
  /** Why the recipient got this email (shown in the footer). */
  reason: string;
}

export interface VelaEmail {
  html: string;
  text: string;
}

const INK = '#0A0A1A';
const SKY = '#BFE6F7';
const SEA = '#3FA9C2';
const MUTED = '#6B6B7B';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only http(s) links may become a button href. */
function safeUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const FOOTER = 'Enviado com cuidado pela Vela';

export function renderVelaEmail(input: VelaEmailInput): VelaEmail {
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const href = input.button ? safeUrl(input.button.url) : null;

  const paragraphs = input.paragraphs
    .map((p) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:${INK};">${escapeHtml(p)}</p>`)
    .join('');
  const list = input.items?.length
    ? `<ul style="margin:0 0 24px;padding:0 0 0 20px;font-size:16px;line-height:1.7;color:${INK};">${input.items
        .map((i) => `<li>${escapeHtml(i)}</li>`)
        .join('')}</ul>`
    : '';
  const outro = (input.outro ?? [])
    .map((p) => `<p style="margin:0 0 24px;font-size:16px;line-height:1.6;color:${INK};">${escapeHtml(p)}</p>`)
    .join('');
  const button =
    input.button && href
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 8px;"><tr><td style="border-radius:999px;background:${INK};"><a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 28px;font-family:${font};font-size:15px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:999px;">${escapeHtml(input.button.label)}</a></td></tr></table>`
      : '';

  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.heading)}</title></head>
<body style="margin:0;padding:0;background:#F6F7F9;font-family:${font};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F6F7F9;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#FFFFFF;border-radius:20px;overflow:hidden;">
<tr><td bgcolor="${SKY}" style="background:${SKY};background-image:linear-gradient(180deg,${SKY} 0%,${SKY} 70%,${SEA} 100%);padding:28px 40px;">
<span style="font-family:${font};font-size:22px;font-weight:600;letter-spacing:0.5px;color:${INK};">&#9973; Vela</span>
</td></tr>
<tr><td style="padding:40px;">
<h1 style="margin:0 0 20px;font-family:${font};font-size:22px;font-weight:600;line-height:1.3;color:${INK};">${escapeHtml(input.heading)}</h1>
${paragraphs}${list}${outro}${button}
</td></tr>
<tr><td style="padding:24px 40px 32px;border-top:1px solid #EEF0F3;">
<p style="margin:0 0 6px;font-size:13px;line-height:1.5;color:${MUTED};">${FOOTER}</p>
<p style="margin:0;font-size:12px;line-height:1.5;color:${MUTED};">${escapeHtml(input.reason)}</p>
</td></tr>
</table></td></tr></table>
</body></html>`;

  const textParts = [input.heading, '', ...input.paragraphs.flatMap((p) => [p, ''])];
  if (input.items?.length) textParts.push(...input.items.map((i) => `- ${i}`), '');
  for (const p of input.outro ?? []) textParts.push(p, '');
  if (input.button && href) textParts.push(`${input.button.label}: ${href}`, '');
  textParts.push('—', FOOTER, input.reason);

  return { html, text: textParts.join('\n') };
}
