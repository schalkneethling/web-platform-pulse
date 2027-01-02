// Every sending path mails first and records afterward, so losing the record
// means mailing the same address again. `query_timeout` cancels a record that
// waits on a lock for too long; these tests hold a real lock past that limit
// and expect the record to land anyway.
import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { sendPendingConfirmations } from "../../src/cli/confirmations.ts";
import type { EmailMessage, SendEmail } from "../../src/delivery/email.ts";
import { connect, DEFAULT_DATABASE_URL } from "../../src/store/db.ts";
import { recordIssueDelivery } from "../../src/store/issue.ts";
import {
  recordConfirmationSent,
  recordDelivery,
  requestSubscription,
  unsubscribe,
} from "../../src/store/store.ts";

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

const addSubscriber = async (): Promise<{ subscriberId: string; confirmToken: string }> => {
  const [row] = await sql<{ id: string; confirm_token: string }[]>`
    insert into subscriber (email) values ('reader@example.com') returning id, confirm_token
  `;
  return { subscriberId: row!.id, confirmToken: row!.confirm_token };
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
    const { subscriberId } = await addSubscriber();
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
    const { subscriberId } = await addSubscriber();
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
    const { confirmToken } = await addSubscriber();

    await whileLocked("subscriber", () => recordConfirmationSent(impatient, confirmToken));

    expect(
      await sql`select confirmation_sent_at, confirmation_attempts from subscriber`,
    ).toMatchObject([{ confirmation_sent_at: expect.any(Date), confirmation_attempts: 1 }]);
  });
});

describe("recording the same sent email twice", () => {
  it("still rejects a second sent row that no timeout explains", async () => {
    const { subscriberId } = await addSubscriber();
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
    const { confirmToken } = await addSubscriber();
    await recordConfirmationSent(sql, confirmToken);
    await recordConfirmationSent(sql, confirmToken);

    expect(await sql`select confirmation_attempts from subscriber`).toMatchObject([
      { confirmation_attempts: 1 },
    ]);
  });
});

describe("recording a confirmation whose token was replaced after it was mailed", () => {
  it("leaves the new token pending, so the next run mails it", async () => {
    const email = "reader@example.com";
    const mailed: string[] = [];
    const keys: (string | undefined)[] = [];
    // The reader unsubscribes and signs up again before the send is recorded,
    // which gives the same row a new confirm token.
    const send: SendEmail = async (message) => {
      mailed.push(message.text);
      keys.push(message.idempotencyKey);
      if (mailed.length > 1) return;
      const [row] = await sql<{ unsubscribe_token: string }[]>`
        select unsubscribe_token from subscriber
      `;
      await unsubscribe(sql, row!.unsubscribe_token);
      await requestSubscription(sql, email);
    };
    const options = {
      send,
      from: "Platform Pulse <pulse@localhost>",
      publicUrl: "https://pulse.example.com",
    };
    await requestSubscription(sql, email);

    await sendPendingConfirmations(sql, options);
    await sendPendingConfirmations(sql, options);

    const [current] = await sql<{ confirm_token: string; confirmation_attempts: number }[]>`
      select confirm_token, confirmation_attempts from subscriber
    `;
    expect(mailed).toHaveLength(2);
    expect(mailed[1]).toContain(current!.confirm_token);
    expect(current!.confirmation_attempts).toBe(1);
    // A shared key would make the provider drop the second email as a repeat.
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe("a confirmation whose record was lost", () => {
  it("is repeated under the same idempotency key", async () => {
    const keys: (string | undefined)[] = [];
    const options = {
      send: async (message: EmailMessage) => {
        keys.push(message.idempotencyKey);
      },
      from: "Platform Pulse <pulse@localhost>",
      publicUrl: "https://pulse.example.com",
    };
    const { confirmToken } = await addSubscriber();

    await sendPendingConfirmations(sql, options);
    await sql`update subscriber set confirmation_sent_at = null, confirmation_attempts = 0`;
    await sendPendingConfirmations(sql, options);

    expect(keys).toEqual([`confirmation/${confirmToken}`, `confirmation/${confirmToken}`]);
  });
});
