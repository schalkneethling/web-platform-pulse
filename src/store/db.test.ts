import { describe, expect, it } from "vite-plus/test";
import { QUERY_TIMEOUT_SECONDS, connect } from "./db.ts";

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
