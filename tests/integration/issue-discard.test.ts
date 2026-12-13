import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { runIssueDiscard } from "../../src/cli/issue.ts";
import { connect } from "../../src/store/db.ts";
import { discardDraft, getDraftIssue, openIssue } from "../../src/store/issue.ts";
import { ensureSource } from "../../src/store/store.ts";
import { daysAgo, NOW, seedEvent } from "./issue-fixtures.ts";

const sql = connect();

beforeEach(async () => {
  await sql`truncate issue, issue_item, issue_delivery, change_event, event_source, source_state restart identity cascade`;
  await ensureSource(sql, "web-features", "artifact-diff");
});

afterAll(async () => {
  await sql.end();
});

const publish = async (issueId: string): Promise<void> => {
  await sql`update issue set status = 'published', published_at = now() where id = ${issueId}`;
};

describe("discardDraft", () => {
  it("deletes the open draft with its items and leaves the events alone", async () => {
    await seedEvent(sql, "a", daysAgo(1));
    await seedEvent(sql, "b", daysAgo(2));
    await openIssue(sql, NOW);
    expect(await sql`select count(*)::int as n from issue_item`).toMatchObject([{ n: 2 }]);

    expect(await discardDraft(sql)).toEqual({ outcome: "discarded", number: 1, items: 2 });

    expect(await getDraftIssue(sql)).toBeNull();
    expect(await sql`select count(*)::int as n from issue`).toMatchObject([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from issue_item`).toMatchObject([{ n: 0 }]);
    // An issue is a selection over events; throwing one away never touches them.
    expect(await sql`select count(*)::int as n from change_event`).toMatchObject([{ n: 2 }]);
  });

  it("never touches a published issue", async () => {
    await seedEvent(sql, "a", daysAgo(1));
    const { issueId } = await openIssue(sql, NOW);
    await publish(issueId);

    expect(await discardDraft(sql)).toEqual({ outcome: "no-draft" });

    expect(await sql`select status from issue`).toMatchObject([{ status: "published" }]);
    expect(await sql`select count(*)::int as n from issue_item`).toMatchObject([{ n: 1 }]);
  });

  it("discards only the draft when a published issue exists too", async () => {
    await seedEvent(sql, "a", daysAgo(1));
    const first = await openIssue(sql, NOW);
    await publish(first.issueId);
    await seedEvent(sql, "b", new Date(NOW.getTime() + 1000));
    await openIssue(sql, new Date(NOW.getTime() + 2000));

    expect(await discardDraft(sql)).toMatchObject({ outcome: "discarded", number: 2 });

    expect(await sql`select number, status from issue`).toEqual([
      expect.objectContaining({ number: 1, status: "published" }),
    ]);
    expect(await sql`select count(*)::int as n from issue_item`).toMatchObject([{ n: 1 }]);
  });

  it("reports no draft when none is open", async () => {
    expect(await discardDraft(sql)).toEqual({ outcome: "no-draft" });
  });

  it("lets the next open reuse the number and the window of the last remaining issue", async () => {
    await seedEvent(sql, "a", daysAgo(1));
    const first = await openIssue(sql, NOW);
    await publish(first.issueId);
    const later = new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000);
    await seedEvent(sql, "b", new Date(later.getTime() - 1000));
    await openIssue(sql, later);
    await discardDraft(sql);

    const reopened = await openIssue(sql, new Date(later.getTime() + 60_000));
    expect(reopened.created).toBe(true);
    const draft = await getDraftIssue(sql);
    expect(draft).toMatchObject({ number: 2, windowStart: NOW.toISOString() });
    expect(draft!.items).toHaveLength(1);
  });
});

describe("runIssueDiscard", () => {
  const collect = async (): Promise<string[]> => {
    const lines: string[] = [];
    await runIssueDiscard(sql, (line) => lines.push(line));
    return lines;
  };

  it("says which draft it threw away and how many items it held", async () => {
    await seedEvent(sql, "a", daysAgo(1));
    await openIssue(sql, NOW);
    expect(await collect()).toEqual(["issue #1 discarded with its 1 item"]);
  });

  it("says so when there is no draft", async () => {
    expect(await collect()).toEqual(["There is no draft issue to discard."]);
  });
});
