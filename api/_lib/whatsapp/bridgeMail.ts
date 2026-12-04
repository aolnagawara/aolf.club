import { compactLeadDetails } from '../../../shared/leadEmail.js';
import nodemailer from 'nodemailer';
import { parseLidRegistration } from '../../../shared/whatsapp/whatsappRegistration.js';
import { getVolunteerMailEnv } from '../config/env.js';
import {
  findBridgeReceipt,
  markBridgeEmailSent,
  type BridgeReceipt
} from './bridgeStore.js';

export function buildVolunteerEmail(receipt: BridgeReceipt) {
  if (receipt.adminNotification)
    return {
      subject: 'AOLF Connect: unidentified WhatsApp sender',
      text: [
        receipt.reason || 'Sender could not be identified in AllowedUsers.',
        '',
        'Original message:',
        receipt.message.text,
        '',
        `Sender: ${receipt.message.senderLid || receipt.message.chatJid}`,
        `Display name: ${receipt.message.senderName || '(not supplied)'}`,
        'Ask the volunteer to send REGISTER followed by their AllowedUsers email address.'
      ].join('\n')
    };
  if (receipt.status === 'registered')
    return {
      subject: 'AOLF Connect: WhatsApp LID registered',
      text: [
        'Your WhatsApp LID has been registered successfully in AllowedUsers.',
        `LID: ${receipt.message.senderLid || receipt.message.chatJid}`,
        'You can now send lead messages to this WhatsApp number.',
        '',
        `WhatsApp message ID: ${receipt.message.messageId}`,
        `Processed at: ${receipt.processedAt}`
      ].join('\n')
    };
  if (parseLidRegistration(receipt.message.text))
    return {
      subject: 'AOLF Connect: WhatsApp LID registration failed',
      text:
        receipt.reason ||
        'Your WhatsApp LID could not be registered. Please check your AllowedUsers entry.'
    };
  const lead = receipt.parsed;
  if (receipt.status === 'saved') {
    if (!lead)
      return {
        subject: `AOLF Connect: lead ${receipt.action}`,
        text: 'Lead details are unavailable. Please check the saved lead in AOLF Connect.'
      };
    const details = compactLeadDetails({
      name: lead.name,
      mobile: lead.mobile,
      program: lead.course,
      quality: lead.leadQuality,
      campaign: receipt.campaignName || '',
      notes: lead.notes
    });
    return {
      subject: details,
      text: `${details}\n\nLead ${receipt.action === 'updated' ? 'updated' : 'saved'} successfully.`
    };
  }
  return {
    subject: 'AOLF Connect: lead could not be saved',
    text: [
      'Your WhatsApp lead was not saved.',
      receipt.reason || 'Please check the lead details and resend.',
      '',
      ...(lead
        ? [
            `Name: ${lead.name}`,
            `Mobile: ${lead.mobile}`,
            `Programs: ${lead.course}`,
            `Quality: ${lead.leadQuality}`,
            `Campaign: ${receipt.campaignName}`,
            `Notes: ${lead.notes || '(none)'}`
          ]
        : [
            receipt.reason ||
              'Please check the lead details and send a corrected message.'
          ]),
      '',
      'Original message:',
      receipt.message.text,
      '',
      `WhatsApp message ID: ${receipt.message.messageId}`,
      `Processed at: ${receipt.processedAt}`
    ].join('\n')
  };
}

/** Called separately from saving; SMTP failures never revoke a successful save. */
export async function deliverBridgeEmail(id: string) {
  const receipt = await findBridgeReceipt(id);
  if (!receipt) return null;
  if (receipt.emailStatus !== 'pending') return receipt.emailStatus;
  if (!receipt.volunteerEmail && !receipt.adminNotification)
    return 'not_required' as const;
  const env = getVolunteerMailEnv();
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: env.GMAIL_USER, pass: env.GMAIL_APP_PASSWORD },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000
  });
  try {
    const result = await transporter.sendMail({
      from: { name: 'AOLF Connect', address: env.GMAIL_USER },
      to: receipt.adminNotification
        ? 'aolnagawara@gmail.com'
        : receipt.volunteerEmail,
      messageId: `<aolf-whatsapp-${receipt.id}@gmail.com>`,
      ...buildVolunteerEmail(receipt)
    });
    if (!result.accepted?.length)
      throw new Error('Gmail did not accept the confirmation email.');
    await markBridgeEmailSent(id);
    return 'sent' as const;
  } finally {
    transporter.close();
  }
}
