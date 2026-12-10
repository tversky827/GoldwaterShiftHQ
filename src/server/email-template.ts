/**
 * Branded Shift HQ email (HTML + plain-text alternative).
 *
 * Built for email clients, not browsers: table layout, inline styles, no web fonts
 * required (DM Sans is listed first, with safe fallbacks), no SVG (Outlook can't show it).
 * The logo is a PNG served by the app itself (public/brand/email-logo.png); if images
 * are blocked the alt text still reads "Shift HQ".
 */
import { appBaseUrl } from "./integrations/config";

export interface EmailContent {
  /** First name used in "Hi …,". */
  firstName: string;
  title: string;
  body: string;
  link: string;
  ctaLabel?: string;
  /** Small print at the bottom (defaults to the notification-settings hint). */
  footer?: string;
  /** A link after the small print, e.g. "Stop sending me this report". */
  footerLink?: { label: string; href: string };
}

const C = { indigo: "#4f46e5", coral: "#ff6b5b", midnight: "#1e1b4b", muted: "#55597a", faint: "#6b6f8a", cloud: "#f4f5f8", line: "#e6e8ee" };
const FONT = `'DM Sans', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`;
const DEFAULT_FOOTER = "You can choose which messages you get in Shift HQ under Profile → Notifications.";

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const paragraphs = (s: string) =>
  s
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px;font-family:${FONT};font-size:16px;line-height:1.55;color:${C.midnight};">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");

export function renderEmail(m: EmailContent): { html: string; text: string } {
  const base = appBaseUrl();
  const cta = m.ctaLabel ?? "Open Shift HQ";
  const footer = m.footer ?? DEFAULT_FOOTER;
  const link = escapeHtml(m.link);
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${escapeHtml(m.title)}</title></head>
<body style="margin:0;padding:0;background:${C.cloud};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(m.body.slice(0, 140))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.cloud};">
  <tr><td align="center" style="padding:28px 14px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
      <tr><td style="padding:0 6px 18px;">
        <img src="${escapeHtml(base)}/brand/email-logo.png" width="150" height="58" alt="Shift HQ" style="display:block;border:0;outline:none;width:150px;height:auto;font-family:${FONT};font-size:22px;font-weight:800;color:${C.midnight};">
      </td></tr>
      <tr><td style="background:#ffffff;border-radius:16px;border:1px solid ${C.line};overflow:hidden;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td height="5" style="height:5px;line-height:5px;font-size:0;background:${C.indigo};width:62%;">&nbsp;</td>
            <td height="5" style="height:5px;line-height:5px;font-size:0;background:${C.coral};">&nbsp;</td>
          </tr>
          <tr><td colspan="2" style="padding:30px 30px 8px;">
            <p style="margin:0 0 6px;font-family:${FONT};font-size:15px;color:${C.muted};">Hi ${escapeHtml(m.firstName)},</p>
            <h1 style="margin:0 0 16px;font-family:${FONT};font-size:24px;line-height:1.25;font-weight:800;letter-spacing:-0.3px;color:${C.midnight};">${escapeHtml(m.title)}</h1>
            ${paragraphs(m.body)}
          </td></tr>
          <tr><td colspan="2" style="padding:8px 30px 30px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
              <td align="center" bgcolor="${C.indigo}" style="border-radius:999px;background:${C.indigo};">
                <a href="${link}" style="display:inline-block;padding:13px 28px;font-family:${FONT};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:999px;">${escapeHtml(cta)}</a>
              </td>
            </tr></table>
            <p style="margin:18px 0 0;font-family:${FONT};font-size:13px;line-height:1.5;color:${C.faint};">If the button doesn't work, copy this link into your browser:<br><a href="${link}" style="color:${C.indigo};word-break:break-all;">${link}</a></p>
          </td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:18px 8px 0;font-family:${FONT};font-size:12px;line-height:1.5;color:${C.faint};">${escapeHtml(footer)}${m.footerLink ? `<br><a href="${escapeHtml(m.footerLink.href)}" style="color:${C.faint};text-decoration:underline;">${escapeHtml(m.footerLink.label)}</a>` : ""}<br>Shift HQ</td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
  const text = `Hi ${m.firstName},\n\n${m.title}\n\n${m.body}\n\n${cta}: ${m.link}\n\n${footer}${m.footerLink ? `\n${m.footerLink.label}: ${m.footerLink.href}` : ""}`;
  return { html, text };
}
