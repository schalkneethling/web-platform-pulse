import { expect, test, type Locator, type Page } from "@playwright/test";
import { OPERATOR_USER_ID, STRANGER_USER_ID } from "./accounts.ts";
import { signedInPage } from "./curate-session.ts";
import type { CandidateEvent } from "../src/core/types.ts";
import { connect } from "../src/store/db.ts";
import {
  annotateItem,
  excludeEvent,
  includeEvent,
  openIssue,
  publishDraft,
  setHeading,
  setItemRationale,
} from "../src/store/issue.ts";
import { ingestCandidates } from "../src/store/store.ts";

// Slice H.2: the operator's gated issue page through the real reader, real
// PostgREST and the real migration 12 functions.
//
// The weekly issue allows one draft at a time, so this file runs after the
// curate project (see playwright.config.ts), opens its own draft from events
// it seeds, publishes it, and deletes it when it finishes. Its window starts
// where curate's issue ended, so only these events fall inside it.
test.describe.configure({ mode: "serial" });

const sql = connect();

const EVENTS = 70;
const ITEMS = 7;
const eventTitle = (index: number): string => `Reader event ${String(index).padStart(2, "0")}`;

const candidate = (index: number): CandidateEvent => ({
  type: "editorial",
  subject: { kind: "post", source: "e2e", url: `https://reader.example.com/${index}` },
  title: eventTitle(index),
  before: null,
  after: { title: eventTitle(index) },
  occurredAt: null,
  taxonomy: ["voices"],
  dedupeKey: `e2e:reader:${index}`,
  correlationKey: `e2e:reader:${index}`,
  provenance: [
    {
      sourceId: "web-features",
      url: `https://reader.example.com/${index}`,
      title: eventTitle(index),
      observedAt: new Date().toISOString(),
    },
  ],
});

const ISSUE_TITLE = "A reader week";
const NOTE = "This is why the lead matters.";
const RATIONALE = "The curator picked it because it changes how anchors are positioned.";
const SECTION_PLAN = ["lead", "shipped", "shipped", "watch", "watch", "voices", "voices"] as const;

let issueId = "";
let issueNumber = 0;
/** Included items in position order, then the events the curator left out. */
let included: { id: string; title: string }[] = [];
let notIncludedCount = 0;

test.beforeAll(async () => {
  await ingestCandidates(
    sql,
    Array.from({ length: EVENTS }, (_, index) => candidate(index + 1)),
  );
  // curate's issue ended a minute after the clock read when it opened, and this
  // window starts there. The seeded events are therefore dated inside this
  // window explicitly, rather than by the clock at ingest, which can still
  // fall before that start when curate finishes quickly.
  const windowEnd = new Date(Date.now() + 3 * 60_000);
  await sql`
    update change_event set first_observed_at = ${new Date(windowEnd.getTime() - 30_000)}
    where dedupe_key like 'e2e:reader:%'
  `;
  issueId = (await openIssue(sql, windowEnd)).issueId;
  // The pre-fill takes the highest-ranked events, which depend on what else
  // the database holds, so it is cleared and the seven items are chosen by
  // title. The rest of the window, the pre-fill included, is left out.
  const prefilled = await sql<{ event_id: string }[]>`
    select event_id from issue_item where issue_id = ${issueId}
  `;
  for (const { event_id } of prefilled) await excludeEvent(sql, issueId, event_id);
  const chosen = await sql<{ id: string }[]>`
    select id from change_event where title = any(${Array.from({ length: ITEMS }, (_, i) => eventTitle(i + 1))})
  `;
  expect(chosen).toHaveLength(ITEMS);
  for (const { id } of chosen) await includeEvent(sql, issueId, id);
  const items = await sql<{ id: string; title: string }[]>`
    select e.id, e.title from issue_item i
    join change_event e on e.id = i.event_id
    where i.issue_id = ${issueId} and i.included order by i.position
  `;
  expect(items).toHaveLength(ITEMS);
  for (const [index, item] of items.entries()) {
    await annotateItem(sql, issueId, item.id, index === 0 ? NOTE : null, SECTION_PLAN[index]!);
  }
  // Only the lead has a rationale; the curator writes it through this connection.
  await setItemRationale(sql, issueId, items[0]!.id, RATIONALE);
  included = items;
  const [issue] = await sql<{ number: number; events: number }[]>`
    select number, (
      select count(*)::int from change_event
      where first_observed_at >= window_start and first_observed_at < window_end
    ) as events
    from issue where id = ${issueId}
  `;
  issueNumber = issue!.number;
  notIncludedCount = issue!.events - ITEMS;
  expect(notIncludedCount, "more events than one page, so paging is exercised").toBeGreaterThan(50);
});

test.afterAll(async () => {
  // Cascades to the items and the feedback.
  await sql`delete from issue where id = ${issueId}`;
  await sql.end();
});

// ---------------------------------------------------------------------------
// Locators and database reads.

const itemOf = (page: Page, title: string): Locator =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
const useful = (item: Locator) => item.getByRole("button", { name: "Useful", exact: true });
const notUseful = (item: Locator) => item.getByRole("button", { name: "Not useful", exact: true });
const missedButton = (item: Locator) =>
  item.getByRole("button", { name: "Should have been included", exact: true });
const statusOf = (item: Locator) => item.getByRole("status");
const reasonField = (item: Locator) => item.getByLabel("Why was this not useful?");
const missedField = (item: Locator) => item.getByLabel("Why should this have been included?");
const summary = (page: Page, rated: number) =>
  page.getByText(`You have rated ${rated} of ${ITEMS} items.`);

const notIncludedSection = (page: Page) =>
  page.getByRole("region", { name: "Not included this week" });

interface StoredFeedback {
  verdict: string;
  reason_kind: string | null;
  comment: string | null;
}

const storedFeedback = async (eventId: string): Promise<StoredFeedback | null> => {
  const rows = await sql<StoredFeedback[]>`
    select verdict, reason_kind, comment from issue_feedback
    where issue_id = ${issueId} and event_id = ${eventId}
  `;
  return rows[0] ?? null;
};

const operatorPage = async (browser: Parameters<typeof signedInPage>[0], path?: string) => {
  const signedIn = await signedInPage(browser, OPERATOR_USER_ID);
  await signedIn.page.goto(path ?? `/issues/${issueNumber}`);
  return signedIn;
};

const openPage = async (browser: Parameters<typeof signedInPage>[0]) => {
  const signedIn = await operatorPage(browser);
  await expect(signedIn.page.getByRole("heading", { level: 2, name: /^Issue #/ })).toBeVisible();
  await expect(
    signedIn.page.getByRole("heading", { name: ISSUE_TITLE, exact: false }),
  ).toBeVisible();
  return signedIn;
};

// ---------------------------------------------------------------------------

test("a path that names no issue says not found and reads nothing", async ({ page }) => {
  const rest: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/rest/v1/")) rest.push(request.url());
  });
  for (const path of ["/issues/abc", "/issues", "/issues/", "/issues/1/extra"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
    await expect(page.getByText("There is no issue at this address.")).toBeVisible();
  }
  expect(rest).toEqual([]);
});

test("the operator is not shown a draft, and is told the same as for a missing issue", async ({
  browser,
}) => {
  const { context, page } = await operatorPage(browser);
  await expect(
    page.getByText(`Issue #${issueNumber} was not found, or it has not been published yet.`),
  ).toBeVisible();
  await expect(page.getByText("Reader event")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Useful", exact: true })).toHaveCount(0);
  await context.close();
});

test.describe("once the issue is published", () => {
  test.beforeAll(async () => {
    await setHeading(sql, issueId, ISSUE_TITLE, "A first paragraph.\n\nA second paragraph.");
    const result = await publishDraft(sql);
    expect(result).toMatchObject({ outcome: "published", id: issueId });
  });

  test("signed out, the page offers sign-in and shows no issue data", async ({ page }) => {
    await page.goto(`/issues/${issueNumber}`);

    await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
    await expect(page.getByText("Reader event")).toHaveCount(0);
    await expect(page.getByText(ISSUE_TITLE)).toHaveCount(0);
    await expect(page.getByText(NOTE)).toHaveCount(0);
  });

  test("sign-in remembers the issue path and still returns to /curate", async ({ page }) => {
    // The auth server does not exist in the test environment, so the browser's
    // trip to it is answered here, and the request it made is read.
    let authorizeUrl = "";
    await page.route("**/auth/v1/authorize**", (route) => {
      authorizeUrl = route.request().url();
      return route.fulfill({ contentType: "text/html", body: "<p>Google</p>" });
    });
    await page.goto(`/issues/${issueNumber}`);
    await page.getByRole("button", { name: "Sign in with Google" }).click();
    await expect(page.getByText("Google", { exact: true })).toBeVisible();

    expect(new URL(authorizeUrl).searchParams.get("redirect_to")).toBe(
      `${new URL(page.url()).origin}/curate`,
    );
    // The same origin, so the entry the issue page left is readable here.
    expect(await page.evaluate(() => sessionStorage.getItem("pulse-return-path"))).toBe(
      `/issues/${issueNumber}`,
    );
  });

  test("a signed-in account that is not the operator sees no issue data", async ({ browser }) => {
    const { context, page } = await signedInPage(browser, STRANGER_USER_ID, "stranger@example.com");
    await page.goto(`/issues/${issueNumber}`);

    await expect(page.getByText("This account is not the operator.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(page.getByText("Reader event")).toHaveCount(0);
    await expect(page.getByText(ISSUE_TITLE)).toHaveCount(0);
    await context.close();
  });

  test("the operator is told a number that does not exist was not found", async ({ browser }) => {
    const { context, page } = await operatorPage(browser, "/issues/9999");
    await expect(
      page.getByText("Issue #9999 was not found, or it has not been published yet."),
    ).toBeVisible();
    await context.close();
  });

  test("the operator reads the issue grouped by section, with notes, links and the dates it covers", async ({
    browser,
  }) => {
    const { context, page, authRequests } = await openPage(browser);

    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    const article = page.getByRole("article");
    await expect(article.getByRole("heading", { level: 2 })).toHaveText(
      `Issue #${issueNumber}: ${ISSUE_TITLE}`,
    );
    // The tagline and the dates are one sentence, said once on the page.
    await expect(article.locator(".issue__standfirst")).toHaveText(
      /^What changed across the web platform between \d{1,2} \w+ \d{4} and \d{1,2} \w+ \d{4}\.$/,
    );
    await expect(page.getByText("What changed across the web platform")).toHaveCount(1);
    await expect(article.getByText("A first paragraph.")).toBeVisible();
    await expect(article.getByText("A second paragraph.")).toBeVisible();
    await expect(summary(page, 0)).toBeVisible();

    await expect(article.getByRole("heading", { level: 3 })).toHaveText([
      "Lead",
      "Shipped",
      "Worth watching",
      "Voices",
      "Not included this week",
    ]);
    // Items by position inside each section; the events left out follow.
    expect(
      (await article.getByRole("heading", { level: 4 }).allTextContents()).slice(0, ITEMS),
    ).toEqual(included.map((item) => item.title));

    const lead = itemOf(page, included[0]!.title);
    await expect(lead.getByText(NOTE)).toBeVisible();
    await expect(lead.getByRole("link", { name: included[0]!.title })).toHaveAttribute(
      "href",
      /^https:\/\/reader\.example\.com\/\d+$/,
    );
    await expect(lead.getByText("reader.example.com")).toBeVisible();
    // Only the first item has a note.
    await expect(page.getByText(NOTE)).toHaveCount(1);
    // The rationale sits under the note with a label, and only where one was recorded.
    await expect(lead.getByText("Why this was picked:")).toBeVisible();
    await expect(lead.getByText(RATIONALE)).toBeVisible();
    await expect(page.getByText("Why this was picked:")).toHaveCount(1);
    expect(authRequests).toEqual([]);
    await context.close();
  });

  test("Useful saves at once and survives a reload", async ({ browser }) => {
    const { context, page } = await openPage(browser);
    const item = itemOf(page, included[1]!.title);

    await expect(useful(item)).toHaveAttribute("aria-pressed", "false");
    await useful(item).click();
    await expect(useful(item)).toHaveAttribute("aria-pressed", "true");
    await expect(notUseful(item)).toHaveAttribute("aria-pressed", "false");
    await expect(statusOf(item)).toHaveText("Saved.");
    await expect(summary(page, 1)).toBeVisible();
    expect(await storedFeedback(included[1]!.id)).toEqual({
      verdict: "up",
      reason_kind: null,
      comment: null,
    });
    // No reason fields for a "Useful".
    await expect(item.getByRole("textbox")).toHaveCount(0);
    await expect(item.getByRole("radio")).toHaveCount(0);

    await page.reload();
    await expect(useful(itemOf(page, included[1]!.title))).toHaveAttribute("aria-pressed", "true");
    await expect(summary(page, 1)).toBeVisible();
    await context.close();
  });

  test("Not useful reveals the reason fields, saves them, and they survive a reload", async ({
    browser,
  }) => {
    const { context, page } = await openPage(browser);
    const item = itemOf(page, included[2]!.title);

    await expect(item.getByRole("radio")).toHaveCount(0);
    await notUseful(item).click();
    await expect(notUseful(item)).toHaveAttribute("aria-pressed", "true");
    await expect(statusOf(item)).toHaveText("Saved.");
    // Neither reason is chosen for the person, and both are optional.
    await expect(item.getByRole("radio")).toHaveCount(2);
    await expect(item.getByRole("radio", { checked: true })).toHaveCount(0);
    expect(await storedFeedback(included[2]!.id)).toEqual({
      verdict: "down",
      reason_kind: null,
      comment: null,
    });

    await item.getByRole("radio", { name: "The write-up was not useful" }).check();
    await expect
      .poll(() => storedFeedback(included[2]!.id).then((f) => f?.reason_kind))
      .toBe("writeup");
    await reasonField(item).fill("  Too vague to act on.  ");
    await reasonField(item).blur();
    await expect(statusOf(item)).toHaveText("Saved.");
    expect(await storedFeedback(included[2]!.id)).toEqual({
      verdict: "down",
      reason_kind: "writeup",
      comment: "Too vague to act on.",
    });
    await expect(summary(page, 2)).toBeVisible();

    await page.reload();
    const again = itemOf(page, included[2]!.title);
    await expect(notUseful(again)).toHaveAttribute("aria-pressed", "true");
    await expect(again.getByRole("radio", { name: "The write-up was not useful" })).toBeChecked();
    await expect(reasonField(again)).toHaveValue("Too vague to act on.");
    await context.close();
  });

  test("pressing the pressed button again withdraws the vote", async ({ browser }) => {
    const { context, page } = await openPage(browser);
    const item = itemOf(page, included[1]!.title);
    await expect(useful(item)).toHaveAttribute("aria-pressed", "true");

    await useful(item).click();
    await expect(useful(item)).toHaveAttribute("aria-pressed", "false");
    await expect(statusOf(item)).toHaveText("Saved.");
    expect(await storedFeedback(included[1]!.id)).toBeNull();
    await expect(summary(page, 1)).toBeVisible();

    // Withdrawing a "Not useful" takes the reason fields with it.
    const down = itemOf(page, included[2]!.title);
    await notUseful(down).click();
    await expect(down.getByRole("radio")).toHaveCount(0);
    await expect(reasonField(down)).toHaveCount(0);
    await expect(statusOf(down)).toHaveText("Saved.");
    expect(await storedFeedback(included[2]!.id)).toBeNull();
    await expect(summary(page, 0)).toBeVisible();
    await context.close();
  });

  test("switching from Not useful to Useful drops the reason and the comment", async ({
    browser,
  }) => {
    const { context, page } = await openPage(browser);
    const item = itemOf(page, included[3]!.title);

    await notUseful(item).click();
    await item.getByRole("radio", { name: "The item should not have been included" }).check();
    await reasonField(item).fill("Not for this audience.");
    await reasonField(item).blur();
    await expect(statusOf(item)).toHaveText("Saved.");
    expect(await storedFeedback(included[3]!.id)).toEqual({
      verdict: "down",
      reason_kind: "item",
      comment: "Not for this audience.",
    });

    await useful(item).click();
    await expect(useful(item)).toHaveAttribute("aria-pressed", "true");
    await expect(reasonField(item)).toHaveCount(0);
    await expect
      .poll(() => storedFeedback(included[3]!.id))
      .toEqual({
        verdict: "up",
        reason_kind: null,
        comment: null,
      });

    // Going back to "Not useful" starts with nothing chosen.
    await notUseful(item).click();
    await expect(item.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(reasonField(item)).toHaveValue("");
    await expect.poll(() => storedFeedback(included[3]!.id).then((f) => f?.verdict)).toBe("down");
    await notUseful(item).click();
    await expect.poll(() => storedFeedback(included[3]!.id)).toBeNull();
    await context.close();
  });

  test("Should have been included saves a reason on an event that was left out, and survives a reload", async ({
    browser,
  }) => {
    const { context, page } = await openPage(browser);
    const first = notIncludedSection(page).getByRole("listitem").first();
    const title = (await first.getByRole("heading").textContent())!;
    const [event] = await sql<{ id: string }[]>`select id from change_event where title = ${title}`;

    await expect(missedButton(first)).toHaveAttribute("aria-pressed", "false");
    await expect(missedField(first)).toHaveCount(0);
    await missedButton(first).click();
    await expect(missedButton(first)).toHaveAttribute("aria-pressed", "true");
    await expect(statusOf(first)).toHaveText("Saved.");
    await missedField(first).fill("It changes how anchors are used.");
    await missedField(first).blur();
    await expect(statusOf(first)).toHaveText("Saved.");
    expect(await storedFeedback(event!.id)).toEqual({
      verdict: "missed",
      reason_kind: null,
      comment: "It changes how anchors are used.",
    });

    await page.reload();
    const again = notIncludedSection(page).getByRole("listitem").first();
    await expect(again.getByRole("heading")).toHaveText(title);
    await expect(missedButton(again)).toHaveAttribute("aria-pressed", "true");
    await expect(missedField(again)).toHaveValue("It changes how anchors are used.");
    // A "missed" is not a rating of an item.
    await expect(summary(page, 0)).toBeVisible();

    await missedButton(again).click();
    await expect(missedField(again)).toHaveCount(0);
    await expect.poll(() => storedFeedback(event!.id)).toBeNull();
    await context.close();
  });

  test("the events that were left out are paged, and focus moves to the first one revealed", async ({
    browser,
  }) => {
    const { context, page } = await openPage(browser);
    const section = notIncludedSection(page);
    await expect(section.getByRole("listitem")).toHaveCount(50);
    await expect(
      section.getByText(`Showing 50 of ${notIncludedCount} events from this window`),
    ).toBeVisible();

    const rest = notIncludedCount - 50;
    await section
      .getByRole("button", { name: `Show ${Math.min(50, rest)} more (${rest} not shown)` })
      .click();
    await expect(section.getByRole("listitem")).toHaveCount(Math.min(100, notIncludedCount));
    await expect(missedButton(section.getByRole("listitem").nth(50))).toBeFocused();
    await expect(section.getByRole("button", { name: /^Show .* more/ })).toHaveCount(0);
    await context.close();
  });

  test("a failed vote says so and puts the button back, and a failed comment keeps the typed text", async ({
    browser,
  }) => {
    const { context, page } = await openPage(browser);
    const item = itemOf(page, included[4]!.title);
    const fail = (route: Parameters<Parameters<Page["route"]>[1]>[0]) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: '{"code":"XX000","message":"feedback is down"}',
      });

    await page.route("**/rest/v1/rpc/issue_set_feedback", fail);
    await useful(item).click();
    await expect(statusOf(item)).toHaveText(
      "Not saved: feedback is down The button is back to what is saved.",
    );
    await expect(useful(item)).toHaveAttribute("aria-pressed", "false");
    expect(await storedFeedback(included[4]!.id)).toBeNull();
    await page.unroute("**/rest/v1/rpc/issue_set_feedback", fail);

    await notUseful(item).click();
    await expect(statusOf(item)).toHaveText("Saved.");
    await page.route("**/rest/v1/rpc/issue_set_feedback", fail);
    await reasonField(item).fill("I will not lose this.");
    await reasonField(item).blur();
    await expect(statusOf(item)).toHaveText(
      "Not saved: feedback is down What you typed is still here.",
    );
    await expect(reasonField(item)).toHaveValue("I will not lose this.");
    await expect(notUseful(item)).toHaveAttribute("aria-pressed", "true");
    await page.unroute("**/rest/v1/rpc/issue_set_feedback", fail);

    // Saving again from the text that was kept works.
    await reasonField(item).focus();
    await reasonField(item).blur();
    await expect(statusOf(item)).toHaveText("Saved.");
    expect((await storedFeedback(included[4]!.id))?.comment).toBe("I will not lose this.");
    await notUseful(item).click();
    await expect.poll(() => storedFeedback(included[4]!.id)).toBeNull();
    await context.close();
  });

  test("a failed vote does not swallow a press made while it was in flight", async ({
    browser,
  }) => {
    const { context, page } = await openPage(browser);
    const item = itemOf(page, included[3]!.title);

    // The first write is held, then fails; every later one goes through.
    let calls = 0;
    let firstArrived!: () => void;
    const arrived = new Promise<void>((resolve) => (firstArrived = resolve));
    let releaseFirst!: () => void;
    const released = new Promise<void>((resolve) => (releaseFirst = resolve));
    await page.route("**/rest/v1/rpc/issue_set_feedback", async (route) => {
      calls += 1;
      if (calls > 1) return route.continue();
      firstArrived();
      await released;
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: '{"code":"XX000","message":"feedback is down"}',
      });
    });

    await useful(item).click();
    await arrived;
    await notUseful(item).click();
    releaseFirst();

    // The second press is what the operator wanted last, so it is sent and kept.
    await expect(statusOf(item)).toHaveText("Saved.");
    await expect(notUseful(item)).toHaveAttribute("aria-pressed", "true");
    await expect(useful(item)).toHaveAttribute("aria-pressed", "false");
    expect(await storedFeedback(included[3]!.id)).toEqual({
      verdict: "down",
      reason_kind: null,
      comment: null,
    });
    expect(calls).toBe(2);

    await notUseful(item).click();
    await expect.poll(() => storedFeedback(included[3]!.id)).toBeNull();
    await context.close();
  });

  test("the browser is warned before leaving with unsaved text, and not otherwise", async ({
    browser,
  }) => {
    const wouldWarn = (page: Page) =>
      page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      });
    const { context, page } = await openPage(browser);
    const item = itemOf(page, included[5]!.title);
    expect(await wouldWarn(page)).toBe(false);

    await notUseful(item).click();
    await expect(statusOf(item)).toHaveText("Saved.");
    await expect.poll(() => wouldWarn(page)).toBe(false);
    await reasonField(item).fill("Typed, not saved yet.");
    await expect.poll(() => wouldWarn(page)).toBe(true);
    await reasonField(item).blur();
    await expect(statusOf(item)).toHaveText("Saved.");
    await expect.poll(() => wouldWarn(page)).toBe(false);

    await notUseful(item).click();
    await expect.poll(() => storedFeedback(included[5]!.id)).toBeNull();
    await context.close();
  });

  test("the whole flow works by keyboard alone, focus stays put and nothing re-sorts", async ({
    browser,
  }) => {
    const { context, page } = await openPage(browser);
    const item = itemOf(page, included[6]!.title);
    const order = () => page.getByRole("heading", { level: 4 }).allTextContents();
    const before = await order();

    await item.getByRole("link").focus();
    await page.keyboard.press("Tab");
    await expect(useful(item)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(notUseful(item)).toBeFocused();

    // Space presses the button; the fields appear without taking focus.
    await page.keyboard.press("Space");
    await expect(notUseful(item)).toHaveAttribute("aria-pressed", "true");
    await expect(statusOf(item)).toHaveText("Saved.");
    await expect(notUseful(item)).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(
      item.getByRole("radio", { name: "The item should not have been included" }),
    ).toBeFocused();
    await page.keyboard.press("Space");
    await expect
      .poll(() => storedFeedback(included[6]!.id).then((f) => f?.reason_kind))
      .toBe("item");
    await expect(
      item.getByRole("radio", { name: "The item should not have been included" }),
    ).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(reasonField(item)).toBeFocused();
    await page.keyboard.type("Typed by keyboard.");
    await page.keyboard.press("Tab");
    await expect
      .poll(() => storedFeedback(included[6]!.id).then((f) => f?.comment))
      .toBe("Typed by keyboard.");

    // Back to the button with the keyboard, and withdraw with Enter.
    await notUseful(item).focus();
    await page.keyboard.press("Enter");
    await expect(notUseful(item)).toHaveAttribute("aria-pressed", "false");
    await expect(notUseful(item)).toBeFocused();
    await expect.poll(() => storedFeedback(included[6]!.id)).toBeNull();
    expect(await order()).toEqual(before);
    await context.close();
  });

  test.describe("returning to the issue after sign-in", () => {
    const remember = async (page: Page, value: string) => {
      await page.goto("/");
      await page.evaluate((path) => sessionStorage.setItem("pulse-return-path", path), value);
    };

    test("/curate sends the operator back to the remembered issue and clears the entry", async ({
      browser,
    }) => {
      const { context, page } = await signedInPage(browser, OPERATOR_USER_ID);
      await remember(page, `/issues/${issueNumber}`);
      await page.goto("/curate");

      await expect(page).toHaveURL(new RegExp(`/issues/${issueNumber}$`));
      await expect(
        page.getByRole("heading", { level: 2, name: new RegExp(ISSUE_TITLE) }),
      ).toBeVisible();
      expect(await page.evaluate(() => sessionStorage.getItem("pulse-return-path"))).toBeNull();
      await context.close();
    });

    for (const value of [
      "//evil.example",
      "/unsubscribe",
      "https://evil.example/issues/1",
      "/issues/1/x",
    ]) {
      test(`${value} is ignored and cleared, and the operator stays on /curate`, async ({
        browser,
      }) => {
        const { context, page } = await signedInPage(browser, OPERATOR_USER_ID);
        await remember(page, value);
        await page.goto("/curate");

        await expect(page.getByRole("heading", { name: "Curate the weekly issue" })).toBeVisible();
        await expect(page.getByText("There is no draft issue.")).toBeVisible();
        expect(new URL(page.url()).pathname).toBe("/curate");
        expect(await page.evaluate(() => sessionStorage.getItem("pulse-return-path"))).toBeNull();
        await context.close();
      });
    }
  });
});
