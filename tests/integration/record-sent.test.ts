// Every sending path mails first and records afterward, so losing the record
// means mailing the same address again. `query_timeout` cancels a record that
// waits on a lock for too long; these tests hold a real lock past that limit
// and expect the record to land anyway.
import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { connect, DEFAULT_DATABASE_URL } from "../../src/store/db.ts";
import { recordIssueDelivery } from "../../src/store/issue.ts";
import { recordConfirmationSent, recordDelivery } from "../../src/store/store.ts";

const sql = connect();

/** Same database, but a query gives up after one second instead of sixty. */
const impatient = postgres(process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL, {
  onnotice: () => {},
  query_timeout: 1,
});

/** Longer than one attempt of `impatient`, shorter than two. */
const LOCK_HELD_MS = 1500;

const whileLocked = async (table: string, write: () => Promise<void>): Promise<void> => {
  const holder = await sql.reserve();
  const releaseLater = async () => {
    await new Promise((resolve) => setTimeout(resolve, LOCK_HELD_MS));
    await holder`commit`;
  };
  try {
    await holder`begin`;
    await holder`lock table ${holder(table)} in access exclusive mode`;
    await Promise.all([releaseLater(), write()]);
  } finally {
    holder.release();
  }
};

const addSubscriber = async (): Promise<string> => {
  const [row] = await sql<{ id: string }[]>`
    insert into subscriber (email) values ('reader@example.com') returning id
  `;
  return row!.id;
};

beforeEach(async () => {
  await sql`truncate issue, digest, subscription, subscriber restart identity cascade`;
});

afterAll(async () => {
  await impatient.end();
  await sql.end();
});

describe("recording a sent email while the table is locked past the query timeout", () => {
  it("records a digest delivery once", async () => {
    const subscriberId = await addSubscriber();
    const [digest] = await sql<{ id: string }[]>`
      insert into digest (subscriber_id, cadence, window_start, window_end)
      values (${subscriberId}, 'daily', now() - interval '1 day', now()) returning id
    `;

    await whileLocked("delivery", () =>
      recordDelivery(impatient, digest!.id, "email", { status: "sent" }),
    );

    expect(await sql`select status from delivery`).toMatchObject([{ status: "sent" }]);
  });

  it("records an issue delivery once", async () => {
    const subscriberId = await addSubscriber();
    const [issue] = await sql<{ id: string }[]>`
      insert into issue (number, window_start, window_end)
      values (1, now() - interval '7 days', now()) returning id
    `;

    await whileLocked("issue_delivery", () =>
      recordIssueDelivery(impatient, issue!.id, subscriberId, "email", { status: "sent" }),
    );

    expect(await sql`select status from issue_delivery`).toMatchObject([{ status: "sent" }]);
  });

  it("records a confirmation once, so the daily ceiling counts it", async () => {
    const subscriberId = await addSubscriber();

    await whileLocked("subscriber", () => recordConfirmationSent(impatient, subscriberId));

    expect(
      await sql`select confirmation_sent_at, confirmation_attempts from subscriber`,
    ).toMatchObject([{ confirmation_sent_at: expect.any(Date), confirmation_attempts: 1 }]);
  });
});

describe("recording the same sent email twice", () => {
  it("still rejects a second sent row that no timeout explains", async () => {
    const subscriberId = await addSubscriber();
    const [digest] = await sql<{ id: string }[]>`
      insert into digest (subscriber_id, cadence, window_start, window_end)
      values (${subscriberId}, 'daily', now() - interval '1 day', now()) returning id
    `;
    await recordDelivery(sql, digest!.id, "email", { status: "sent" });

    await expect(recordDelivery(sql, digest!.id, "email", { status: "sent" })).rejects.toThrow(
      "delivery_sent_once_idx",
    );
  });

  it("counts one attempt for a confirmation already recorded", async () => {
    const subscriberId = await addSubscriber();
    await recordConfirmationSent(sql, subscriberId);
    await recordConfirmationSent(sql, subscriberId);

    expect(await sql`select confirmation_attempts from subscriber`).toMatchObject([
      { confirmation_attempts: 1 },
    ]);
  });
});
