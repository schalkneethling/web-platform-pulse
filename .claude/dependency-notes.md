# Dependency notes

Maintained by the dependabot-update-reviewer agent. Records per-dependency review state and feature decisions so later reviews do not repeat work. Usage details come from the dependency map, not from this file.

## @babel/core

reviewed: 8.1.7 (2026-12-13)
fingerprint: none

- feature `generate` export from `@babel/generator` (8.1.0): not relevant. `vite.config.ts` passes only `presets` to the Babel plugin, and the project imports no Babel package directly.
- feature experimental range mappings in source maps (8.1.0): not relevant. The Babel plugin in `vite.config.ts` sets no source map options.

## @rolldown/plugin-babel

reviewed: 0.3.2 (2026-12-13)
fingerprint: 02ed8aa53d15

- feature `parallel` option to transform in worker threads (0.3.0): not adopted. `vite.config.ts` runs a single preset (the React Compiler) over a small app, so worker threads would add startup cost without a measured build-time problem to solve.

## postgres

reviewed: 4.2.0 (2026-12-13)
fingerprint: fdf119f7bd47

- feature `query_timeout` (4.1.0): revisit. The scheduled workflows (pulse.yml, confirmations.yml, issue.yml) set no timeout-minutes, so a query that stops answering holds the job.
- feature `sql.batch` (4.1.0): revisit. Candidates are the digest_item insert loop in src/store/store.ts (lines 506-511) and attachProvenance in src/store/store.ts (lines 52-60).
