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
 * Every query here is a small read or write that finishes in well under a
 * second, so a minute only ever ends a query that is not coming back. Inside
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
