import nodemailer from 'nodemailer';
import type { MailMessage, Mailer } from '../types.js';

export function createSmtpMailer(opts: { user: string; appPassword: string; fromName?: string }): Mailer {
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: opts.user, pass: opts.appPassword },
  });
  const from = `"${opts.fromName ?? 'Jídelníček'}" <${opts.user}>`;
  return {
    async send(msg: MailMessage) {
      const info = await transport.sendMail({
        from,
        to: msg.to,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        ...(msg.inReplyTo ? { inReplyTo: msg.inReplyTo, references: msg.inReplyTo } : {}),
      });
      return { messageId: info.messageId };
    },
  };
}

export function createConsoleMailer(): Mailer {
  return {
    async send(msg: MailMessage) {
      console.log(`[console mailer] to=${msg.to.join(', ')} subject=${msg.subject}`);
      return { messageId: `<console-${Date.now()}@local>` };
    },
  };
}
