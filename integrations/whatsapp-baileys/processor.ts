import {
  BridgeMessageSchema,
  type BridgeEmailStatus,
  type BridgeIngestResponse,
  type BridgeMessage
} from '../../shared/whatsapp/whatsappBridge.js';
import { MessageQueue, type PendingMessage } from './queue.js';
import { parseLidRegistration } from '../../shared/whatsapp/whatsappRegistration.js';

const MAX_EMAIL_ATTEMPTS = 3;

export type ReceiverActions = {
  ingest: (message: BridgeMessage) => Promise<BridgeIngestResponse>;
  email: (receiptId: string) => Promise<BridgeEmailStatus>;
  // Intentionally no sendMessage, relayMessage, or other message-sending capability.
  read: (message: BridgeMessage) => Promise<void>;
  canRead: () => boolean;
  resolvePhone: (jid: string) => Promise<string | undefined>;
  resolveLid?: (jid: string) => Promise<string | undefined>;
  log: (event: string, id: string) => void;
};

function backoff(attempts: number) {
  return Math.min(30 * 60_000, 5_000 * 2 ** Math.min(attempts, 9));
}

export class QueueProcessor {
  private running = false;
  constructor(
    readonly queue: MessageQueue,
    readonly actions: ReceiverActions
  ) {}

  async drain(now = Date.now()) {
    if (this.running) return;
    this.running = true;
    try {
      for (const job of await this.queue.pending())
        await this.process(job, now);
    } finally {
      this.running = false;
    }
  }

  private async retry(
    job: PendingMessage,
    stage: 'ingest' | 'read',
    now: number
  ) {
    job.attempts[stage]++;
    job.next[stage] = now + backoff(job.attempts[stage]);
    await this.queue.save(job);
    this.actions.log(`${stage}_retry_pending`, job.id);
  }

  private async stopEmailRetries(job: PendingMessage) {
    job.emailFailed = true;
    await this.queue.save(job);
    this.actions.log('email_retry_limit_reached', job.id);
  }

  private async process(job: PendingMessage, now: number) {
    if (
      !job.receipt &&
      job.next.ingest <= now &&
      (await this.queue.control()).ingestNotBefore <= now
    ) {
      // WhatsApp v7 can address senders by LID. Never treat a LID as a phone number.
      if (!job.message.senderPhone && !job.submitted) {
        const phone = await this.actions
          .resolvePhone(job.message.chatJid)
          .catch(() => undefined);
        if (phone) {
          job.message.senderPhone = phone;
          await this.queue.save(job);
        }
      }
      try {
        if (
          !job.submitted &&
          !job.message.senderLid &&
          !job.message.chatJid.endsWith('@lid') &&
          parseLidRegistration(job.message.text)
        ) {
          const lid = await this.actions
            .resolveLid?.(job.message.chatJid)
            .catch(() => undefined);
          if (lid) {
            job.message.senderLid = lid;
            await this.queue.save(job);
          }
        }
        const message = BridgeMessageSchema.parse(job.message);
        // Write the uncertainty barrier BEFORE the HTTP request, including across crashes.
        await this.queue.pauseIngestion(Date.now() + 150_000);
        // Freeze the envelope before HTTP, including an unresolved phone. A lost
        // response must retry the same payload even if a PN mapping appears later.
        job.submitted = true;
        await this.queue.save(job);
        job.receipt = await this.actions.ingest(message);
        job.emailDone = job.receipt.emailStatus !== 'pending';
        await this.queue.save(job);
        // A valid acknowledgement means the request finished; allow the next message.
        await this.queue.clearIngestionPause();
        this.actions.log(job.receipt.status, job.id);
      } catch {
        await this.queue.pauseIngestion(Date.now() + 150_000);
        await this.retry(job, 'ingest', Date.now());
        return;
      }
    }
    if (!job.receipt) return;
    const requiresRead =
      job.receipt.saved || job.receipt.status === 'registered';
    if (
      requiresRead &&
      !job.read &&
      job.next.read <= now &&
      this.actions.canRead()
    ) {
      try {
        await this.actions.read(job.message);
        job.read = true;
        await this.queue.save(job);
        this.actions.log('read_receipt_sent', job.id);
      } catch {
        await this.retry(job, 'read', Date.now());
      }
    }
    if (!job.emailDone && !job.emailFailed) {
      // Also stop old queued jobs that already exceeded the new limit.
      if (job.attempts.email >= MAX_EMAIL_ATTEMPTS) {
        await this.stopEmailRetries(job);
      } else if (job.next.email <= now) {
        // Persist the attempt before HTTP so restarts cannot reset the budget.
        job.attempts.email++;
        job.next.email = now + backoff(job.attempts.email);
        await this.queue.save(job);
        try {
          const status = await this.actions.email(job.receipt.receiptId);
          if (status === 'pending') throw new Error('Email pending.');
          job.emailDone = true;
          await this.queue.save(job);
        } catch {
          if (job.attempts.email >= MAX_EMAIL_ATTEMPTS)
            await this.stopEmailRetries(job);
          else this.actions.log('email_retry_pending', job.id);
        }
      }
    }
    if ((job.emailDone || job.emailFailed) && (!requiresRead || job.read))
      await this.queue.complete(job);
  }
}
