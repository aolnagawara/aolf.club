import { z } from 'zod';
import { normalizeVolunteerLid } from '../../../shared/whatsapp/whatsappIdentity.js';
import {
  normalizeEmail,
  normalizeIndianMobile
} from '../http/normalization.js';
import { readSheetValues, updateSheetValuesBatch } from '../sheets/client.js';
import { getSheetLayout } from '../sheets/layout.js';
import {
  columnLabel,
  findHeaderIndex,
  getTabName,
  rowsToTable
} from '../sheets/table.js';

export type VolunteerIdentity = {
  phone?: string;
  lid?: string;
  name?: string;
  requestedEmail?: string;
};
type Match = {
  email: string;
  mobile: string;
  matchedBy: 'lid' | 'phone' | 'email';
};
export type VolunteerIdentityResult =
  | { status: 'matched'; volunteer: Match }
  | { status: 'unmatched'; reason: string };

export async function findAllowedVolunteer(
  identity: VolunteerIdentity
): Promise<VolunteerIdentityResult> {
  const layout = getSheetLayout();
  const { headers, records } = rowsToTable(
    await readSheetValues('access', layout.allowedUsersRange)
  );
  const emailIndex = findHeaderIndex(headers, [
    'email',
    'volunteerEmail',
    'volunteer_email'
  ]);
  const phoneIndex = findHeaderIndex(headers, [
    'mobile',
    'phone',
    'volunteerMobile'
  ]);
  const lidIndex = findHeaderIndex(headers, [
    'lid',
    'whatsappLid',
    'whatsapp_lid'
  ]);
  const noMatch = (reason: string): VolunteerIdentityResult => ({
    status: 'unmatched',
    reason
  });
  if (emailIndex < 0)
    return noMatch('AllowedUsers is missing its email column.');
  const phone = normalizeIndianMobile(identity.phone || '');
  const lid = normalizeVolunteerLid(identity.lid);
  const requestedEmail =
    identity.requestedEmail === undefined
      ? undefined
      : normalizeEmail(identity.requestedEmail);
  if (
    requestedEmail !== undefined &&
    !z.email().safeParse(requestedEmail).success
  )
    return noMatch(
      'Send REGISTER followed by your AllowedUsers email address.'
    );
  const emailMatches = requestedEmail
    ? records.filter(
        ({ record }) =>
          normalizeEmail(record[headers[emailIndex]]) === requestedEmail
      )
    : [];
  if (requestedEmail !== undefined && emailMatches.length !== 1)
    return noMatch(
      emailMatches.length > 1
        ? 'The registration email appears in multiple AllowedUsers rows.'
        : 'The registration email is not in AllowedUsers.'
    );
  const lidMatches =
    lid && lidIndex >= 0
      ? records.filter(
          ({ record }) =>
            normalizeVolunteerLid(record[headers[lidIndex]]) === lid
        )
      : [];
  const phoneMatches =
    phone && phoneIndex >= 0
      ? records.filter(
          ({ record }) =>
            normalizeIndianMobile(record[headers[phoneIndex]]) === phone
        )
      : [];
  if (lidMatches.length > 1)
    return noMatch('The sender LID appears in multiple AllowedUsers rows.');
  if (phoneMatches.length > 1)
    return noMatch('The sender phone appears in multiple AllowedUsers rows.');
  if (
    lidMatches.length &&
    phoneMatches.length &&
    lidMatches[0].rowNumber !== phoneMatches[0].rowNumber
  ) {
    return noMatch('The sender LID and phone match different volunteers.');
  }
  let row = lidMatches[0] || phoneMatches[0];
  let matchedBy: Match['matchedBy'] = lidMatches.length ? 'lid' : 'phone';
  if (!row) {
    if (!emailMatches.length) return noMatch('Sender is not in AllowedUsers.');
    row = emailMatches[0];
    matchedBy = 'email';
  }
  if (
    requestedEmail !== undefined &&
    row.rowNumber !== emailMatches[0].rowNumber
  ) {
    return noMatch(
      'The registration email conflicts with the volunteer identified by LID or phone.'
    );
  }
  const email = normalizeEmail(row.record[headers[emailIndex]]);
  if (!z.email().safeParse(email).success)
    return noMatch('The matched volunteer is missing a valid email address.');
  if (
    lid &&
    (lidIndex < 0 ||
      normalizeVolunteerLid(row.record[headers[lidIndex]]) !== lid)
  ) {
    const column = lidIndex >= 0 ? lidIndex : headers.length;
    const tab = getTabName(layout.allowedUsersRange);
    const updates = [];
    if (lidIndex < 0)
      updates.push({
        range: `${tab}!${columnLabel(column + 1)}1`,
        values: [['lid']]
      });
    updates.push({
      range: `${tab}!${columnLabel(column + 1)}${row.rowNumber}`,
      values: [[lid]]
    });
    // RAW string writes avoid numeric precision loss for long identifiers.
    // This write must succeed before the message can be acknowledged as saved.
    await updateSheetValuesBatch('access', updates);
  }
  return {
    status: 'matched',
    volunteer: {
      email,
      mobile:
        phoneIndex >= 0
          ? normalizeIndianMobile(row.record[headers[phoneIndex]])
          : '',
      matchedBy
    }
  };
}
