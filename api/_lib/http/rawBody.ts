import type { ApiRequest } from './responses.js';

const MAX_REQUEST_BODY_BYTES = 512 * 1024;

function bodyAsBuffer(body: unknown): Buffer {
  if (Buffer.isBuffer(body)) {
    return body;
  }

  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }

  if (typeof body === 'string') {
    return Buffer.from(body, 'utf8');
  }

  if (body == null) {
    return Buffer.alloc(0);
  }

  return Buffer.from(JSON.stringify(body) ?? '', 'utf8');
}

function assertWebhookBodySize(size: number): void {
  if (size > MAX_REQUEST_BODY_BYTES) {
    throw new Error('REQUEST_BODY_TOO_LARGE');
  }
}

export async function readWebhookRawBody(req: ApiRequest): Promise<Buffer> {
  const explicitRawBody = (req as ApiRequest & { rawBody?: unknown }).rawBody;
  if (explicitRawBody !== undefined) {
    const rawBody = bodyAsBuffer(explicitRawBody);
    assertWebhookBodySize(rawBody.byteLength);
    return rawBody;
  }

  const stream = req as ApiRequest & AsyncIterable<unknown>;
  if (typeof stream[Symbol.asyncIterator] === 'function') {
    // Vercel exposes `request.body` as a lazy parsed getter. Consume the underlying
    // IncomingMessage stream before ever touching that getter so the HMAC uses the
    // exact bytes the worker signed.
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of stream) {
      const buffer = bodyAsBuffer(chunk);
      totalBytes += buffer.byteLength;
      assertWebhookBodySize(totalBytes);
      chunks.push(buffer);
    }
    return Buffer.concat(chunks, totalBytes);
  }

  // Unit tests and non-stream adapters may provide an already materialized body.
  if (req.body !== undefined) {
    const rawBody = bodyAsBuffer(req.body);
    assertWebhookBodySize(rawBody.byteLength);
    return rawBody;
  }

  return Buffer.alloc(0);
}
