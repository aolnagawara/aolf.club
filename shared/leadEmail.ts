/** Plain text shared by email subjects and copyable lead details. */
export function compactLeadDetails(lead: {
  name: string;
  mobile: string;
  program: string;
  quality: string;
  campaign: string;
  notes?: string;
}): string {
  const line = (value: string) => value.replace(/\s+/gu, ' ').trim();
  return [
    lead.name,
    lead.mobile,
    lead.program,
    lead.quality,
    lead.campaign,
    lead.notes?.trim() ? `Notes: ${lead.notes}` : ''
  ]
    .map(line)
    .filter(Boolean)
    .join(' | ');
}
