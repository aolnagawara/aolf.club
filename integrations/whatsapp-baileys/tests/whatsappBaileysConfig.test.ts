import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadReceiverConfig, ReceiverConfigurationError } from '../config.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const workerRoot = resolve(repoRoot, 'integrations/whatsapp-baileys');
const secret = 'test-bridge-secret-at-least-32-characters';
const valid = {
  WHATSAPP_BRIDGE_URL: 'https://example.com/api/whatsapp/bridge',
  WHATSAPP_BRIDGE_SECRET: secret
};

describe('Baileys local configuration', () => {
  let root: string;
  let envPath: string;
  beforeEach(async () => {
    await mkdir(resolve(repoRoot, '.whatsapp-baileys'), { recursive: true });
    root = await mkdtemp(resolve(repoRoot, '.whatsapp-baileys/test-config-'));
    envPath = resolve(root, 'integrations/whatsapp-baileys/.env.local');
    await mkdir(resolve(envPath, '..'), { recursive: true });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('explains how to configure a missing URL before attempting to parse it', () => {
    expect(() => loadReceiverConfig(root, {})).toThrow(
      ReceiverConfigurationError
    );
    expect(() => loadReceiverConfig(root, {})).toThrow(
      'WHATSAPP_BRIDGE_URL is missing or empty'
    );
    expect(() => loadReceiverConfig(root, {})).toThrow(envPath);
  });

  it('loads the worker-specific file regardless of the current working directory', async () => {
    await writeFile(
      envPath,
      `WHATSAPP_BRIDGE_URL="${valid.WHATSAPP_BRIDGE_URL}"\nWHATSAPP_BRIDGE_SECRET=${secret}\n`
    );
    const config = loadReceiverConfig(root, {});
    expect(config.url.href).toBe(valid.WHATSAPP_BRIDGE_URL);
    expect(config.secret).toBe(secret);
    expect(config.directory).toBe(resolve(root, '.whatsapp-baileys'));
  });

  it('keeps exported environment variables authoritative, including empty values', async () => {
    await writeFile(
      envPath,
      `WHATSAPP_BRIDGE_URL=${valid.WHATSAPP_BRIDGE_URL}\nWHATSAPP_BRIDGE_SECRET=${secret}\n`
    );
    expect(
      loadReceiverConfig(root, {
        WHATSAPP_BRIDGE_URL: 'https://override.example/api/whatsapp/bridge'
      }).url.hostname
    ).toBe('override.example');
    expect(() =>
      loadReceiverConfig(root, { WHATSAPP_BRIDGE_URL: ' ' })
    ).toThrow('missing or empty');
  });

  it('does not echo an invalid URL that might contain a password', () => {
    const password = 'invalid-url-with-sensitive-password';
    try {
      loadReceiverConfig(root, { ...valid, WHATSAPP_BRIDGE_URL: password });
      expect.fail('Configuration should fail.');
    } catch (error) {
      expect(error).toBeInstanceOf(ReceiverConfigurationError);
      expect((error as Error).message).not.toContain(password);
      expect((error as Error).message).toContain('complete URL');
    }
  });

  it.each([
    ['https://YOUR-DOMAIN/api/whatsapp/bridge', 'YOUR-DOMAIN'],
    ['http://example.com/api/whatsapp/bridge', 'HTTPS'],
    [
      'https://user:password@example.com/api/whatsapp/bridge',
      'without credentials'
    ],
    [
      'https://example.com/api/whatsapp/bridge?token=secret',
      'without credentials'
    ]
  ])('rejects unsupported or example URLs: %s', (url, expected) => {
    expect(() =>
      loadReceiverConfig(root, { ...valid, WHATSAPP_BRIDGE_URL: url })
    ).toThrow(expected);
  });

  it.each([
    'http://localhost:3000/api/whatsapp/bridge',
    'http://127.0.0.1:3000/api/whatsapp/bridge',
    'http://[::1]:3000/api/whatsapp/bridge'
  ])('permits a local API URL: %s', (url) => {
    expect(
      loadReceiverConfig(root, { ...valid, WHATSAPP_BRIDGE_URL: url }).url.href
    ).toBe(url);
  });

  it.each(['', 'too-short', 'replace-with-at-least-32-random-characters'])(
    'rejects a missing or example secret',
    (value) => {
      expect(() =>
        loadReceiverConfig(root, { ...valid, WHATSAPP_BRIDGE_SECRET: value })
      ).toThrow('same 32+ character random secret configured on Vercel');
    }
  );
});

describe('worker --check command', () => {
  it('reports a setup error without the Invalid URL stack trace', () => {
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'index.ts', '--check'],
      {
        cwd: workerRoot,
        env: { ...process.env, ...valid, WHATSAPP_BRIDGE_URL: '' },
        encoding: 'utf8',
        timeout: 15_000
      }
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      '[whatsapp-receiver] WHATSAPP_BRIDGE_URL is missing or empty.'
    );
    expect(result.stderr).not.toContain('TypeError');
    expect(result.stderr).not.toContain('node:internal/url');
  });

  it('accepts a configured worker without opening a WhatsApp connection', () => {
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'index.ts', '--check'],
      {
        cwd: workerRoot,
        env: { ...process.env, ...valid },
        encoding: 'utf8',
        timeout: 15_000
      }
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      'configuration is valid. No WhatsApp connection was opened.'
    );
    expect(result.stderr).toBe('');
  });
});
