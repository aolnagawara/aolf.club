import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { BridgeMessage } from './whatsappBridge.js';

export function bridgeSignature(
  secret: string,
  timestamp: string,
  body: string
) {
  return createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
}

export function verifyBridgeSignature(
  secret: string,
  timestamp: string,
  body: string,
  signature: string,
  now = Date.now()
) {
  if (
    !/^\d{13}$/.test(timestamp) ||
    Math.abs(now - Number(timestamp)) > 300_000
  ) {
    return false;
  }
  if (!/^[a-f0-9]{64}$/.test(signature)) return false;
  return timingSafeEqual(
    Buffer.from(bridgeSignature(secret, timestamp, body), 'hex'),
    Buffer.from(signature, 'hex')
  );
}

export function bridgeReceiptId(message: BridgeMessage) {
  return createHash('sha256')
    .update(
      JSON.stringify([message.accountJid, message.chatJid, message.messageId])
    )
    .digest('hex');
}

export function bridgePayloadHash(message: BridgeMessage) {
  return createHash('sha256').update(JSON.stringify(message)).digest('hex');
}
