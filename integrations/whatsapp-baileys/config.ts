import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

export class ReceiverConfigurationError extends Error {}

export function loadReceiverConfig(
  root: string,
  processEnv: NodeJS.ProcessEnv = process.env
) {
  const envPath = resolve(root, 'integrations/whatsapp-baileys/.env.local');
  const examplePath = resolve(
    root,
    'integrations/whatsapp-baileys/.env.example'
  );
  let fileEnv: NodeJS.ProcessEnv = {};
  try {
    if (existsSync(envPath)) fileEnv = parseEnv(readFileSync(envPath, 'utf8'));
  } catch {
    throw new ReceiverConfigurationError(
      `Unable to read the worker configuration at ${envPath}.`
    );
  }
  const env = { ...fileEnv, ...processEnv };
  const urlValue = env.WHATSAPP_BRIDGE_URL?.trim();
  if (!urlValue) {
    throw new ReceiverConfigurationError(
      [
        'WHATSAPP_BRIDGE_URL is missing or empty.',
        `Copy ${examplePath} to ${envPath}, then configure the deployed bridge URL and shared secret.`,
        'Example URL: https://YOUR-DOMAIN/api/whatsapp/bridge',
        'Exported environment variables override values in the worker configuration file.'
      ].join('\n')
    );
  }
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    // Do not echo the input: a malformed URL may contain credentials.
    throw new ReceiverConfigurationError(
      'WHATSAPP_BRIDGE_URL must be a complete URL, such as https://YOUR-DOMAIN/api/whatsapp/bridge.'
    );
  }
  if (url.hostname === 'your-domain') {
    throw new ReceiverConfigurationError(
      'Replace YOUR-DOMAIN in WHATSAPP_BRIDGE_URL with your deployed Vercel domain.'
    );
  }
  if (
    url.protocol !== 'https:' &&
    !(
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    )
  ) {
    throw new ReceiverConfigurationError(
      'WHATSAPP_BRIDGE_URL must use HTTPS (HTTP is allowed only on localhost).'
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ReceiverConfigurationError(
      'Use a bridge URL without credentials or query parameters.'
    );
  }
  const secret = env.WHATSAPP_BRIDGE_SECRET?.trim() || '';
  if (
    secret.length < 32 ||
    secret === 'replace-with-at-least-32-random-characters'
  ) {
    throw new ReceiverConfigurationError(
      `Set WHATSAPP_BRIDGE_SECRET in ${envPath} or the process environment to the same 32+ character random secret configured on Vercel.`
    );
  }
  const pairingPhone = env.BAILEYS_PAIRING_PHONE?.trim();
  if (pairingPhone && !/^\d{8,15}$/.test(pairingPhone)) {
    throw new ReceiverConfigurationError(
      'BAILEYS_PAIRING_PHONE must contain international digits only.'
    );
  }
  return {
    url,
    secret,
    pairingPhone,
    directory: resolve(
      root,
      env.BAILEYS_STATE_DIR?.trim() || '.whatsapp-baileys'
    )
  };
}
