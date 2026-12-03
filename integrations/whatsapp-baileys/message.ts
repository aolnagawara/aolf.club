import type { BridgeMessage } from '../../shared/whatsapp/whatsappBridge.js';
import { normalizeVolunteerLid } from '../../shared/whatsapp/whatsappIdentity.js';

export type IncomingText = {
  key: {
    id?: string | null;
    remoteJid?: string | null;
    remoteJidAlt?: string | null;
    fromMe?: boolean | null;
  };
  messageTimestamp?: number | { toNumber(): number } | null;
  pushName?: string | null;
  message?: {
    conversation?: string | null;
    extendedTextMessage?: {
      text?: string | null;
      contextInfo?: {
        isForwarded?: boolean | null;
        stanzaId?: string | null;
      } | null;
    } | null;
  } | null;
};

export function phoneFromJid(jid: string | null | undefined) {
  const match = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(jid || '');
  return match?.[1];
}

export function receivingAccountJid(
  me: { id?: string; phoneNumber?: string } | undefined
) {
  const phone = phoneFromJid(me?.phoneNumber) || phoneFromJid(me?.id);
  return phone ? `${phone}@s.whatsapp.net` : undefined;
}

export function incomingText(
  message: IncomingText,
  accountJid: string,
  acceptSince: number
): BridgeMessage | null {
  const { key } = message;
  if (
    key.fromMe ||
    !key.id ||
    !/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/.test(key.remoteJid || '')
  )
    return null;
  const timestamp =
    typeof message.messageTimestamp === 'number'
      ? message.messageTimestamp
      : message.messageTimestamp?.toNumber() || 0;
  if (!timestamp || timestamp < acceptSince) return null;
  const text =
    message.message?.conversation || message.message?.extendedTextMessage?.text;
  if (!text?.trim()) return null;
  const context = message.message?.extendedTextMessage?.contextInfo;
  const lidJid = [key.remoteJid, key.remoteJidAlt].find((jid) =>
    jid?.endsWith('@lid')
  );
  return {
    accountJid,
    chatJid: key.remoteJid!,
    messageId: key.id,
    ...(lidJid ? { senderLid: normalizeVolunteerLid(lidJid) } : {}),
    senderPhone:
      phoneFromJid(key.remoteJid) || phoneFromJid(key.remoteJidAlt) || '',
    senderName: (message.pushName || '').slice(0, 256),
    timestamp,
    receivedAt: new Date().toISOString(),
    text,
    metadata: {
      forwarded: context?.isForwarded === true,
      ...(context?.stanzaId ? { quotedMessageId: context.stanzaId } : {})
    }
  };
}
