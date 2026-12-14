/**
 * Cleaning for text this server did not write: Wrike content returned by tools,
 * and the descriptions of Wrike's proxied tools.
 *
 * It removes characters a person cannot see but a model still reads, which is
 * how instructions get hidden in a task title or a comment. It does not detect
 * instructions written in plain words; nothing here makes that text safe.
 *
 * U+200C and U+200D stay: emoji sequences and several scripts need them.
 */
const HIDDEN_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;

const MAX_DESCRIPTION = 4000;

/** Returns the value itself when there is nothing to remove. */
export const stripHidden = (value) => {
  if (typeof value === "string") return value.replace(HIDDEN_CHARS, "");
  if (!value || typeof value !== "object") return value;
  let changed = false;
  const entries = Object.entries(value).map(([key, item]) => {
    const cleaned = stripHidden(item);
    if (cleaned !== item) changed = true;
    return [key, cleaned];
  });
  if (!changed) return value;
  return Array.isArray(value)
    ? entries.map(([, item]) => item)
    : Object.fromEntries(entries);
};

/** A description written by someone else: cleaned and length-capped. */
export const cleanDescription = (text) =>
  stripHidden(String(text || "")).slice(0, MAX_DESCRIPTION);
