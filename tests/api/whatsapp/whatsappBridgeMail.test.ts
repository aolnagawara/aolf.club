import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessage } from './bridgeFixture.js';
import type { BridgeReceipt } from '../../../api/_lib/whatsapp/bridgeStore.js';

const { find, markSent, send, create, close } = vi.hoisted(() => ({
  find: vi.fn(),
  markSent: vi.fn(),
  send: vi.fn(),
  create: vi.fn(),
  close: vi.fn()
}));
vi.mock('../../../api/_lib/whatsapp/bridgeStore.js', () => ({
  findBridgeReceipt: find,
  markBridgeEmailSent: markSent
}));
vi.mock('nodemailer', () => ({ default: { createTransport: create } }));
import { deliverBridgeEmail } from '../../../api/_lib/whatsapp/bridgeMail.js';

describe('Vercel volunteer email', () => {
  let receipt: BridgeReceipt;
  beforeEach(() => {
    vi.stubEnv('GMAIL_USER', 'aolnagawara@gmail.com');
    vi.stubEnv('GMAIL_APP_PASSWORD', 'abcd efgh ijkl mnop');
    receipt = {
      id: 'a'.repeat(64),
      payloadHash: 'hash',
      status: 'saved',
      emailStatus: 'pending',
      message: bridgeMessage(),
      volunteerEmail: 'volunteer@example.com',
      action: 'created',
      campaignName: 'November Leads',
      parsed: {
        name: 'Sandip',
        mobile: '9988776655',
        course: 'HP',
        leadQuality: 'Hot',
        month: 'Nov',
        notes: 'Call tomorrow',
        originalMessage: bridgeMessage().text
      },
      processedAt: '2026-11-21T10:00:02Z'
    };
    find.mockReset().mockImplementation(async () => receipt);
    markSent.mockReset();
    send.mockReset().mockResolvedValue({ accepted: ['volunteer@example.com'] });
    create.mockReset().mockReturnValue({ sendMail: send, close });
    close.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('uses Gmail TLS and emails the mapped volunteer, recording success only after SMTP accepts', async () => {
    expect(await deliverBridgeEmail(receipt.id)).toBe('sent');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user: 'aolnagawara@gmail.com', pass: 'abcdefghijklmnop' }
      })
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: 'AOLF Connect', address: 'aolnagawara@gmail.com' },
        to: 'volunteer@example.com',
        messageId: `<aolf-whatsapp-${receipt.id}@gmail.com>`
      })
    );
    expect(markSent).toHaveBeenCalledWith(receipt.id);
  });

  it.each(['created', 'updated'] as const)(
    'makes a %s lead email ready to copy into WhatsApp',
    async (action) => {
      receipt.action = action;
      await deliverBridgeEmail(receipt.id);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          subject:
            'Sandip | 9988776655 | HP | Hot | November Leads | Notes: Call tomorrow',
          text: `Sandip | 9988776655 | HP | Hot | November Leads | Notes: Call tomorrow\n\nLead ${action === 'updated' ? 'updated' : 'saved'} successfully.`
        })
      );
    }
  );

  it('omits empty notes instead of adding a placeholder', async () => {
    receipt.parsed!.notes = '  ';
    await deliverBridgeEmail(receipt.id);
    expect(send.mock.calls[0][0].text).toBe(
      'Sandip | 9988776655 | HP | Hot | November Leads\n\nLead saved successfully.'
    );
  });

  it('keeps each field on one line when source details contain line breaks', async () => {
    receipt.parsed!.name = 'Sandip\nJain';
    receipt.parsed!.notes = 'Call tomorrow\nWeekend batch';
    await deliverBridgeEmail(receipt.id);
    expect(send.mock.calls[0][0].text).toBe(
      'Sandip Jain | 9988776655 | HP | Hot | November Leads | Notes: Call tomorrow Weekend batch\n\nLead saved successfully.'
    );
  });

  it('does not expose raw message or technical metadata for a legacy saved receipt missing parsed details', async () => {
    delete receipt.parsed;
    await deliverBridgeEmail(receipt.id);
    expect(send.mock.calls[0][0].text).toBe(
      'Lead details are unavailable. Please check the saved lead in AOLF Connect.'
    );
  });

  it('leaves the email pending if Gmail rejects it', async () => {
    send.mockRejectedValue(new Error('SMTP rejected'));
    await expect(deliverBridgeEmail(receipt.id)).rejects.toThrow();
    expect(markSent).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('does not send an email again when already accepted', async () => {
    receipt.emailStatus = 'sent';
    expect(await deliverBridgeEmail(receipt.id)).toBe('sent');
    expect(send).not.toHaveBeenCalled();
  });

  it('sends validation errors by email', async () => {
    receipt.status = 'rejected';
    delete receipt.parsed;
    receipt.reason = 'No valid mobile number was found.';
    await deliverBridgeEmail(receipt.id);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'AOLF Connect: lead could not be saved',
        text: expect.stringContaining(receipt.reason)
      })
    );
  });

  it('emails unidentified-message errors to the admin, without claiming the sender is a volunteer', async () => {
    receipt.status = 'ignored';
    receipt.adminNotification = true;
    delete receipt.volunteerEmail;
    delete receipt.parsed;
    receipt.reason = 'Sender is not in AllowedUsers.';
    await deliverBridgeEmail(receipt.id);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'aolnagawara@gmail.com',
        text: expect.stringContaining(receipt.message.text)
      })
    );
    expect(send.mock.calls[0][0].text).toContain(receipt.reason);
    expect(markSent).toHaveBeenCalledOnce();
  });
  it('includes the rejection reason even when parsed details are available', async () => {
    receipt.status = 'rejected';
    receipt.reason = 'No leads campaign matches Dec.';
    await deliverBridgeEmail(receipt.id);
    expect(send.mock.calls[0][0].text).toContain(receipt.reason);
    expect(send.mock.calls[0][0].text).toContain(receipt.message.text);
  });

  it('emails a registration confirmation without a lead-created claim', async () => {
    receipt.status = 'registered';
    receipt.message = bridgeMessage({
      text: 'REGISTER',
      chatJid: '193376674648304@lid',
      senderPhone: ''
    });
    await deliverBridgeEmail(receipt.id);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: 'AOLF Connect: WhatsApp LID registered',
        text: expect.stringContaining('193376674648304@lid')
      })
    );
    expect(send.mock.calls[0][0].text).not.toContain('lead was created');
  });
});
