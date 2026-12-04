import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessage } from './bridgeFixture.js';
import { SHEET_HEADERS } from '../../../shared/contracts/sheetContract.mjs';

const { read, batch, update, properties } = vi.hoisted(() => ({
  read: vi.fn(),
  batch: vi.fn(),
  update: vi.fn(),
  properties: vi.fn()
}));
vi.mock('../../../api/_lib/sheets/client.js', () => ({
  readSheetValues: read,
  batchUpdateSpreadsheet: batch,
  updateSheetValuesBatch: update,
  readSheetProperties: properties,
  appendSheetRow: vi.fn()
}));
vi.mock('../../../api/_lib/sheets/layout.js', () => ({
  getSheetLayout: () => ({
    leadsRange: 'Leads!A:Z',
    allowedUsersRange: 'AllowedUsers!A:Z',
    configRange: 'Config!A:B',
    campaignsRange: 'Campaigns!A:F'
  })
}));
import {
  BridgeConflictError,
  findBridgeReceipt,
  ingestBridgeMessage
} from '../../../api/_lib/whatsapp/bridgeStore.js';

const inboxHeaders = [
  'receiptId',
  'payloadHash',
  'messageId',
  'status',
  'emailStatus',
  'recordJson',
  'processedAt'
];
let tables: Record<string, string[][]>;
let props: Array<{ title: string; sheetId: number }>;

function apply(requests: any[]) {
  for (const request of requests) {
    if (request.addSheet) {
      const { title, sheetId } = request.addSheet.properties;
      props.push({ title, sheetId });
      tables[title] = [];
      continue;
    }
    const write = request.appendCells || request.updateCells;
    const title = props.find(
      (sheet) => sheet.sheetId === (write.sheetId ?? write.start.sheetId)
    )!.title;
    const values = write.rows[0].values.map(
      (cell: any) => cell.userEnteredValue.stringValue
    );
    if (request.appendCells) tables[title].push(values);
    else {
      const { rowIndex, columnIndex } = write.start;
      tables[title][rowIndex] ||= [];
      values.forEach((value: string, offset: number) => {
        tables[title][rowIndex][columnIndex + offset] = value;
      });
    }
  }
}

describe('durable lead and message receipt commit', () => {
  beforeEach(() => {
    props = [
      { title: 'Leads', sheetId: 1 },
      { title: 'WhatsAppInbox', sheetId: 2 }
    ];
    tables = {
      Leads: [[...SHEET_HEADERS.leads]],
      WhatsAppInbox: [inboxHeaders],
      AllowedUsers: [
        ['email', 'name', 'mobile'],
        ['volunteer@example.com', 'Volunteer', '9876543210']
      ],
      Config: [['key', 'value']],
      Campaigns: [
        ['id', 'name', 'type'],
        ['nov-leads', 'November Leads', 'Leads']
      ]
    };
    read
      .mockReset()
      .mockImplementation(async (_target, range: string) =>
        structuredClone(tables[range.split('!')[0].replaceAll("'", '')] || [])
      );
    properties.mockReset().mockImplementation(async () => [...props]);
    batch.mockReset().mockImplementation(async (_target, requests) => {
      apply(requests);
    });
    update.mockReset().mockImplementation(async (_target, updates) => {
      for (const write of updates) {
        const match = /^([^!]+)!([A-Z]+)(\d+)$/.exec(write.range)!;
        const column =
          [...match[2]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
        tables[match[1]][Number(match[3]) - 1][column] = write.values[0][0];
      }
    });
  });

  it('commits a new lead and its receipt in the same atomic batch, then deduplicates after restart', async () => {
    const message = bridgeMessage();
    const first = await ingestBridgeMessage(message);
    expect(first.status).toBe('saved');
    expect(first.action).toBe('created');
    expect(first.emailStatus).toBe('pending');
    expect(batch).toHaveBeenCalledTimes(1);
    const requests = batch.mock.calls[0][1];
    expect(requests.filter((request: any) => request.appendCells)).toHaveLength(
      2
    );
    expect(tables.Leads).toHaveLength(2);
    expect(await findBridgeReceipt(first.id)).toEqual(first);
    expect(await ingestBridgeMessage(message)).toEqual(first);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('recovers when Sheets commits but its HTTP response is lost', async () => {
    batch.mockImplementationOnce(async (_target, requests) => {
      apply(requests);
      throw new Error('connection lost after commit');
    });
    const message = bridgeMessage();
    await expect(ingestBridgeMessage(message)).rejects.toThrow();
    expect((await ingestBridgeMessage(message)).status).toBe('saved');
    expect(tables.Leads).toHaveLength(2);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('does not record success or partial writes when the transaction fails', async () => {
    batch.mockRejectedValueOnce(new Error('Sheets unavailable'));
    const message = bridgeMessage();
    await expect(ingestBridgeMessage(message)).rejects.toThrow();
    expect(tables.Leads).toHaveLength(1);
    expect(tables.WhatsAppInbox).toHaveLength(1);
    expect((await ingestBridgeMessage(message)).status).toBe('saved');
  });

  it('updates an existing lead and commits its receipt atomically', async () => {
    tables.Leads.push(
      SHEET_HEADERS.leads.map(
        (header) =>
          ({
            id: 'existing',
            mobile: '9988776655',
            name: 'Old name',
            notes: 'Earlier note',
            campaignId: 'older',
            assignedVolunteerEmail: 'owner@example.com'
          })[header] || ''
      )
    );
    const result = await ingestBridgeMessage(bridgeMessage());
    expect(result.action).toBe('updated');
    expect(result.campaignName).toBe('Existing campaign (older)');
    expect(result.parsed?.notes).toBe('Earlier note | Call tomorrow');
    expect(tables.Leads).toHaveLength(2);
    expect(tables.Leads[1][SHEET_HEADERS.leads.indexOf('notes')]).toBe(
      'Earlier note | Call tomorrow'
    );
    expect(
      tables.Leads[1][SHEET_HEADERS.leads.indexOf('assignedVolunteerEmail')]
    ).toBe('owner@example.com');
    expect(batch.mock.calls[0][1].at(-1).appendCells.sheetId).toBe(2);
    expect(update).not.toHaveBeenCalled();
  });

  it('rejects message-ID reuse with changed contents', async () => {
    await ingestBridgeMessage(bridgeMessage());
    await expect(
      ingestBridgeMessage(bridgeMessage({ text: 'Changed' }))
    ).rejects.toBeInstanceOf(BridgeConflictError);
    expect(tables.Leads).toHaveLength(2);
  });

  it.each(['Hello', '9876543210', 'A 9988776655 HP Nov\nB 9876501234 HP Nov'])(
    'stores invalid input for an error email without modifying leads: %s',
    async (text) => {
      const result = await ingestBridgeMessage(bridgeMessage({ text }));
      expect(result.status).toBe('rejected');
      expect(result.emailStatus).toBe('pending');
      expect(result.volunteerEmail).toBe('volunteer@example.com');
      expect(tables.Leads).toHaveLength(1);
    }
  );

  it('alerts the admin about unknown senders without saving a lead', async () => {
    const result = await ingestBridgeMessage(
      bridgeMessage({
        senderPhone: '919111111111',
        senderName: 'Unknown person'
      })
    );
    expect(result.status).toBe('ignored');
    expect(result.emailStatus).toBe('pending');
    expect(result.adminNotification).toBe(true);
    expect(result.volunteerEmail).toBeUndefined();
    expect(tables.Leads).toHaveLength(1);
  });

  it('does not bind or save a lead from an unknown LID with a matching display name', async () => {
    const receipt = await ingestBridgeMessage(
      bridgeMessage({
        chatJid: '123@lid',
        senderPhone: '',
        senderName: 'Volunteer'
      })
    );
    expect(receipt.status).toBe('ignored');
    expect(update).not.toHaveBeenCalled();
    expect(tables.Leads).toHaveLength(1);
  });

  it('registers a LID using email and recognizes subsequent messages by LID alone', async () => {
    const first = await ingestBridgeMessage(
      bridgeMessage({
        chatJid: '193376674648304@lid',
        senderPhone: '',
        senderName: 'Nickname',
        text: 'REGISTER volunteer@example.com'
      })
    );
    expect(first.status).toBe('registered');
    expect(tables.AllowedUsers[0]).toEqual(['email', 'name', 'mobile', 'lid']);
    expect(tables.AllowedUsers[1][3]).toBe('193376674648304@lid');
    const next = await ingestBridgeMessage(
      bridgeMessage({
        messageId: 'WA-MESSAGE-2',
        chatJid: '193376674648304@lid',
        senderPhone: '',
        senderName: 'Changed profile name'
      })
    );
    expect(next.status).toBe('saved');
    expect(next.volunteerEmail).toBe('volunteer@example.com');
    expect(tables.Leads).toHaveLength(2);
  });

  it('cannot save or acknowledge a lead when writing its LID binding fails', async () => {
    update.mockRejectedValueOnce(new Error('AllowedUsers is read-only'));
    await expect(
      ingestBridgeMessage(bridgeMessage({ chatJid: '123@lid' }))
    ).rejects.toThrow();
    expect(tables.Leads).toHaveLength(1);
    expect(tables.WhatsAppInbox).toHaveLength(1);
  });

  it('creates the hidden inbox tab and headers on first use', async () => {
    props = props.filter((sheet) => sheet.title !== 'WhatsAppInbox');
    delete tables.WhatsAppInbox;
    await ingestBridgeMessage(bridgeMessage());
    expect(batch.mock.calls[0][1][0].addSheet.properties).toEqual(
      expect.objectContaining({ title: 'WhatsAppInbox', hidden: true })
    );
    expect(tables.WhatsAppInbox[0]).toEqual(inboxHeaders);
  });

  it('uses the original message month for defaults on delayed delivery', async () => {
    const result = await ingestBridgeMessage(
      bridgeMessage({ text: 'Sandip 9988776655' })
    );
    expect(result.parsed).toEqual(
      expect.objectContaining({
        month: 'Nov',
        course: 'HP',
        leadQuality: 'Hot'
      })
    );
  });

  it('keeps receipts under the Sheets cell limit even with heavily escaped notes', async () => {
    const text = 'Sandip 9988776655 HP Hot Nov ' + '\\"'.repeat(5900);
    const result = await ingestBridgeMessage(bridgeMessage({ text }));
    expect(result.status).toBe('saved');
    expect(tables.WhatsAppInbox[1][5].length).toBeLessThanOrEqual(50_000);
    expect(await findBridgeReceipt(result.id)).toEqual(result);
  });

  it.each([
    'REGISTER volunteer@example.com',
    '/register volunteer@example.com',
    'register VOLUNTEER@EXAMPLE.COM'
  ])('registers a LID with %s without creating a lead', async (text) => {
    tables.Campaigns = [];
    const message = bridgeMessage({
      text,
      chatJid: '193376674648304@lid',
      senderPhone: ''
    });
    const receipt = await ingestBridgeMessage(message);
    expect(receipt.status).toBe('registered');
    expect(receipt.volunteerEmail).toBe('volunteer@example.com');
    expect(receipt.emailStatus).toBe('pending');
    expect(tables.AllowedUsers[1][3]).toBe('193376674648304@lid');
    expect(tables.Leads).toHaveLength(1);
    expect(batch.mock.calls[0][1]).toHaveLength(1);
    expect(await ingestBridgeMessage(message)).toEqual(receipt);
    expect(update).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('allows an explicit AllowedUsers email when the WhatsApp profile name differs', async () => {
    const receipt = await ingestBridgeMessage(
      bridgeMessage({
        text: 'REGISTER volunteer@example.com',
        chatJid: '123@lid',
        senderPhone: '',
        senderName: 'Nickname'
      })
    );
    expect(receipt.status).toBe('registered');
    expect(tables.AllowedUsers[1][3]).toBe('123@lid');
    expect(tables.Leads).toHaveLength(1);
  });

  it('does not create AllowedUsers entries or leads for an unknown registration email', async () => {
    const receipt = await ingestBridgeMessage(
      bridgeMessage({
        text: 'REGISTER unknown@example.com',
        chatJid: '123@lid',
        senderPhone: '',
        senderName: 'Unknown Name'
      })
    );
    expect(receipt.status).toBe('ignored');
    expect(receipt.emailStatus).toBe('pending');
    expect(receipt.adminNotification).toBe(true);
    expect(tables.AllowedUsers).toHaveLength(2);
    expect(update).not.toHaveBeenCalled();
    expect(tables.Leads).toHaveLength(1);
  });

  it.each([
    'REGISTER',
    '/register',
    'REGISTER Volunteer',
    'REGISTER invalid@',
    'REGISTER unknown@example.com'
  ])(
    'ignores invalid registration without binding or saving a lead: %s',
    async (text) => {
      const receipt = await ingestBridgeMessage(
        bridgeMessage({ text, chatJid: '123@lid' })
      );
      expect(receipt.status).toBe('ignored');
      expect(receipt.emailStatus).toBe('pending');
      expect(receipt.adminNotification).toBe(true);
      expect(update).not.toHaveBeenCalled();
      expect(tables.Leads).toHaveLength(1);
    }
  );

  it('does not report registration success when no LID could be resolved', async () => {
    const receipt = await ingestBridgeMessage(
      bridgeMessage({ text: 'REGISTER volunteer@example.com' })
    );
    expect(receipt.status).toBe('rejected');
    expect(receipt.reason).toContain('LID was not available');
    expect(receipt.emailStatus).toBe('pending');
    expect(update).not.toHaveBeenCalled();
    expect(tables.Leads).toHaveLength(1);
  });

  it('does not acknowledge registration when the AllowedUsers write fails', async () => {
    update.mockRejectedValueOnce(new Error('Cannot write AllowedUsers'));
    await expect(
      ingestBridgeMessage(
        bridgeMessage({
          text: 'REGISTER volunteer@example.com',
          chatJid: '123@lid',
          senderPhone: ''
        })
      )
    ).rejects.toThrow();
    expect(tables.WhatsAppInbox).toHaveLength(1);
    expect(tables.Leads).toHaveLength(1);
  });
});
