import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createReceiverRuntime,
  currentProtocolVersion,
  disconnectDetails,
  reconnectPolicy
} from '../socketRuntime.js';
import { receivingAccountJid } from '../message.js';

describe('shared Baileys socket runtime', () => {
  const runtimes: ReturnType<typeof createReceiverRuntime>[] = [];
  afterEach(() => {
    for (const runtime of runtimes.splice(0)) runtime.close();
  });
  function setup() {
    const get = vi.fn().mockResolvedValue({ device: 'persisted-lid' });
    const set = vi.fn().mockResolvedValue(undefined);
    type AuthState = Parameters<typeof createReceiverRuntime>[0];
    const state: AuthState = {
      creds: {} as AuthState['creds'],
      keys: { get, set }
    };
    const runtime = createReceiverRuntime(state);
    runtimes.push(runtime);
    return { runtime, state, get, set };
  }

  it('retains retry counts and the cached Signal key store across new sockets', async () => {
    const { runtime, get, set } = setup();
    const first = runtime.options([2, 3000, 100]);
    const second = runtime.options([2, 3000, 101]);
    await first.msgRetryCounterCache!.set('message:sender', 4);
    expect(await second.msgRetryCounterCache!.get('message:sender')).toBe(4);
    expect(second.auth!.keys).toBe(first.auth!.keys);
    expect(await first.auth!.keys.get('lid-mapping', ['device'])).toEqual({
      device: 'persisted-lid'
    });
    await second.auth!.keys.get('lid-mapping', ['device']);
    expect(get).toHaveBeenCalledTimes(1);
    await second.auth!.keys.set({ 'lid-mapping': { device: 'new-lid' } });
    expect(set).toHaveBeenCalledWith({ 'lid-mapping': { device: 'new-lid' } });
    expect(await first.auth!.keys.get('lid-mapping', ['device'])).toEqual({
      device: 'new-lid'
    });
    expect(second.version).toEqual([2, 3000, 101]);
  });

  it('preserves receive-only behavior and never supplies fake text for message resend', async () => {
    const { runtime } = setup();
    const options = runtime.options([2, 3000, 100]);
    expect(options.markOnlineOnConnect).toBe(false);
    expect(options.syncFullHistory).toBe(false);
    expect(options.emitOwnEvents).toBe(false);
    expect(options.generateHighQualityLinkPreview).toBe(false);
    expect(options.maxMsgRetryCount).toBe(5);
    expect(
      await options.getMessage!({
        remoteJid: '123@s.whatsapp.net',
        id: 'incoming',
        fromMe: false
      })
    ).toBeUndefined();
    expect(
      await options.getMessage!({
        remoteJid: '123@s.whatsapp.net',
        id: 'outgoing',
        fromMe: true
      })
    ).toBeUndefined();
    for (const jid of ['123@s.whatsapp.net', '123:4@s.whatsapp.net', '123@lid'])
      expect(options.shouldIgnoreJid!(jid)).toBe(false);
    for (const jid of ['123@g.us', 'status@broadcast', '123@newsletter'])
      expect(options.shouldIgnoreJid!(jid)).toBe(true);
  });
});

describe('protocol version resolution', () => {
  const version: Awaited<ReturnType<typeof currentProtocolVersion>> = [
    2, 3000, 1056491763
  ];
  it('uses the version verified by the upstream helper', async () => {
    const fetchVersion = vi.fn().mockResolvedValue({ version, isLatest: true });
    expect(await currentProtocolVersion(fetchVersion)).toEqual(version);
  });
  it.each([
    { version, isLatest: false },
    { version: [2, 3000], isLatest: true },
    { version: [2, 3000, NaN], isLatest: true }
  ])(
    'refuses an outdated fallback or invalid protocol version',
    async (result) => {
      await expect(
        currentProtocolVersion(vi.fn().mockResolvedValue(result))
      ).rejects.toThrow('current WhatsApp protocol version');
    }
  );
});

describe('reconnect policy', () => {
  const error = (statusCode: number) => ({ output: { statusCode } });
  it('treats 515 as an immediate socket restart, even at the retry limit', () => {
    expect(reconnectPolicy(error(515), 5, 5)).toEqual({
      action: 'restart',
      reason: 'restart_required',
      attempts: 5,
      delay: 0
    });
  });
  it.each([401, 440, 500, 403, 411])(
    'stops on terminal session status %s',
    (status) => {
      expect(reconnectPolicy(error(status), 0).action).toBe('stop');
    }
  );
  it('backs off on network failures and caps the standalone retry budget', () => {
    expect(reconnectPolicy(error(428), 0, 5)).toEqual(
      expect.objectContaining({ action: 'retry', delay: 1000, attempts: 1 })
    );
    expect(reconnectPolicy(error(408), 4, 5)).toEqual(
      expect.objectContaining({ action: 'retry', delay: 16000, attempts: 5 })
    );
    expect(reconnectPolicy(error(428), 5, 5).action).toBe('stop');
    expect(reconnectPolicy(error(503), 20).delay).toBe(60_000);
  });
  it('logs only safe status/code fields from disconnect errors', () => {
    expect(
      disconnectDetails({
        output: { statusCode: 405, payload: { secret: 'hidden' } },
        code: 'ECONNRESET',
        message: 'private'
      })
    ).toEqual({ statusCode: 405, code: 'ECONNRESET' });
    expect(
      disconnectDetails({ code: 'contains private data' }).code
    ).toBeUndefined();
  });
});

describe('receiving account identity', () => {
  it('uses the explicit phone JID when the account ID is a LID', () => {
    expect(
      receivingAccountJid({
        id: '999@lid',
        phoneNumber: '919876543210@s.whatsapp.net'
      })
    ).toBe('919876543210@s.whatsapp.net');
    expect(receivingAccountJid({ id: '919876543210:4@s.whatsapp.net' })).toBe(
      '919876543210@s.whatsapp.net'
    );
    expect(receivingAccountJid({ id: '999@lid' })).toBeUndefined();
  });
});
