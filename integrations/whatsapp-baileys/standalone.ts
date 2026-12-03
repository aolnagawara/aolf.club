import { mkdir } from 'node:fs/promises';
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
import {
  createReceiverRuntime,
  currentProtocolVersion,
  disconnectDetails,
  reconnectPolicy
} from './socketRuntime.js';

// Independent diagnostic: no app configuration, API client, lead parser, or email.
if (process.argv.includes('--check')) {
  console.log(
    'Standalone dependencies loaded. No app configuration or WhatsApp connection is needed for this check.'
  );
  process.exit(0);
}
process.umask(0o077);
const directory = fileURLToPath(
  new URL('../../.whatsapp-baileys/standalone', import.meta.url)
);
await mkdir(directory, { recursive: true, mode: 0o700 });
const release = await lockfile.lock(directory, {
  onCompromised: () => {
    console.error('Standalone session lock was lost.');
    process.exit(1);
  }
});
const { state, saveCreds } = await useMultiFileAuthState(
  resolve(directory, 'auth')
);
const runtime = createReceiverRuntime(state, pino({ level: 'silent' }));
let socket: WASocket | undefined;
let stopping = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let credentialWrites = Promise.resolve();
let reconnectAttempts = 0;

async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  if (timer) clearTimeout(timer);
  socket?.end(undefined);
  await credentialWrites.catch(() => {});
  runtime.close();
  await release();
  process.exit(code);
}

async function connect() {
  if (stopping) return;
  await credentialWrites;
  const version = await currentProtocolVersion();
  if (stopping) return;
  console.log('Using WhatsApp protocol version:', version.join('.'));
  const current = makeWASocket(runtime.options(version));
  socket = current;
  current.ev.on('creds.update', () => {
    credentialWrites = credentialWrites.then(saveCreds);
    void credentialWrites.catch(() => {
      console.error('Could not save the standalone session.');
      void stop(1);
    });
  });
  current.ev.on('connection.update', ({ qr, connection, lastDisconnect }) => {
    if (stopping || socket !== current) return;
    if (qr && !state.creds.registered) {
      console.log(
        'Scan using the receiving phone: WhatsApp → Linked Devices → Link a Device'
      );
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') {
      reconnectAttempts = 0;
      console.log(
        'Connected. Send a NEW direct text message from another WhatsApp account.'
      );
      console.log(
        'Messages print here only. No replies, read receipts, app calls, or emails. Ctrl+C stops the test.'
      );
    }
    if (connection === 'close') {
      const { statusCode, code } = disconnectDetails(lastDisconnect?.error);
      console.error(
        'WhatsApp connection closed:',
        JSON.stringify({
          statusCode: statusCode ?? 'unknown',
          ...(code ? { code } : {})
        })
      );
      const policy = reconnectPolicy(
        lastDisconnect?.error,
        reconnectAttempts,
        5
      );
      if (
        policy.action === 'stop' &&
        policy.reason === 'session_requires_attention'
      ) {
        console.error(
          'Standalone session requires attention. Stop the test and relink the standalone device if needed.'
        );
        void stop(1);
        return;
      }
      if (policy.action === 'stop') {
        console.error(
          'Stopped after repeated connection failures. Keep the statusCode/code line above for troubleshooting; no QR code can be scanned until the connection succeeds.'
        );
        void stop(1);
        return;
      }
      reconnectAttempts = policy.attempts;
      console.log(
        policy.action === 'restart'
          ? 'Pairing restart requested; creating a new socket...'
          : 'Connection closed; reconnecting...'
      );
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void connect().catch(connectionFailed);
      }, policy.delay);
    }
  });
  current.ev.on('messages.upsert', ({ messages, type }) => {
    if (stopping || socket !== current || type !== 'notify') return;
    for (const message of messages) {
      const { key } = message;
      if (
        key.fromMe ||
        !/^\d+(?::\d+)?@(s\.whatsapp\.net|lid)$/.test(key.remoteJid || '')
      )
        continue;
      if (message.message?.protocolMessage || message.message?.editedMessage)
        continue;
      const content = normalizeMessageContent(message.message);
      const text = content?.conversation || content?.extendedTextMessage?.text;
      if (!text) continue;
      console.log(
        JSON.stringify({
          event: 'incoming_text',
          sender: key.remoteJid,
          senderName: message.pushName,
          messageId: key.id,
          timestamp: String(message.messageTimestamp),
          text
        })
      );
    }
  });
}

process.on('SIGINT', () => {
  void stop(0);
});
process.on('SIGTERM', () => {
  void stop(0);
});
console.log(
  'Standalone receive-only test. Session is separate from the application worker.'
);
function connectionFailed() {
  console.error(
    'Could not start the WhatsApp connection. Check access to raw.githubusercontent.com and retry.'
  );
  void stop(1);
}
await connect().catch(connectionFailed);
