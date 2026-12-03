/** LIDs stay strings: never coerce them through Number or treat them as phones. */
export function normalizeVolunteerLid(value: string | undefined): string {
  const match = /^(\d+)(?::\d+)?(?:@lid)?$/.exec(String(value || '').trim());
  return match ? `${match[1]}@lid` : '';
}

export function normalizeVolunteerName(value: string | undefined): string {
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLowerCase();
}
