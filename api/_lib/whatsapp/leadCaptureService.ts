import type { Campaign } from '../../../shared/contracts/appContracts.js';
import {
  findAllowedVolunteer,
  type VolunteerIdentity
} from './volunteerIdentity.js';
import {
  DEFAULT_PROGRAMS,
  getDefaultQualityOptionsForCampaignType
} from '../../../src/config/campaignDefaults.js';
import { ensureCreatedAtColumn } from '../leads/createdAt.js';
import { nanoid } from 'nanoid';
import {
  normalizeEmail,
  normalizeIndianMobile,
  normalizeSpaces
} from '../http/normalization.js';
import { getSheetLayout } from '../sheets/layout.js';
import {
  appendSheetRow,
  readSheetValues,
  updateSheetValuesBatch
} from '../sheets/client.js';
import {
  columnLabel,
  findHeaderIndex,
  getTabName,
  parseJsonValue,
  rowsToCampaigns,
  rowsToConfigMap,
  rowsToTable
} from '../sheets/table.js';
import {
  parseLeadMessage,
  findLeadMobiles,
  type LeadParserCatalog,
  type ParsedLeadMessage,
  type ParserTerm
} from './leadParser.js';

const DEFAULT_MONTH_TERMS = [
  ['Jan', ['January']],
  ['Feb', ['February']],
  ['Mar', ['March']],
  ['Apr', ['April']],
  ['May', []],
  ['Jun', ['June']],
  ['Jul', ['July']],
  ['Aug', ['August']],
  ['Sep', ['September']],
  ['Oct', ['October']],
  ['Nov', ['November']],
  ['Dec', ['December']]
] as const;

const DEFAULT_LEAD_QUALITY = 'Hot';
const DEFAULT_LEAD_PROGRAM = 'HP';

type VolunteerInfo = {
  email: string;
  mobile: string;
};

function expandMonthAliases(
  shortName: string,
  aliases: readonly string[]
): string[] {
  const expanded = new Set<string>(aliases);
  for (const alias of aliases) {
    for (
      let length = shortName.length + 1;
      length < alias.length;
      length += 1
    ) {
      expanded.add(alias.slice(0, length));
    }
  }
  return [...expanded];
}

function monthMatchesTerm(
  monthValue: string,
  shortName: string,
  aliases: readonly string[]
): boolean {
  const lowered = monthValue.toLowerCase();
  if (!lowered) {
    return false;
  }
  if (shortName.toLowerCase() === lowered) {
    return true;
  }
  return expandMonthAliases(shortName, aliases).some(
    (alias) => alias.toLowerCase() === lowered
  );
}

function aliasesForMonth(shortName: string): string[] {
  const configuredAliases =
    DEFAULT_MONTH_TERMS.find(([candidate]) => candidate === shortName)?.[1] ||
    [];
  return [shortName, ...expandMonthAliases(shortName, configuredAliases)];
}

function toShortMonth(monthValue: string): string {
  if (!monthValue) {
    return '';
  }

  const match = DEFAULT_MONTH_TERMS.find(([shortName, aliases]) =>
    monthMatchesTerm(monthValue, shortName, aliases)
  );

  return match ? match[0] : '';
}

function getCurrentShortMonth(date = new Date()): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    timeZone: 'Asia/Kolkata'
  }).format(date);
}

function buildTermsFromList(values: string[]): ParserTerm[] {
  return values
    .map((value) => normalizeSpaces(value))
    .filter(Boolean)
    .map((value) => ({
      canonical: value,
      aliases: []
    }));
}

async function loadParserCatalog(): Promise<LeadParserCatalog> {
  const layout = getSheetLayout();
  const configRows = await readSheetValues('data', layout.configRange);
  const configMap = rowsToConfigMap(configRows);
  const programs = parseJsonValue<Array<{ code?: string; label?: string }>>(
    configMap.programs,
    []
  );
  const configuredPrograms = programs.length ? programs : DEFAULT_PROGRAMS;
  const courseTerms: ParserTerm[] = configuredPrograms
    .map((program) => {
      const code = normalizeSpaces(program.code || '');
      const label = normalizeSpaces(program.label || '');
      if (!code && !label) {
        return null;
      }

      return {
        canonical: code || label,
        aliases: [label].filter(Boolean)
      } as ParserTerm;
    })
    .filter((item): item is ParserTerm => Boolean(item));

  const qualityTerms = buildTermsFromList(
    getDefaultQualityOptionsForCampaignType('Leads')
  );

  const customMonths = parseJsonValue<string[]>(configMap.months, []);
  const monthTerms: ParserTerm[] = customMonths.length
    ? buildTermsFromList(customMonths).map((term) => {
        const canonical = toShortMonth(term.canonical) || term.canonical;
        return {
          canonical,
          aliases: [...new Set([term.canonical, ...aliasesForMonth(canonical)])]
        };
      })
    : DEFAULT_MONTH_TERMS.map(([shortName, aliases]) => ({
        canonical: shortName,
        aliases: expandMonthAliases(shortName, aliases)
      }));

  return {
    courses: courseTerms,
    leadQualities: qualityTerms,
    months: monthTerms
  };
}

async function loadCampaigns(): Promise<Campaign[]> {
  const layout = getSheetLayout();
  return rowsToCampaigns(await readSheetValues('data', layout.campaignsRange));
}

async function findVolunteerByPhone(
  fromPhone: string
): Promise<VolunteerInfo | null> {
  const normalizedFrom = normalizeIndianMobile(fromPhone);
  if (!normalizedFrom) {
    return null;
  }

  const layout = getSheetLayout();
  const rows = await readSheetValues('access', layout.allowedUsersRange);
  const { headers, records } = rowsToTable(rows);
  if (!headers.length) {
    return null;
  }

  const emailIndex = findHeaderIndex(headers, [
    'email',
    'volunteerEmail',
    'volunteer_email'
  ]);
  const mobileIndex = findHeaderIndex(headers, [
    'mobile',
    'phone',
    'volunteerMobile'
  ]);
  if (emailIndex < 0 || mobileIndex < 0) {
    return null;
  }

  const emailHeader = headers[emailIndex];
  const mobileHeader = headers[mobileIndex];

  for (const { record } of records) {
    const candidate = normalizeIndianMobile(record[mobileHeader] || '');
    if (!candidate || candidate !== normalizedFrom) {
      continue;
    }

    const email = normalizeEmail(record[emailHeader] || '');
    if (!email) {
      continue;
    }

    return {
      email,
      mobile: candidate
    };
  }

  return null;
}

type CampaignMonthResolution =
  | { status: 'matched'; campaign: Campaign }
  | { status: 'no_leads_campaigns' }
  | { status: 'no_month_match'; month: string }
  | { status: 'ambiguous_month'; month: string };

function campaignMonthErrorMessage(
  resolution: Exclude<CampaignMonthResolution, { status: 'matched' }>
): string {
  if (resolution.status === 'no_leads_campaigns') {
    return 'No leads campaign is configured. Please ask an admin to add a Leads campaign.';
  }
  if (resolution.status === 'no_month_match') {
    return (
      'No leads campaign matches ' +
      resolution.month +
      '. Please ask an admin to name a campaign with that month, or resend using a matching month.'
    );
  }
  return (
    'More than one leads campaign matches ' +
    resolution.month +
    ". Please ask an admin to make that month's campaign name unique."
  );
}

function campaignNameWords(name: string): Set<string> {
  return new Set(
    String(name || '')
      .toLowerCase()
      .match(/[a-z]+/g) || []
  );
}

export function resolveLeadCampaign(
  campaigns: Campaign[],
  monthShort: string
): CampaignMonthResolution {
  const leadsCampaigns = campaigns.filter(
    (campaign) => campaign.type === 'Leads'
  );
  if (!leadsCampaigns.length) {
    return { status: 'no_leads_campaigns' };
  }

  const shortMonth = toShortMonth(monthShort) || monthShort;
  if (!shortMonth) {
    return { status: 'no_month_match', month: monthShort };
  }
  const monthAliases = aliasesForMonth(shortMonth).map((alias) =>
    alias.toLowerCase()
  );

  const matches = leadsCampaigns.filter((campaign) => {
    const words = campaignNameWords(campaign.name);
    return monthAliases.some((alias) => words.has(alias));
  });

  if (matches.length === 1) {
    return { status: 'matched', campaign: matches[0] };
  }
  if (matches.length === 0) {
    return { status: 'no_month_match', month: shortMonth };
  }
  return { status: 'ambiguous_month', month: shortMonth };
}

function appendNotes(existing: string, extra: string): string {
  const current = normalizeSpaces(existing);
  const incoming = normalizeSpaces(extra);
  if (!incoming) {
    return current;
  }
  if (!current) {
    return incoming;
  }
  if (current.split(' | ').some((part) => normalizeSpaces(part) === incoming)) {
    return current;
  }
  return current + ' | ' + incoming;
}

type UpsertResult = {
  action: 'created' | 'updated';
};

export type LeadSheetMutation = {
  updates: Array<{ range: string; values: string[][] }>;
  appendRow?: string[];
};

type LeadCommit = (
  mutation: LeadSheetMutation,
  result: UpsertResult & { campaignId: string; notes: string }
) => Promise<void>;

export async function upsertLeadByMobileAndCampaign(
  volunteerEmail: string,
  parsed: ParsedLeadMessage,
  campaign: Campaign,
  commit?: LeadCommit
): Promise<UpsertResult> {
  const layout = getSheetLayout();
  const tabName = getTabName(layout.leadsRange);
  const { headers, records } = rowsToTable(
    await readSheetValues('data', layout.leadsRange)
  );
  if (!headers.length) {
    throw new Error('Lead sheet is missing header row.');
  }

  const idIndex = findHeaderIndex(headers, ['id']);
  const mobileHeaderIndex = findHeaderIndex(headers, ['mobile', 'phone']);
  const campaignIdIndex = findHeaderIndex(headers, ['campaignId']);

  if (idIndex < 0) {
    throw new Error('Lead sheet must contain id column.');
  }
  if (mobileHeaderIndex < 0) {
    throw new Error('Lead sheet must contain mobile/phone column.');
  }
  if (campaignIdIndex < 0) {
    throw new Error('Lead sheet must contain campaignId column.');
  }

  const mobileHeader = headers[mobileHeaderIndex];
  const existingLead = records.find(
    ({ record }) =>
      normalizeIndianMobile(record[mobileHeader] || '') === parsed.mobile
  );

  const now = new Date().toISOString();
  if (existingLead) {
    const { record: row, rowNumber: targetRowNumber } = existingLead;
    const merged: Record<string, string> = {
      name: parsed.name || row.name || '',
      quality: parsed.leadQuality || row.quality || 'Quality',
      notes: appendNotes(row.notes || '', parsed.notes),
      campaignType: 'Leads',
      assignedVolunteerEmail: row.assignedVolunteerEmail || volunteerEmail,
      wishlistPrograms: parsed.course || row.wishlistPrograms || '',
      lastUpdated: now
    };
    merged[mobileHeader] = parsed.mobile;

    const updates = Object.entries(merged).flatMap(([header, value]) => {
      const headerIndex = headers.indexOf(header);
      if (headerIndex < 0 || row[header] === value) {
        return [];
      }
      const cell = `${tabName}!${columnLabel(headerIndex + 1)}${targetRowNumber}`;
      return [{ range: cell, values: [[value]] }];
    });
    if (commit)
      await commit(
        { updates },
        {
          action: 'updated',
          campaignId: row[headers[campaignIdIndex]] || '',
          notes: merged.notes
        }
      );
    else await updateSheetValuesBatch('data', updates);
    return { action: 'updated' };
  }

  const headerUpdates: LeadSheetMutation['updates'] = [];
  await ensureCreatedAtColumn(headers, layout.leadsRange, async (updates) => {
    if (commit) headerUpdates.push(...updates);
    else await updateSheetValuesBatch('data', updates);
  });
  const rowRecord: Record<string, string> = {
    createdAt: now,
    id: nanoid(),
    name: parsed.name,
    quality: parsed.leadQuality || 'Quality',
    followUp: 'Follow-up',
    lastUpdated: now,
    status: 'Response',
    notes: parsed.notes,
    campaignId: campaign.id,
    campaignType: 'Leads',
    assignedVolunteerEmail: volunteerEmail,
    wishlistPrograms: parsed.course,
    donePrograms: ''
  };
  rowRecord[mobileHeader] = parsed.mobile;

  const appendRow = headers.map((header) => rowRecord[header] ?? '');
  if (commit)
    await commit(
      { updates: headerUpdates, appendRow },
      {
        action: 'created',
        campaignId: campaign.id,
        notes: rowRecord.notes
      }
    );
  else
    await appendSheetRow(
      'data',
      `${tabName}!A:${columnLabel(headers.length)}`,
      appendRow
    );
  return { action: 'created' };
}

export type AutomaticLeadPreparation =
  | { status: 'ignored'; reason: string }
  | { status: 'rejected'; volunteerEmail: string; reason: string }
  | {
      status: 'ready';
      volunteerEmail: string;
      parsed: ParsedLeadMessage;
      campaign: Campaign;
    };

/** Receive-only path: no pending confirmation, token, timer, or WhatsApp reply. */
export async function prepareAutomaticLead(
  volunteerPhone: string,
  text: string,
  messageDate: Date,
  identity?: Omit<VolunteerIdentity, 'phone'>
): Promise<AutomaticLeadPreparation> {
  const match = identity
    ? await findAllowedVolunteer({ ...identity, phone: volunteerPhone })
    : undefined;
  const volunteer =
    match?.status === 'matched'
      ? match.volunteer
      : match
        ? null
        : await findVolunteerByPhone(volunteerPhone);
  if (!volunteer)
    return {
      status: 'ignored',
      reason:
        match?.status === 'unmatched'
          ? match.reason
          : 'Sender is not in AllowedUsers.'
    };
  const reject = (reason: string): AutomaticLeadPreparation => ({
    status: 'rejected',
    volunteerEmail: volunteer.email,
    reason
  });
  if (text.length > 12000)
    return reject(
      'This message is too long. Please send one lead in a message under 12,000 characters.'
    );
  if (findLeadMobiles(text).length > 1)
    return reject(
      'More than one lead mobile number was found. Please send one lead per message.'
    );
  const catalog = await loadParserCatalog();
  let parsed: ParsedLeadMessage;
  try {
    parsed = parseAndValidateLead(text, catalog);
  } catch (error) {
    return reject(
      error instanceof Error && error.message === 'MISSING_NAME'
        ? 'No lead name was found. Use: Name 9876543210 HP Hot Nov'
        : 'No valid Indian mobile number was found. Use: Name 9876543210 HP Hot Nov'
    );
  }
  parsed = {
    ...parsed,
    course: parsed.course || DEFAULT_LEAD_PROGRAM,
    leadQuality: parsed.leadQuality || DEFAULT_LEAD_QUALITY,
    month: parsed.month || getCurrentShortMonth(messageDate)
  };
  const resolved = resolveLeadCampaign(await loadCampaigns(), parsed.month);
  if (resolved.status !== 'matched')
    return reject(campaignMonthErrorMessage(resolved));
  return {
    status: 'ready',
    volunteerEmail: volunteer.email,
    parsed,
    campaign: resolved.campaign
  };
}

function parseAndValidateLead(
  message: string,
  catalog: LeadParserCatalog
): ParsedLeadMessage {
  const parsed = parseLeadMessage(message, catalog);
  if (!parsed.mobile) {
    throw new Error('MISSING_MOBILE');
  }
  if (!parsed.name) {
    throw new Error('MISSING_NAME');
  }

  return parsed;
}
