/** An explicit command; normal lead messages continue through the lead parser. */
export function parseLidRegistration(text: string): { name?: string } | null {
  const match = /^\/?register(?:\s+([\s\S]*))?$/iu.exec(text.trim());
  if (!match) return null;
  const name = match[1]?.trim();
  return name ? { name } : {};
}
