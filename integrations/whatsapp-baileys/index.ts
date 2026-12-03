import { chmod, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import makeWASocket, {
  normalizeMessageContent,
  useMultiFileAuthState,
  type WASocket
} from 'baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import lockfile from 'proper-lockfile';
import { BridgeClient } from './client.js';
import { incomingText, phoneFromJid, receivingAccountJid } from './message.js';
import { MessageQueue } from './queue.js';
import { QueueProcessor } from './processor.js';
import { loadReceiverConfig, ReceiverConfigurationError } from './config.js';
import { normalizeVolunteerLid } from '../../shared/whatsapp/whatsappIdentity.js';
import {
  createReceiverRuntime,
  currentProtocolVersion,
  disconnectDetails,
  reconnectPolicy
} from './socketRuntime.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
let configuration: ReturnType<typeof loadReceiverConfig>;
try {
  configuration = loadReceiverConfig(root);
} catch (error) {
  console.error(
    '[whatsapp-receiver] ' +
      (error instanceof ReceiverConfigurationError
        ? error.message
        : 'Unable to load the worker configuration.')
  );
  process.exit(1);
}
const { url, secret, pairingPhone, directory } = configuration;
if (process.argv.includes('--check')) {
  console.log(
    'Baileys configuration is valid. No WhatsApp connection was opened.'
  );
  process.exit(0);
}

// Applies to session keys, queue files, and lock files, including newly created directories.
process.umask(0o077);
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);
const release = await lockfile.lock(directory, {
  realpath: true,
  stale: 10_000,
  update: 4_000,
  onCompromised: () => {
    console.error('Worker lost its exclusive state lock; stopping.');
    process.exit(1);
  }
});
const queue = new MessageQueue(resolve(directory, 'queue'));
const { acceptSince } = await queue.initialize();
const client = new BridgeClient(url.toString(), secret);
const { state, saveCreds } = await useMultiFileAuthState(
  resolve(directory, 'auth')
);
const logger = pino({ level: 'silent' });
const runtime = createReceiverRuntime(state, logger);
let socket: WASocket | undefined;
let connected = false;
let stopping = false;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let pairingRequested = false;
let credentialWrites = Promise.resolve();
let receiveWrites = Promise.resolve();
const log = (event: string, id?: string) =>
  console.log(`[whatsapp-receiver] ${event}${id ? ' ' + id.slice(0, 12) : ''}`);

const processor = new QueueProcessor(queue, {
  ingest: (message) => client.ingest(message),
  email: (id) => client.email(id),
  canRead: () => connected,
  read: async (message) => {
    if (!connected || !socket) throw new Error('WhatsApp is disconnected.');
    if (receivingAccountJid(state.creds.me) !== message.accountJid) {
      log('queued_receipt_belongs_to_another_receiving_account');
      throw new Error('Receiving account changed.');
    }
    if ((await socket.fetchPrivacySettings(true)).readreceipts !== 'all') {
      log('enable_read_receipts_in_whatsapp_privacy_for_blue_ticks');
      throw new Error(
        'Read receipts are disabled in WhatsApp privacy settings.'
      );
    }
    await socket.readMessages([
      { remoteJid: message.chatJid, id: message.messageId, fromMe: false }
    ]);
  },
  resolvePhone: async (jid) =>
    phoneFromJid(await socket?.signalRepository.lidMapping.getPNForLID(jid)),
  resolveLid: async (jid) =>
    normalizeVolunteerLid(
      (await socket?.signalRepository.lidMapping.getLIDForPN(jid)) || ''
    ) || undefined,
  log
});

async function drain() {
  try {
    await processor.drain();
  } catch {
    log('queue_io_failure_stopping');
    await stop(1);
  }
}

async function connect() {
  if (stopping) return;
  await credentialWrites;
  const version = await currentProtocolVersion();
  if (stopping) return;
  log('protocol_version_' + version.join('.'));
  pairingRequested = false;
  const current = makeWASocket(runtime.options(version));
  socket = current;
  current.ev.on('creds.update', () => {
    credentialWrites = credentialWrites.then(saveCreds);
    void credentialWrites.catch(() => {
      log('credential_write_failure_stopping');
      void stop(1);
    });
  });
  current.ev.on('connection.update', (update) => {
    if (current !== socket || stopping) return;
    if (update.qr && !state.creds.registered) {
      if (pairingPhone) {
        if (!pairingRequested) {
          pairingRequested = true;
          void current
            .requestPairingCode(pairingPhone)
            .then((code) => console.log('WhatsApp pairing code:', code))
            .catch(() => {
              pairingRequested = false;
              log('pairing_code_failed_retry_on_next_qr');
            });
        }
      } else {
        console.log(
          'Scan with the dedicated receiving account: WhatsApp → Linked Devices → Link a Device'
        );
        qrcode.generate(update.qr, { small: true });
      }
    }
    if (update.connection === 'open') {
      connected = true;
      reconnectAttempt = 0;
      log('connected_receive_only');
      void drain();
      // readMessages respects this account's privacy settings; do not silently change them.
      void current
        .fetchPrivacySettings()
        .then((privacy) => {
          if (privacy.readreceipts !== 'all')
            log('enable_read_receipts_in_whatsapp_privacy_for_blue_ticks');
        })
        .catch(() => log('could_not_check_read_receipt_privacy'));
    }
    if (update.connection === 'close') {
      connected = false;
      const details = disconnectDetails(update.lastDisconnect?.error);
      log(
        'connection_closed_' + (details.statusCode ?? details.code ?? 'unknown')
      );
      const policy = reconnectPolicy(
        update.lastDisconnect?.error,
        reconnectAttempt
      );
      if (policy.action === 'stop') {
        log(policy.reason);
        void stop(1);
        return;
      }
      reconnectAttempt = policy.attempts;
      log(policy.reason);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        void connect().catch(() => {
          log('connection_start_failed_check_upstream_access');
          void stop(1);
        });
      }, policy.delay);
    }
  });
  current.ev.on('messages.upsert', ({ messages }) => {
    // No history backfill. Offline deliveries after the first start are eligible;
    // local markers + Vercel receipts suppress replays across notify/append events.
    if (current !== socket || stopping) return;
    receiveWrites = receiveWrites.then(async () => {
      const accountJid = receivingAccountJid(state.creds.me);
      if (!accountJid)
        throw new Error('Receiving account phone is unavailable.');
      for (const raw of messages) {
        if (raw.message?.editedMessage || raw.message?.protocolMessage)
          continue;
        const message = incomingText(
          { ...raw, message: normalizeMessageContent(raw.message) },
          accountJid,
          acceptSince
        );
        if (message && (await queue.enqueue(message))) log('queued');
      }
    });
    void receiveWrites.then(drain).catch(() => {
      log('receive_queue_failure_stopping');
      void stop(1);
    });
  });
}

async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  connected = false;
  clearInterval(interval);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  socket?.end(undefined);
  await Promise.allSettled([receiveWrites, credentialWrites]);
  runtime.close();
  // Do not logout: keep the linked-device session for the next start. The queue's
  // pre-request cooldown protects an interrupted Vercel request across restarts.
  await release();
  process.exit(code);
}

const interval = setInterval(() => {
  void drain();
}, 5_000);
process.on('SIGINT', () => {
  void stop(0);
});
process.on('SIGTERM', () => {
  void stop(0);
});
try {
  await connect();
} catch {
  log('connection_start_failed_check_upstream_access');
  await stop(1);
}
