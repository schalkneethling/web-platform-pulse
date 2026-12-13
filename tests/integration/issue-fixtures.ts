import type { CandidateEvent } from "../../src/core/types.ts";
import type { Sql } from "../../src/store/db.ts";
import { ingestCandidates } from "../../src/store/store.ts";

/** A fixed "now" so windows are the same on every run. */
export const NOW = new Date("2026-06-14T06:00:00.000Z");
export const DAY = 24 * 60 * 60 * 1000;
export const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY);

export const candidate = (
  key: string,
  overrides: Partial<CandidateEvent> = {},
): CandidateEvent => ({
  type: "baseline-change",
  subject: { kind: "feature", id: key },
  title: `${key} reached Baseline`,
  before: null,
  after: { baseline: "high" },
  occurredAt: null,
  taxonomy: ["css"],
  dedupeKey: `test:${key}`,
  correlationKey: `test:${key}`,
  provenance: [
    {
      sourceId: "web-features",
      url: `https://example.com/${key}`,
      title: key,
      observedAt: NOW.toISOString(),
    },
  ],
  ...overrides,
});

/** Ingests one event and backdates `first_observed_at`, which windows are cut on. */
export const seedEvent = async (
  sql: Sql,
  key: string,
  observedAt: Date,
  overrides: Partial<CandidateEvent> = {},
): Promise<string> => {
  await ingestCandidates(sql, [candidate(key, overrides)]);
  const rows = await sql<{ id: string }[]>`
    update change_event set first_observed_at = ${observedAt}
    where dedupe_key = ${`test:${key}`} returning id
  `;
  return rows[0]!.id;
};
