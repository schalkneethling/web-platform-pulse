/**
 * The name a reader sees for where an item came from: the host of its
 * provenance URL ("webstatus.dev"), never the adapter's machine id
 * ("web-features"). The reader's digest and the issue email both call this so
 * they cannot drift. Returns null when the URL has no host (a malformed
 * value, or a scheme such as `data:`), so a caller can leave the source out
 * instead of printing nothing useful.
 */
export const sourceName = (url: string): string | null => {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
};

/**
 * Only http and https URLs may become a link. An issue is curated by hand and
 * shown to people, so a `javascript:` or `data:` URL that reached a stored row
 * must never be clickable. Returns the normalised URL, or null so the caller
 * can leave the text unlinked. The issue email and the issue page both call
 * this so they cannot disagree about what is safe.
 */
export const safeHttpUrl = (value: string): string | null => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
};
