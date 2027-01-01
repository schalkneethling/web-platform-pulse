import { parseArgs } from "node:util";

/**
 * `vp run <script> -- <args>` passes the `--` on, and Node.js hands it to the
 * script. Left in place it would turn every flag after it into a positional
 * argument.
 */
export const dropArgumentSeparator = (argv: string[]): string[] =>
  argv[0] === "--" ? argv.slice(1) : argv;

/** Every flag the CLI accepts. Each command reads the ones it needs. */
export const parseCli = (argv: string[]) =>
  parseArgs({
    args: dropArgumentSeparator(argv),
    allowPositionals: true,
    options: {
      data: { type: "string" },
      releases: { type: "string" },
      runtimes: { type: "string" },
      positions: { type: "string" },
      chrome: { type: "string" },
      specs: { type: "string" },
      "tag-reviews": { type: "string" },
      voices: { type: "string" },
      email: { type: "string" },
      smtp: { type: "string" },
    },
  });

export type CliValues = ReturnType<typeof parseCli>["values"];

export type Command =
  | { kind: "pipeline" }
  | { kind: "confirmations" }
  | { kind: "issue-open" }
  | { kind: "issue-preview" }
  | { kind: "issue-publish" }
  | { kind: "issue-retry" }
  | { kind: "issue-discard" }
  | { kind: "issue-feedback" }
  | { kind: "operator-link"; authUserId: string }
  | { kind: "operator-unlink" }
  | { kind: "unknown"; message: string };

const VALID_COMMANDS =
  '"confirmations", "issue open", "issue preview", "issue publish", "issue retry", ' +
  '"issue discard", "issue feedback", "operator link" and "operator unlink"';

/** The shape of a uuid, not its version: Postgres accepts any, and so does Supabase Auth. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Maps the positional arguments to a command without touching the environment,
 * the database or any adapter, so the dispatcher can decide before any setup
 * runs. An unknown command names the valid ones.
 */
export const resolveCommand = (positionals: string[]): Command => {
  const [subcommand, ...extra] = positionals;
  if (subcommand === undefined) return { kind: "pipeline" };
  if (subcommand === "confirmations" && extra.length === 0) return { kind: "confirmations" };
  if (subcommand === "issue" && extra.length === 1 && extra[0] === "open") {
    return { kind: "issue-open" };
  }
  if (subcommand === "issue" && extra.length === 1 && extra[0] === "preview") {
    return { kind: "issue-preview" };
  }
  if (subcommand === "issue" && extra.length === 1 && extra[0] === "publish") {
    return { kind: "issue-publish" };
  }
  if (subcommand === "issue" && extra.length === 1 && extra[0] === "retry") {
    return { kind: "issue-retry" };
  }
  if (subcommand === "issue" && extra.length === 1 && extra[0] === "discard") {
    return { kind: "issue-discard" };
  }
  if (subcommand === "issue" && extra.length === 1 && extra[0] === "feedback") {
    return { kind: "issue-feedback" };
  }
  if (subcommand === "operator" && extra[0] === "link") {
    const id = extra[1];
    if (extra.length !== 2 || id === undefined || !UUID.test(id)) {
      return {
        kind: "unknown",
        message:
          "operator link needs the auth user id as its only argument, a uuid " +
          `(the id /curate shows a signed-in account), got ${extra.slice(1).join(" ") || "nothing"}`,
      };
    }
    return { kind: "operator-link", authUserId: id.toLowerCase() };
  }
  if (subcommand === "operator" && extra.length === 1 && extra[0] === "unlink") {
    return { kind: "operator-unlink" };
  }
  return {
    kind: "unknown",
    message: `unknown command: ${positionals.join(" ")} (the valid subcommands are ${VALID_COMMANDS})`,
  };
};
