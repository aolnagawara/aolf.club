import {
  BridgeEmailResponseSchema,
  BridgeIngestResponseSchema,
  type BridgeMessage,
  type BridgeRequest
} from '../../shared/whatsapp/whatsappBridge.js';
import {
  bridgeReceiptId,
  bridgeSignature
} from '../../shared/whatsapp/bridgeAuth.js';

export class BridgeHttpError extends Error {
  constructor(readonly status: number) {
    super(`Bridge HTTP ${status}; no save acknowledged.`);
  }
}

export class BridgeClient {
  constructor(
    readonly url: string,
    readonly secret: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async request(input: BridgeRequest): Promise<unknown> {
    const body = JSON.stringify(input);
    const timestamp = String(Date.now());
    const response = await this.fetchImpl(this.url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-bridge-timestamp': timestamp,
        'x-bridge-signature': bridgeSignature(this.secret, timestamp, body)
      },
      body,
      // Greater than the Vercel function's 120s maximum, to avoid overlapping retries.
      signal: AbortSignal.timeout(135_000)
    });
    if (!response.ok) throw new BridgeHttpError(response.status);
    return response.json();
  }

  async ingest(message: BridgeMessage) {
    const result = BridgeIngestResponseSchema.parse(
      await this.request({ version: 1, action: 'ingest', message })
    );
    if (
      result.receiptId !== bridgeReceiptId(message) ||
      result.messageId !== message.messageId
    ) {
      throw new Error('Bridge acknowledged a different message.');
    }
    return result;
  }

  async email(receiptId: string) {
    const result = BridgeEmailResponseSchema.parse(
      await this.request({ version: 1, action: 'email', receiptId })
    );
    if (result.receiptId !== receiptId)
      throw new Error('Email receipt did not match.');
    return result.emailStatus;
  }
}
