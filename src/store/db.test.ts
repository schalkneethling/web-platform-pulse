import { describe, expect, it, vi } from "vite-plus/test";
import { connect, QUERY_TIMEOUT_SECONDS, RECORD_SENT_ATTEMPTS, retryTimedOutRecord } from "./db.ts";

describe("connect", () => {
  // postgres() connects lazily, so reading the parsed options opens no socket.
  it("limits how long a query may wait and run", async () => {
    const sql = connect("postgres://pulse:pulse@localhost:1/pulse");
    try {
      expect(sql.options.query_timeout).toBe(QUERY_TIMEOUT_SECONDS);
    } finally {
      await sql.end();
    }
  });
});

describe("retryTimedOutRecord", () => {
  const failure = (code: string) => Object.assign(new Error(code), { code });
  const timeout = failure("QUERY_TIMEOUT");
  const alreadyRecorded = failure("23505");

  it("writes again after a timeout", async () => {
    const write = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce(undefined);
    await retryTimedOutRecord(write);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("accepts a duplicate after a timeout: the timed-out write had landed", async () => {
    const write = vi.fn().mockRejectedValueOnce(timeout).mockRejectedValueOnce(alreadyRecorded);
    await expect(retryTimedOutRecord(write)).resolves.toBeUndefined();
  });

  it("rejects a duplicate on the first attempt, which no timeout explains", async () => {
    const write = vi.fn().mockRejectedValue(alreadyRecorded);
    await expect(retryTimedOutRecord(write)).rejects.toBe(alreadyRecorded);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("does not retry any other failure", async () => {
    const lost = failure("CONNECTION_CLOSED");
    const write = vi.fn().mockRejectedValue(lost);
    await expect(retryTimedOutRecord(write)).rejects.toBe(lost);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("gives up with the timeout when every attempt times out", async () => {
    const write = vi.fn().mockRejectedValue(timeout);
    await expect(retryTimedOutRecord(write)).rejects.toBe(timeout);
    expect(write).toHaveBeenCalledTimes(RECORD_SENT_ATTEMPTS);
  });
});
