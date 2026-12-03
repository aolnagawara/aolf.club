import type { BridgeMessage } from '../../../shared/whatsapp/whatsappBridge.js';

export function bridgeMessage(
  overrides: Partial<BridgeMessage> = {}
): BridgeMessage {
  return {
    accountJid: '918884560660@s.whatsapp.net',
    chatJid: '919876543210@s.whatsapp.net',
    messageId: 'WA-MESSAGE-1',
    senderPhone: '919876543210',
    senderName: 'Volunteer',
    timestamp: Date.parse('2026-11-21T10:00:00Z') / 1000,
    receivedAt: '2026-11-21T10:00:01.000Z',
    text: 'Sandip 9988776655 HP Hot Nov Call tomorrow',
    metadata: { forwarded: false },
    ...overrides
  };
}
