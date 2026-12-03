import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessage } from './bridgeFixture.js';
import {
  bridgeReceiptId,
  bridgeSignature
} from '../../../shared/whatsapp/bridgeAuth.js';
import type {
  ApiRequest,
  ApiResponse
} from '../../../api/_lib/http/responses.js';

const { ingest, email } = vi.hoisted(() => ({
  ingest: vi.fn(),
  email: vi.fn()
}));
vi.mock('../../../api/_lib/whatsapp/bridgeStore.js', () => ({
  ingestBridgeMessage: ingest,
  BridgeConflictError: class BridgeConflictError extends Error {}
}));
vi.mock('../../../api/_lib/whatsapp/bridgeMail.js', () => ({
  deliverBridgeEmail: email
}));
import handler from '../../../api/_lib/whatsapp/bridgeHandler.js';
import whatsappHandler from '../../../api/whatsapp/webhook.js';

const secret = 'a-test-secret-with-at-least-32-characters';
function response() {
  const res = {
    status: vi.fn(),
    json: vi.fn(),
    setHeader: vi.fn(),
    getHeader: vi.fn(),
    end: vi.fn()
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res as unknown as ApiResponse & {
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
}
function request(input: unknown, timestamp = String(Date.now())): ApiRequest {
  const body = JSON.stringify(input);
  return {
    method: 'POST',
    query: {},
    body,
    headers: {
      'x-bridge-timestamp': timestamp,
      'x-bridge-signature': bridgeSignature(secret, timestamp, body)
    }
  };
}

describe('authenticated Baileys endpoint', () => {
  beforeEach(() => {
    vi.stubEnv('WHATSAPP_PROVIDER', 'baileys');
    vi.stubEnv('APP_DATA_MODE', 'sheets');
    vi.stubEnv('WHATSAPP_BRIDGE_SECRET', secret);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    ingest.mockReset();
    email.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('routes the deployed WhatsApp function to Baileys even with stale Meta selection', async () => {
    vi.stubEnv('WHATSAPP_PROVIDER', 'meta');
    vi.stubEnv('META_ACCESS_TOKEN', 'unused');
    const message = bridgeMessage();
    ingest.mockResolvedValue({
      id: bridgeReceiptId(message),
      status: 'saved',
      emailStatus: 'pending'
    });
    const res = response();
    await whatsappHandler(
      request({ version: 1, action: 'ingest', message }),
      res
    );
    expect(ingest).toHaveBeenCalledWith(message);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('does not expose a Meta handshake', async () => {
    const req = request({});
    req.method = 'GET';
    req.query = {
      'hub.mode': 'subscribe',
      'hub.verify_token': 'old-meta-token',
      'hub.challenge': '123'
    };
    const res = response();
    await whatsappHandler(req, res);
    expect(res.status).toHaveBeenCalledWith(405);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('rejects an unsigned Meta webhook before touching storage', async () => {
    const req = request({ object: 'whatsapp_business_account', entry: [] });
    req.headers = { 'x-hub-signature-256': 'sha256=old-signature' };
    const res = response();
    await whatsappHandler(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it.each(['missing', 'tampered', 'expired'])(
    'rejects %s authentication before accessing storage',
    async (kind) => {
      const req = request(
        { version: 1, action: 'ingest', message: bridgeMessage() },
        kind === 'expired' ? String(Date.now() - 301_000) : undefined
      );
      if (kind === 'missing') req.headers = {};
      if (kind === 'tampered')
        req.body = String(req.body).replace('Sandip', 'Changed');
      const res = response();
      await handler(req, res);
      expect(res.status).toHaveBeenCalledWith(401);
      expect(ingest).not.toHaveBeenCalled();
    }
  );

  it("authenticates streamed bytes without touching Vercel's lazy parsed body", async () => {
    const message = bridgeMessage();
    const req = request({ version: 1, action: 'ingest', message });
    const raw = String(req.body);
    Object.defineProperty(req, 'body', {
      get: () => {
        throw new Error('Do not parse before signature validation');
      }
    });
    Object.assign(req, {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(raw.slice(0, 50));
        yield Buffer.from(raw.slice(50));
      }
    });
    ingest.mockResolvedValue({
      id: bridgeReceiptId(message),
      status: 'saved',
      emailStatus: 'pending'
    });
    const res = response();
    await whatsappHandler(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(ingest).toHaveBeenCalledWith(message);
    expect(console.info).toHaveBeenCalledWith(
      '[whatsapp-bridge] message_processed',
      {
        receiptId: bridgeReceiptId(message),
        status: 'saved',
        emailStatus: 'pending'
      }
    );
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(
      message.text
    );
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(
      message.senderPhone
    );
  });

  it('bounds the streamed body before accessing storage', async () => {
    const req = request({});
    Object.assign(req, {
      async *[Symbol.asyncIterator]() {
        yield Buffer.alloc(512 * 1024 + 1);
      }
    });
    const res = response();
    await whatsappHandler(req, res);
    expect(res.status).toHaveBeenCalledWith(413);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('does not acknowledge a save while the database commit is pending', async () => {
    let resolve!: (value: unknown) => void;
    ingest.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    const message = bridgeMessage();
    const res = response();
    const pending = handler(
      request({ version: 1, action: 'ingest', message }),
      res
    );
    await vi.waitFor(() => expect(ingest).toHaveBeenCalled());
    expect(res.json).not.toHaveBeenCalled();
    resolve({
      id: bridgeReceiptId(message),
      status: 'saved',
      emailStatus: 'pending'
    });
    await pending;
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        saved: true,
        messageId: message.messageId,
        emailStatus: 'pending'
      })
    );
    expect(email).not.toHaveBeenCalled();
  });

  it('returns a retryable failure without a saved acknowledgement on a storage error', async () => {
    ingest.mockRejectedValue(new Error('storage failed'));
    const res = response();
    await handler(
      request({ version: 1, action: 'ingest', message: bridgeMessage() }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).not.toHaveBeenCalledWith(
      expect.objectContaining({ saved: true })
    );
  });

  it.each(['rejected', 'ignored'])(
    'never acknowledges %s input as saved',
    async (status) => {
      ingest.mockResolvedValue({
        id: 'a'.repeat(64),
        status,
        emailStatus: status === 'ignored' ? 'not_required' : 'pending'
      });
      const res = response();
      await handler(
        request({ version: 1, action: 'ingest', message: bridgeMessage() }),
        res
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ status, saved: false })
      );
    }
  );

  it('keeps email pending after SMTP failure without touching the lead', async () => {
    email.mockRejectedValue(new Error('SMTP password failure'));
    const res = response();
    await handler(
      request({ version: 1, action: 'email', receiptId: 'a'.repeat(64) }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      version: 1,
      receiptId: 'a'.repeat(64),
      emailStatus: 'pending'
    });
    expect(ingest).not.toHaveBeenCalled();
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('password');
  });

  it('rejects group chats even with a valid signature', async () => {
    const res = response();
    await handler(
      request({
        version: 1,
        action: 'ingest',
        message: bridgeMessage({ chatJid: '123@g.us' })
      }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('refuses mock storage', async () => {
    const req = request({
      version: 1,
      action: 'ingest',
      message: bridgeMessage()
    });
    vi.stubEnv('APP_DATA_MODE', 'mock');
    const mock = response();
    await handler(req, mock);
    expect(mock.status).toHaveBeenCalledWith(503);
    expect(ingest).not.toHaveBeenCalled();
  });
});
