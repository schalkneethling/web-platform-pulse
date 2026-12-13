import { expect, test } from "@playwright/test";
import { anonKey, authenticatedToken, REST_URL } from "../scripts/dev-rest.ts";
import { OPERATOR_USER_ID, STRANGER_USER_ID } from "./accounts.ts";
import { connect } from "../src/store/db.ts";
import { excludeEvent, openIssue } from "../src/store/issue.ts";

// Slice H.1: the feedback functions and the operator's read policy, reached
// through the real local PostgREST with a minted token, as issue-curation-rest
// does for curation. The integration tests prove the rules; this proves
// PostgREST hands the functions the token's claims and the call shapes work.
//
// Serial, because the tests share one published issue and clean it up at the end.
test.describe.configure({ mode: "serial" });

let issueId = "";
let itemId = "";
let leftOutId = "";

test.beforeAll(async () => {
  const sql = connect();
  try {
    // The window ends a minute ahead so every event the global setup ingested
    // (stamped with the real clock) falls inside it.
    issueId = (await openIssue(sql, new Date(Date.now() + 60_000))).issueId;
    const events = await sql<{ id: string }[]>`
      select event_id as id from issue_item where issue_id = ${issueId} order by position limit 2
    `;
    expect(events.length, "the seed has two events to work with").toBe(2);
    itemId = events[0]!.id;
    leftOutId = events[1]!.id;
    await excludeEvent(sql, issueId, leftOutId);
    // Feedback needs a published issue; publishing here skips the email send
    // because this test is about the database.
    await sql`update issue set status = 'published', published_at = now() where id = ${issueId}`;
  } finally {
    await sql.end();
  }
});

test.afterAll(async () => {
  const sql = connect();
  try {
    // Cascades to the feedback rows.
    await sql`delete from issue where id = ${issueId}`;
  } finally {
    await sql.end();
  }
});

const headers = (token: string) => ({ Authorization: `Bearer ${token}` });

const setFeedback = (
  token: string,
  data: {
    target_event: string;
    new_verdict: string;
    new_reason_kind: string | null;
    new_comment: string | null;
  },
) => ({
  headers: headers(token),
  data: { target_issue: issueId, ...data },
});

test("the operator's token gives, reads, changes and clears feedback through PostgREST", async ({
  request,
}) => {
  const operator = authenticatedToken(OPERATOR_USER_ID);

  const up = await request.post(
    `${REST_URL}/rpc/issue_set_feedback`,
    setFeedback(operator, {
      target_event: itemId,
      new_verdict: "up",
      new_reason_kind: null,
      new_comment: "  Useful \n",
    }),
  );
  expect(up.ok()).toBe(true);
  const missed = await request.post(
    `${REST_URL}/rpc/issue_set_feedback`,
    setFeedback(operator, {
      target_event: leftOutId,
      new_verdict: "missed",
      new_reason_kind: null,
      new_comment: null,
    }),
  );
  expect(missed.ok()).toBe(true);

  const rows = await request.get(
    `${REST_URL}/issue_feedback?select=event_id,verdict,reason_kind,comment&order=verdict`,
    { headers: headers(operator) },
  );
  expect(await rows.json()).toEqual([
    { event_id: leftOutId, verdict: "missed", reason_kind: null, comment: null },
    { event_id: itemId, verdict: "up", reason_kind: null, comment: "Useful" },
  ]);

  // The operator also reads the published issue, which migration 10's policies allow.
  const issues = await request.get(`${REST_URL}/issue?select=status`, {
    headers: headers(operator),
  });
  expect(await issues.json()).toEqual([{ status: "published" }]);

  const down = await request.post(
    `${REST_URL}/rpc/issue_set_feedback`,
    setFeedback(operator, {
      target_event: itemId,
      new_verdict: "down",
      new_reason_kind: "writeup",
      new_comment: null,
    }),
  );
  expect(down.ok()).toBe(true);
  const changed = await request.get(
    `${REST_URL}/issue_feedback?select=verdict,reason_kind&event_id=eq.${itemId}`,
    {
      headers: headers(operator),
    },
  );
  expect(await changed.json()).toEqual([{ verdict: "down", reason_kind: "writeup" }]);

  const cleared = await request.post(`${REST_URL}/rpc/issue_clear_feedback`, {
    headers: headers(operator),
    data: { target_issue: issueId, target_event: itemId },
  });
  expect(cleared.ok()).toBe(true);
  const remaining = await request.get(`${REST_URL}/issue_feedback?select=event_id`, {
    headers: headers(operator),
  });
  expect(await remaining.json()).toEqual([{ event_id: leftOutId }]);
});

test("a rule the database enforces comes back as an error, not a silent write", async ({
  request,
}) => {
  const operator = authenticatedToken(OPERATOR_USER_ID);
  // `up` on an event the curator left out.
  const response = await request.post(
    `${REST_URL}/rpc/issue_set_feedback`,
    setFeedback(operator, {
      target_event: leftOutId,
      new_verdict: "up",
      new_reason_kind: null,
      new_comment: null,
    }),
  );
  expect(response.ok()).toBe(false);
  expect((await response.json()).message).toMatch(/not an included item/);
});

test("a signed-in user who is not the operator reads no feedback and is refused on both functions", async ({
  request,
}) => {
  const stranger = authenticatedToken(STRANGER_USER_ID);
  const rows = await request.get(`${REST_URL}/issue_feedback`, { headers: headers(stranger) });
  expect(await rows.json()).toEqual([]);

  const set = await request.post(
    `${REST_URL}/rpc/issue_set_feedback`,
    setFeedback(stranger, {
      target_event: itemId,
      new_verdict: "up",
      new_reason_kind: null,
      new_comment: null,
    }),
  );
  expect(set.status()).toBe(403);
  const clear = await request.post(`${REST_URL}/rpc/issue_clear_feedback`, {
    headers: headers(stranger),
    data: { target_issue: issueId, target_event: leftOutId },
  });
  expect(clear.status()).toBe(403);

  // The operator's row survived the stranger's clear.
  const operator = authenticatedToken(OPERATOR_USER_ID);
  const remaining = await request.get(`${REST_URL}/issue_feedback?select=event_id`, {
    headers: headers(operator),
  });
  expect(await remaining.json()).toEqual([{ event_id: leftOutId }]);
});

test("the public anon key can neither read feedback nor call the functions", async ({
  request,
}) => {
  const anon = anonKey();
  expect(
    (await request.get(`${REST_URL}/issue_feedback`, { headers: headers(anon) })).status(),
  ).toBe(401);
  const set = await request.post(
    `${REST_URL}/rpc/issue_set_feedback`,
    setFeedback(anon, {
      target_event: itemId,
      new_verdict: "up",
      new_reason_kind: null,
      new_comment: null,
    }),
  );
  expect(set.status()).toBe(401);
});
