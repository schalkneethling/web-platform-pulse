import { sectionFor, type IssueAudience, type Section } from "../core/issue.ts";
import { orderForDigest } from "../core/digest.ts";
import type { DeliveryResult } from "../core/delivery.ts";
import type { ChangeEvent, ChangeEventType } from "../core/types.ts";
import { type Queryable, retryTimedOutRecord, type Sql } from "./db.ts";
import {
  CADENCE_PERIOD_MS,
  eventsWithProvenance,
  MAX_FAILED_DELIVERIES,
  rowToEvent,
  type ChangeEventRow,
} from "./store.ts";

/** How many of the window's top-ranked events `issue open` pre-fills. */
export const ISSUE_PREFILL_LIMIT = 12;

export interface IssueItemView {
  position: number;
  section: Section;
  /** Null or blank means un-annotated. */
  note: string | null;
  /** Why the curator picked the item (migration 12); null when not recorded. */
  rationale: string | null;
  included: boolean;
  event: ChangeEvent;
}

export interface IssueView {
  id: string;
  number: number;
  title: string;
  intro: string;
  status: "draft" | "published";
  windowStart: string;
  windowEnd: string;
  items: IssueItemView[];
}

export interface OpenResult {
  /** False when a draft already existed and nothing was written. */
  created: boolean;
  issueId: string;
}

/**
 * `issue open`: cut the next draft, or report the one that is already open.
 *
 * At most one draft exists (a partial unique index enforces it), so a second
 * open while one is in progress changes nothing. A new issue's window ends at
 * `now` and starts where the previous issue's ended, so a skipped week gives a
 * longer window instead of losing events between issues. The first issue looks
 * back one weekly period. Candidates are every event first observed in the
 * window, with no subscription filter: an issue is one artifact for everyone.
 * This never writes to `change_event`.
 */
export const openIssue = async (sql: Sql, now: Date = new Date()): Promise<OpenResult> => {
  return sql.begin(async (tx) => {
    const existing = await tx<{ id: string }[]>`select id from issue where status = 'draft'`;
    if (existing[0]) return { created: false, issueId: existing[0].id };

    const latest = await tx<{ number: number; window_end: Date }[]>`
      select number, window_end from issue order by number desc limit 1
    `;
    const windowStart =
      latest[0]?.window_end ?? new Date(now.getTime() - CADENCE_PERIOD_MS["weekly"]!);
    const number = (latest[0]?.number ?? 0) + 1;

    const issues = await tx<{ id: string }[]>`
      insert into issue (number, window_start, window_end)
      values (${number}, ${windowStart}, ${now})
      returning id
    `;
    const issueId = issues[0]!.id;

    const rows = await tx<ChangeEventRow[]>`
      select * from change_event
      where first_observed_at >= ${windowStart} and first_observed_at < ${now}
    `;
    // Provenance is not needed to rank, so skip the per-event lookup: a busy
    // window holds hundreds of events and only the top few become items.
    const ranked = orderForDigest(rows.map((row) => rowToEvent(row, []))).slice(
      0,
      ISSUE_PREFILL_LIMIT,
    );
    for (const [index, event] of ranked.entries()) {
      await tx`
        insert into issue_item (issue_id, event_id, position, section)
        values (${issueId}, ${event.id}, ${index + 1}, ${sectionFor(event, index === 0)})
      `;
    }
    return { created: true, issueId };
  });
};

export type DiscardResult =
  | { outcome: "discarded"; number: number; items: number }
  | { outcome: "no-draft" };

/**
 * `issue discard`: throw away the open draft so a stale one can be replaced.
 *
 * One statement, guarded by `status = 'draft'`, deletes the issue, and the
 * `on delete cascade` on `issue_item` and `issue_delivery` (migration 9) removes
 * its rows with it. The guard is in the `where` clause, not in the caller, so a
 * published issue cannot be deleted by any path through this function, and
 * `change_event` is untouched because `issue_item.event_id` points at it, not
 * the other way round. The item count is read in the same statement, from the
 * snapshot taken before the delete, so it reports what was actually removed.
 *
 * The next `openIssue` behaves as if the draft never existed: it takes
 * `max(number) + 1` and starts its window where the last remaining issue ended.
 */
export const discardDraft = async (sql: Sql): Promise<DiscardResult> => {
  const rows = await sql<{ number: number; items: number }[]>`
    with discarded as (
      delete from issue where status = 'draft' returning id, number
    )
    select discarded.number,
           (select count(*)::int from issue_item where issue_item.issue_id = discarded.id) as items
    from discarded
  `;
  const row = rows[0];
  return row
    ? { outcome: "discarded", number: row.number, items: row.items }
    : { outcome: "no-draft" };
};

interface IssueRow {
  id: string;
  number: number;
  title: string;
  intro: string;
  status: "draft" | "published";
  window_start: Date;
  window_end: Date;
}

interface IssueItemRow {
  event_id: string;
  position: number;
  section: Section;
  note: string | null;
  rationale: string | null;
  included: boolean;
}

const issueView = async (sql: Queryable, issue: IssueRow): Promise<IssueView> => {
  const items = await sql<IssueItemRow[]>`
    select event_id, position, section, note, rationale, included
    from issue_item where issue_id = ${issue.id} order by position
  `;
  const rows = await sql<ChangeEventRow[]>`
    select * from change_event where id = any(${items.map((item) => item.event_id)}::uuid[])
  `;
  const events = new Map((await eventsWithProvenance(sql, rows)).map((event) => [event.id, event]));
  return {
    id: issue.id,
    number: issue.number,
    title: issue.title,
    intro: issue.intro,
    status: issue.status,
    windowStart: issue.window_start.toISOString(),
    windowEnd: issue.window_end.toISOString(),
    items: items.map((item) => ({
      position: item.position,
      section: item.section,
      note: item.note,
      rationale: item.rationale,
      included: item.included,
      event: events.get(item.event_id)!,
    })),
  };
};

/** The open draft with its items joined to their events, or null when none is open. */
export const getDraftIssue = async (sql: Sql): Promise<IssueView | null> => {
  const issues = await sql<IssueRow[]>`
    select id, number, title, intro, status, window_start, window_end
    from issue where status = 'draft'
  `;
  return issues[0] ? issueView(sql, issues[0]) : null;
};

/**
 * Publishes the open draft with one statement guarded by `status = 'draft'`, so
 * two concurrent publishes cannot both flip it and `published_at` is stamped
 * once.
 *
 * The same statement refuses a draft that is not ready to send: it needs a
 * title, and at least one included item or an intro. The title rule is what
 * stops an untouched draft from going out. `issue open` pre-fills a draft with
 * a blank title, so a draft nobody has edited can never be published by
 * mistake, however it was reached. The rule lives in the `where` clause, not in
 * the caller, so no other code path can publish around it.
 *
 * The three outcomes are told apart with a read after the update, which is safe
 * because a draft only ever leaves that state through this function.
 */
export type PublishResult =
  | { outcome: "published"; id: string; number: number }
  | { outcome: "refused"; number: number; missing: PublishRequirement[] }
  | { outcome: "no-draft" };

/** What a refused draft still needs: the two halves of the publish guard. */
export type PublishRequirement = "title" | "content";

export const publishDraft = async (sql: Sql): Promise<PublishResult> => {
  const published = await sql<{ id: string; number: number }[]>`
    update issue set status = 'published', published_at = now()
    where status = 'draft'
      and btrim(title) <> ''
      and (
        btrim(intro) <> ''
        or exists (
          select 1 from issue_item where issue_item.issue_id = issue.id and issue_item.included
        )
      )
    returning id, number
  `;
  if (published[0]) {
    return { outcome: "published", id: published[0].id, number: published[0].number };
  }
  const drafts = await sql<{ number: number; no_title: boolean; no_content: boolean }[]>`
    select number,
      btrim(title) = '' as no_title,
      btrim(intro) = '' and not exists (
        select 1 from issue_item where issue_item.issue_id = issue.id and issue_item.included
      ) as no_content
    from issue where status = 'draft'
  `;
  const draft = drafts[0];
  if (!draft) return { outcome: "no-draft" };
  return {
    outcome: "refused",
    number: draft.number,
    missing: [
      ...(draft.no_title ? (["title"] as const) : []),
      ...(draft.no_content ? (["content"] as const) : []),
    ],
  };
};

/** A published issue's identity, enough to decide whether anyone is owed it. */
export interface PublishedIssueRef {
  id: string;
  number: number;
}

/** Every published issue, oldest first, so a backlog is sent in the order it was written. */
export const listPublishedIssues = async (sql: Sql): Promise<PublishedIssueRef[]> =>
  sql<PublishedIssueRef[]>`select id, number from issue where status = 'published' order by number`;

/** One issue with its items, whatever its status, or null when it does not exist. */
export const getIssue = async (sql: Sql, id: string): Promise<IssueView | null> => {
  const issues = await sql<IssueRow[]>`
    select id, number, title, intro, status, window_start, window_end
    from issue where id = ${id}
  `;
  return issues[0] ? issueView(sql, issues[0]) : null;
};

export interface PendingIssueDelivery {
  subscriberId: string;
  email: string;
  unsubscribeToken: string;
}

/**
 * Subscribers a published issue still owes a send on a channel. Like the
 * daily digest, a failed attempt leaves the subscriber pending until
 * `MAX_FAILED_DELIVERIES` failures. Unlike the digest there is no taxonomy or
 * significance filter: an issue is one artifact for everyone. Someone who
 * confirmed after the issue was published is not owed it, because it was never
 * addressed to them and would arrive as old news.
 *
 * `audience` narrows who counts as a subscriber: "operator" keeps only the row
 * with `is_operator` (migration 7), "subscribers" keeps everyone confirmed.
 */
export const subscribersAwaitingIssue = async (
  sql: Sql,
  issueId: string,
  channelId: string,
  audience: IssueAudience,
): Promise<PendingIssueDelivery[]> => {
  const rows = await sql<{ id: string; email: string; unsubscribe_token: string }[]>`
    select s.id, s.email, s.unsubscribe_token
    from issue i
    join subscriber s
      on s.confirmed_at is not null
     and s.unsubscribed_at is null
     and s.confirmed_at <= i.published_at
     and (${audience === "subscribers"} or s.is_operator)
    where i.id = ${issueId}
      and i.status = 'published'
      and not exists (
        select 1 from issue_delivery d
        where d.issue_id = i.id and d.subscriber_id = s.id
          and d.channel = ${channelId} and d.status = 'sent'
      )
      and (
        select count(*) from issue_delivery d
        where d.issue_id = i.id and d.subscriber_id = s.id
          and d.channel = ${channelId} and d.status = 'failed'
      ) < ${MAX_FAILED_DELIVERIES}
    order by s.confirmed_at, s.id
  `;
  return rows.map((row) => ({
    subscriberId: row.id,
    email: row.email,
    unsubscribeToken: row.unsubscribe_token,
  }));
};

/**
 * The ids of subscribers a published issue is owed to who will not be tried
 * again: they meet every condition `subscribersAwaitingIssue` checks, except
 * that they have `MAX_FAILED_DELIVERIES` failed rows. Without this a run that
 * gave up on someone would look identical to a run with nothing left to do.
 * Ids, not addresses, because the result is printed to shared logs. `audience`
 * is the same filter `subscribersAwaitingIssue` applies, so someone outside it
 * is never reported as owed.
 */
export const subscribersOutOfRetries = async (
  sql: Sql,
  issueId: string,
  channelId: string,
  audience: IssueAudience,
): Promise<string[]> => {
  const rows = await sql<{ id: string }[]>`
    select s.id
    from issue i
    join subscriber s
      on s.confirmed_at is not null
     and s.unsubscribed_at is null
     and s.confirmed_at <= i.published_at
     and (${audience === "subscribers"} or s.is_operator)
    where i.id = ${issueId}
      and i.status = 'published'
      and not exists (
        select 1 from issue_delivery d
        where d.issue_id = i.id and d.subscriber_id = s.id
          and d.channel = ${channelId} and d.status = 'sent'
      )
      and (
        select count(*) from issue_delivery d
        where d.issue_id = i.id and d.subscriber_id = s.id
          and d.channel = ${channelId} and d.status = 'failed'
      ) >= ${MAX_FAILED_DELIVERIES}
    order by s.confirmed_at, s.id
  `;
  return rows.map((row) => row.id);
};

/**
 * How many confirmed subscribers `audience` leaves out of a published issue:
 * those who were confirmed when it went out and have not unsubscribed, minus
 * those it is addressed to. A count, never addresses, because it is printed to
 * shared logs.
 */
export const subscribersLeftOutOfIssue = async (
  sql: Sql,
  issueId: string,
  audience: IssueAudience,
): Promise<number> => {
  const rows = await sql<{ left_out: number }[]>`
    select count(*)::int as left_out
    from issue i
    join subscriber s
      on s.confirmed_at is not null
     and s.unsubscribed_at is null
     and s.confirmed_at <= i.published_at
     and not (${audience === "subscribers"} or s.is_operator)
    where i.id = ${issueId} and i.status = 'published'
  `;
  return rows[0]!.left_out;
};

/**
 * One `issue_delivery` row per attempt. A second `sent` row for the same issue,
 * subscriber and channel violates `issue_delivery_sent_once_idx` and throws,
 * exactly as `recordDelivery` does for a digest, which also explains why only a
 * `sent` row is retried after a timeout.
 */
export const recordIssueDelivery = async (
  sql: Queryable,
  issueId: string,
  subscriberId: string,
  channelId: string,
  result: DeliveryResult,
): Promise<void> => {
  const write = () => sql`
    insert into issue_delivery (issue_id, subscriber_id, channel, status, error)
    values (${issueId}, ${subscriberId}, ${channelId}, ${result.status},
            ${result.status === "failed" ? result.error : null})
  `;
  await (result.status === "sent" ? retryTimedOutRecord(write) : write());
};

/**
 * Curation writes. The rules (draft only, window membership, trimming, caps)
 * live in the SQL functions from migration 10 so the CLI, the tests and the
 * browser share one implementation; these wrappers only call them. Each takes
 * a `Queryable` so a caller can run it inside a transaction.
 */
export const includeEvent = async (
  sql: Queryable,
  issueId: string,
  eventId: string,
): Promise<void> => {
  await sql`select public.issue_include_event(${issueId}::uuid, ${eventId}::uuid)`;
};

export const excludeEvent = async (
  sql: Queryable,
  issueId: string,
  eventId: string,
): Promise<void> => {
  await sql`select public.issue_exclude_event(${issueId}::uuid, ${eventId}::uuid)`;
};

/**
 * Sets an item's note and section. Either may be null, which leaves that field
 * as it is: a caller that only changed the section does not have to resend a
 * note it may be holding stale. An empty string clears the note.
 */
export const annotateItem = async (
  sql: Queryable,
  issueId: string,
  eventId: string,
  note: string | null,
  section: Section | null,
): Promise<void> => {
  await sql`
    select public.issue_annotate_item(${issueId}::uuid, ${eventId}::uuid, ${note}::text, ${section}::text)
  `;
};

/** Sets the title and the intro. Null leaves a field as it is; an empty string clears it. */
export const setHeading = async (
  sql: Queryable,
  issueId: string,
  title: string | null,
  intro: string | null,
): Promise<void> => {
  await sql`select public.issue_set_heading(${issueId}::uuid, ${title}::text, ${intro}::text)`;
};

/**
 * Records why the curator picked an item. Draft only: the rule lives in
 * `issue_set_rationale` (migration 12), which raises 55000 for a published
 * issue and P0002 for an event that is not an item. Blank clears it. Unlike the
 * note, no API role may call it: the curator writes it through this connection.
 */
export const setItemRationale = async (
  sql: Queryable,
  issueId: string,
  eventId: string,
  rationale: string,
): Promise<void> => {
  await sql`
    select public.issue_set_rationale(${issueId}::uuid, ${eventId}::uuid, ${rationale}::text)
  `;
};

export type FeedbackVerdict = "up" | "down" | "missed";
export type FeedbackReasonKind = "item" | "writeup";

/**
 * The operator's verdict on one event of a published issue. The browser writes
 * these through PostgREST; this wrapper calls the same function so the tests
 * and any script share its rules (migration 12).
 */
export const setIssueFeedback = async (
  sql: Queryable,
  issueId: string,
  eventId: string,
  verdict: FeedbackVerdict,
  reasonKind: FeedbackReasonKind | null,
  comment: string | null,
): Promise<void> => {
  await sql`
    select public.issue_set_feedback(
      ${issueId}::uuid, ${eventId}::uuid, ${verdict}::text, ${reasonKind}::text, ${comment}::text
    )
  `;
};

/** Withdraws a verdict; clearing one that does not exist changes nothing. */
export const clearIssueFeedback = async (
  sql: Queryable,
  issueId: string,
  eventId: string,
): Promise<void> => {
  await sql`select public.issue_clear_feedback(${issueId}::uuid, ${eventId}::uuid)`;
};

/**
 * One feedback row with what the curator needs to learn from it: the event, and
 * for an included item the rationale it was picked for and the note written on
 * it. A `missed` event was not an included item, so both are null.
 */
export interface FeedbackEntry {
  issueNumber: number;
  eventId: string;
  eventTitle: string;
  eventType: ChangeEventType;
  taxonomy: string[];
  rationale: string | null;
  note: string | null;
  verdict: FeedbackVerdict;
  reasonKind: FeedbackReasonKind | null;
  comment: string | null;
}

interface FeedbackRow {
  issue_number: number;
  event_id: string;
  event_title: string;
  event_type: ChangeEventType;
  taxonomy: string[];
  rationale: string | null;
  note: string | null;
  verdict: FeedbackVerdict;
  reason_kind: FeedbackReasonKind | null;
  comment: string | null;
}

const toFeedbackEntry = (row: FeedbackRow): FeedbackEntry => ({
  issueNumber: row.issue_number,
  eventId: row.event_id,
  eventTitle: row.event_title,
  eventType: row.event_type,
  taxonomy: row.taxonomy,
  rationale: row.rationale,
  note: row.note,
  verdict: row.verdict,
  reasonKind: row.reason_kind,
  comment: row.comment,
});

/**
 * Feedback on one issue, included items first in issue order, then the events
 * that were missed by title. The item join keeps only included items, so an
 * excluded item's rationale never reaches a `missed` row.
 */
export const listIssueFeedback = async (sql: Sql, issueId: string): Promise<FeedbackEntry[]> => {
  const rows = await sql<FeedbackRow[]>`
    select i.number as issue_number, f.event_id, e.title as event_title, e.type as event_type,
           e.taxonomy, item.rationale, item.note, f.verdict, f.reason_kind, f.comment
    from issue_feedback f
    join issue i on i.id = f.issue_id
    join change_event e on e.id = f.event_id
    left join issue_item item
      on item.issue_id = f.issue_id and item.event_id = f.event_id and item.included
    where f.issue_id = ${issueId}
    order by item.position nulls last, e.title, e.id
  `;
  return rows.map(toFeedbackEntry);
};

/**
 * Feedback on every published issue, newest issue first. The agent reads this
 * before curating the next issue, so it learns from the whole history and not
 * only from the last week.
 */
export const listAllFeedback = async (sql: Sql): Promise<FeedbackEntry[]> => {
  const rows = await sql<FeedbackRow[]>`
    select i.number as issue_number, f.event_id, e.title as event_title, e.type as event_type,
           e.taxonomy, item.rationale, item.note, f.verdict, f.reason_kind, f.comment
    from issue_feedback f
    join issue i on i.id = f.issue_id and i.status = 'published'
    join change_event e on e.id = f.event_id
    left join issue_item item
      on item.issue_id = f.issue_id and item.event_id = f.event_id and item.included
    order by i.number desc, item.position nulls last, e.title, e.id
  `;
  return rows.map(toFeedbackEntry);
};

/**
 * An arbitrary constant naming "an issue send is running". Advisory locks are
 * shared by every user of the database, and nothing else in this project takes
 * one, so a single key is enough.
 */
const ISSUE_SEND_LOCK_KEY = 6_103_002;

export type SendLockResult<T> = { acquired: true; value: T } | { acquired: false };

/**
 * Runs `run` while holding the issue-send lock, or returns `acquired: false`
 * at once when another run already holds it.
 *
 * `publish` and `retry` both read the owed list and then send, so two runs at
 * the same time would both mail every owed subscriber, and the second `sent`
 * row would then violate the unique index and abort the run midway. The lock
 * makes the second run stop before it reads anything.
 *
 * A session-level advisory lock belongs to one database connection, so it
 * has to be taken and released on the same one, and `sql.reserve()` is what
 * holds a single connection out of the pool. A query sent through the pool
 * could be answered by a different connection each time, which would take the
 * lock on one and try to release it on another. Releasing in `finally` frees
 * it however the run ends, and if the process dies the server drops it when
 * the connection closes. It needs a connection that lasts the whole run, so
 * it does not work through a transaction-mode pooler (use Supabase's Session
 * pooler or a direct connection, as the Actions workflows already do).
 */
export const withIssueSendLock = async <T>(
  sql: Sql,
  run: () => Promise<T>,
): Promise<SendLockResult<T>> => {
  const connection = await sql.reserve();
  try {
    const [row] = await connection<{ locked: boolean }[]>`
      select pg_try_advisory_lock(${ISSUE_SEND_LOCK_KEY}::bigint) as locked
    `;
    if (!row!.locked) return { acquired: false };
    try {
      return { acquired: true, value: await run() };
    } finally {
      await connection`select pg_advisory_unlock(${ISSUE_SEND_LOCK_KEY}::bigint)`;
    }
  } finally {
    connection.release();
  }
};
