import NodeCache from '@cacheable/node-cache';
import {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  type AuthenticationState,
  type CacheStore,
  type UserFacingSocketConfig,
  type WAVersion
} from 'baileys';
import pino, { type Logger } from 'pino';

/** Use the upstream helper, but never silently accept its outdated fallback. */
export async function currentProtocolVersion(
  fetchVersion = fetchLatestBaileysVersion
): Promise<WAVersion> {
  const result = await fetchVersion();
  if (
    !result.isLatest ||
    result.version.length !== 3 ||
    !result.version.every((part) => Number.isSafeInteger(part) && part > 0)
  ) {
    throw new Error(
      'Could not fetch the current WhatsApp protocol version from Baileys. Check access to raw.githubusercontent.com and retry.'
    );
  }
  return result.version;
}

/** Create once per running receiver so key/retry caches survive socket restarts. */
export function createReceiverRuntime(
  state: AuthenticationState,
  logger: Logger = pino({ level: 'silent' })
) {
  const signalCache = new NodeCache({
    stdTTL: 300,
    checkperiod: 60,
    useClones: false
  }) as CacheStore;
  const retryCache = new NodeCache({
    stdTTL: 3600,
    checkperiod: 60,
    useClones: false
  }) as CacheStore;
  const keys = makeCacheableSignalKeyStore(state.keys, logger, signalCache);
  return {
    options(version: WAVersion): UserFacingSocketConfig {
      return {
        version,
        logger,
        auth: { creds: state.creds, keys },
        browser: Browsers.macOS('Chrome'),
        msgRetryCounterCache: retryCache,
        maxMsgRetryCount: 5,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        emitOwnEvents: false,
        generateHighQualityLinkPreview: false,
        shouldIgnoreJid: (jid) =>
          !/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/.test(jid),
        // No outbound messages or polls exist to retrieve. Never return incoming
        // lead text here: Baileys may re-encrypt and resend getMessage results.
        getMessage: async () => undefined
      };
    },
    close() {
      signalCache.close?.();
      retryCache.close?.();
    }
  };
}

export function disconnectDetails(error: unknown) {
  const value = error as
    { output?: { statusCode?: unknown }; code?: unknown } | undefined;
  const statusCode =
    typeof value?.output?.statusCode === 'number'
      ? value.output.statusCode
      : undefined;
  const code =
    typeof value?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(value.code)
      ? value.code
      : undefined;
  return { statusCode, code };
}

export function reconnectPolicy(
  error: unknown,
  attempts: number,
  maxRetries = Infinity
) {
  const { statusCode } = disconnectDetails(error);
  if (
    [
      DisconnectReason.loggedOut,
      DisconnectReason.connectionReplaced,
      DisconnectReason.badSession,
      DisconnectReason.forbidden,
      DisconnectReason.multideviceMismatch
    ].includes(statusCode as number)
  ) {
    return {
      action: 'stop' as const,
      reason: 'session_requires_attention',
      attempts,
      delay: 0
    };
  }
  // Expected after first pairing: replace the socket, keep auth and retry state.
  if (statusCode === DisconnectReason.restartRequired) {
    return {
      action: 'restart' as const,
      reason: 'restart_required',
      attempts,
      delay: 0
    };
  }
  if (attempts >= maxRetries)
    return {
      action: 'stop' as const,
      reason: 'retry_limit_reached',
      attempts,
      delay: 0
    };
  return {
    action: 'retry' as const,
    reason: 'connection_retry',
    attempts: attempts + 1,
    delay: Math.min(60_000, 1_000 * 2 ** Math.min(attempts, 6))
  };
}
