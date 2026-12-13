import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { runIssueFeedback } from "../../src/cli/issue.ts";
import { connect } from "../../src/store/db.ts";
import {
  clearIssueFeedback,
  getDraftIssue,
  getIssue,
  includeEvent,
  listAllFeedback,
  listIssueFeedback,
  openIssue,
  setIssueFeedback,
  setItemRationale,
  annotateItem,
  excludeEvent,
} from "../../src/store/issue.ts";
import { ensureSource } from "../../src/store/store.ts";
import { DAY, daysAgo, NOW, seedEvent } from "./issue-fixtures.ts";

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

/** An issue number 1 with one pre-filled item, still a draft. */
const draftWithOneItem = async () => {
  const eventId = await seedEvent(sql, "a", daysAgo(1));
  const { issueId } = await openIssue(sql, NOW);
  return { issueId, eventId };
};

describe("setItemRationale", () => {
  it("records a trimmed rationale that getDraftIssue and getIssue both return", async () => {
    const { issueId, eventId } = await draftWithOneItem();
    expect((await getDraftIssue(sql))!.items[0]!.rationale).toBeNull();

    await setItemRationale(sql, issueId, eventId, "  Rule 2: reached Baseline this week.\n");

    expect((await getDraftIssue(sql))!.items[0]!.rationale).toBe(
      "Rule 2: reached Baseline this week.",
    );
    await publish(issueId);
    expect((await getIssue(sql, issueId))!.items[0]!.rationale).toBe(
      "Rule 2: reached Baseline this week.",
    );
  });

  it("stores a blank rationale as null, so unrecorded has one representation", async () => {
    const { issueId, eventId } = await draftWithOneItem();
    await setItemRationale(sql, issueId, eventId, "Rule 1");
    await setItemRationale(sql, issueId, eventId, " \n ");
    expect((await getDraftIssue(sql))!.items[0]!.rationale).toBeNull();
  });

  it("survives excluding and re-including the item, like the note does", async () => {
    const { issueId, eventId } = await draftWithOneItem();
    await setItemRationale(sql, issueId, eventId, "Rule 3");
    await excludeEvent(sql, issueId, eventId);
    await includeEvent(sql, issueId, eventId);
    expect((await getDraftIssue(sql))!.items[0]!.rationale).toBe("Rule 3");
  });

  it("does not disturb the note or the section", async () => {
    const { issueId, eventId } = await draftWithOneItem();
    await annotateItem(sql, issueId, eventId, "For readers", "lead");
    await setItemRationale(sql, issueId, eventId, "Rule 4");
    expect((await getDraftIssue(sql))!.items[0]).toMatchObject({
      note: "For readers",
      section: "lead",
      rationale: "Rule 4",
    });
  });

  it("refuses a published issue with the wrong-state code and writes nothing", async () => {
    const { issueId, eventId } = await draftWithOneItem();
    await publish(issueId);
    await expect(setItemRationale(sql, issueId, eventId, "Too late")).rejects.toMatchObject({
      code: "55000",
    });
    expect((await getIssue(sql, issueId))!.items[0]!.rationale).toBeNull();
  });

  it("refuses an event that is not an item of the issue", async () => {
    const { issueId } = await draftWithOneItem();
    const other = await seedEvent(sql, "other", daysAgo(30));
    await expect(setItemRationale(sql, issueId, other, "Nope")).rejects.toMatchObject({
      code: "P0002",
    });
  });

  it("refuses an issue that does not exist", async () => {
    const { eventId } = await draftWithOneItem();
    await expect(
      setItemRationale(sql, "00000000-0000-0000-0000-000000000000", eventId, "Nope"),
    ).rejects.toMatchObject({ code: "P0002" });
  });

  it("caps the rationale at 2000 characters", async () => {
    const { issueId, eventId } = await draftWithOneItem();
    await setItemRationale(sql, issueId, eventId, "x".repeat(2000));
    await expect(setItemRationale(sql, issueId, eventId, "x".repeat(2001))).rejects.toThrow(
      /issue_item_rationale_check/,
    );
  });
});

/**
 * A published issue number 1 over a window of seven days: two included items
 * (`up`, `down`) and one event the curator left out (`missed`).
 */
const publishedIssue = async () => {
  const up = await seedEvent(sql, "up", daysAgo(1), { title: "Up event", taxonomy: ["css"] });
  const down = await seedEvent(sql, "down", daysAgo(2), {
    title: "Down event",
    taxonomy: ["html", "a11y"],
  });
  const left = await seedEvent(sql, "left", daysAgo(3), { title: "Left out event" });
  const { issueId } = await openIssue(sql, NOW);
  await excludeEvent(sql, issueId, left);
  await setItemRationale(sql, issueId, up, "Rule 1");
  await annotateItem(sql, issueId, up, "Shipped everywhere", null);
  await publish(issueId);
  return { issueId, up, down, left };
};

describe("feedback reads", () => {
  it("lists each feedback row with its event, the item's rationale and note, and the vote", async () => {
    const { issueId, up, down, left } = await publishedIssue();
    await setIssueFeedback(sql, issueId, up, "up", null, null);
    await setIssueFeedback(sql, issueId, down, "down", "writeup", "Hard to follow");
    await setIssueFeedback(sql, issueId, left, "missed", null, "Should have led");

    const entries = await listIssueFeedback(sql, issueId);

    expect(entries).toEqual([
      {
        issueNumber: 1,
        eventId: up,
        eventTitle: "Up event",
        eventType: "baseline-change",
        taxonomy: ["css"],
        rationale: "Rule 1",
        note: "Shipped everywhere",
        verdict: "up",
        reasonKind: null,
        comment: null,
      },
      expect.objectContaining({
        eventId: down,
        eventTitle: "Down event",
        taxonomy: ["html", "a11y"],
        rationale: null,
        note: null,
        verdict: "down",
        reasonKind: "writeup",
        comment: "Hard to follow",
      }),
      // A missed event was not an included item, so it carries no rationale or note.
      expect.objectContaining({
        eventId: left,
        eventTitle: "Left out event",
        rationale: null,
        note: null,
        verdict: "missed",
        reasonKind: null,
        comment: "Should have led",
      }),
    ]);
  });

  it("returns nothing for an issue with no feedback", async () => {
    const { issueId } = await publishedIssue();
    expect(await listIssueFeedback(sql, issueId)).toEqual([]);
    expect(await listAllFeedback(sql)).toEqual([]);
  });

  it("lists feedback across published issues, newest issue first", async () => {
    const first = await publishedIssue();
    await setIssueFeedback(sql, first.issueId, first.up, "up", null, null);

    const later = new Date(NOW.getTime() + 7 * DAY);
    const newer = await seedEvent(sql, "newer", new Date(later.getTime() - DAY), {
      title: "Newer event",
    });
    const second = await openIssue(sql, later);
    await publish(second.issueId);
    await setIssueFeedback(sql, second.issueId, newer, "down", "item", null);

    const all = await listAllFeedback(sql);
    expect(all.map((entry) => [entry.issueNumber, entry.eventTitle, entry.verdict])).toEqual([
      [2, "Newer event", "down"],
      [1, "Up event", "up"],
    ]);
    expect(all[0]).toMatchObject({ reasonKind: "item" });
  });

  it("withdraws a vote with clear, and drops feedback together with its issue", async () => {
    const { issueId, up } = await publishedIssue();
    await setIssueFeedback(sql, issueId, up, "up", null, null);
    await clearIssueFeedback(sql, issueId, up);
    expect(await listAllFeedback(sql)).toEqual([]);

    await setIssueFeedback(sql, issueId, up, "up", null, null);
    await sql`delete from issue where id = ${issueId}`;
    expect(await sql`select count(*)::int as n from issue_feedback`).toMatchObject([{ n: 0 }]);
  });
});

describe("runIssueFeedback", () => {
  const collect = async (): Promise<string[]> => {
    const lines: string[] = [];
    await runIssueFeedback(sql, (line) => lines.push(line));
    return lines;
  };

  it("says so when no feedback has been given", async () => {
    expect(await collect()).toEqual(["No feedback has been given on any published issue."]);
  });

  it("prints one block per issue, newest first, with the vote, reason, comment and rationale", async () => {
    const { issueId, up, down, left } = await publishedIssue();
    await setIssueFeedback(sql, issueId, up, "up", null, null);
    await setIssueFeedback(sql, issueId, down, "down", "item", "Not for this audience");
    await setIssueFeedback(sql, issueId, left, "missed", null, null);

    const lines = await collect();
    expect(lines[0]).toBe("issue #1: 1 up, 1 down, 1 missed");
    expect(lines.slice(1)).toEqual([
      "  up      Up event [baseline-change; css]",
      "          rationale: Rule 1",
      "          note: Shipped everywhere",
      "  down    Down event [baseline-change; html, a11y]",
      "          reason: item should not have been in the issue",
      '          comment: "Not for this audience"',
      "  missed  Left out event [baseline-change; css]",
    ]);
  });
});
