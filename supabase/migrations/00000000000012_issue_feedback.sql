-- Slice H.1: feedback on a published issue, and the reason an item was picked.
--
-- An agent now curates the weekly issue and the operator reviews each
-- published one in the reader. Two things are stored for that loop:
--
--   * `issue_item.rationale`: why the curator picked the item, written by the
--     curator and read back by the operator next to the item.
--   * `issue_feedback`: the operator's verdict on an item, or on an event the
--     curator left out, which the agent reads before it curates the next issue.
--
-- The rules live in SQL functions, as they do for curation in migration 10,
-- so the browser (through PostgREST) and the tests (through postgres.js as the
-- table owner) share one implementation.

-- 1. Why an item is in the issue.
--
-- Capped like `note` and, like it, null means "not recorded". The curator
-- writes it through the direct database connection, so no API role gets a
-- function for it: `issue_set_rationale` is callable by the table owner only.
alter table issue_item add column rationale text check (char_length(rationale) <= 2000);

-- 2. Feedback.
--
-- One row per (issue, event): the operator has one opinion of an event in an
-- issue, and changing their mind replaces it. Both foreign keys cascade
-- because a vote about a deleted issue or a deleted event has nothing left to
-- refer to. The event is not required to be an item: a `missed` verdict is
-- about an event the curator did not include.
create table issue_feedback (
  issue_id uuid not null references issue(id) on delete cascade,
  event_id uuid not null references change_event(id) on delete cascade,
  -- `up` and `down` rate an included item; `missed` says an event should have
  -- been in the issue.
  verdict text not null check (verdict in ('up', 'down', 'missed')),
  -- Why a `down` was given: `item` means the event should not have been in the
  -- issue, `writeup` means it belonged but the write-up was poor.
  reason_kind text check (reason_kind in ('item', 'writeup')),
  comment text check (char_length(comment) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (issue_id, event_id),
  -- A reason only explains a `down`; the database refuses it on the others.
  check (reason_kind is null or verdict = 'down')
);

-- The primary key serves lookups by issue. Deleting a change event checks
-- this column, so index it.
create index issue_feedback_event_idx on issue_feedback (event_id);

-- 3. Access.
--
-- Row-level security is enabled and not forced, like every other table: the
-- pipeline and the CLI connect as the table owner, which is exempt, and the
-- agent reads feedback through that connection.
--
-- Supabase's default privileges hand `anon` and `authenticated` every table
-- privilege on a new table in public, so withdraw them explicitly, then give
-- `authenticated` SELECT alone, behind the operator policy. `anon` gets
-- nothing. Nothing but the two functions below can write the table.
alter table issue_feedback enable row level security;

revoke all on issue_feedback from anon, authenticated;
grant select on issue_feedback to authenticated;

-- The scalar subquery is evaluated once per query instead of once per row,
-- for the reason given in migration 10.
create policy operator_reads_issue_feedback on issue_feedback
  for select to authenticated using ((select public.is_operator_request()));

-- 4. Guard.
--
-- Like `issue_require_curator` (migration 10), this lets the table owner and
-- the operator through. It is a separate function only because its message
-- says what the caller tried to do.
create function issue_require_reviewer()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if current_setting('role') <> 'none' and not public.is_operator_request() then
    raise exception 'only the operator may give feedback on an issue' using errcode = '42501';
  end if;
end;
$$;

revoke execute on function issue_require_reviewer() from public, anon, authenticated;

-- 5. The writes.

-- Records why the curator picked an item. Draft only, like every other edit of
-- an issue: `issue_lock_draft` raises 55000 for a published issue and P0002
-- for an issue that does not exist. A blank rationale is stored as null, as a
-- blank note is. The 2000-character cap is the check constraint above.
create function issue_set_rationale(target_issue uuid, target_event uuid, new_rationale text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.issue_require_curator();
  perform public.issue_lock_draft(target_issue);
  update public.issue_item
    set rationale = nullif(btrim(new_rationale, E' \t\r\n'), '')
    where issue_id = target_issue and event_id = target_event;
  if not found then
    raise exception 'event % is not an item of this issue', target_event using errcode = 'P0002';
  end if;
end;
$$;

-- Sets the operator's verdict on one event of a published issue, replacing any
-- earlier one.
--
--   * The issue must be published (55000 otherwise): feedback is a review of
--     what went out, and a draft can still change under the vote.
--   * `up` and `down` need the event to be an included item of the issue
--     (P0002 otherwise). An excluded item counts as not included, because it
--     was not in what subscribers received.
--   * `missed` needs the opposite: the event is not an included item, and it
--     was first observed inside the issue's half-open window, the range
--     `issue open` selects from (22023 otherwise).
--   * The comment is trimmed and a blank one is stored as null. The reason is
--     forced to null unless the verdict is `down`, so a caller that sends the
--     previous reason along with a new verdict cannot trip the table's check.
--
-- An unknown verdict is not repeated here: it fails the check constraint.
create function issue_set_feedback(
  target_issue uuid,
  target_event uuid,
  new_verdict text,
  new_reason_kind text,
  new_comment text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.issue%rowtype;
  candidate public.change_event%rowtype;
  is_item boolean;
begin
  perform public.issue_require_reviewer();

  select * into target from public.issue where id = target_issue;
  if not found then
    raise exception 'issue % does not exist', target_issue using errcode = 'P0002';
  end if;
  if target.status <> 'published' then
    raise exception 'issue % is a draft and cannot take feedback until it is published', target.number
      using errcode = '55000';
  end if;

  is_item := exists (
    select 1 from public.issue_item
    where issue_id = target_issue and event_id = target_event and included
  );

  if new_verdict in ('up', 'down') then
    if not is_item then
      raise exception 'event % is not an included item of issue %', target_event, target.number
        using errcode = 'P0002';
    end if;
  elsif new_verdict = 'missed' then
    select * into candidate from public.change_event where id = target_event;
    if not found then
      raise exception 'event % does not exist', target_event using errcode = 'P0002';
    end if;
    if is_item then
      raise exception 'event % is already an included item of issue %, so it was not missed',
        target_event, target.number using errcode = '22023';
    end if;
    if candidate.first_observed_at < target.window_start
       or candidate.first_observed_at >= target.window_end then
      raise exception 'event % was not observed in the window of issue %', target_event, target.number
        using errcode = '22023';
    end if;
  end if;

  insert into public.issue_feedback (issue_id, event_id, verdict, reason_kind, comment)
  values (
    target_issue,
    target_event,
    new_verdict,
    case when new_verdict = 'down' then new_reason_kind end,
    nullif(btrim(new_comment, E' \t\r\n'), '')
  )
  on conflict (issue_id, event_id) do update
    set verdict = excluded.verdict,
        reason_kind = excluded.reason_kind,
        comment = excluded.comment,
        updated_at = now();
end;
$$;

-- Withdraws a verdict. Clearing a verdict that does not exist is a no-op: the
-- end state, "no feedback on this event", already holds, and failing would
-- make a double click in the browser an error.
create function issue_clear_feedback(target_issue uuid, target_event uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.issue_require_reviewer();
  delete from public.issue_feedback
    where issue_id = target_issue and event_id = target_event;
end;
$$;

-- Functions are created with a default EXECUTE grant to PUBLIC, and
-- Supabase's default privileges can add direct grants to the API roles, so
-- withdraw all of them and then grant `authenticated` alone. The rationale
-- function is granted to no API role: the curator reaches it through the
-- database connection.
revoke execute on function issue_set_rationale(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function issue_set_feedback(uuid, uuid, text, text, text)
  from public, anon, authenticated;
revoke execute on function issue_clear_feedback(uuid, uuid) from public, anon, authenticated;

grant execute on function issue_set_feedback(uuid, uuid, text, text, text) to authenticated;
grant execute on function issue_clear_feedback(uuid, uuid) to authenticated;
