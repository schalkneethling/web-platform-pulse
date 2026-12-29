// Slice 2 outer test (§16): the digest lands in the inbox, idempotently
// re-sendable. The pipeline delivers through the email channel into the
// local Mailpit catcher; a repeated run sends nothing new, and a failed
// delivery is re-sent by the next run.
import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MAILPIT_API_URL, MAILPIT_SMTP_URL } from "../../scripts/dev-mail.ts";
import { createWebFeaturesAdapter } from "../../src/adapters/web-features.ts";
import { runPipeline } from "../../src/cli/pipeline.ts";
import type { DeliveryChannel } from "../../src/core/delivery.ts";
import type { WebFeaturesData } from "../../src/core/web-features/diff.ts";
import { createEmailChannel } from "../../src/delivery/email.ts";
import { createSmtpSender } from "../../src/delivery/smtp.ts";
import { connect } from "../../src/store/db.ts";

const sql = connect();

const load = (name: string): WebFeaturesData =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/web-features/${name}`, import.meta.url), "utf8"),
  ) as WebFeaturesData;

const FROM = "Platform Pulse <pulse@localhost>";
const PUBLIC_URL = "https://pulse.example.com";

const emailChannel = createEmailChannel({
  from: FROM,
  send: createSmtpSender(MAILPIT_SMTP_URL),
  publicUrl: PUBLIC_URL,
});

/** Same channel identity, but its SMTP server does not exist. */
const brokenChannel = createEmailChannel({
  from: FROM,
  send: createSmtpSender("smtp://localhost:54399"),
  publicUrl: PUBLIC_URL,
});

const run = (fixture: string, channels: DeliveryChannel[]) =>
  runPipeline(sql, {
    adapters: [
      createWebFeaturesAdapter({
        fetchData: () => Promise.resolve(load(fixture)),
        now: () => new Date("2026-06-10T12:00:00Z"),
      }),
    ],
    subscriberEmail: "operator@example.com",
    channels,
    // A now a full window ahead lets the daily window close for assembly.
    now: () => new Date(Date.now() + 25 * 60 * 60 * 1000),
  });

interface InboxMessage {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

const inbox = async (): Promise<{ total: number; messages: InboxMessage[] }> => {
  const response = await fetch(`${MAILPIT_API_URL}/api/v1/messages`);
  return (await response.json()) as { total: number; messages: InboxMessage[] };
};

const messageBodies = async (id: string): Promise<{ HTML: string; Text: string }> => {
  const response = await fetch(`${MAILPIT_API_URL}/api/v1/message/${id}`);
  return (await response.json()) as { HTML: string; Text: string };
};

/** Mailpit lists each header's values under its name. */
const messageHeaders = async (id: string): Promise<Record<string, string[]>> => {
  const response = await fetch(`${MAILPIT_API_URL}/api/v1/message/${id}/headers`);
  return (await response.json()) as Record<string, string[]>;
};

beforeEach(async () => {
  await sql`truncate change_event, event_source, digest, digest_item, source_state, subscription, subscriber restart identity cascade`;
  await fetch(`${MAILPIT_API_URL}/api/v1/messages`, { method: "DELETE" });
});

afterAll(async () => {
  await sql.end();
});

// Generous timeouts: on some machines the first SMTP response from the
// Dockerized catcher is held ~10s by local network inspection before it
// reaches a Node socket (HTTP and Postgres on the same container are
// unaffected). nodemailer's default 30s greeting timeout absorbs it.
const SLOW_SMTP = { timeout: 40_000 };

describe("email delivery", () => {
  it("the digest lands in the inbox with provenance, exactly once", SLOW_SMTP, async () => {
    await run("old.json", [emailChannel]);
    const second = await run("new.json", [emailChannel]);
    expect(second.deliveries).toEqual({ sent: 1, failed: 0 });

    const { total, messages } = await inbox();
    expect(total).toBe(1);
    expect(messages[0]!.To[0]!.Address).toBe("operator@example.com");

    const { HTML: html } = await messageBodies(messages[0]!.ID);
    expect(html).toMatch(/widely available/i);
    expect(html).toContain("https://webstatus.dev/features/lh");

    const repeat = await run("new.json", [emailChannel]);
    expect(repeat.deliveries).toEqual({ sent: 0, failed: 0 });
    expect((await inbox()).total).toBe(1);
  });

  it("every message carries the recipient's unsubscribe link", SLOW_SMTP, async () => {
    await run("old.json", [emailChannel]);
    await run("new.json", [emailChannel]);
    const [row] = await sql<{ unsubscribe_token: string }[]>`
      select unsubscribe_token from subscriber where email = 'operator@example.com'
    `;
    const link = `${PUBLIC_URL}/unsubscribe?token=${row!.unsubscribe_token}`;

    const { messages } = await inbox();
    const { HTML, Text } = await messageBodies(messages[0]!.ID);
    expect(HTML).toContain(link);
    expect(Text).toContain(link);

    const headers = await messageHeaders(messages[0]!.ID);
    expect(headers["List-Unsubscribe"]).toEqual([`<${link}>`]);
    expect(headers["List-Unsubscribe-Post"]).toBeUndefined();
  });

  it("carries the digest's idempotency key in the header Resend reads", SLOW_SMTP, async () => {
    await run("old.json", [emailChannel]);
    const { digestIds } = await run("new.json", [emailChannel]);

    const headers = await messageHeaders((await inbox()).messages[0]!.ID);
    expect(headers["Resend-Idempotency-Key"]).toEqual([`digest/${digestIds[0]}`]);
    // Both ways of adding headers must survive side by side.
    expect(headers["List-Unsubscribe"]).toHaveLength(1);
  });

  it("an unsubscribed recipient is sent nothing", SLOW_SMTP, async () => {
    await run("old.json", [emailChannel]);
    await sql`update subscriber set unsubscribed_at = now()`;
    const second = await run("new.json", [emailChannel]);

    expect(second.deliveries).toEqual({ sent: 0, failed: 0 });
    expect((await inbox()).total).toBe(0);
  });

  it("logs a failed delivery by code, never the address or the server's reply", async () => {
    await run("old.json", [brokenChannel]);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let output = "";
    const rejecting = createEmailChannel({
      from: FROM,
      publicUrl: PUBLIC_URL,
      send: async () => {
        throw Object.assign(
          new Error("all recipients were rejected: 550 5.1.1 <operator@example.com>: no such user"),
          { code: "EENVELOPE", responseCode: 550 },
        );
      },
    });

    try {
      expect((await run("new.json", [rejecting])).deliveries).toEqual({ sent: 0, failed: 1 });
      output = logged.mock.calls.flat().join("\n");
    } finally {
      logged.mockRestore();
    }

    expect(output).toMatch(
      /delivery of digest \S+ via email failed: code EENVELOPE, response code 550/,
    );
    expect(output).not.toContain("operator@example.com");
    expect(output).not.toContain("no such user");
  });

  it("a failed delivery is re-sent by the next run", SLOW_SMTP, async () => {
    await run("old.json", [brokenChannel]);
    const failing = await run("new.json", [brokenChannel]);
    expect(failing.deliveries).toEqual({ sent: 0, failed: 1 });
    expect((await inbox()).total).toBe(0);

    const retry = await run("new.json", [emailChannel]);
    expect(retry.digestIds).toEqual([]);
    expect(retry.deliveries).toEqual({ sent: 1, failed: 0 });
    expect((await inbox()).total).toBe(1);
  });
});
