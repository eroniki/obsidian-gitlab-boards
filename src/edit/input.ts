/** Usernames from "@ada, bob  @cy" → ["ada", "bob", "cy"]. */
export function parseUsernames(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((u) => u.replace(/^@/, "").trim()).filter(Boolean))];
}

/** A whole number, or null for empty. undefined when the text isn't one. */
export function parseWeight(text: string): number | null | undefined {
  const t = text.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}
