import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessage } from './bridgeFixture.js';
import { parseLidRegistration } from '../../../shared/whatsapp/whatsappRegistration.js';
import {
  bridgeReceiptId,
  verifyBridgeSignature
} from '../../../shared/whatsapp/bridgeAuth.js';
import { MessageQueue } from '../queue.js';
import { QueueProcessor, type ReceiverActions } from '../processor.js';
import { BridgeClient } from '../client.js';
import { incomingText, type IncomingText } from '../message.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

describe('durable receive-only Baileys worker', () => {
  let directory: string;
  let queue: MessageQueue;
  let actions: ReceiverActions;
  const message = bridgeMessage();
  const acknowledgement = {
    version: 1 as const,
    receiptId: bridgeReceiptId(message),
    messageId: message.messageId,
    status: 'saved' as const,
    saved: true,
    emailStatus: 'pending' as const
  };
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-21T12:00:00Z'));
    await mkdir(resolve(repoRoot, '.whatsapp-baileys'), { recursive: true });
    directory = await mkdtemp(resolve(repoRoot, '.whatsapp-baileys/test-'));
    queue = new MessageQueue(directory);
    await queue.initialize();
    actions = {
      ingest: vi.fn().mockResolvedValue(acknowledgement),
      email: vi.fn().mockResolvedValue('sent'),
      read: vi.fn().mockResolvedValue(undefined),
      canRead: () => true,
      resolvePhone: vi.fn().mockResolvedValue(undefined),
      log: vi.fn()
    };
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  });

  it('marks read only after an explicit saved acknowledgement, then sends email through Vercel', async () => {
    const order: string[] = [];
    actions.ingest = vi.fn(async () => {
      order.push('database_saved');
      return acknowledgement;
    });
    actions.read = vi.fn(async () => {
      order.push('read');
    });
    actions.email = vi.fn(async () => {
      order.push('email');
      return 'sent' as const;
    });
    await queue.enqueue(message);
    await new QueueProcessor(queue, actions).drain();
    expect(order).toEqual(['database_saved', 'read', 'email']);
    expect(await queue.pending()).toHaveLength(0);
    const marker = await readFile(
      resolve(directory, `${acknowledgement.receiptId}.json`),
      'utf8'
    );
    expect(marker).not.toContain(message.text);
    expect(marker).not.toContain(message.senderPhone);
    expect(
      (await stat(resolve(directory, `${acknowledgement.receiptId}.json`)))
        .mode & 0o777
    ).toBe(0o600);
    expect(await queue.enqueue(message)).toBe(false);
  });

  it.each(['rejected', 'ignored'] as const)(
    'never marks %s messages read',
    async (status) => {
      actions.ingest = vi.fn().mockResolvedValue({
        ...acknowledgement,
        saved: false,
        status,
        emailStatus: status === 'ignored' ? 'not_required' : 'pending'
      });
      await queue.enqueue(message);
      await new QueueProcessor(queue, actions).drain();
      expect(actions.read).not.toHaveBeenCalled();
      expect(actions.email).toHaveBeenCalledTimes(status === 'ignored' ? 0 : 1);
      expect(await queue.pending()).toHaveLength(0);
    }
  );

  it('persists uncertain requests and holds subsequent ingestion across restarts', async () => {
    actions.ingest = vi.fn().mockRejectedValue(new Error('HTTP response lost'));
    await queue.enqueue(message);
    await new QueueProcessor(queue, actions).drain();
    expect(actions.read).not.toHaveBeenCalled();
    expect(actions.email).not.toHaveBeenCalled();
    const restartedQueue = new MessageQueue(directory);
    await restartedQueue.initialize();
    await restartedQueue.enqueue(bridgeMessage({ messageId: 'WA-MESSAGE-2' }));
    const restarted = new QueueProcessor(restartedQueue, actions);
    await restarted.drain();
    expect(actions.ingest).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 151_000);
    await restarted.drain();
    expect(actions.ingest).toHaveBeenCalledTimes(2);
  });

  it('retries email after restart without repeating the lead write or read receipt', async () => {
    actions.email = vi.fn().mockResolvedValue('pending');
    await queue.enqueue(message);
    await new QueueProcessor(queue, actions).drain();
    expect(actions.read).toHaveBeenCalledTimes(1);
    expect(await queue.pending()).toHaveLength(1);
    actions.email = vi.fn().mockResolvedValue('sent');
    vi.setSystemTime(Date.now() + 11_000);
    await new QueueProcessor(new MessageQueue(directory), actions).drain();
    expect(actions.ingest).toHaveBeenCalledTimes(1);
    expect(actions.read).toHaveBeenCalledTimes(1);
    expect(actions.email).toHaveBeenCalledTimes(1);
    expect(await queue.pending()).toHaveLength(0);
  });

  it('retries read receipts independently after WhatsApp reconnects', async () => {
    actions.read = vi
      .fn()
      .mockRejectedValueOnce(new Error('disconnected'))
      .mockResolvedValue(undefined);
    await queue.enqueue(message);
    const processor = new QueueProcessor(queue, actions);
    await processor.drain();
    expect(await queue.pending()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 11_000);
    await processor.drain();
    expect(actions.ingest).toHaveBeenCalledTimes(1);
    expect(actions.email).toHaveBeenCalledTimes(1);
    expect(actions.read).toHaveBeenCalledTimes(2);
    expect(await queue.pending()).toHaveLength(0);
  });

  it.each(['pending', 'error'] as const)(
    'stops email after three total %s attempts, including across restarts',
    async (failure) => {
      actions.email =
        failure === 'pending'
          ? vi.fn().mockResolvedValue('pending')
          : vi.fn().mockRejectedValue(new Error('Email unavailable'));
      await queue.enqueue(message);
      for (let attempt = 1; attempt <= 3; attempt++) {
        await new QueueProcessor(new MessageQueue(directory), actions).drain();
        expect(actions.email).toHaveBeenCalledTimes(attempt);
        vi.setSystemTime(Date.now() + 31_000);
      }
      await new QueueProcessor(new MessageQueue(directory), actions).drain();
      expect(actions.email).toHaveBeenCalledTimes(3);
      expect(actions.ingest).toHaveBeenCalledTimes(1);
      expect(actions.read).toHaveBeenCalledTimes(1);
      expect(actions.log).toHaveBeenCalledWith(
        'email_retry_limit_reached',
        acknowledgement.receiptId
      );
      expect(await queue.pending()).toHaveLength(0);
      const marker = await readFile(
        resolve(directory, `${acknowledgement.receiptId}.json`),
        'utf8'
      );
      expect(JSON.parse(marker)).toMatchObject({
        done: true,
        emailFailed: true,
        emailAttempts: 3
      });
      expect(marker).not.toContain(message.text);
      expect(await queue.enqueue(message)).toBe(false);
    }
  );

  it('accepts successful email delivery on the third attempt', async () => {
    actions.email = vi
      .fn()
      .mockResolvedValueOnce('pending')
      .mockRejectedValueOnce(new Error('Temporary error'))
      .mockResolvedValue('sent');
    await queue.enqueue(message);
    const processor = new QueueProcessor(queue, actions);
    for (let attempt = 0; attempt < 3; attempt++) {
      await processor.drain();
      vi.setSystemTime(Date.now() + 31_000);
    }
    expect(actions.email).toHaveBeenCalledTimes(3);
    expect(actions.log).not.toHaveBeenCalledWith(
      'email_retry_limit_reached',
      acknowledgement.receiptId
    );
    expect(await queue.pending()).toHaveLength(0);
    const marker = JSON.parse(
      await readFile(
        resolve(directory, `${acknowledgement.receiptId}.json`),
        'utf8'
      )
    );
    expect(marker.emailFailed).toBeUndefined();
  });

  it('stops legacy exhausted emails immediately but still retries their read receipt', async () => {
    await queue.enqueue(message);
    const job = (await queue.pending())[0];
    job.receipt = acknowledgement;
    job.attempts.email = 8;
    job.next.email = Date.now() + 30 * 60_000;
    await queue.save(job);
    actions.canRead = () => false;
    await new QueueProcessor(queue, actions).drain();
    expect(actions.email).not.toHaveBeenCalled();
    expect((await queue.pending())[0].emailFailed).toBe(true);
    actions.canRead = () => true;
    await new QueueProcessor(new MessageQueue(directory), actions).drain();
    expect(actions.read).toHaveBeenCalledTimes(1);
    expect(actions.email).not.toHaveBeenCalled();
    expect(actions.ingest).not.toHaveBeenCalled();
    expect(actions.log).toHaveBeenCalledTimes(2); // limit reached, then read receipt
    expect(await queue.pending()).toHaveLength(0);
  });

  it('persists an email attempt before making its HTTP request', async () => {
    let observed: { attempts: number; next: number } | undefined;
    actions.email = vi.fn(async () => {
      const job = (await new MessageQueue(directory).pending())[0];
      observed = { attempts: job.attempts.email, next: job.next.email };
      return 'sent' as const;
    });
    await queue.enqueue(message);
    await new QueueProcessor(queue, actions).drain();
    expect(actions.email).toHaveBeenCalledTimes(1);
    expect(observed?.attempts).toBe(1);
    expect(observed?.next).toBeGreaterThan(Date.now());
  });

  it('submits an unresolved LID so Vercel can match its stored LID or sender name', async () => {
    const lidMessage = bridgeMessage({
      chatJid: '123456789@lid',
      senderPhone: ''
    });
    await queue.enqueue(lidMessage);
    const processor = new QueueProcessor(queue, actions);
    await processor.drain();
    expect(actions.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ chatJid: '123456789@lid', senderPhone: '' })
    );
    expect(await queue.pending()).toHaveLength(0);
  });

  it('freezes an unresolved sender after submission so an HTTP retry cannot change its payload hash', async () => {
    const lidMessage = bridgeMessage({
      chatJid: '123456789@lid',
      senderPhone: ''
    });
    actions.ingest = vi.fn().mockRejectedValueOnce(new Error('Response lost'));
    await queue.enqueue(lidMessage);
    await new QueueProcessor(queue, actions).drain();
    expect((await queue.pending())[0].submitted).toBe(true);
    actions.resolvePhone = vi.fn().mockResolvedValue('919876543210');
    actions.ingest = vi.fn().mockImplementation(async (input) => ({
      ...acknowledgement,
      receiptId: bridgeReceiptId(input)
    }));
    vi.setSystemTime(Date.now() + 151_000);
    await new QueueProcessor(new MessageQueue(directory), actions).drain();
    expect(actions.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ senderPhone: '' })
    );
    expect(actions.resolvePhone).not.toHaveBeenCalled();
  });

  it('never overwrites a queued payload when WhatsApp redelivers it', async () => {
    await Promise.all([queue.enqueue(message), queue.enqueue(message)]);
    expect(await queue.pending()).toHaveLength(1);
    expect(
      await queue.enqueue({
        ...message,
        receivedAt: '2026-11-21T12:00:00.000Z'
      })
    ).toBe(false);
    expect((await queue.pending())[0].message.receivedAt).toBe(
      message.receivedAt
    );
  });

  it('resolves a phone-addressed registration LID and marks read after its registration acknowledgement', async () => {
    actions.resolveLid = vi.fn().mockResolvedValue('193376674648304@lid');
    actions.ingest = vi.fn(async (input) => ({
      ...acknowledgement,
      receiptId: bridgeReceiptId(input),
      saved: false,
      status: 'registered' as const
    }));
    await queue.enqueue(
      bridgeMessage({ text: 'REGISTER volunteer@example.com' })
    );
    await new QueueProcessor(queue, actions).drain();
    expect(actions.resolveLid).toHaveBeenCalledWith(message.chatJid);
    expect(actions.ingest).toHaveBeenCalledWith(
      expect.objectContaining({
        senderLid: '193376674648304@lid',
        text: 'REGISTER volunteer@example.com'
      })
    );
    expect(actions.read).toHaveBeenCalledTimes(1);
    expect(actions.email).toHaveBeenCalledTimes(1);
    expect(await queue.pending()).toHaveLength(0);
  });
});

describe('LID registration commands', () => {
  it.each(['REGISTER', ' register ', '/register'])(
    'recognizes %s as a command with a missing email',
    (text) => {
      expect(parseLidRegistration(text)).toEqual({});
    }
  );
  it('normalizes an explicit email for sheet matching', () => {
    expect(parseLidRegistration('REGISTER Volunteer@Example.com')).toEqual({
      email: 'volunteer@example.com'
    });
  });
  it.each(['registered', 'please register me', 'Sandip 9988776655 HP Hot Nov'])(
    'leaves ordinary text unchanged: %s',
    (text) => {
      expect(parseLidRegistration(text)).toBeNull();
    }
  );
});

describe('Baileys text selection', () => {
  const account = '918884560660@s.whatsapp.net';
  const base: IncomingText = {
    key: { id: '1', remoteJid: '919876543210@s.whatsapp.net' },
    messageTimestamp: 100,
    message: { conversation: 'A lead' }
  };
  it.each([
    { ...base, key: { ...base.key, fromMe: true } },
    { ...base, key: { ...base.key, remoteJid: '123@g.us' } },
    { ...base, key: { ...base.key, remoteJid: 'status@broadcast' } },
    { ...base, message: {} },
    { ...base, messageTimestamp: 90 }
  ])(
    'ignores own messages, groups, statuses, non-text, and old history',
    (input) => {
      expect(incomingText(input, account, 100)).toBeNull();
    }
  );
  it('retains forwards, quotes, timestamps, and the alternate phone JID for LID messages', () => {
    const input = {
      ...base,
      key: {
        ...base.key,
        remoteJid: '123@lid',
        remoteJidAlt: '919876543210@s.whatsapp.net'
      },
      message: {
        extendedTextMessage: {
          text: 'Forwarded lead',
          contextInfo: { isForwarded: true, stanzaId: 'quoted-id' }
        }
      }
    };
    expect(incomingText(input, account, 100)).toEqual(
      expect.objectContaining({
        accountJid: account,
        chatJid: '123@lid',
        senderPhone: '919876543210',
        timestamp: 100,
        text: 'Forwarded lead',
        metadata: { forwarded: true, quotedMessageId: 'quoted-id' }
      })
    );
  });

  it('retains the alternate LID when WhatsApp addresses the chat by phone number', () => {
    const input = {
      ...base,
      key: { ...base.key, remoteJidAlt: '193376674648304:2@lid' }
    };
    expect(incomingText(input, account, 100)).toEqual(
      expect.objectContaining({ senderLid: '193376674648304@lid' })
    );
  });
});

describe('bridge acknowledgement verification', () => {
  const message = bridgeMessage();
  const id = bridgeReceiptId(message);
  const ack = {
    version: 1,
    receiptId: id,
    messageId: message.messageId,
    status: 'saved',
    saved: true,
    emailStatus: 'pending'
  };
  it.each([
    { success: true },
    { ...ack, messageId: 'another' },
    { ...ack, receiptId: 'a'.repeat(64) },
    { ...ack, status: 'rejected', saved: true },
    { ...ack, status: 'registered', saved: true }
  ])(
    'does not accept a generic HTTP 200 or a mismatched acknowledgement',
    async (payload) => {
      const client = new BridgeClient(
        'https://example.com/api/whatsapp/bridge',
        'secret',
        vi.fn().mockResolvedValue(Response.json(payload))
      );
      await expect(client.ingest(message)).rejects.toThrow();
    }
  );
  it('signs the exact payload and refuses redirects', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(Response.json(ack));
    const client = new BridgeClient(
      'https://example.com/api/whatsapp/bridge',
      'secret',
      fetchImpl
    );
    await client.ingest(message);
    const init = fetchImpl.mock.calls[0][1];
    expect(
      verifyBridgeSignature(
        'secret',
        init.headers['x-bridge-timestamp'],
        init.body,
        init.headers['x-bridge-signature']
      )
    ).toBe(true);
    expect(init.redirect).toBe('error');
  });
  it('accepts an explicit registration acknowledgement without claiming a lead was saved', async () => {
    const client = new BridgeClient(
      'https://example.com/api/whatsapp/bridge',
      'secret',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ ...ack, status: 'registered', saved: false })
        )
    );
    expect(await client.ingest(message)).toEqual(
      expect.objectContaining({ status: 'registered', saved: false })
    );
  });
});
