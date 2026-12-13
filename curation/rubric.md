# Curation rubric for the weekly issue

This file is the selection algorithm for the weekly Platform Pulse issue. The
curator (Claude, in a local session) reads it before building an issue, picks
and writes each item by these rules, and records the rule that picked an item
in that item's rationale. The operator's votes on the issue page then change
the rules: every amendment is logged at the bottom with its date and the vote
that caused it.

The reader is a working web developer. Each item must answer one question for
them: what can I do, or what should I watch, that I could not last week?

## How an issue is built

1. Run `vp run pulse issue feedback` and read every vote and comment on past
   issues. Apply any amendment they call for before selecting anything.
2. Run `vp run pulse issue open`, then list every event in the draft's window,
   not only the 12 the command pre-fills.
3. Select by the rules below. An issue has one lead and as many items as the rules select, usually 10 to 20.
   Never cut an item a rule selects to balance a section or to hit a size.
4. Read each selected item's linked source on the day of writing, and write
   the note from what the source says.
5. Record a rationale per item that names the rule, for example "R1, R9".
6. Preview, publish, then check the live page.

## Selection rules

| Rule | Event kind      | In                                                                                                                                                                                          | Out                                                                                                                      |
| ---- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| R1   | Baseline change | A feature becoming Baseline newly or widely available. One item per feature.                                                                                                                | The per-browser support events that caused it: the Baseline item covers them.                                            |
| R2   | Browser support | The first engine to ship a feature, or a change to the cross-engine picture that no Baseline item covers.                                                                                   | An old version number appearing because the data was refined (for example a sub-feature added to Chrome 152 months ago). |
| R3   | Browser release | A stable release that has reached every user. The note covers what developers gain that no other item covers.                                                                               | Canary, Dev and Beta builds. An early stable rollout to a small share of users.                                          |
| R4   | Runtime release | An LTS or current release that fixes security issues or adds a notable feature.                                                                                                             | Alpha builds and routine patch releases.                                                                                 |
| R5   | TAG review      | A closed review of something a web developer will write or call (HTML, CSS, JavaScript, web APIs). A reopened review when the proposal itself changed.                                      | Newly opened reviews with no discussion yet. Charters, credential formats and ontologies.                                |
| R6   | Feature status  | A proposal for a language-level or widely used feature. Any proposal that another engine already ships or is building: read the status entry's signals for every candidate before deciding. | Small behaviour corrections to an existing API that no other engine has acted on.                                        |
| R7   | Editorial       | A post that carries developer-facing changes no other item covers.                                                                                                                          | Organisation newsletters and announcements with no platform change.                                                      |
| R8   | Late data       | An event that reaches us long after it happened goes in only when the feature matters, and the note states the real date.                                                                   | Corrections to dates that are years old.                                                                                 |
| R9   | Merging         | Events about one capability become one item. The Android event folds into the desktop one. The note names what was folded in.                                                               | —                                                                                                                        |

The lead is the item that changes the most for the most developers that week.

Sections follow the role an item plays, not its event type: `shipped` is usable
now in at least one stable browser or runtime, `watch` is not yet usable,
`voices` is a post worth reading in full.

## Writing rules

- Write every note from the linked source, read that day. Never from memory.
  When the note relies on a second source, name it in the note.
- Say what changed, who shipped it, and what a developer can do with it. Give
  versions and dates.
- When an event's title misleads, correct it in the note. A TAG "decline", for
  example, means the TAG chose not to review, not that it rejected the design.
- Say what could not be confirmed instead of leaving it out.
- Keep a note under about 90 words. Notes are plain text: no Markdown.

## Amendments

Issue 1 (window 6 to 13 December 2026) was built from the first version of the
rules above.

- **2026-12-13, before issue 1 was published.** The operator read the list of
  what was left out and asked for four items back: two closed TAG reviews
  (WebTransport, long animation frame tracing) and two Chrome proposals
  (navigation URLs for notifications, dedicated workers in shared workers).
  - The TAG reviews met R5 and were cut only to keep "worth watching" from
    being mostly TAG reviews. The build steps now forbid cutting for balance
    or size, and the size guide rose from 16 to 20.
  - The two proposals met R6 as written, because Firefox already ships both,
    but the curator judged them from their titles without reading the status
    entries. R6 now requires reading every candidate's signals first.
