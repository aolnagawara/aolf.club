import { z } from 'zod';

function optionalEnv(name: string): string | undefined {
  const value = process.env[name];
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

const ServerEnvSchema = z.object({
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  GOOGLE_REDIRECT_URI: z.string().url().optional(),
  GOOGLE_SHEETS_DATA_SPREADSHEET_ID: z.string().min(1).optional(),
  GOOGLE_SHEETS_ACCESS_SPREADSHEET_ID: z.string().min(1).optional(),
  GOOGLE_SHEETS_LAYOUT_JSON: z.string().optional(),
  GOOGLE_SERVICE_ACCOUNT_EMAIL: z.string().email().optional(),
  GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: z.string().min(1).optional(),
  SESSION_SECRET: z.string().min(32),
  SESSION_COOKIE_NAME: z.string().min(1).default('aolf_session'),
  APP_DATA_MODE: z.enum(['mock', 'sheets']).default('mock')
});

let parsedEnv: z.infer<typeof ServerEnvSchema> | null = null;

export function getServerEnv() {
  if (parsedEnv) {
    return parsedEnv;
  }

  parsedEnv = ServerEnvSchema.parse({
    GOOGLE_CLIENT_ID: optionalEnv('GOOGLE_CLIENT_ID'),
    GOOGLE_CLIENT_SECRET: optionalEnv('GOOGLE_CLIENT_SECRET'),
    GOOGLE_REDIRECT_URI: optionalEnv('GOOGLE_REDIRECT_URI'),
    GOOGLE_SHEETS_DATA_SPREADSHEET_ID: optionalEnv(
      'GOOGLE_SHEETS_DATA_SPREADSHEET_ID'
    ),
    GOOGLE_SHEETS_ACCESS_SPREADSHEET_ID: optionalEnv(
      'GOOGLE_SHEETS_ACCESS_SPREADSHEET_ID'
    ),
    GOOGLE_SHEETS_LAYOUT_JSON: optionalEnv('GOOGLE_SHEETS_LAYOUT_JSON'),
    GOOGLE_SERVICE_ACCOUNT_EMAIL: optionalEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL'),
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: optionalEnv(
      'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY'
    ),
    SESSION_SECRET: process.env.SESSION_SECRET,
    SESSION_COOKIE_NAME: optionalEnv('SESSION_COOKIE_NAME'),
    APP_DATA_MODE: optionalEnv('APP_DATA_MODE')
  });

  return parsedEnv;
}

export function getOAuthEnv() {
  const env = getServerEnv();
  const OAuthEnvSchema = z.object({
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1)
  });

  return {
    ...env,
    ...OAuthEnvSchema.parse({
      GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET
    })
  };
}

export function getSheetsEnv() {
  const env = getServerEnv();
  const SheetsEnvSchema = z.object({
    GOOGLE_SHEETS_DATA_SPREADSHEET_ID: z.string().min(1),
    GOOGLE_SERVICE_ACCOUNT_EMAIL: z.email(),
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: z.string().min(1)
  });

  const parsed = SheetsEnvSchema.parse({
    GOOGLE_SHEETS_DATA_SPREADSHEET_ID: env.GOOGLE_SHEETS_DATA_SPREADSHEET_ID,
    GOOGLE_SERVICE_ACCOUNT_EMAIL: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY
  });

  return {
    ...env,
    ...parsed,
    GOOGLE_SHEETS_ACCESS_SPREADSHEET_ID:
      env.GOOGLE_SHEETS_ACCESS_SPREADSHEET_ID ||
      parsed.GOOGLE_SHEETS_DATA_SPREADSHEET_ID
  };
}

export function getWhatsAppBridgeEnv() {
  return z
    .object({
      WHATSAPP_BRIDGE_SECRET: z.string().min(32),
      APP_DATA_MODE: z.literal('sheets')
    })
    .parse({
      WHATSAPP_BRIDGE_SECRET: optionalEnv('WHATSAPP_BRIDGE_SECRET'),
      APP_DATA_MODE: optionalEnv('APP_DATA_MODE')
    });
}

export function getVolunteerMailEnv() {
  return z
    .object({
      GMAIL_USER: z.email().default('aolnagawara@gmail.com'),
      GMAIL_APP_PASSWORD: z.string().min(16)
    })
    .parse({
      GMAIL_USER: optionalEnv('GMAIL_USER'),
      GMAIL_APP_PASSWORD: optionalEnv('GMAIL_APP_PASSWORD')?.replace(/\s/g, '')
    });
}
