// Slice H.2: the issue page's data seam, beside issue-source.ts.
//
// Like the curation seam, it only asks and maps. Who the operator is, which
// issues are published, and which verdicts are legal are all decided by the
// database (migrations 10 and 12): a stranger's reads come back empty and a
// stranger's writes are refused with 42501, whatever this module does.
import type { SupabaseClient } from "@supabase/supabase-js";
import { groupBySection, type Section, type SectionGroup } from "../core/issue.ts";
import { safeHttpUrl, sourceName } from "../core/provenance.ts";
import type { ChangeEvent } from "../core/types.ts";
import { CHANGE_EVENT_SELECT, iso, toEvent, type ChangeEventRow } from "./digest-source.ts";
import { fetchWindowEvents, PAGE_SIZE, write } from "./issue-source.ts";

export type Verdict = "up" | "down" | "missed";
export type ReasonKind = "item" | "writeup";

/** What the operator has said about one event of the issue. The comment is
 * empty, not null, because the form edits text. */
export interface Feedback {
  verdict: Verdict;
  reasonKind: ReasonKind | null;
  comment: string;
}

/** The row PostgREST returns for the feedback query below. */
export interface FeedbackRow {
  event_id: string;
  verdict: Verdict;
  reason_kind: ReasonKind | null;
  comment: string | null;
}

interface ReviewItemRow {
  event_id: string;
  position: number;
  section: Section;
  note: string | null;
  rationale: string | null;
  included: boolean;
  change_event: ChangeEventRow | null;
}

/** The nested row PostgREST returns for the published-issue query below. */
export interface ReviewIssueRow {
  id: string;
  number: number;
  title: string;
  intro: string;
  window_start: string;
  window_end: string;
  issue_item: ReviewItemRow[];
}

/** An event shown on the page, with the operator's verdict on it if there is one. */
interface ReviewedEvent {
  eventId: string;
  title: string;
  /** Null when the source URL is not http or https, so the title is not a link. */
  href: string | null;
  source: string | null;
  feedback: Feedback | null;
}

/** An included item: `up` and `down` are its verdicts. */
export interface ReviewItem extends ReviewedEvent {
  section: Section;
  /** Empty string when the curator wrote none. */
  note: string;
  /** Why the curator picked the item (migration 12); empty when none was recorded. */
  rationale: string;
}

/** An event the curator left out: `missed` is its only verdict. */
export type NotIncludedEvent = ReviewedEvent;

export interface Review {
  id: string;
  number: number;
  title: string;
  intro: string;
  windowStart: string;
  windowEnd: string;
  sections: SectionGroup<ReviewItem>[];
  itemCount: number;
  /** Most significant first. */
  notIncluded: NotIncludedEvent[];
}

/**
 * What the page can show, told apart by what the database answered:
 * - `signed-out`: there is no session, so nothing was asked.
 * - `not-operator`: a session exists but `is_operator_request()` is false, so
 *   every read below would come back empty.
 * - `not-found`: the operator asked for an issue that does not exist or is
 *   still a draft. The two read the same, because row-level security hides a
 *   draft from this page only by not returning it, and the page gives the
 *   same answer for both.
 */
export type ReviewState =
  | { status: "signed-out" }
  | { status: "not-operator" }
  | { status: "not-found" }
  | { status: "ready"; review: Review };

const REVIEW_SELECT = `
  id, number, title, intro, window_start, window_end,
  issue_item (
    event_id, position, section, note, rationale, included,
    change_event ( ${CHANGE_EVENT_SELECT} )
  )
`;

const FEEDBACK_SELECT = "event_id, verdict, reason_kind, comment";

/**
 * Every feedback row of one issue, a page at a time as `fetchWindowEvents`
 * does. There is one row per rated event, and the window's events are what
 * that function has to page, so a large window can pass PostgREST's 1000-row
 * limit here too, and a request that hit it would return the first 1000 rows
 * without an error, showing the rest as unrated.
 */
const fetchFeedback = async (client: SupabaseClient, issueId: string): Promise<FeedbackRow[]> => {
  const rows: FeedbackRow[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await client
      .from("issue_feedback")
      .select(FEEDBACK_SELECT)
      .eq("issue_id", issueId)
      // A stable order is what makes consecutive ranges disjoint.
      .order("event_id")
      .range(from, from + PAGE_SIZE - 1)
      .overrideTypes<FeedbackRow[], { merge: false }>();
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
  }
};

const feedbackOf = (row: FeedbackRow | undefined, allowed: Verdict[]): Feedback | null =>
  row && allowed.includes(row.verdict)
    ? { verdict: row.verdict, reasonKind: row.reason_kind, comment: row.comment ?? "" }
    : null;

const reviewed = (event: ChangeEvent, feedback: Feedback | null): ReviewedEvent => {
  const first = event.provenance[0];
  return {
    eventId: event.id,
    title: event.title,
    href: first ? safeHttpUrl(first.url) : null,
    source: first ? sourceName(first.url) : null,
    feedback,
  };
};

/**
 * Shapes a published issue, the events of its window and the stored feedback
 * for the view. The order is decided here, once, so the page never re-sorts:
 * a vote must not move the item the operator's focus is on.
 *
 * A verdict is only attached to the kind of event it can be about (`up` and
 * `down` to an included item, `missed` to one that is not). The database
 * enforces that when it writes, so a mismatch is a row this page did not make.
 */
export const toReview = (
  issue: ReviewIssueRow,
  windowEvents: ChangeEventRow[],
  feedbackRows: FeedbackRow[],
): Review => {
  const feedback = new Map(feedbackRows.map((row) => [row.event_id, row]));

  // An embed that came back null would mean the change_event policy gained a
  // predicate (see `toDigestView`); a hole in the list is a poor way to find out.
  const included = issue.issue_item
    .filter((row) => row.included && row.change_event !== null)
    .sort((a, b) => a.position - b.position)
    .map((row) => ({
      section: row.section,
      ...reviewed(
        toEvent(row.change_event!),
        feedbackOf(feedback.get(row.event_id), ["up", "down"]),
      ),
      note: row.note ?? "",
      rationale: row.rationale ?? "",
    }));
  const includedIds = new Set(included.map((item) => item.eventId));

  const notIncluded = windowEvents
    .filter((row) => !includedIds.has(row.id))
    .map(toEvent)
    // Code-unit comparison, not localeCompare, which orders by the browser's
    // locale and would differ between two operators' machines.
    .sort(
      (a, b) =>
        b.significance - a.significance ||
        (a.title === b.title ? 0 : a.title < b.title ? -1 : 1) ||
        (a.id < b.id ? -1 : 1),
    )
    .map((event) => reviewed(event, feedbackOf(feedback.get(event.id), ["missed"])));

  return {
    id: issue.id,
    number: issue.number,
    title: issue.title,
    intro: issue.intro,
    windowStart: iso(issue.window_start),
    windowEnd: iso(issue.window_end),
    sections: groupBySection(included),
    itemCount: included.length,
    notIncluded,
  };
};

/**
 * Loads what /issues/<number> should show for the client's current session.
 *
 * As in `fetchCuration`, "is this the operator" is asked of the database, not
 * inferred from an empty result. A failed read throws, so the view says it
 * failed instead of showing "not found" or an issue with no votes.
 */
export const fetchReview = async (client: SupabaseClient, number: number): Promise<ReviewState> => {
  const { data: sessionData } = await client.auth.getSession();
  if (!sessionData.session) return { status: "signed-out" };

  const operator = await client.rpc("is_operator_request");
  if (operator.error) throw new Error(operator.error.message);
  if (operator.data !== true) return { status: "not-operator" };

  const { data: issue, error } = await client
    .from("issue")
    .select(REVIEW_SELECT)
    .eq("number", number)
    .eq("status", "published")
    .maybeSingle<ReviewIssueRow>();
  if (error) throw new Error(error.message);
  if (!issue) return { status: "not-found" };

  const [events, stored] = await Promise.all([
    fetchWindowEvents(client, issue.window_start, issue.window_end),
    fetchFeedback(client, issue.id),
  ]);
  return { status: "ready", review: toReview(issue, events, stored) };
};

/** What the operator chose. A field that is absent is sent as null. */
export interface FeedbackChange {
  verdict: Verdict;
  reasonKind?: ReasonKind | null;
  comment?: string | null;
}

export const setFeedback = (
  client: SupabaseClient,
  issueId: string,
  eventId: string,
  change: FeedbackChange,
) =>
  write(
    client.rpc("issue_set_feedback", {
      target_issue: issueId,
      target_event: eventId,
      new_verdict: change.verdict,
      new_reason_kind: change.reasonKind ?? null,
      new_comment: change.comment ?? null,
    }),
  );

export const clearFeedback = (client: SupabaseClient, issueId: string, eventId: string) =>
  write(client.rpc("issue_clear_feedback", { target_issue: issueId, target_event: eventId }));
