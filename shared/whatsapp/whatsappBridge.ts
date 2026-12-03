import { z } from 'zod';
import { normalizeVolunteerLid } from './whatsappIdentity.js';

// This protocol deliberately contains no outbound WhatsApp message operation.
export const BridgeMessageSchema = z
  .object({
    accountJid: z.string().regex(/^\d+(?::\d+)?@s\.whatsapp\.net$/),
    chatJid: z.string().regex(/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/),
    senderLid: z
      .string()
      .regex(/^\d+(?::\d+)?@lid$/)
      .optional(),
    messageId: z.string().min(1).max(200),
    senderPhone: z
      .union([z.literal(''), z.string().regex(/^\d{8,15}$/)])
      .default(''),
    senderName: z.string().max(256).default(''),
    timestamp: z.number().int().nonnegative(),
    receivedAt: z.iso.datetime(),
    text: z.string().min(1).max(65536),
    metadata: z.object({
      forwarded: z.boolean().default(false),
      quotedMessageId: z.string().max(200).optional()
    })
  })
  .refine(
    (message) =>
      Boolean(message.senderPhone) || message.chatJid.endsWith('@lid'),
    { message: 'A phone-number chat must include its sender phone.' }
  )
  .refine(
    (message) =>
      !message.senderLid ||
      !message.chatJid.endsWith('@lid') ||
      normalizeVolunteerLid(message.chatJid) ===
        normalizeVolunteerLid(message.senderLid),
    { message: 'Sender LID conflicts with the chat LID.' }
  );

export const BridgeRequestSchema = z.discriminatedUnion('action', [
  z.object({
    version: z.literal(1),
    action: z.literal('ingest'),
    message: BridgeMessageSchema
  }),
  z.object({
    version: z.literal(1),
    action: z.literal('email'),
    receiptId: z.string().regex(/^[a-f0-9]{64}$/)
  })
]);

export type BridgeMessage = z.infer<typeof BridgeMessageSchema>;
export type BridgeRequest = z.infer<typeof BridgeRequestSchema>;
export type BridgeEmailStatus = 'pending' | 'sent' | 'not_required';

export const BridgeIngestResponseSchema = z
  .object({
    version: z.literal(1),
    receiptId: z.string().regex(/^[a-f0-9]{64}$/),
    messageId: z.string(),
    status: z.enum(['saved', 'registered', 'rejected', 'ignored']),
    saved: z.boolean(),
    emailStatus: z.enum(['pending', 'sent', 'not_required'])
  })
  .refine((value) => value.saved === (value.status === 'saved'));

export const BridgeEmailResponseSchema = z.object({
  version: z.literal(1),
  receiptId: z.string().regex(/^[a-f0-9]{64}$/),
  emailStatus: z.enum(['pending', 'sent', 'not_required'])
});

export type BridgeIngestResponse = z.infer<typeof BridgeIngestResponseSchema>;
