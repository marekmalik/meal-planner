import { escapeHtml } from '../email/template.js';
import type { Deps } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface AlertLink {
  href: string;
  label: string;
}

/** Emails the operator at most once per 24 h (unless forced), optionally with one action button. Never throws. */
export async function alert(
  deps: Deps,
  subject: string,
  detail: string,
  link?: AlertLink,
  opts?: { force?: boolean },
): Promise<void> {
  try {
    const settings = await deps.repo.getSettings();
    const now = deps.now();
    if (!opts?.force && settings.lastAlertAt && now.getTime() - Date.parse(settings.lastAlertAt) < DAY_MS) return;
    await deps.mailer.send({
      to: [deps.config.alertEmail],
      subject: `Jídelníček – problém: ${subject}`,
      html:
        `<pre>${escapeHtml(detail)}</pre>` +
        (link
          ? `<p><a href="${escapeHtml(link.href)}" style="display:inline-block;padding:12px 20px;border-radius:50px;background:#1a1a1a;color:#fff;text-decoration:none;font-weight:600">${escapeHtml(link.label)}</a></p>`
          : ''),
      text: link ? `${detail}\n\n${link.label}: ${link.href}` : detail,
    });
    await deps.repo.updateSettings({ lastAlertAt: now.toISOString() });
  } catch (err) {
    console.error('alert failed:', err instanceof Error ? err.message : err);
  }
}
