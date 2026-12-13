-- =====================================================================
-- Bill Tracker — savings goals
-- Run once after schema.sql and leave.sql (safe to re-run), BEFORE deploying the app build
-- that reads it: load() fails without these tables.
--   goals:              name, target, reach-by date, "already saved" start amount.
--                       owner_id null = shared; else one partner's personal goal, deleted if they leave.
--                       Both partners can edit or delete any goal.
--   goal_contributions: each "+ Add": who, how much, which day. You can add only to shared goals
--                       and your own personal goals, remove only your own, and never edit one.
--                       Deleted with their goal. Kept if the partner who added them leaves.
--   Nothing derived is stored: saved totals, each partner's part and the per-paycheck amounts
--   are worked out in the app (src/logic/goals.ts).
--   Goal money is not bill-account money: deposit-credit.sql never looks at these tables.
-- =====================================================================

begin;
set local lock_timeout = '5s';

create table if not exists public.goals (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name         text not null check (btrim(name) <> ''),
  target_cents bigint not null check (target_cents > 0),
  start_cents  bigint not null default 0 check (start_cents >= 0),
  target_date  date not null check (target_date < '2101-01-01'), -- the app walks every payday up to it
  owner_id     uuid references public.members (user_id) on delete cascade, -- null = shared
  created_at   timestamptz not null default now()
);
create index if not exists goals_household_idx on public.goals (household_id);

create table if not exists public.goal_contributions (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  goal_id      uuid not null references public.goals (id) on delete cascade,
  -- No foreign key, like activity_log.actor: money a partner put into a shared goal stays
  -- after they leave, and the app shows it as "Former partner".
  member_id    uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  added_on     date not null, -- the adder's local date, sent by the app (like payments.paid_on)
  created_at   timestamptz not null default now()
);
create index if not exists goal_contributions_household_idx on public.goal_contributions (household_id);
create index if not exists goal_contributions_goal_idx on public.goal_contributions (goal_id);

alter table public.goals enable row level security;
alter table public.goal_contributions enable row level security;
grant select, insert, update, delete on public.goals to authenticated;
grant select, insert, delete on public.goal_contributions to authenticated;

-- Goals: either partner can do anything. A personal goal's owner must be in this household
-- (the foreign key only proves the user exists somewhere).
drop policy if exists "household goals" on public.goals;
create policy "household goals" on public.goals for all
  using (household_id = public.my_household())
  with check (household_id = public.my_household()
              and (owner_id is null or exists (
                    select 1 from public.members m where m.user_id = owner_id and m.household_id = public.my_household())));

-- Adds: both can see them. You add only as yourself, only to a goal in this household that is
-- shared or yours. You remove only your own. No update policy: an add is never edited or reassigned.
drop policy if exists "read goal adds" on public.goal_contributions;
drop policy if exists "add to shared or own goals" on public.goal_contributions;
drop policy if exists "remove own goal adds" on public.goal_contributions;
create policy "read goal adds" on public.goal_contributions
  for select using (household_id = public.my_household());
create policy "add to shared or own goals" on public.goal_contributions
  for insert with check (
    household_id = public.my_household()
    and member_id = auth.uid()
    and exists (select 1 from public.goals g
                 where g.id = goal_id and g.household_id = public.my_household()
                   and (g.owner_id is null or g.owner_id = auth.uid())));
create policy "remove own goal adds" on public.goal_contributions
  for delete using (household_id = public.my_household() and member_id = auth.uid());

-- Activity log. actor = auth.uid() always: leave.sql sweeps a leaver's cascade lines by actor and now().
-- Edits are not logged (the spec logs create, delete, add, remove); realtime still sees the UPDATE.
create or replace function public.log_goals()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into activity_log (household_id, actor, message)
    values (new.household_id, auth.uid(),
            member_name(auth.uid()) || ' added the goal ' || new.name ||
            ' (' || fmt_cents(new.target_cents) || ' by ' || new.target_date || ')');
    return new;
  end if;
  -- The whole household is being deleted (last partner out, or an admin): nowhere to log, and
  -- inserting would break activity_log's foreign key.
  if not exists (select 1 from households where id = old.household_id) then return old; end if;
  insert into activity_log (household_id, actor, message)
  values (old.household_id, auth.uid(), member_name(auth.uid()) || ' deleted the goal ' || old.name);
  return old;
end $$;

drop trigger if exists log_goals on public.goals;
create trigger log_goals after insert or delete on public.goals
  for each row execute function public.log_goals();

create or replace function public.log_goal_contributions()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_goal text;
begin
  -- A cascade from deleting the goal or the household: the goal is already gone, and its one
  -- "deleted the goal" line covers every add (no flood of per-add lines, no foreign-key error).
  select g.name into v_goal
    from goals g join households h on h.id = g.household_id
   where g.id = case when tg_op = 'INSERT' then new.goal_id else old.goal_id end;
  if v_goal is null then return null; end if;

  if tg_op = 'INSERT' then
    insert into activity_log (household_id, actor, message)
    values (new.household_id, auth.uid(),
            member_name(new.member_id) || ' put ' || fmt_cents(new.amount_cents) || ' toward ' || v_goal);
  else
    insert into activity_log (household_id, actor, message)
    values (old.household_id, auth.uid(),
            member_name(auth.uid()) || ' removed ' || fmt_cents(old.amount_cents) || ' from ' || v_goal);
  end if;
  return null; -- AFTER trigger: ignored
end $$;

drop trigger if exists log_goal_contributions on public.goal_contributions;
create trigger log_goal_contributions after insert or delete on public.goal_contributions
  for each row execute function public.log_goal_contributions();

-- Both phones refresh on any change. A DELETE event may not carry household_id for the realtime
-- filter, so the activity-log line each delete writes is what reliably refreshes the partner.
do $$
declare t text;
begin
  foreach t in array array['goals', 'goal_contributions'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';
