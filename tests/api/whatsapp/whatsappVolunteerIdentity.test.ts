import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeVolunteerLid,
  normalizeVolunteerName
} from '../../../shared/whatsapp/whatsappIdentity.js';
const { read, write } = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('../../../api/_lib/sheets/client.js', () => ({
  readSheetValues: read,
  updateSheetValuesBatch: write
}));
vi.mock('../../../api/_lib/sheets/layout.js', () => ({
  getSheetLayout: () => ({ allowedUsersRange: 'AllowedUsers!A:Z' })
}));
import { findAllowedVolunteer } from '../../../api/_lib/whatsapp/volunteerIdentity.js';
let rows: string[][];
describe('AllowedUsers LID and sender-name lookup', () => {
  beforeEach(() => {
    rows = [
      ['email', 'name', 'mobile', 'lid'],
      [
        'saurabh@example.com',
        'Saurabh Jain',
        '9876543210',
        '193376674648304@lid'
      ]
    ];
    read.mockReset().mockImplementation(async () => structuredClone(rows));
    write.mockReset().mockResolvedValue(undefined);
  });
  it('uses an exact LID without requiring a phone number or matching display name', async () => {
    const result = await findAllowedVolunteer({
      lid: '193376674648304:4@lid',
      name: 'Different name'
    });
    expect(result).toEqual({
      status: 'matched',
      volunteer: {
        email: 'saurabh@example.com',
        mobile: '9876543210',
        matchedBy: 'lid'
      }
    });
    expect(write).not.toHaveBeenCalled();
  });
  it('prefers a phone match over a different volunteer with the same display name as the sender', async () => {
    rows.push(['other@example.com', 'Other Name', '9988776655', '']);
    const result = await findAllowedVolunteer({
      phone: '919876543210',
      lid: '222@lid',
      name: 'Other Name'
    });
    expect(result).toEqual(
      expect.objectContaining({
        volunteer: expect.objectContaining({
          email: 'saurabh@example.com',
          matchedBy: 'phone'
        })
      })
    );
    expect(write).toHaveBeenCalledWith('access', [
      { range: 'AllowedUsers!D2', values: [['222@lid']] }
    ]);
  });
  it('creates a missing lid column and saves a normalized string on a unique name match', async () => {
    rows = rows.map((row) => row.slice(0, 3));
    const result = await findAllowedVolunteer({
      lid: '193376674648304:7@lid',
      name: '  Ｓａｕｒａｂｈ   JAIN  '
    });
    expect(result).toEqual(
      expect.objectContaining({
        volunteer: expect.objectContaining({ matchedBy: 'name' })
      })
    );
    expect(write).toHaveBeenCalledWith('access', [
      { range: 'AllowedUsers!D1', values: [['lid']] },
      { range: 'AllowedUsers!D2', values: [['193376674648304@lid']] }
    ]);
  });
  it('can replace an old LID through the explicitly selected unique-name fallback', async () => {
    const result = await findAllowedVolunteer({
      lid: '222@lid',
      name: 'Saurabh Jain'
    });
    expect(result.status).toBe('matched');
    expect(write).toHaveBeenCalledWith('access', [
      { range: 'AllowedUsers!D2', values: [['222@lid']] }
    ]);
  });
  it.each(['Saurabh', 'S Jain', 'Saurab Jain', 'Mr Saurabh Jain', ''])(
    'does not fuzzy-match or partially match %s',
    async (name) => {
      expect(
        (await findAllowedVolunteer({ lid: '222@lid', name })).status
      ).toBe('unmatched');
      expect(write).not.toHaveBeenCalled();
    }
  );
  it('refuses duplicate normalized full names', async () => {
    rows.push(['other@example.com', '  SAURABH  Jain ', '9988776655', '']);
    const result = await findAllowedVolunteer({
      lid: '222@lid',
      name: 'Saurabh Jain'
    });
    expect(result).toEqual(
      expect.objectContaining({
        status: 'unmatched',
        reason: expect.stringContaining('multiple volunteers')
      })
    );
    expect(write).not.toHaveBeenCalled();
  });
  it('refuses duplicate LIDs instead of falling back to a name', async () => {
    rows.push([
      'other@example.com',
      'Other Name',
      '9988776655',
      '193376674648304'
    ]);
    expect(
      (
        await findAllowedVolunteer({
          lid: '193376674648304@lid',
          name: 'Saurabh Jain'
        })
      ).status
    ).toBe('unmatched');
    expect(write).not.toHaveBeenCalled();
  });
  it('refuses conflicting LID and phone matches', async () => {
    rows.push(['other@example.com', 'Other Name', '9988776655', '222@lid']);
    expect(
      (await findAllowedVolunteer({ lid: '222@lid', phone: '9876543210' }))
        .status
    ).toBe('unmatched');
    expect(write).not.toHaveBeenCalled();
  });
  it('refuses duplicate phone matches', async () => {
    rows.push(['other@example.com', 'Other Name', '9876543210', '']);
    expect(
      (
        await findAllowedVolunteer({
          lid: '222@lid',
          phone: '9876543210',
          name: 'Saurabh Jain'
        })
      ).status
    ).toBe('unmatched');
    expect(write).not.toHaveBeenCalled();
  });
  it('requires a valid AllowedUsers email before binding a name', async () => {
    rows[1][0] = '';
    expect(
      (await findAllowedVolunteer({ lid: '222@lid', name: 'Saurabh Jain' }))
        .status
    ).toBe('unmatched');
    expect(write).not.toHaveBeenCalled();
  });
  it('keeps the binding unchanged when the name matches but no LID is available', async () => {
    expect((await findAllowedVolunteer({ name: 'Saurabh Jain' })).status).toBe(
      'matched'
    );
    expect(write).not.toHaveBeenCalled();
  });
  it('does not swallow a failed access-sheet write', async () => {
    write.mockRejectedValueOnce(new Error('Access sheet write failed'));
    await expect(
      findAllowedVolunteer({ lid: '222@lid', name: 'Saurabh Jain' })
    ).rejects.toThrow('Access sheet write failed');
  });

  it('does not silently register a different requested name for an already identified LID', async () => {
    rows.push(['other@example.com', 'Other Volunteer', '9988776655', '']);
    const result = await findAllowedVolunteer({
      lid: '193376674648304@lid',
      name: 'Other Volunteer',
      requestedName: 'Other Volunteer'
    });
    expect(result.status).toBe('unmatched');
    expect(write).not.toHaveBeenCalled();
  });
});
describe('identity normalization', () => {
  it('normalizes device-qualified LIDs without losing numeric precision', () => {
    expect(normalizeVolunteerLid('123456789012345678:9@lid')).toBe(
      '123456789012345678@lid'
    );
    expect(normalizeVolunteerLid('123456789012345678')).toBe(
      '123456789012345678@lid'
    );
    expect(normalizeVolunteerLid('123@s.whatsapp.net')).toBe('');
  });
  it('normalizes name case and spaces while preserving punctuation and accents', () => {
    expect(normalizeVolunteerName('  SAURABH\u00a0 Jain  ')).toBe(
      'saurabh jain'
    );
    expect(normalizeVolunteerName('José')).not.toBe(
      normalizeVolunteerName('Jose')
    );
    expect(normalizeVolunteerName('S. Jain')).not.toBe(
      normalizeVolunteerName('S Jain')
    );
  });
});
