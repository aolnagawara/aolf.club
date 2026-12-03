import {
  link,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  unlink
} from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  BridgeIngestResponse,
  BridgeMessage
} from '../../shared/whatsapp/whatsappBridge.js';
import { bridgeReceiptId } from '../../shared/whatsapp/bridgeAuth.js';

export type PendingMessage = {
  id: string;
  message: BridgeMessage;
  receipt?: BridgeIngestResponse;
  submitted?: boolean;
  read: boolean;
  emailDone: boolean;
  emailFailed?: boolean;
  attempts: { ingest: number; read: number; email: number };
  next: { ingest: number; read: number; email: number };
};

type QueueControl = { acceptSince: number; ingestNotBefore: number };

export class MessageQueue {
  constructor(readonly directory: string) {}

  private path(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid queue ID.');
    return join(this.directory, `${id}.json`);
  }

  private async writeTemporary(path: string, value: unknown) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally {
      await handle.close();
    }
    return temporary;
  }

  private async write(path: string, value: unknown) {
    const temporary = await this.writeTemporary(path, value);
    try {
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    // Persist the directory entry as well as the file before acknowledging locally.
    const directory = await open(this.directory, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  async initialize(): Promise<QueueControl> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      return await this.control();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const initial = {
        acceptSince: Math.floor(Date.now() / 1000),
        ingestNotBefore: 0
      };
      await this.write(join(this.directory, 'control.json'), initial);
      return initial;
    }
  }

  async control(): Promise<QueueControl> {
    return JSON.parse(
      await readFile(join(this.directory, 'control.json'), 'utf8')
    );
  }

  async pauseIngestion(until: number) {
    const control = await this.control();
    control.ingestNotBefore = Math.max(control.ingestNotBefore, until);
    await this.write(join(this.directory, 'control.json'), control);
  }

  async clearIngestionPause() {
    const control = await this.control();
    await this.write(join(this.directory, 'control.json'), {
      ...control,
      ingestNotBefore: 0
    });
  }

  async enqueue(message: BridgeMessage): Promise<boolean> {
    const id = bridgeReceiptId(message);
    const job: PendingMessage = {
      id,
      message,
      read: false,
      emailDone: false,
      attempts: { ingest: 0, read: 0, email: 0 },
      next: { ingest: 0, read: 0, email: 0 }
    };
    const path = this.path(id);
    const temporary = await this.writeTemporary(path, job);
    try {
      // A hard link publishes a complete file and never overwrites an existing job/marker.
      await link(temporary, path);
      const directory = await open(this.directory, 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    } finally {
      await unlink(temporary);
    }
  }

  async pending(): Promise<PendingMessage[]> {
    const pending: PendingMessage[] = [];
    for (const name of await readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const value = JSON.parse(
        await readFile(join(this.directory, name), 'utf8')
      );
      if (!value.done) pending.push(value as PendingMessage);
    }
    return pending.sort(
      (a, b) =>
        a.message.timestamp - b.message.timestamp ||
        a.message.receivedAt.localeCompare(b.message.receivedAt)
    );
  }

  async save(job: PendingMessage) {
    await this.write(this.path(job.id), job);
  }

  async complete(job: PendingMessage) {
    // Retain only the deduplication marker; remove lead text and phone from local storage.
    await this.write(this.path(job.id), {
      id: job.id,
      done: true,
      ...(job.emailFailed
        ? { emailFailed: true, emailAttempts: job.attempts.email }
        : {}),
      completedAt: new Date().toISOString()
    });
  }
}
