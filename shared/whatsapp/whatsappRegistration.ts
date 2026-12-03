/** An explicit command; normal lead messages continue through the lead parser. */
export function parseLidRegistration(text: string): { email?: string } | null {
  const match = /^\/?register(?:\s+([\s\S]*))?$/iu.exec(text.trim());
  if (!match) return null;
  const email = match[1]?.trim().toLowerCase();
  return email ? { email } : {};
}
