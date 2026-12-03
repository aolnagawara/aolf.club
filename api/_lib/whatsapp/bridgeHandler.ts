import { BridgeRequestSchema } from '../../../shared/whatsapp/whatsappBridge.js';
import { verifyBridgeSignature } from '../../../shared/whatsapp/bridgeAuth.js';
import { getWhatsAppBridgeEnv } from '../config/env.js';
import type { ApiRequest, ApiResponse } from '../http/responses.js';
import { readWebhookRawBody } from '../http/rawBody.js';
import { BridgeConflictError, ingestBridgeMessage } from './bridgeStore.js';
import { deliverBridgeEmail } from './bridgeMail.js';

// Serializes requests in a warm instance. Cross-instance safety also requires the
// single worker + uncertainty cooldown documented in integrations/whatsapp-baileys/SETUP.md.
let processing: Promise<unknown> = Promise.resolve();
function serialize<T>(run: () => Promise<T>): Promise<T> {
  const result = processing.then(run);
  processing = result.catch(() => {});
  return result;
}

function header(req: ApiRequest, name: string) {
  const value = req.headers[name];
  return typeof value === 'string' ? value : '';
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  let secret: string;
  try {
    secret = getWhatsAppBridgeEnv().WHATSAPP_BRIDGE_SECRET;
  } catch {
    return res
      .status(503)
      .json({ error: 'Bridge is not configured for Sheets.' });
  }
  let raw: string;
  try {
    const body = await readWebhookRawBody(req);
    if (body.length > 512 * 1024)
      return res.status(413).json({ error: 'Request too large.' });
    raw = body.toString('utf8');
  } catch (error) {
    if (error instanceof Error && error.message === 'REQUEST_BODY_TOO_LARGE')
      return res.status(413).json({ error: 'Request too large.' });
    return res.status(400).json({ error: 'Invalid request body.' });
  }
  if (
    !verifyBridgeSignature(
      secret,
      header(req, 'x-bridge-timestamp'),
      raw,
      header(req, 'x-bridge-signature')
    )
  ) {
    return res
      .status(401)
      .json({ error: 'Invalid bridge signature or expired request.' });
  }
  let input;
  try {
    input = BridgeRequestSchema.parse(JSON.parse(raw));
  } catch {
    return res.status(400).json({ error: 'Invalid bridge payload.' });
  }
  try {
    if (input.action === 'ingest') {
      const message = input.message;
      const receipt = await serialize(() => ingestBridgeMessage(message));
      console.info('[whatsapp-bridge] message_processed', {
        receiptId: receipt.id,
        status: receipt.status,
        emailStatus: receipt.emailStatus
      });
      return res.status(200).json({
        version: 1,
        receiptId: receipt.id,
        messageId: message.messageId,
        status: receipt.status,
        saved: receipt.status === 'saved',
        emailStatus: receipt.emailStatus
      });
    }
    const receiptId = input.receiptId;
    try {
      const emailStatus = await serialize(() => deliverBridgeEmail(receiptId));
      if (!emailStatus)
        return res.status(404).json({ error: 'Receipt was not found.' });
      return res.status(200).json({ version: 1, receiptId, emailStatus });
    } catch {
      // Never log credentials, message content, email addresses, or SMTP responses.
      console.error('[whatsapp-bridge] email_pending', { receiptId });
      return res
        .status(200)
        .json({ version: 1, receiptId, emailStatus: 'pending' });
    }
  } catch (error) {
    if (error instanceof BridgeConflictError)
      return res.status(409).json({ error: error.message });
    console.error('[whatsapp-bridge] storage_retry_required');
    return res.status(503).json({
      error: 'Storage did not confirm the save. Retry the same message.'
    });
  }
}
