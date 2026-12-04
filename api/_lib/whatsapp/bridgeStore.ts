import { randomInt } from 'node:crypto';
import { parseLidRegistration } from '../../../shared/whatsapp/whatsappRegistration.js';
import { normalizeVolunteerLid } from '../../../shared/whatsapp/whatsappIdentity.js';
import { findAllowedVolunteer } from './volunteerIdentity.js';
import { gzipSync, gunzipSync } from 'node:zlib';
import type {
  BridgeEmailStatus,
  BridgeMessage
} from '../../../shared/whatsapp/whatsappBridge.js';
import {
  bridgePayloadHash,
  bridgeReceiptId
} from '../../../shared/whatsapp/bridgeAuth.js';
import {
  batchUpdateSpreadsheet,
  readSheetProperties,
  readSheetValues,
  updateSheetValuesBatch
} from '../sheets/client.js';
import { getSheetLayout } from '../sheets/layout.js';
import { getTabName } from '../sheets/table.js';
import type { ParsedLeadMessage } from './leadParser.js';
import {
  type LeadSheetMutation,
  prepareAutomaticLead,
  upsertLeadByMobileAndCampaign
} from './leadCaptureService.js';

const INBOX_TAB = 'WhatsAppInbox';
const INBOX_RANGE = "'WhatsAppInbox'!A:G";
const HEADERS = [
  'receiptId',
  'payloadHash',
  'messageId',
  'status',
  'emailStatus',
  'recordJson',
  'processedAt'
];

export type BridgeReceipt = {
  id: string;
  payloadHash: string;
  status: 'saved' | 'registered' | 'rejected' | 'ignored';
  emailStatus: BridgeEmailStatus;
  message: BridgeMessage;
  volunteerEmail?: string;
  adminNotification?: boolean;
  reason?: string;
  parsed?: ParsedLeadMessage;
  campaignName?: string;
  action?: 'created' | 'updated';
  processedAt: string;
};

function cells(values: string[]) {
  return {
    values: values.map((value) => ({
      userEnteredValue: { stringValue: value }
    }))
  };
}

function receiptRecord(receipt: BridgeReceipt) {
  const json = JSON.stringify(receipt);
  // Escaping notes can push even a supported message over Sheets' per-cell limit.
  const encoded =
    json.length <= 45_000 ? json : 'gz:' + gzipSync(json).toString('base64');
  if (encoded.length > 50_000)
    throw new Error('Message receipt exceeds the spreadsheet cell limit.');
  return encoded;
}

async function inboxProperties() {
  let properties = await readSheetProperties('data');
  if (!properties.some((sheet) => sheet.title === INBOX_TAB)) {
    const sheetId = randomInt(1, 2_000_000_000);
    // The bridge runs as one serialized worker; retry safely if creation's response is lost.
    await batchUpdateSpreadsheet('data', [
      { addSheet: { properties: { sheetId, title: INBOX_TAB, hidden: true } } },
      {
        appendCells: {
          sheetId,
          rows: [cells(HEADERS)],
          fields: 'userEnteredValue'
        }
      }
    ]);
    properties = [...properties, { sheetId, title: INBOX_TAB }];
  }
  return properties;
}

async function inboxRows() {
  await inboxProperties();
  const rows = await readSheetValues('data', INBOX_RANGE);
  if (!HEADERS.every((header, index) => rows[0]?.[index] === header)) {
    throw new Error('WhatsAppInbox headers do not match the bridge protocol.');
  }
  return rows;
}

export async function findBridgeReceipt(
  id: string
): Promise<BridgeReceipt | null> {
  const row = (await inboxRows()).slice(1).find((value) => value[0] === id);
  if (!row) return null;
  const record = row[5].startsWith('gz:')
    ? gunzipSync(Buffer.from(row[5].slice(3), 'base64'), {
        maxOutputLength: 512 * 1024
      }).toString('utf8')
    : row[5];
  const receipt = JSON.parse(record) as BridgeReceipt;
  if (
    receipt.id !== id ||
    !['saved', 'registered', 'rejected', 'ignored'].includes(receipt.status)
  ) {
    throw new Error('Invalid WhatsAppInbox receipt.');
  }
  return { ...receipt, emailStatus: row[4] as BridgeEmailStatus };
}

function cellUpdate(sheetId: number, range: string, values: string[][]) {
  const match = /!([A-Z]+)(\d+)$/.exec(range);
  if (!match || values.length !== 1 || values[0].length !== 1) {
    throw new Error('Bridge lead writes must be individual cells.');
  }
  const columnIndex =
    [...match[1]].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) -
    1;
  return {
    updateCells: {
      start: { sheetId, rowIndex: Number(match[2]) - 1, columnIndex },
      rows: [cells(values[0])],
      fields: 'userEnteredValue'
    }
  };
}

export async function commitBridgeReceipt(
  receipt: BridgeReceipt,
  mutation?: LeadSheetMutation
) {
  const properties = await inboxProperties();
  const inbox = properties.find((sheet) => sheet.title === INBOX_TAB)!;
  const requests: unknown[] = [];
  if (mutation) {
    const tab = getTabName(getSheetLayout().leadsRange)
      .replace(/^'|'$/g, '')
      .replace(/''/g, "'");
    const leads = properties.find((sheet) => sheet.title === tab);
    if (!leads) throw new Error('Lead sheet was not found.');
    requests.push(
      ...mutation.updates.map((update) =>
        cellUpdate(leads.sheetId, update.range, update.values)
      )
    );
    if (mutation.appendRow) {
      requests.push({
        appendCells: {
          sheetId: leads.sheetId,
          rows: [cells(mutation.appendRow)],
          fields: 'userEnteredValue'
        }
      });
    }
  }
  requests.push({
    appendCells: {
      sheetId: inbox.sheetId,
      rows: [
        cells([
          receipt.id,
          receipt.payloadHash,
          receipt.message.messageId,
          receipt.status,
          receipt.emailStatus,
          receiptRecord(receipt),
          receipt.processedAt
        ])
      ],
      fields: 'userEnteredValue'
    }
  });
  // Google applies all requests atomically: no receipt without its lead mutation.
  await batchUpdateSpreadsheet('data', requests);
}

export class BridgeConflictError extends Error {}

export async function ingestBridgeMessage(
  message: BridgeMessage
): Promise<BridgeReceipt> {
  const id = bridgeReceiptId(message);
  const payloadHash = bridgePayloadHash(message);
  const existing = await findBridgeReceipt(id);
  if (existing) {
    if (existing.payloadHash !== payloadHash)
      throw new BridgeConflictError(
        'Message ID was reused with different content.'
      );
    return existing;
  }
  const registration = parseLidRegistration(message.text);
  if (registration) {
    const lid = normalizeVolunteerLid(
      message.senderLid ||
        (message.chatJid.endsWith('@lid') ? message.chatJid : undefined)
    );
    const matched = await findAllowedVolunteer({
      lid,
      phone: message.senderPhone,
      requestedEmail: registration.email || ''
    });
    const receipt: BridgeReceipt = {
      id,
      payloadHash,
      status:
        matched.status === 'matched'
          ? lid
            ? 'registered'
            : 'rejected'
          : 'ignored',
      emailStatus: 'pending',
      ...(matched.status === 'unmatched' ? { adminNotification: true } : {}),
      message: { ...message, text: message.text.slice(0, 12000) },
      processedAt: new Date().toISOString()
    };
    if (matched.status === 'matched') {
      receipt.volunteerEmail = matched.volunteer.email;
      if (!lid)
        receipt.reason =
          'Your WhatsApp LID was not available. Please send REGISTER followed by your email address again later.';
    } else receipt.reason = matched.reason;
    // Registration updates AllowedUsers and its receipt only, never Leads.
    await commitBridgeReceipt(receipt);
    return receipt;
  }
  const prepared = await prepareAutomaticLead(
    message.senderPhone,
    message.text,
    new Date(message.timestamp * 1000),
    {
      lid:
        message.senderLid ||
        (message.chatJid.endsWith('@lid') ? message.chatJid : undefined),
      name: message.senderName
    }
  );
  const receipt: BridgeReceipt = {
    id,
    payloadHash,
    status: prepared.status === 'ready' ? 'saved' : prepared.status,
    emailStatus: 'pending',
    ...(prepared.status === 'ignored' ? { adminNotification: true } : {}),
    // Sheets cells are limited to 50,000 characters. Oversized input is rejected
    // above; retain a bounded excerpt for its error email, plus the original hash.
    message:
      message.text.length > 12000
        ? {
            ...message,
            text:
              message.text.slice(0, 12000) +
              '\n[Message truncated: exceeds supported lead length.]'
          }
        : message,
    processedAt: new Date().toISOString()
  };
  if (prepared.status === 'ready') {
    Object.assign(receipt, {
      volunteerEmail: prepared.volunteerEmail,
      parsed: prepared.parsed,
      campaignName: prepared.campaign.name
    });
    await upsertLeadByMobileAndCampaign(
      prepared.volunteerEmail,
      prepared.parsed,
      prepared.campaign,
      async (mutation, result) => {
        receipt.action = result.action;
        receipt.parsed = { ...prepared.parsed, notes: result.notes };
        receipt.campaignName =
          result.campaignId === prepared.campaign.id
            ? prepared.campaign.name
            : result.campaignId
              ? `Existing campaign (${result.campaignId})`
              : '(unassigned)';
        await commitBridgeReceipt(receipt, mutation);
      }
    );
  } else {
    receipt.reason = prepared.reason;
    if (prepared.status === 'rejected')
      receipt.volunteerEmail = prepared.volunteerEmail;
    await commitBridgeReceipt(receipt);
  }
  return receipt;
}

export async function markBridgeEmailSent(id: string) {
  const rows = await inboxRows();
  const index = rows.findIndex((row, index) => index > 0 && row[0] === id);
  if (index < 1) throw new Error('Email receipt was not found.');
  await updateSheetValuesBatch('data', [
    { range: `'${INBOX_TAB}'!E${index + 1}`, values: [['sent']] }
  ]);
}
