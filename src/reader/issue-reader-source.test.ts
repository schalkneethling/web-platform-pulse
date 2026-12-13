import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vite-plus/test";
import type { ChangeEventRow } from "./digest-source.ts";
import {
  clearFeedback,
  fetchReview,
  setFeedback,
  toReview,
  type FeedbackRow,
  type ReviewIssueRow,
} from "./issue-reader-source.ts";

const eventRow = (id: string, overrides: Record<string, unknown> = {}): ChangeEventRow =>
  ({
    id,
    type: "baseline-change",
    subject: { kind: "feature", id },
    title: `Title ${id}`,
    before: null,
    after: null,
    occurred_at: null,
    first_observed_at: "2026-06-05T12:00:00+00:00",
    last_updated_at: "2026-06-05T12:00:00+00:00",
    significance: 0.5,
    taxonomy: ["css"],
    dedupe_key: `k:${id}`,
    correlation_key: `c:${id}`,
    event_source: [
      {
        source_id: "web-features",
        url: `https://example.com/${id}`,
        title: id,
        observed_at: "2026-06-05T12:00:00+00:00",
        raw_ref: null,
      },
    ],
    ...overrides,
  }) as ChangeEventRow;

const itemRow = (
  id: string,
  overrides: Partial<ReviewIssueRow["issue_item"][number]> = {},
): ReviewIssueRow["issue_item"][number] => ({
  event_id: id,
  position: 1,
  section: "shipped",
  note: null,
  rationale: null,
  included: true,
  change_event: eventRow(id),
  ...overrides,
});

const issueRow = (overrides: Partial<ReviewIssueRow> = {}): ReviewIssueRow => ({
  id: "i1",
  number: 3,
  title: "Anchors",
  intro: "Hello",
  window_start: "2026-06-03T00:00:00+00:00",
  window_end: "2026-06-10T00:00:00+00:00",
  issue_item: [],
  ...overrides,
});

describe("toReview", () => {
  it("groups included items by section in the email's order, each by position", () => {
    const review = toReview(
      issueRow({
        issue_item: [
          itemRow("s2", { position: 4, section: "shipped" }),
          itemRow("v1", { position: 2, section: "voices" }),
          itemRow("l1", { position: 3, section: "lead" }),
          itemRow("s1", { position: 1, section: "shipped" }),
        ],
      }),
      [],
      [],
    );
    expect(review.sections.map((g) => [g.section, g.items.map((i) => i.eventId)])).toEqual([
      ["lead", ["l1"]],
      ["shipped", ["s1", "s2"]],
      ["voices", ["v1"]],
    ]);
    expect(review.itemCount).toBe(4);
  });

  it("leaves out excluded items, and an embed that came back empty", () => {
    const review = toReview(
      issueRow({
        issue_item: [
          itemRow("in"),
          itemRow("out", { included: false }),
          itemRow("hole", { change_event: null }),
        ],
      }),
      [],
      [],
    );
    expect(review.sections.flatMap((g) => g.items.map((i) => i.eventId))).toEqual(["in"]);
    expect(review.itemCount).toBe(1);
  });

  it("shows the title, a safe link, the source name and the note", () => {
    const review = toReview(
      issueRow({
        issue_item: [
          itemRow("a", { note: "Why it matters." }),
          itemRow("b", {
            position: 2,
            change_event: eventRow("b", {
              event_source: [
                {
                  source_id: "x",
                  url: "javascript:alert(1)",
                  title: "x",
                  observed_at: "2026-06-05T12:00:00+00:00",
                  raw_ref: null,
                },
              ],
            }),
          }),
        ],
      }),
      [],
      [],
    );
    const [a, b] = review.sections[0]!.items;
    expect(a).toMatchObject({
      title: "Title a",
      href: "https://example.com/a",
      source: "example.com",
      note: "Why it matters.",
    });
    // A rejected URL leaves the title as text, and a URL with no host has no source name.
    expect(b).toMatchObject({ href: null, source: null, note: "" });
  });

  it("carries why the curator picked an item, and an empty string when none was recorded", () => {
    const review = toReview(
      issueRow({
        issue_item: [
          itemRow("a", { rationale: "It changes how anchors are positioned." }),
          itemRow("b", { position: 2 }),
        ],
      }),
      [],
      [],
    );
    const [a, b] = review.sections[0]!.items;
    expect(a!.rationale).toBe("It changes how anchors are positioned.");
    expect(b!.rationale).toBe("");
  });

  it("normalises the window to UTC instants", () => {
    const review = toReview(issueRow(), [], []);
    expect(review).toMatchObject({
      id: "i1",
      number: 3,
      title: "Anchors",
      intro: "Hello",
      windowStart: "2026-06-03T00:00:00.000Z",
      windowEnd: "2026-06-10T00:00:00.000Z",
    });
  });

  it("lists the window's events that are not included items, most significant first", () => {
    const review = toReview(
      issueRow({ issue_item: [itemRow("in"), itemRow("out", { included: false })] }),
      [
        eventRow("in"),
        eventRow("low", { significance: 0.1 }),
        eventRow("out", { significance: 0.9 }),
        eventRow("tie-b", { significance: 0.5, title: "B" }),
        eventRow("tie-a", { significance: 0.5, title: "A" }),
      ],
      [],
    );
    expect(review.notIncluded.map((e) => e.eventId)).toEqual(["out", "tie-a", "tie-b", "low"]);
  });

  it("attaches stored feedback to the item or event it is about", () => {
    const feedback: FeedbackRow[] = [
      { event_id: "in", verdict: "down", reason_kind: "writeup", comment: "Too vague" },
      { event_id: "out", verdict: "missed", reason_kind: null, comment: null },
    ];
    const review = toReview(
      issueRow({ issue_item: [itemRow("in")] }),
      [eventRow("in"), eventRow("out"), eventRow("quiet")],
      feedback,
    );
    expect(review.sections[0]!.items[0]!.feedback).toEqual({
      verdict: "down",
      reasonKind: "writeup",
      comment: "Too vague",
    });
    const byId = Object.fromEntries(review.notIncluded.map((e) => [e.eventId, e.feedback]));
    expect(byId).toEqual({
      out: { verdict: "missed", reasonKind: null, comment: "" },
      quiet: null,
    });
  });

  it("ignores a verdict that does not fit what it is attached to", () => {
    // The database refuses these, so this guards the page against a row it
    // could not have written itself.
    const review = toReview(
      issueRow({ issue_item: [itemRow("in")] }),
      [eventRow("in"), eventRow("out")],
      [
        { event_id: "in", verdict: "missed", reason_kind: null, comment: null },
        { event_id: "out", verdict: "up", reason_kind: null, comment: null },
      ],
    );
    expect(review.sections[0]!.items[0]!.feedback).toBeNull();
    expect(review.notIncluded[0]!.feedback).toBeNull();
  });
});

interface Call {
  table: string;
  steps: [string, unknown[]][];
}

interface FakeOptions {
  session?: boolean;
  operator?: boolean | { message: string };
  issue?: ReviewIssueRow | null;
  issueError?: { message: string };
  events?: ChangeEventRow[];
  eventPages?: ChangeEventRow[][];
  feedback?: FeedbackRow[];
  feedbackPages?: FeedbackRow[][];
  feedbackError?: { message: string };
  rpcError?: { code: string; message: string } | "throw";
}

const chain = (call: Call, result: () => unknown) => {
  const builder: Record<string, unknown> = {};
  for (const name of ["select", "eq", "gte", "lt", "order", "range"]) {
    builder[name] = (...args: unknown[]) => {
      call.steps.push([name, args]);
      return builder;
    };
  }
  builder.maybeSingle = () => {
    call.steps.push(["maybeSingle", []]);
    return Promise.resolve(result());
  };
  builder.overrideTypes = () => {
    call.steps.push(["overrideTypes", []]);
    return Promise.resolve(result());
  };
  return builder;
};

const fakeClient = (options: FakeOptions = {}) => {
  const calls: Call[] = [];
  const rpcs: { name: string; args: unknown }[] = [];
  let page = 0;
  let feedbackPage = 0;
  const client = {
    auth: {
      getSession: () =>
        Promise.resolve({
          data: {
            session: options.session === false ? null : { user: { id: "user-1" } },
          },
        }),
    },
    from: (table: string) => {
      const call: Call = { table, steps: [] };
      calls.push(call);
      return chain(call, () => {
        if (table === "issue") {
          return { data: options.issue ?? null, error: options.issueError ?? null };
        }
        if (table === "issue_feedback") {
          const data = options.feedbackPages
            ? (options.feedbackPages[feedbackPage++] ?? [])
            : (options.feedback ?? []);
          return { data, error: options.feedbackError ?? null };
        }
        if (options.eventPages) return { data: options.eventPages[page++] ?? [], error: null };
        return { data: options.events ?? [], error: null };
      });
    },
    rpc: (name: string, args: unknown) => {
      rpcs.push({ name, args });
      if (options.rpcError === "throw") return Promise.reject(new Error("offline"));
      if (name === "is_operator_request") {
        const operator = options.operator ?? true;
        return Promise.resolve(
          typeof operator === "object"
            ? { data: null, error: operator }
            : { data: operator, error: null },
        );
      }
      return Promise.resolve({ data: null, error: options.rpcError ?? null });
    },
  };
  return { client: client as unknown as SupabaseClient, calls, rpcs };
};

describe("fetchReview", () => {
  it("reports signed out without asking the database anything", async () => {
    const { client, calls, rpcs } = fakeClient({ session: false });
    expect(await fetchReview(client, 3)).toEqual({ status: "signed-out" });
    expect(calls).toEqual([]);
    expect(rpcs).toEqual([]);
  });

  it("asks the database whether the account is the operator and reads nothing for a stranger", async () => {
    const { client, calls } = fakeClient({ operator: false, issue: issueRow() });
    expect(await fetchReview(client, 3)).toEqual({ status: "not-operator" });
    expect(calls).toEqual([]);
  });

  it("surfaces an error from the operator check instead of guessing", async () => {
    const { client } = fakeClient({ operator: { message: "boom" } });
    await expect(fetchReview(client, 3)).rejects.toThrow(/boom/);
  });

  it("asks for the published issue with that number, and reports not found when there is none", async () => {
    const { client, calls } = fakeClient({ issue: null });
    expect(await fetchReview(client, 9)).toEqual({ status: "not-found" });
    expect(calls.map((c) => c.table)).toEqual(["issue"]);
    expect(calls[0]!.steps).toContainEqual(["eq", ["number", 9]]);
    // The rationale is read with the items, or the page could not show it.
    expect(JSON.stringify(calls[0]!.steps)).toMatch(/issue_item \([^)]*rationale/);
    expect(calls[0]!.steps).toContainEqual(["eq", ["status", "published"]]);
  });

  it("surfaces a failed issue read instead of reporting not found", async () => {
    const { client } = fakeClient({ issueError: { message: "outage" } });
    await expect(fetchReview(client, 3)).rejects.toThrow(/outage/);
  });

  it("reads the window's events over the half-open window and the issue's feedback", async () => {
    const { client, calls } = fakeClient({
      issue: issueRow({ issue_item: [itemRow("a")] }),
      events: [eventRow("a"), eventRow("b")],
      feedback: [{ event_id: "a", verdict: "up", reason_kind: null, comment: null }],
    });
    const result = await fetchReview(client, 3);

    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.review.sections[0]!.items[0]!.feedback?.verdict).toBe("up");
    expect(result.review.notIncluded.map((e) => e.eventId)).toEqual(["b"]);

    const events = calls.find((c) => c.table === "change_event")!;
    expect(events.steps).toContainEqual([
      "gte",
      ["first_observed_at", "2026-06-03T00:00:00+00:00"],
    ]);
    expect(events.steps).toContainEqual(["lt", ["first_observed_at", "2026-06-10T00:00:00+00:00"]]);
    const feedback = calls.find((c) => c.table === "issue_feedback")!;
    expect(feedback.steps).toContainEqual(["eq", ["issue_id", "i1"]]);
  });

  it("reads feedback a page at a time, so a window past the API's row limit is not cut short", async () => {
    // PostgREST returns at most 1000 rows a request and says nothing when it
    // stops there. One row per event can pass that in a large window.
    const rows = (from: number, count: number): FeedbackRow[] =>
      Array.from({ length: count }, (_, index) => ({
        event_id: `e${from + index}`,
        verdict: "missed",
        reason_kind: null,
        comment: null,
      }));
    const { client, calls } = fakeClient({
      issue: issueRow(),
      feedbackPages: [rows(0, 1000), rows(1000, 2)],
    });
    const result = await fetchReview(client, 3);

    expect(result.status).toBe("ready");
    const reads = calls.filter((c) => c.table === "issue_feedback");
    expect(reads.map((c) => c.steps.find(([name]) => name === "range")![1])).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    // A stable order is what makes consecutive ranges disjoint.
    expect(reads[0]!.steps).toContainEqual(["order", ["event_id"]]);
    expect(reads[0]!.steps).toContainEqual(["eq", ["issue_id", "i1"]]);
  });

  it("surfaces a failed feedback read, because showing no votes for an outage would invite voting twice", async () => {
    const { client } = fakeClient({
      issue: issueRow(),
      feedbackError: { message: "feedback outage" },
    });
    await expect(fetchReview(client, 3)).rejects.toThrow(/feedback outage/);
  });
});

describe("feedback writes", () => {
  it("sets a verdict through issue_set_feedback, sending null for what is absent", async () => {
    const { client, rpcs } = fakeClient();
    expect(await setFeedback(client, "i1", "e1", { verdict: "up" })).toEqual({ ok: true });
    expect(
      await setFeedback(client, "i1", "e1", {
        verdict: "down",
        reasonKind: "item",
        comment: "Not for me",
      }),
    ).toEqual({ ok: true });
    expect(rpcs).toEqual([
      {
        name: "issue_set_feedback",
        args: {
          target_issue: "i1",
          target_event: "e1",
          new_verdict: "up",
          new_reason_kind: null,
          new_comment: null,
        },
      },
      {
        name: "issue_set_feedback",
        args: {
          target_issue: "i1",
          target_event: "e1",
          new_verdict: "down",
          new_reason_kind: "item",
          new_comment: "Not for me",
        },
      },
    ]);
  });

  it("withdraws a verdict through issue_clear_feedback", async () => {
    const { client, rpcs } = fakeClient();
    expect(await clearFeedback(client, "i1", "e1")).toEqual({ ok: true });
    expect(rpcs).toEqual([
      { name: "issue_clear_feedback", args: { target_issue: "i1", target_event: "e1" } },
    ]);
  });

  it("reports a failure as a result, and a thrown network failure the same way", async () => {
    const denied = fakeClient({ rpcError: { code: "42501", message: "only the operator" } });
    expect(await setFeedback(denied.client, "i1", "e1", { verdict: "up" })).toEqual({
      ok: false,
      reason: "not-operator",
      message: "only the operator",
    });
    const offline = fakeClient({ rpcError: "throw" });
    expect(await clearFeedback(offline.client, "i1", "e1")).toMatchObject({
      ok: false,
      reason: "failed",
    });
  });
});
