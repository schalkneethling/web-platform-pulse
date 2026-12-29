import { createTransport } from "nodemailer";
import type { EmailMessage, SendEmail } from "./email.ts";

/**
 * Plain SMTP at the edge (§10): the prototype's transport, pointed at
 * Mailpit locally; a self-hoster points it at their own server, and a
 * provider-API transport can replace it behind the same SendEmail seam.
 *
 * Production sends through Resend, which reads `Resend-Idempotency-Key` and
 * remembers it for 24 hours. A repeat with the same content is accepted with
 * the first email's id and not sent again; one with different content is
 * refused with a 550. Other servers ignore the header.
 */
export const createSmtpSender = (url: string): SendEmail => {
  const transport = createTransport(url);
  return async ({ idempotencyKey, headers, ...message }: EmailMessage) => {
    await transport.sendMail({
      ...message,
      headers: {
        ...headers,
        ...(idempotencyKey === undefined ? {} : { "Resend-Idempotency-Key": idempotencyKey }),
      },
    });
  };
};
