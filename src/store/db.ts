import postgres from "postgres";

export type Sql = postgres.Sql;

/** The query surface shared by a connection and an open transaction. */
export type Queryable = postgres.ISql;

export const DEFAULT_DATABASE_URL = "postgres://pulse:pulse@localhost:54329/pulse";

/**
 * Seconds one query may wait for a connection and run before postgres cancels
 * it and rejects with `QUERY_TIMEOUT`. A database or pooler that goes silent
 * mid-query otherwise leaves the query waiting until TCP notices, which takes
 * many minutes, and a scheduled workflow holds its runner the whole time.
 *
 * Every query here is a small read or write, so one that needs a minute is
 * stuck: the server has gone silent, or another session holds a lock. A write
 * that must survive a long lock goes through `retryTimedOutRecord`. Inside
 * `sql.begin` and `sql.reserve()` each query gets its own minute, so a long
 * transaction or a held advisory lock is not cut short by this limit.
 * Migrations do not go through `connect()` (see `scripts/dev-db.ts`).
 */
export const QUERY_TIMEOUT_SECONDS = 60;

export const connect = (url?: string): Sql =>
  postgres(url ?? process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL, {
    onnotice: () => {},
    query_timeout: QUERY_TIMEOUT_SECONDS,
  });

/** How often a sent email is recorded before the run gives up on it. */
export const RECORD_SENT_ATTEMPTS = 3;

const UNIQUE_VIOLATION = "23505";

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

/**
 * Record that an email was sent, writing again when `query_timeout` ends the
 * attempt. The email is already out, so giving up on the first timeout would
 * make the next run send it a second time.
 *
 * A timed-out write may still have landed: the server can commit it and go
 * silent before saying so. `write` must therefore be safe to repeat, either by
 * changing nothing the second time or by violating a unique index, which after
 * a timeout means the record is there. On the first attempt a violation is a
 * real duplicate and is thrown.
 *
 * SMTP cannot take part in a transaction, so this narrows the gap and does not
 * close it: a run killed between the send and the record still sends twice. The
 * `idempotencyKey` on each message lets the provider drop that second email.
 */
export const retryTimedOutRecord = async (write: () => Promise<unknown>): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await write();
      return;
    } catch (error) {
      if (attempt > 1 && hasCode(error, UNIQUE_VIOLATION)) return;
      if (attempt === RECORD_SENT_ATTEMPTS || !hasCode(error, "QUERY_TIMEOUT")) throw error;
    }
  }
};
