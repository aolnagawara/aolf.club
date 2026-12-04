import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateLeadResponse } from '../../../shared/contracts/appContracts.js';
const { send, create, close } = vi.hoisted(() => ({
  send: vi.fn(),
  create: vi.fn(),
  close: vi.fn()
}));
vi.mock('nodemailer', () => ({ default: { createTransport: create } }));
import {
  buildTransferSummaries,
  notifyTransferSummaries
} from '../../../api/_lib/leads/transferMail.js';
const transfer = (
  id: string,
  from = 'source@example.com'
): NonNullable<UpdateLeadResponse['transfer']> => ({
  from,
  to: 'destination@example.com',
  fromName: from,
  toName: 'Destination',
  campaignName: 'December Leads',
  lead: {
    id,
    name: `Lead ${id}`,
    mobile: '9876543210',
    quality: 'Hot',
    wishlistPrograms: 'HP',
    donePrograms: '',
    assignedVolunteerEmail: 'destination@example.com',
    lastUpdated: '2026-12-04',
    followUp: 'Follow-up',
    notes: 'Call tomorrow',
    status: 'Response'
  }
});
afterEach(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.stubEnv('GMAIL_USER', 'aolnagawara@gmail.com');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'abcdefghijklmnop');
  send.mockReset().mockResolvedValue({ accepted: ['ok'] });
  close.mockReset();
  create.mockReset().mockReturnValue({ sendMail: send, close });
});
describe('transfer summary emails', () => {
  it('sends one summary to each involved volunteer, containing only their own transfers', () => {
    const summaries = buildTransferSummaries([
      transfer('1'),
      transfer('2'),
      transfer('3', 'other@example.com')
    ]);
    expect(summaries).toHaveLength(3);
    const byEmail = new Map(summaries.map((item) => [item.to, item]));
    expect(byEmail.get('source@example.com')!.text).toContain(
      'Lead 2 | 9876543210'
    );
    expect(byEmail.get('source@example.com')!.text).not.toContain('Lead 3');
    expect(byEmail.get('destination@example.com')!.subject).toContain(
      '3 leads'
    );
    expect(byEmail.get('other@example.com')!.text).not.toContain('Lead 1');
  });
  it('retries only failed email deliveries, at most three total attempts per recipient', async () => {
    send.mockImplementation(async ({ to }) => {
      if (to === 'source@example.com') throw new Error('SMTP error');
      return { accepted: [to] };
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await notifyTransferSummaries([transfer('1')])).toBe(false);
    expect(
      send.mock.calls.filter(([mail]) => mail.to === 'source@example.com')
    ).toHaveLength(3);
    expect(
      send.mock.calls.filter(([mail]) => mail.to === 'destination@example.com')
    ).toHaveLength(1);
    expect(close).toHaveBeenCalledTimes(4);
    vi.restoreAllMocks();
  });
  it('does not send mail when no assignment changed', async () => {
    expect(await notifyTransferSummaries([])).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});
