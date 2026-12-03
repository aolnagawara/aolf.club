import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const archived = resolve(root, 'integrations/whatsapp-meta');
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}

describe('Baileys-only Vercel deployment', () => {
  it('deploys only the bridge and excludes the worker and dormant Meta integration', () => {
    const config = JSON.parse(
      readFileSync(resolve(root, 'vercel.json'), 'utf8')
    );
    expect(config.rewrites).toContainEqual({
      source: '/api/whatsapp/bridge',
      destination: '/api/whatsapp/webhook'
    });
    expect(config.functions['api/**/*.ts'].excludeFiles).toContain(
      'integrations/**'
    );
    expect(readFileSync(resolve(root, '.vercelignore'), 'utf8')).toContain(
      'integrations/'
    );
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8')
    );
    expect(manifest.dependencies.baileys).toBeUndefined();
    expect(manifest.dependencies.nodemailer).toBeDefined();
    expect(manifest.devDependencies.tsx).toBeUndefined();
  });

  it('validates Baileys deployment configuration without requiring Meta credentials', () => {
    const env = {
      PATH: process.env.PATH,
      VITE_APP_MODE: 'api',
      APP_DATA_MODE: 'sheets',
      GOOGLE_CLIENT_ID: 'client',
      GOOGLE_CLIENT_SECRET: 'secret',
      GOOGLE_REDIRECT_URI: 'https://example.com/api/auth/callback',
      SESSION_SECRET: 's'.repeat(32),
      SESSION_COOKIE_NAME: 'session',
      GOOGLE_SHEETS_DATA_SPREADSHEET_ID: 'sheet',
      GOOGLE_SERVICE_ACCOUNT_EMAIL: 'service@example.com',
      GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: 'key',
      BLOB_READ_WRITE_TOKEN: 'blob',
      WHATSAPP_BRIDGE_SECRET: 'b'.repeat(64),
      GMAIL_USER: 'aolnagawara@gmail.com',
      GMAIL_APP_PASSWORD: 'a'.repeat(16)
    };
    const result = spawnSync(process.execPath, ['scripts/env-check.mjs'], {
      cwd: root,
      env,
      encoding: 'utf8'
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('"whatsappIntegration": "baileys"');
  });

  it('has no transitive local import from production API files into the archive', () => {
    const pending = files(resolve(root, 'api')).filter((path) =>
      path.endsWith('.ts')
    );
    const visited = new Set<string>();
    while (pending.length) {
      const file = pending.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      expect(
        file.startsWith(archived),
        `Production import reaches ${file}`
      ).toBe(false);
      expect(readFileSync(file, 'utf8')).not.toMatch(
        /META_(ACCESS_TOKEN|APP_SECRET|VERIFY_TOKEN|PHONE_NUMBER_ID)|graph\.facebook\.com/
      );
      const imports = ts.preProcessFile(
        readFileSync(file, 'utf8'),
        true,
        true
      ).importedFiles;
      for (const item of imports) {
        expect(item.fileName).not.toMatch(/^(baileys)(\/|$)/);
        if (!item.fileName.startsWith('.')) continue;
        const base = resolve(dirname(file), item.fileName);
        const target = [
          base,
          base.replace(/\.js$/, '.ts'),
          `${base}.ts`,
          resolve(base, 'index.ts')
        ].find((path) => existsSync(path));
        expect(
          target,
          `Missing production dependency: ${file} -> ${item.fileName}`
        ).toBeDefined();
        if (target && /\.(ts|js|mjs)$/.test(target)) pending.push(target);
      }
    }
  });
});
