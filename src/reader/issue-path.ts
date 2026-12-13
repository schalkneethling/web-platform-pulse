// Slice H.2: the paths the issue page lives at, and how a sign-in remembers
// which issue the operator was reading.
//
// The Supabase project's redirect allow-list holds only the /curate URL, so
// Google sends every sign-in back to /curate. The issue page therefore writes
// its own path to `sessionStorage` before it starts the sign-in, and /curate
// reads it back once a session exists. A stored value is data a script on the
// same origin could have written, so it is only ever used when it has the exact
// shape of an issue path: anything else (`//evil.example`, a full URL, `/curate`)
// is discarded, which keeps the redirect from becoming an open redirect.

const ISSUE_PATH = /^\/issues\/(\d+)$/;

/** The largest value of a Postgres `integer`, which `issue.number` is. */
const MAX_ISSUE_NUMBER = 2147483647;

/** The issue number a path names, or null when it is not `/issues/<digits>`. */
export const parseIssuePath = (pathname: string): number | null => {
  const match = ISSUE_PATH.exec(pathname);
  if (!match) return null;
  const number = Number(match[1]);
  // Issue numbers start at 1. A number beyond the column's range would reach
  // PostgREST as a query that fails, and it names no issue either way.
  return number >= 1 && number <= MAX_ISSUE_NUMBER ? number : null;
};

/** True only for a same-origin `/issues/<digits>` path, exactly. */
export const isIssuePath = (value: string): boolean => ISSUE_PATH.test(value);

const STORAGE_KEY = "pulse-return-path";

/** The part of `Storage` this module uses. */
type PathStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Storage can throw (a browser set to block it, for one). Signing in matters
 * more than coming back to the same issue, so a refusal is swallowed and the
 * operator lands on /curate instead.
 */
const attempt = <T>(action: () => T, fallback: T): T => {
  try {
    return action();
  } catch {
    return fallback;
  }
};

/** `sessionStorage`, looked up on use: merely reading `window.sessionStorage`
 * throws in a browser that blocks storage, and the callers below swallow that. */
export const browserPathStorage = (): PathStorage => ({
  getItem: (key) => window.sessionStorage.getItem(key),
  setItem: (key, value) => window.sessionStorage.setItem(key, value),
  removeItem: (key) => window.sessionStorage.removeItem(key),
});

export const rememberIssuePath = (storage: PathStorage, path: string): void => {
  if (!isIssuePath(path)) return;
  attempt(() => storage.setItem(STORAGE_KEY, path), undefined);
};

export const forgetRememberedIssuePath = (storage: PathStorage): void => {
  attempt(() => storage.removeItem(STORAGE_KEY), undefined);
};

/**
 * Reads and clears the remembered path. The entry is cleared whether or not it
 * is usable, so a value that fails the check cannot be retried later.
 */
export const takeRememberedIssuePath = (storage: PathStorage): string | null => {
  const value = attempt(() => {
    const stored = storage.getItem(STORAGE_KEY);
    storage.removeItem(STORAGE_KEY);
    return stored;
  }, null);
  return value !== null && isIssuePath(value) ? value : null;
};
