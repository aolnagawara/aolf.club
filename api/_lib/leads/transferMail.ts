import nodemailer from 'nodemailer';
import { getVolunteerMailEnv } from '../config/env.js';
import { compactLeadDetails } from '../../../shared/leadEmail.js';
import type { UpdateLeadResponse } from '../../../shared/contracts/appContracts.js';

type Transfer = NonNullable<UpdateLeadResponse['transfer']>;

export function buildTransferSummaries(transfers: Transfer[]) {
  const byRecipient = new Map<string, Transfer[]>();
  for (const transfer of transfers) {
    for (const email of new Set([transfer.from, transfer.to].filter(Boolean))) {
      const list = byRecipient.get(email) || [];
      list.push(transfer);
      byRecipient.set(email, list);
    }
  }
  return [...byRecipient].map(([to, items]) => ({
    to,
    subject: `AOLF Connect: ${items.length} lead${items.length === 1 ? '' : 's'} transferred`,
    text: items
      .map((item) =>
        [
          compactLeadDetails({
            name: item.lead.name,
            mobile: item.lead.mobile,
            program: item.lead.wishlistPrograms,
            quality: item.lead.quality,
            campaign: item.campaignName,
            notes: item.lead.notes
          }),
          `From: ${item.fromName} → To: ${item.toName}`
        ].join('\n')
      )
      .join('\n\n')
  }));
}

/** Saving is already complete. SMTP failures must not turn a transfer into a failure. */
export async function notifyTransferSummaries(
  transfers: Transfer[]
): Promise<boolean> {
  const messages = buildTransferSummaries(transfers);
  if (!messages.length) return true;
  const results = await Promise.all(
    messages.map(async (message) => {
      for (let attempt = 1; attempt <= 3; attempt++) {
        let transporter:
          ReturnType<typeof nodemailer.createTransport> | undefined;
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          const env = getVolunteerMailEnv();
          transporter = nodemailer.createTransport({
            host: 'smtp.gmail.com',
            port: 465,
            secure: true,
            auth: { user: env.GMAIL_USER, pass: env.GMAIL_APP_PASSWORD },
            dnsTimeout: 5_000,
            connectionTimeout: 5_000,
            greetingTimeout: 5_000,
            socketTimeout: 10_000
          });
          const result = await Promise.race([
            transporter.sendMail({
              from: { name: 'AOLF Connect', address: env.GMAIL_USER },
              ...message
            }),
            new Promise<never>((_, reject) => {
              deadline = setTimeout(
                () => reject(new Error('Email attempt timed out.')),
                12_000
              );
            })
          ]);
          if (result.accepted?.length) return true;
        } catch {
          /* Retry email only, never repeat the saved transfer. */
        } finally {
          if (deadline) clearTimeout(deadline);
          transporter?.close();
        }
      }
      console.error('[lead-transfer] email_retry_limit_reached');
      return false;
    })
  );
  return results.every(Boolean);
}
