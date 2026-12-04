import { describe, expect, it, vi } from 'vitest';
import { DUPLICATE_LEAD_MOBILE_MESSAGE } from '../../../shared/contracts/appContracts.js';
import { createSheetsStore } from '../../../api/_lib/sheets/store.js';
import type {
  SheetsOperation,
  SpreadsheetTarget
} from '../../../api/_lib/sheets/client.js';

const CAMPAIGN_A = 'cmpLeads01AbcDefGhIJk';
const CAMPAIGN_B = 'cmpLeads02AbcDefGhIJk';
const MEMBERS_CAMPAIGN = 'cmpMembs01AbcDefGhIJK';
const USER = {
  id: 'user-1',
  email: 'volunteer@example.com',
  name: 'Volunteer'
};
const OTHER_VOLUNTEER_EMAIL = 'another.volunteer@example.com';
const LAYOUT = {
  campaignsRange: 'Campaigns!A:F',
  leadsRange: 'Leads!A:Z',
  membersRange: 'Members!A:Z',
  coursesRange: 'Activities!A:Z',
  courseTemplatesRange: 'CourseTemplates!A:B',
  shortUrlsRange: 'ShortUrls!A:C',
  configRange: 'Config!A:B',
  allowedUsersRange: 'AllowedUsers!A:Z'
};
const CONFIG_ROWS = [
  ['key', 'value'],
  ['id', 'cfgMain01AbcDefGhIJK9'],
  ['campaignId', CAMPAIGN_A],
  ['allowedUsers', JSON.stringify([USER.email])]
];
const CAMPAIGN_ROWS = [
  ['id', 'name', 'type'],
  [CAMPAIGN_A, 'August', 'Leads'],
  [CAMPAIGN_B, 'September', 'Leads'],
  [MEMBERS_CAMPAIGN, 'Member Reconnect', 'Members']
];
const LEAD_HEADERS = [
  'id',
  'name',
  'quality',
  'followUp',
  'lastUpdated',
  'status',
  'notes',
  'campaignId',
  'campaignType',
  'assignedVolunteerEmail',
  'wishlistPrograms',
  'donePrograms'
];

function createFixture(
  leadRows: string[][],
  leadHeaders = LEAD_HEADERS,
  allowedUserRows: string[][] = [
    ['email', 'name'],
    [USER.email, 'Current Volunteer'],
    [OTHER_VOLUNTEER_EMAIL, 'Another Volunteer']
  ],
  memberRows: string[][] = []
) {
  const readSheetValues = vi.fn(
    async (
      target: SpreadsheetTarget,
      range: string,
      _operation?: SheetsOperation
    ): Promise<string[][]> => {
      void _operation;
      if (target === 'access') {
        return allowedUserRows;
      }
      if (range === LAYOUT.leadsRange) {
        return [leadHeaders, ...leadRows];
      }
      if (range === LAYOUT.membersRange) {
        return [leadHeaders, ...memberRows];
      }
      return [];
    }
  );
  const readSheetValuesBatch = vi.fn(
    async (
      target: SpreadsheetTarget,
      ranges: readonly string[],
      _operation?: SheetsOperation
    ): Promise<string[][][]> => {
      void _operation;
      expect(target).toBe('data');
      expect(ranges).toEqual([LAYOUT.configRange, LAYOUT.campaignsRange]);
      return [CONFIG_ROWS, CAMPAIGN_ROWS];
    }
  );
  const updateSheetValuesBatch = vi.fn(
    async (
      target: SpreadsheetTarget,
      updates: readonly { range: string; values: string[][] }[]
    ): Promise<void> => {
      void target;
      void updates;
    }
  );
  const appendSheetRow = vi.fn(
    async (
      target: SpreadsheetTarget,
      range: string,
      rowValues: string[]
    ): Promise<void> => {
      void target;
      void range;
      void rowValues;
    }
  );
  const appendSheetRows = vi.fn(
    async (
      target: SpreadsheetTarget,
      range: string,
      rows: string[][]
    ): Promise<void> => {
      void target;
      void range;
      void rows;
    }
  );
  const deleteSheetRow = vi.fn(
    async (
      target: SpreadsheetTarget,
      sheetName: string,
      rowNumber: number
    ): Promise<void> => {
      void target;
      void sheetName;
      void rowNumber;
    }
  );
  const store = createSheetsStore({
    appendSheetRow,
    appendSheetRows,
    deleteSheetRow,
    readSheetValues,
    readSheetValuesBatch,
    updateSheetValuesBatch,
    getSheetLayout: () => LAYOUT,
    now: () => new Date('2026-08-05T12:00:00.000Z')
  });

  return {
    appendSheetRow,
    appendSheetRows,
    deleteSheetRow,
    readSheetValues,
    readSheetValuesBatch,
    store,
    updateSheetValuesBatch
  };
}

describe('Sheets store campaign and access scoping', () => {
  it.each([CAMPAIGN_A, 'all'])(
    'loads authorized entry metadata without reading lead or member rows (%s)',
    async (campaignId) => {
      const fixture = createFixture([]);
      const result = await fixture.store.getBootstrapForAuthorizedUser(
        USER,
        campaignId,
        undefined,
        undefined,
        true
      );
      expect(result.allowed).toBe(true);
      if (!result.allowed) throw new Error('Expected authorized metadata');
      expect(result.value).toMatchObject({ campaignId, leads: [] });
      expect(result.value.config.campaigns).toHaveLength(3);
      expect(
        fixture.readSheetValues.mock.calls.every((call) => call[0] === 'access')
      ).toBe(true);
      expect(fixture.readSheetValuesBatch).toHaveBeenCalledOnce();
    }
  );

  it('still authorizes entry metadata and rejects invalid destinations without reading leads', async () => {
    const fixture = createFixture([]);
    await expect(
      fixture.store.getBootstrapForAuthorizedUser(
        { ...USER, email: 'denied@example.com' },
        'all',
        undefined,
        undefined,
        true
      )
    ).resolves.toEqual({ allowed: false });
    await expect(
      fixture.store.getBootstrapForAuthorizedUser(
        USER,
        'missing',
        undefined,
        undefined,
        true
      )
    ).rejects.toThrow('CAMPAIGN_NOT_FOUND');
    expect(
      fixture.readSheetValues.mock.calls.every((call) => call[0] === 'access')
    ).toBe(true);
  });
  it('denies access when AllowedUsers is empty even if legacy Config lists the user', async () => {
    const fixture = createFixture([], LEAD_HEADERS, [['email', 'name']]);

    await expect(
      fixture.store.getBootstrapForAuthorizedUser(USER, CAMPAIGN_A)
    ).resolves.toEqual({ allowed: false });
  });

  it('filters raw rows by the selected campaign before parsing', async () => {
    const fixture = createFixture([
      [
        '',
        'Invalid row from another campaign',
        '',
        '',
        '',
        '',
        '',
        CAMPAIGN_A,
        'Leads',
        USER.email
      ],
      [
        '9876543210',
        'September lead',
        'Hot',
        'Tomorrow',
        'Yesterday',
        'Connected',
        '',
        CAMPAIGN_B,
        'Leads',
        USER.email
      ]
    ]);

    const result = await fixture.store.getBootstrapForAuthorizedUser(
      USER,
      CAMPAIGN_B
    );

    expect(result.allowed).toBe(true);
    if (!result.allowed) {
      throw new Error('Expected user to be authorized.');
    }
    expect(result.value.campaignId).toBe(CAMPAIGN_B);
    expect(result.value.config.allowedUsers).toEqual([
      USER.email,
      OTHER_VOLUNTEER_EMAIL
    ]);
    expect(result.value.config.volunteers).toEqual([
      { email: USER.email, name: 'Current Volunteer' },
      { email: OTHER_VOLUNTEER_EMAIL, name: 'Another Volunteer' }
    ]);
    expect(result.value.leads.map((lead) => lead.name)).toEqual([
      'September lead'
    ]);
    expect(fixture.readSheetValuesBatch).toHaveBeenCalledTimes(1);
    const operationArguments = [
      ...fixture.readSheetValues.mock.calls.map((call) => call[2]),
      ...fixture.readSheetValuesBatch.mock.calls.map((call) => call[2])
    ].filter(Boolean);
    expect(new Set(operationArguments).size).toBe(1);
  });

  it('returns every assigned lead across months when the scope is all', async () => {
    const fixture = createFixture([
      [
        'lead-august',
        'August lead',
        'Hot',
        'Tomorrow',
        'Yesterday',
        'Connected',
        '',
        CAMPAIGN_A,
        'Leads',
        USER.email
      ],
      [
        'lead-september',
        'September lead',
        'Warm',
        'Tomorrow',
        'Yesterday',
        'Connected',
        '',
        CAMPAIGN_B,
        'Leads',
        USER.email
      ],
      [
        'lead-other',
        'Another volunteer',
        'Hot',
        '',
        '',
        '',
        '',
        CAMPAIGN_A,
        'Leads',
        OTHER_VOLUNTEER_EMAIL
      ],
      [
        'member-row',
        'Member in the leads sheet',
        '',
        '',
        '',
        '',
        '',
        MEMBERS_CAMPAIGN,
        'Members',
        USER.email
      ]
    ]);

    const result = await fixture.store.getBootstrapForAuthorizedUser(
      USER,
      'all'
    );

    expect(result.allowed).toBe(true);
    if (!result.allowed) {
      throw new Error('Expected user to be authorized.');
    }
    expect(result.value.campaignId).toBe('all');
    expect(result.value.leads.map((lead) => lead.name)).toEqual([
      'August lead',
      'September lead'
    ]);
  });

  it('loads one allowed volunteer when that assignee is requested', async () => {
    const fixture = createFixture([
      [
        'lead-mine',
        'My lead',
        'Hot',
        '',
        '',
        '',
        '',
        CAMPAIGN_A,
        'Leads',
        USER.email
      ],
      [
        'lead-other',
        'Another volunteer',
        'Warm',
        '',
        '',
        '',
        '',
        CAMPAIGN_A,
        'Leads',
        OTHER_VOLUNTEER_EMAIL
      ]
    ]);

    const result = await fixture.store.getBootstrapForAuthorizedUser(
      USER,
      CAMPAIGN_A,
      OTHER_VOLUNTEER_EMAIL
    );

    expect(result.allowed).toBe(true);
    if (!result.allowed) {
      throw new Error('Expected user to be authorized.');
    }
    expect(result.value.leads.map((lead) => lead.name)).toEqual([
      'Another volunteer'
    ]);
  });

  it('allows filtering leads assigned to an email outside the current volunteer list', async () => {
    const fixture = createFixture([]);

    await expect(
      fixture.store.getBootstrapForAuthorizedUser(
        USER,
        CAMPAIGN_A,
        'stranger@example.com'
      )
    ).resolves.toMatchObject({ allowed: true });
  });

  it('assigns matching members in Sheet order without sorting candidates', async () => {
    const fixture = createFixture([], LEAD_HEADERS, undefined, [
      [
        'member-newest',
        'Newest matching member',
        'Active',
        '',
        '',
        'Response',
        '',
        MEMBERS_CAMPAIGN,
        'Members',
        ''
      ],
      [
        'member-inactive',
        'Inactive member between matches',
        'Inactive',
        '',
        '',
        'Response',
        '',
        MEMBERS_CAMPAIGN,
        'Members',
        ''
      ],
      [
        'member-owned-elsewhere',
        'Already assigned elsewhere',
        'Active',
        '',
        '',
        'Response',
        '',
        MEMBERS_CAMPAIGN,
        'Members',
        OTHER_VOLUNTEER_EMAIL
      ],
      [
        'member-next',
        'Next matching member',
        'Active',
        '',
        '',
        'Response',
        '',
        MEMBERS_CAMPAIGN,
        'Members',
        ''
      ],
      [
        'member-already-mine',
        'Already assigned to me',
        'Active',
        '',
        '',
        'Response',
        '',
        MEMBERS_CAMPAIGN,
        'Members',
        USER.email
      ]
    ]);

    const result = await fixture.store.assignMembersForAuthorizedUser(USER, {
      campaignId: MEMBERS_CAMPAIGN,
      count: 3,
      engagementLevels: ['Active']
    });

    expect(result.allowed).toBe(true);
    if (!result.allowed) {
      throw new Error('Expected user to be authorized.');
    }
    expect(result.value).toMatchObject({
      requestedCount: 3,
      assignedCount: 2,
      remainingCapacity: 97
    });
    expect(result.value.members.map((member) => member.id)).toEqual([
      'member-newest',
      'member-next'
    ]);
    expect(fixture.updateSheetValuesBatch).toHaveBeenCalledOnce();
    const updates = fixture.updateSheetValuesBatch.mock.calls.flatMap(
      (call) => call[1]
    );
    expect(updates).toEqual([
      { range: 'Members!J2', values: [[USER.email]] },
      {
        range: 'Members!E2',
        values: [['2026-08-05T12:00:00.000Z']]
      },
      { range: 'Members!J5', values: [[USER.email]] },
      {
        range: 'Members!E5',
        values: [['2026-08-05T12:00:00.000Z']]
      }
    ]);
  });

  it('stops assigning when the volunteer already has 100 campaign members', async () => {
    const assignedRows = Array.from({ length: 100 }, (_, index) => [
      'assigned-' + String(index),
      'Assigned member ' + String(index),
      'Active',
      '',
      '',
      'Response',
      '',
      MEMBERS_CAMPAIGN,
      'Members',
      USER.email
    ]);
    const fixture = createFixture([], LEAD_HEADERS, undefined, [
      ...assignedRows,
      [
        'member-unassigned',
        'Unassigned member',
        'Active',
        '',
        '',
        'Response',
        '',
        MEMBERS_CAMPAIGN,
        'Members',
        ''
      ]
    ]);

    const result = await fixture.store.assignMembersForAuthorizedUser(USER, {
      campaignId: MEMBERS_CAMPAIGN,
      count: 1,
      engagementLevels: []
    });

    expect(result).toMatchObject({
      allowed: true,
      value: {
        assignedCount: 0,
        remainingCapacity: 0,
        members: []
      }
    });
    expect(fixture.updateSheetValuesBatch).not.toHaveBeenCalled();
  });

  it('updates the matching stable id in the destination campaign', async () => {
    const fixture = createFixture([
      [
        '+91 98765 43210',
        'August lead',
        'Warm',
        '',
        '',
        'Response',
        '',
        CAMPAIGN_A,
        'Leads',
        USER.email
      ],
      [],
      [
        '9876543210',
        'September lead',
        'Hot',
        '',
        '',
        'Connected',
        '',
        CAMPAIGN_B,
        'Leads',
        USER.email
      ]
    ]);

    const result = await fixture.store.updateLeadForAuthorizedUser(USER, {
      id: '9876543210',
      campaignId: CAMPAIGN_B,
      campaignType: 'Leads',
      notes: 'Updated September record'
    });

    expect(result.allowed).toBe(true);
    expect(fixture.updateSheetValuesBatch).toHaveBeenCalledTimes(1);
    const [target, updates] = fixture.updateSheetValuesBatch.mock.calls[0];
    expect(target).toBe('data');
    expect(updates).toEqual(
      expect.arrayContaining([
        { range: 'Leads!G4', values: [['Updated September record']] },
        { range: 'Leads!H4', values: [[CAMPAIGN_B]] },
        { range: 'Leads!I4', values: [['Leads']] },
        {
          range: 'Leads!E4',
          values: [['2026-08-05T12:00:00.000Z']]
        }
      ])
    );
    expect(updates.map((update) => update.range)).not.toContain('Leads!B4');
  });

  it('updates the mobile cell and rejects numbers used by another lead', async () => {
    const fixture = createFixture(
      [
        [
          'target',
          'First lead',
          'Warm',
          '',
          '',
          'Response',
          '',
          CAMPAIGN_A,
          'Leads',
          USER.email,
          '',
          '',
          '9876543210'
        ],
        [
          'other',
          'Second lead',
          'Warm',
          '',
          '',
          'Response',
          '',
          CAMPAIGN_B,
          'Leads',
          OTHER_VOLUNTEER_EMAIL,
          '',
          '',
          '9876543211'
        ]
      ],
      [...LEAD_HEADERS, 'mobile']
    );
    const payload = {
      id: 'target',
      campaignId: CAMPAIGN_A,
      campaignType: 'Leads' as const
    };

    await expect(
      fixture.store.updateLeadForAuthorizedUser(USER, {
        ...payload,
        mobile: '+91 98765 43211'
      })
    ).rejects.toThrow(DUPLICATE_LEAD_MOBILE_MESSAGE);
    expect(fixture.updateSheetValuesBatch).not.toHaveBeenCalled();

    await fixture.store.updateLeadForAuthorizedUser(USER, {
      ...payload,
      mobile: '+91 98765 43212'
    });
    expect(fixture.updateSheetValuesBatch.mock.calls[0][1]).toContainEqual({
      range: 'Leads!M2',
      values: [['9876543212']]
    });
  });

  it('allows mobile changes and deletion after another volunteer receives a transfer', async () => {
    const fixture = createFixture(
      [
        [
          'shared-id',
          'Shared lead',
          'Warm',
          '',
          '',
          'Response',
          '',
          CAMPAIGN_A,
          'Leads',
          OTHER_VOLUNTEER_EMAIL,
          '',
          '',
          '9876543210'
        ]
      ],
      [...LEAD_HEADERS, 'mobile']
    );
    await expect(
      fixture.store.updateLeadForAuthorizedUser(USER, {
        id: 'shared-id',
        campaignId: CAMPAIGN_A,
        campaignType: 'Leads',
        mobile: '9876543212'
      })
    ).resolves.toMatchObject({ allowed: true });
    expect(fixture.updateSheetValuesBatch.mock.calls[0][1]).toContainEqual({
      range: 'Leads!M2',
      values: [['9876543212']]
    });
    await expect(
      fixture.store.deleteLeadForAuthorizedUser(USER, {
        id: 'shared-id',
        campaignType: 'Leads'
      })
    ).resolves.toMatchObject({ allowed: true });
    expect(fixture.deleteSheetRow).toHaveBeenCalled();
  });

  it('preserves creation date, stores transfer time and emits notification details only after a successful sheet write', async () => {
    const headers = [...LEAD_HEADERS, 'createdAt'];
    const fixture = createFixture(
      [
        [
          'transfer-id',
          'Lead',
          'Hot',
          '',
          '',
          'Response',
          'Original',
          CAMPAIGN_A,
          'Leads',
          USER.email,
          'HP',
          '',
          '2026-01-01'
        ]
      ],
      headers
    );
    const result = await fixture.store.updateLeadForAuthorizedUser(USER, {
      id: 'transfer-id',
      campaignId: CAMPAIGN_A,
      campaignType: 'Leads',
      assignedVolunteerEmail: OTHER_VOLUNTEER_EMAIL
    });
    expect(result).toMatchObject({
      allowed: true,
      value: {
        lead: { transferredAt: '2026-08-05T12:00:00.000Z' },
        transfer: {
          from: USER.email,
          to: OTHER_VOLUNTEER_EMAIL,
          lead: {
            createdAt: '2026-01-01',
            transferredAt: '2026-08-05T12:00:00.000Z'
          }
        }
      }
    });
    const writes = fixture.updateSheetValuesBatch.mock.calls.flatMap(
      (call) => call[1]
    );
    expect(writes).toContainEqual({
      range: 'Leads!N1',
      values: [['transferredAt']]
    });
    expect(writes).toContainEqual({
      range: 'Leads!N2',
      values: [['2026-08-05T12:00:00.000Z']]
    });
    expect(writes.some((update) => update.range === 'Leads!M2')).toBe(false);
    expect(fixture.deleteSheetRow).not.toHaveBeenCalled();
    expect(fixture.appendSheetRow).not.toHaveBeenCalled();
    fixture.updateSheetValuesBatch.mockRejectedValueOnce(
      new Error('write failed')
    );
    await expect(
      fixture.store.updateLeadForAuthorizedUser(USER, {
        id: 'transfer-id',
        campaignId: CAMPAIGN_A,
        campaignType: 'Leads',
        assignedVolunteerEmail: OTHER_VOLUNTEER_EMAIL
      })
    ).rejects.toThrow('write failed');
  });
  it('does not refresh transfer time or notify when the assignee is unchanged', async () => {
    const fixture = createFixture([
      [
        'same-id',
        'Lead',
        'Hot',
        '',
        '',
        'Response',
        '',
        CAMPAIGN_A,
        'Leads',
        USER.email,
        'HP',
        ''
      ]
    ]);
    const result = await fixture.store.updateLeadForAuthorizedUser(USER, {
      id: 'same-id',
      campaignId: CAMPAIGN_A,
      campaignType: 'Leads',
      assignedVolunteerEmail: USER.email
    });
    expect(result.allowed && result.value.transfer).toBeUndefined();
    expect(
      fixture.updateSheetValuesBatch.mock.calls
        .flatMap((call) => call[1])
        .some((update) =>
          update.values.some((row) => row.includes('transferredAt'))
        )
    ).toBe(false);
  });

  it('reassigns a stable-id record without using the destination as an access check', async () => {
    const fixture = createFixture([
      [
        'stable-reassign-id',
        'Reassign me',
        'Warm',
        '',
        '',
        'Response',
        'Original handoff context',
        CAMPAIGN_A,
        'Leads',
        USER.email
      ]
    ]);

    await fixture.store.updateLeadForAuthorizedUser(USER, {
      id: 'stable-reassign-id',
      campaignId: CAMPAIGN_A,
      campaignType: 'Leads',
      assignedVolunteerEmail: OTHER_VOLUNTEER_EMAIL
    });

    const updates = fixture.updateSheetValuesBatch.mock.calls.flatMap(
      (call) => call[1]
    );
    expect(updates).toContainEqual({
      range: 'Leads!J2',
      values: [[OTHER_VOLUNTEER_EMAIL]]
    });
    expect(updates).toContainEqual({
      range: 'Leads!G2',
      values: [
        [
          'Transferred from Current Volunteer to Another Volunteer on 5 Aug 2026, 5:30 pm IST.\nOriginal handoff context'
        ]
      ]
    });

    await expect(
      fixture.store.updateLeadForAuthorizedUser(USER, {
        id: 'stable-reassign-id',
        campaignId: CAMPAIGN_A,
        campaignType: 'Leads',
        assignedVolunteerEmail: 'not.allowed@example.com'
      })
    ).resolves.toMatchObject({ allowed: true });
  });

  it('reassigns a lead owned by another allowed volunteer', async () => {
    const fixture = createFixture([
      [
        'stable-other-id',
        'Owned by someone else',
        'Warm',
        '',
        '',
        'Response',
        '',
        CAMPAIGN_A,
        'Leads',
        OTHER_VOLUNTEER_EMAIL
      ]
    ]);

    const result = await fixture.store.updateLeadForAuthorizedUser(USER, {
      id: 'stable-other-id',
      campaignId: CAMPAIGN_A,
      campaignType: 'Leads',
      assignedVolunteerEmail: USER.email
    });

    expect(result.allowed).toBe(true);
    const updates = fixture.updateSheetValuesBatch.mock.calls.flatMap(
      (call) => call[1]
    );
    expect(updates).toContainEqual({
      range: 'Leads!J2',
      values: [[USER.email]]
    });
  });

  it('allows a field edit on a lead owned by another volunteer', async () => {
    const fixture = createFixture([
      [
        'stable-other-id',
        'Owned by someone else',
        'Warm',
        '',
        '',
        'Response',
        '',
        CAMPAIGN_A,
        'Leads',
        OTHER_VOLUNTEER_EMAIL
      ]
    ]);

    await expect(
      fixture.store.updateLeadForAuthorizedUser(USER, {
        id: 'stable-other-id',
        campaignId: CAMPAIGN_A,
        campaignType: 'Leads',
        notes: 'Shared update'
      })
    ).resolves.toMatchObject({ allowed: true });
    expect(fixture.updateSheetValuesBatch).toHaveBeenCalled();
  });

  it('finds a stable id even when its current campaignId differs', async () => {
    const fixture = createFixture([
      [
        '9876543210',
        'Unscoped lead',
        '',
        '',
        '',
        '',
        '',
        '',
        'Leads',
        USER.email
      ]
    ]);

    await fixture.store.updateLeadForAuthorizedUser(USER, {
      id: '9876543210',
      campaignId: CAMPAIGN_B,
      campaignType: 'Leads',
      notes: 'Moved by stable id'
    });
    expect(fixture.updateSheetValuesBatch).toHaveBeenCalledOnce();
    const updates = fixture.updateSheetValuesBatch.mock.calls.flatMap(
      (call) => call[1]
    );
    expect(updates).toContainEqual({
      range: 'Leads!G2',
      values: [['Moved by stable id']]
    });
    expect(updates).toContainEqual({
      range: 'Leads!H2',
      values: [[CAMPAIGN_B]]
    });
  });

  it('rejects a user before reading campaign lead data', async () => {
    const fixture = createFixture([]);

    const result = await fixture.store.getBootstrapForAuthorizedUser(
      { ...USER, email: 'blocked@example.com' },
      CAMPAIGN_B
    );

    expect(result).toEqual({ allowed: false });
    expect(fixture.readSheetValuesBatch).toHaveBeenCalledTimes(1);
    expect(fixture.readSheetValues).toHaveBeenCalledTimes(1);
    expect(fixture.readSheetValues).toHaveBeenCalledWith(
      'access',
      LAYOUT.allowedUsersRange,
      expect.anything()
    );
  });

  it('allows updates when assignment is blank', async () => {
    const fixture = createFixture([
      [
        '9876543210',
        'Unassigned lead',
        '',
        '',
        '',
        '',
        '',
        CAMPAIGN_B,
        'Leads',
        ''
      ]
    ]);

    await expect(
      fixture.store.updateLeadForAuthorizedUser(USER, {
        id: '9876543210',
        campaignId: CAMPAIGN_B,
        campaignType: 'Leads',
        notes: 'Shared unassigned update'
      })
    ).resolves.toMatchObject({ allowed: true });
    expect(fixture.updateSheetValuesBatch).toHaveBeenCalled();
  });

  it('uses exact ids and maps a dedicated mobile column', async () => {
    const headers = [
      'id',
      'mobile',
      ...LEAD_HEADERS.filter((header) => header !== 'id')
    ];
    const fixture = createFixture(
      [
        [
          'lead-one',
          '9876543210',
          'First lead',
          '',
          '',
          '',
          '',
          '',
          CAMPAIGN_B,
          'Leads',
          USER.email
        ],
        [
          '9876543210',
          '9999999999',
          'Exact id lead',
          '',
          '',
          '',
          '',
          '',
          CAMPAIGN_B,
          'Leads',
          USER.email
        ]
      ],
      headers
    );

    const bootstrap = await fixture.store.getBootstrapForAuthorizedUser(
      USER,
      CAMPAIGN_B
    );
    expect(bootstrap.allowed && bootstrap.value.leads[0]).toMatchObject({
      id: 'lead-one',
      mobile: '9876543210'
    });

    await fixture.store.updateLeadForAuthorizedUser(USER, {
      id: '9876543210',
      campaignId: CAMPAIGN_B,
      campaignType: 'Leads',
      notes: 'Exact record only'
    });

    const updates = fixture.updateSheetValuesBatch.mock.calls.flatMap(
      (call) => call[1]
    );
    expect(updates).toContainEqual({
      range: 'Leads!H3',
      values: [['Exact record only']]
    });
  });

  it('preserves creation dates during subsequent lead edits', async () => {
    const fixture = createFixture(
      [
        [
          'historical',
          'Historic lead',
          'Warm',
          '',
          '',
          'Response',
          '',
          CAMPAIGN_A,
          'Leads',
          USER.email,
          '',
          '',
          '2026-01-01T00:00:00Z'
        ]
      ],
      [...LEAD_HEADERS, 'createdAt']
    );
    await fixture.store.updateLeadForAuthorizedUser(USER, {
      id: 'historical',
      campaignId: CAMPAIGN_A,
      campaignType: 'Leads',
      notes: 'Changed'
    });
    const updates = fixture.updateSheetValuesBatch.mock.calls.flatMap(
      (call) => call[1]
    );
    expect(updates.some((update) => update.range === 'Leads!M2')).toBe(false);
  });

  it('creates an assigned record with a generated stable id', async () => {
    const fixture = createFixture([]);

    const result = await fixture.store.createLeadForAuthorizedUser(USER, {
      name: 'Created lead',
      mobile: '9876543210',
      notes: 'Created in the FAB',
      quality: 'Warm',
      wishlistPrograms: 'HP,DSN',
      campaignId: CAMPAIGN_B,
      campaignType: 'Leads'
    });

    expect(result.allowed).toBe(true);
    if (!result.allowed) {
      throw new Error('Expected user to be authorized.');
    }
    expect(result.value.lead.id).toHaveLength(21);
    expect(result.value.lead).toMatchObject({
      name: 'Created lead',
      quality: 'Warm',
      wishlistPrograms: 'HP,DSN',
      createdAt: '2026-08-05T12:00:00.000Z',
      campaignId: CAMPAIGN_B,
      assignedVolunteerEmail: USER.email
    });
    expect(fixture.appendSheetRow).toHaveBeenCalledOnce();
    const [target, range, row] = fixture.appendSheetRow.mock.calls[0];
    expect(target).toBe('data');
    expect(range).toBe(LAYOUT.leadsRange);
    expect(row[0]).toBe(result.value.lead.id);
    expect(row[1]).toBe('Created lead');
    expect(row[10]).toBe('HP,DSN');
    expect(row[12]).toBe('2026-08-05T12:00:00.000Z');
    expect(fixture.updateSheetValuesBatch).toHaveBeenCalledWith(
      'data',
      [{ range: 'Leads!M1', values: [['createdAt']] }],
      expect.any(Object)
    );
    expect(row[7]).toBe(CAMPAIGN_B);
  });

  it('normalizes a +91 mobile and rejects an invalid create mobile', async () => {
    const headers = [
      'id',
      'mobile',
      ...LEAD_HEADERS.filter((header) => header !== 'id')
    ];
    const fixture = createFixture([], headers);

    const created = await fixture.store.createLeadForAuthorizedUser(USER, {
      name: 'Created lead',
      mobile: '+91 98765 43210',
      campaignId: CAMPAIGN_B,
      campaignType: 'Leads'
    });
    expect(created.allowed).toBe(true);
    if (!created.allowed) {
      throw new Error('Expected user to be authorized.');
    }
    expect(created.value.lead.mobile).toBe('9876543210');
    expect(fixture.appendSheetRow.mock.calls[0][2][1]).toBe('9876543210');

    await expect(
      fixture.store.createLeadForAuthorizedUser(USER, {
        name: 'Bad mobile',
        mobile: '12345',
        campaignId: CAMPAIGN_B,
        campaignType: 'Leads'
      })
    ).rejects.toThrow('Enter a valid 10-digit Indian mobile number.');
  });

  it('rejects a lead whose mobile already exists in another month', async () => {
    const headers = [
      'id',
      'mobile',
      ...LEAD_HEADERS.filter((header) => header !== 'id')
    ];
    const fixture = createFixture(
      [
        [
          'existingLeadId0000001',
          '9876543210',
          'Aarav Sharma',
          'Quality',
          'Follow-up',
          '2026-08-01T00:00:00.000Z',
          'Response',
          '',
          CAMPAIGN_A,
          'Leads',
          USER.email,
          '',
          ''
        ]
      ],
      headers
    );

    await expect(
      fixture.store.createLeadForAuthorizedUser(USER, {
        name: 'Duplicate lead',
        mobile: '98765 43210',
        campaignId: CAMPAIGN_B,
        campaignType: 'Leads'
      })
    ).rejects.toThrow('This mobile number is already a lead.');
    expect(fixture.appendSheetRow).not.toHaveBeenCalled();
  });

  it('persists deletion by removing the physical Sheet row', async () => {
    const fixture = createFixture([
      [
        'stable-delete-id',
        'Delete me',
        'Warm',
        '',
        '',
        'Response',
        '',
        CAMPAIGN_A,
        'Leads',
        USER.email,
        '',
        ''
      ]
    ]);

    const result = await fixture.store.deleteLeadForAuthorizedUser(USER, {
      id: 'stable-delete-id',
      campaignType: 'Leads'
    });

    expect(result).toEqual({
      allowed: true,
      value: { success: true, lead: { id: 'stable-delete-id' } }
    });
    expect(fixture.deleteSheetRow).toHaveBeenCalledWith(
      'data',
      'Leads',
      2,
      expect.anything()
    );
  });
});

describe('Sheets store lead import', () => {
  const headers = [...LEAD_HEADERS, 'mobile'];

  function existingLead(mobile: string): string[] {
    return [
      'existingLeadId0000001',
      'Aarav Sharma',
      'Quality',
      'Follow-up',
      '2026-08-01T00:00:00.000Z',
      'Response',
      '',
      CAMPAIGN_A,
      'Leads',
      USER.email,
      '',
      '',
      mobile
    ];
  }

  it('assigns imported leads to the signed-in user and skips known mobiles', async () => {
    const fixture = createFixture([existingLead('9876543210')], headers);
    const result = await fixture.store.importLeadsForAuthorizedUser(USER, {
      campaignId: CAMPAIGN_A,
      rows: [
        ['Full Name', 'Phone Number', 'Location', 'Assigned To'],
        ['Anita Rao', '9876543210', 'Hebbal', 'someone@else.com'],
        ['Ravi Kumar', '+91 91234 56789', 'Indiranagar', 'someone@else.com'],
        ['', '9988776655', 'JP Nagar', ''],
        ['Meera Iyer', 'not-a-phone', 'Whitefield', '']
      ]
    });

    expect(result.allowed).toBe(true);
    if (!result.allowed) {
      return;
    }
    expect(result.value).toMatchObject({
      outcome: 'imported',
      importedCount: 1,
      skippedCount: 1,
      invalidCount: 2
    });
    expect(result.value.leads).toEqual([
      expect.objectContaining({
        name: 'Ravi Kumar',
        mobile: '9123456789',
        assignedVolunteerEmail: 'volunteer@example.com',
        campaignId: CAMPAIGN_A,
        campaignType: 'Leads',
        notes: 'Location: Indiranagar\nAssigned To: someone@else.com'
      })
    ]);
    expect(fixture.appendSheetRows).toHaveBeenCalledOnce();
    const appended = fixture.appendSheetRows.mock.calls[0][2] as string[][];
    expect(appended).toHaveLength(1);
    expect(appended[0][headers.indexOf('assignedVolunteerEmail')]).toBe(
      'volunteer@example.com'
    );
    expect(appended[0][headers.indexOf('notes')]).toBe(
      'Location: Indiranagar\nAssigned To: someone@else.com'
    );
  });

  it('skips a mobile that already exists in another month', async () => {
    const row = existingLead('9876543210');
    row[headers.indexOf('campaignId')] = CAMPAIGN_B;
    const fixture = createFixture([row], headers);
    const result = await fixture.store.importLeadsForAuthorizedUser(USER, {
      campaignId: CAMPAIGN_A,
      rows: [
        ['Name', 'Mobile'],
        ['Anita Rao', '9876543210']
      ]
    });

    expect(result.allowed).toBe(true);
    if (!result.allowed) {
      return;
    }
    expect(result.value).toMatchObject({
      importedCount: 0,
      skippedCount: 1
    });
    expect(fixture.appendSheetRows).not.toHaveBeenCalled();
  });

  it('does not write rows when name or mobile cannot be identified', async () => {
    const fixture = createFixture([], headers);
    const result = await fixture.store.importLeadsForAuthorizedUser(USER, {
      campaignId: CAMPAIGN_A,
      rows: [
        ['Person', 'Place', 'Detail'],
        ['Anita Rao', 'Hebbal', 'Morning'],
        ['Ravi Kumar', 'Indiranagar', 'Evening']
      ]
    });

    expect(result).toMatchObject({
      allowed: true,
      value: {
        outcome: 'needs_columns',
        missingColumns: ['Name', 'Mobile'],
        importedCount: 0,
        leads: []
      }
    });
    expect(fixture.appendSheetRows).not.toHaveBeenCalled();
  });

  it('rejects a members campaign', async () => {
    const fixture = createFixture([], headers);
    await expect(
      fixture.store.importLeadsForAuthorizedUser(USER, {
        campaignId: MEMBERS_CAMPAIGN,
        rows: [
          ['Name', 'Mobile'],
          ['Ravi Kumar', '9123456789']
        ]
      })
    ).rejects.toThrow('CAMPAIGN_TYPE_MISMATCH');
    expect(fixture.appendSheetRows).not.toHaveBeenCalled();
  });
});
