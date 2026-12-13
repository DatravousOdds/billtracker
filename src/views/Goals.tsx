// Savings goals on the Income tab: goal cards, the add/edit goal sheet and the "+ Add" sheet.
import { useEffect, useState, type FormEvent } from 'react';
import { addDays, addMonths, formatShort, toDate, todayISO } from '../logic/dates';
import { planGoals, type GoalPlan, type MemberGoalPlan } from '../logic/goals';
import { centsToInput, formatCents, parseDollars } from '../logic/money';
import { leftover } from '../logic/split';
import { addToGoal, deleteGoal, getState, memberName, removeGoalAdd, saveGoal, shares } from '../store';
import type { Goal } from '../types';
import { useAppState, useBusy } from '../ui/hooks';
import { AsyncButton } from '../ui/parts';
import { confirmSheet, Sheet } from '../ui/Sheet';
import { toast } from '../ui/toast';

// goals.sql refuses later dates: the payday math walks every payday up to a goal's date.
const LAST_DATE = '2100-12-31';
const longDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const formatDate = (iso: string) => longDate.format(toDate(iso));
const paydaysText = (m: MemberGoalPlan) => (m.paydaysLeft ? String(m.paydaysLeft) : 'none, so it’s due in full next payday');

export function GoalsSection() {
  const s = useAppState();
  const { goals } = planGoals(s, todayISO());
  const [sheet, setSheet] = useState<{ edit: Goal | null } | { add: string } | null>(null);
  const adding = sheet && 'add' in sheet ? goals.find((p) => p.goal.id === sheet.add) : undefined;
  // "Set aside for goals" on This week links here.
  useEffect(() => {
    if (location.hash === '#/income/goals') document.getElementById('goals')?.scrollIntoView();
  }, []);

  return (
    <>
      <h2 className="section-title" id="goals">Goals</h2>
      <p className="muted small section-hint">Put a little aside each payday to reach a goal by its date.</p>
      {goals.map((p) => <GoalCard key={p.goal.id} plan={p} onEdit={() => setSheet({ edit: p.goal })} onAdd={() => setSheet({ add: p.goal.id })} />)}
      {!goals.length && <p className="empty">No goals yet. Saving for a car, a house or a trip? Add it and we'll work out what to put aside each payday.</p>}
      <button type="button" className="btn primary block" aria-haspopup="dialog" onClick={() => setSheet({ edit: null })}>Add goal</button>
      {sheet && 'edit' in sheet && <GoalSheet goal={sheet.edit} onClose={() => setSheet(null)} />}
      {adding && <AddSheet plan={adding} onClose={() => setSheet(null)} />}
    </>
  );
}

function GoalCard({ plan: p, onEdit, onAdd }: { plan: GoalPlan; onEdit: () => void; onAdd: () => void }) {
  const s = getState();
  const g = p.goal;
  const mine = p.members.find((m) => m.member.user_id === s.userId)!;
  const partner = p.members.find((m) => m.member.user_id !== s.userId);
  const owner = p.members.find((m) => m.member.user_id === g.owner_id);
  const lead = owner ?? mine;
  const last = p.adds[0];
  const saved = `${formatCents(p.savedCents)} of ${formatCents(g.target_cents)} saved`;
  return (
    <div className="card goal">
      <div className="person-row goal-head">
        <span className="occ-name">{g.name}{g.owner_id && <span className="badge personal">{memberName(g.owner_id)}'s</span>}</span>
        <button type="button" className="link-btn" aria-haspopup="dialog" aria-label={`Edit ${g.name}`} onClick={onEdit}>Edit</button>
      </div>
      {p.status === 'active' && (
        <div>
          <span className="person-amt">{formatCents(lead.perPaycheckCents)}</span>
          <span className="muted small"> {!owner ? 'your share, each paycheck' : owner === mine ? 'each paycheck' : `${owner.member.display_name} sets aside each paycheck`}</span>
        </div>
      )}
      <progress className={p.status === 'passed' ? 'late' : undefined} value={p.savedCents} max={g.target_cents} aria-label={`${g.name} saved`} />
      <p className="muted small">{p.status === 'reached' ? saved : p.status === 'passed' ? `${saved} · was due ${formatDate(g.target_date)}`
        : `${saved} · ${formatCents(p.remainingCents)} to go · by ${formatDate(g.target_date)}`}</p>
      {p.status === 'active' && (
        <p className="muted small">{owner ? `Paydays left: ${paydaysText(owner)}`
          : partner ? `${partner.member.display_name}: ${formatCents(partner.perPaycheckCents)} each paycheck · Paydays left: you ${paydaysText(mine)}, ${partner.member.display_name} ${paydaysText(partner)}`
          : `Paydays left: ${paydaysText(mine)}`}</p>
      )}
      {p.status === 'passed' && (
        <div className="person-row">
          <span className="badge warn">Date passed · {formatCents(p.remainingCents)} to go</span>
          <button type="button" className="btn ghost sm" aria-haspopup="dialog" onClick={onEdit}>Change date</button>
        </div>
      )}
      {p.status === 'reached' && <span className="pill paid">Reached ✓</span>}
      {mine.canAdd && <button type="button" className="pill" aria-haspopup="dialog" aria-label={`Add to ${g.name}`} onClick={onAdd}>+ Add</button>}
      {last && (
        <div className="person-row goal-last">
          <span className="muted small">Last added {formatCents(last.amount_cents)} by {last.member_id === s.userId ? 'you' : memberName(last.member_id)}, {formatShort(last.added_on)}</span>
          {last.member_id === s.userId && <AsyncButton className="link-btn" onClick={async () => {
            await removeGoalAdd(last.id);
            toast('Add undone');
          }}>Undo</AsyncButton>}
        </div>
      )}
    </div>
  );
}

/** Add (goal null) or edit a goal, with a live preview of what each of you would set aside. */
function GoalSheet({ goal, onClose }: { goal: Goal | null; onClose: () => void }) {
  const s = getState();
  const today = todayISO();
  const [busy, run] = useBusy();
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    name: goal?.name ?? '', target: goal ? centsToInput(goal.target_cents) : '',
    start: goal?.start_cents ? centsToInput(goal.start_cents) : '', date: goal?.target_date ?? '', owner: goal?.owner_id ?? null,
  });
  const field = (key: 'name' | 'target' | 'start' | 'date') => (e: { target: HTMLInputElement }) => setForm({ ...form, [key]: e.target.value });
  const personalOwner = goal?.owner_id ?? s.userId;
  const target = parseDollars(form.target);
  const start = form.start.trim() ? parseDollars(form.start) : 0;

  // The preview is planGoals on the household with this goal saved, so it matches the card it will become.
  const draft: Goal | null = target && start !== null && form.date > today && form.date <= LAST_DATE ? {
    id: goal?.id ?? '', household_id: s.household.id, name: form.name, target_cents: target, start_cents: start,
    target_date: form.date, owner_id: form.owner, created_at: goal?.created_at ?? '',
  } : null;
  const plan = draft && planGoals({ ...s, goals: [...s.goals.filter((g) => g.id !== goal?.id), draft] }, today);
  const preview = plan?.goals.find((p) => p.goal === draft);
  const shown = preview?.status === 'active' ? preview.members.filter((m) => form.owner === null || m.member.user_id === form.owner) : [];
  const meIndex = s.members.findIndex((m) => m.user_id === s.userId);
  const myGoals = plan?.members[meIndex]; // all your goals, this one included
  // Warn, never block, when this goal asks you for more than is left after bills each paycheck:
  // this month's leftover (as This week works it out) over this month's paydays. Skipped until someone has income.
  const sh = shares();
  const monthStart = today.slice(0, 8) + '01';
  const leftPerPaycheck = myGoals && preview?.members[meIndex].perPaycheckCents && sh.some((x) => x.income.monthlyCents > 0)
    ? Math.floor(leftover(s.bills, s.payments, sh, monthStart, addDays(addMonths(monthStart, 1), -1), 'month', s.paychecks,
      s.household.weekly_mode === 'due')[meIndex].leftCents / Math.max(1, myGoals.paydaysInMonth))
    : null;
  const over = myGoals && leftPerPaycheck !== null ? myGoals.perPaycheckCents - leftPerPaycheck : 0;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) return setError('Give the goal a name.');
    if (!target) return setError('Enter a goal amount like 8,000.00');
    if (start === null) return setError('Enter what you already have saved, or leave it empty.');
    // An old goal can be renamed without picking a new date.
    if (!(form.date > today || form.date === goal?.target_date)) return setError('Pick a date after today.');
    if (form.date > LAST_DATE) return setError('Pick a date in 2100 or sooner.');
    setError('');
    run(async () => {
      await saveGoal(goal?.id ?? null, { name, target_cents: target, start_cents: start, target_date: form.date, owner_id: form.owner });
      onClose();
      toast(goal ? 'Goal saved' : 'Goal added');
    });
  };

  const remove = async () => {
    if (!goal || !await confirmSheet(`Delete ${goal.name}?`, 'Its saved total and the record of who added what will be deleted too.', 'Delete', true)) return;
    await deleteGoal(goal.id);
    onClose();
    toast('Goal deleted');
  };

  return (
    <Sheet title={goal ? 'Edit goal' : 'Add a goal'} onClose={onClose}>
      <form className="sheet-body form" onSubmit={submit} noValidate>
        <label>What are you saving for?
          <input value={form.name} onChange={field('name')} maxLength={80} placeholder="New car" />
        </label>
        <div className="grid2">
          <label>Goal amount
            <input value={form.target} onChange={field('target')} inputMode="decimal" placeholder="8,000.00" />
          </label>
          <label>Reach it by
            <input value={form.date} onChange={field('date')} type="date" min={addDays(today, 1)} max={LAST_DATE} />
          </label>
        </div>
        <label>Already saved (optional)
          <input value={form.start} onChange={field('start')} inputMode="decimal" placeholder="0.00" />
          <span className="muted small">Money you've already put aside for this. What you add later counts on top.</span>
        </label>
        <div className="goal-who">
          <span id="goal-who">Who's saving?</span>
          <div className="seg full" role="group" aria-labelledby="goal-who">
            <button type="button" className={form.owner === null ? 'on' : ''} aria-pressed={form.owner === null}
              onClick={() => setForm({ ...form, owner: null })}>Shared</button>
            <button type="button" className={form.owner !== null ? 'on' : ''} aria-pressed={form.owner !== null}
              onClick={() => setForm({ ...form, owner: personalOwner })}>{personalOwner === s.userId ? 'Just me' : `Just ${memberName(personalOwner)}`}</button>
          </div>
        </div>
        {preview && shown.length > 0 && (
          <div className="person">
            <span className="eyebrow">Each paycheck</span>
            <div className="report-line"><span>Left to save</span><strong>{formatCents(preview.remainingCents)}</strong></div>
            {shown.map((m) => (
              <div className="report-line" key={m.member.user_id}>
                <span>{m.member.user_id === s.userId ? 'You' : m.member.display_name}</span><strong>{formatCents(m.perPaycheckCents)}</strong>
              </div>
            ))}
            <span className="muted small">Based on {shown.map((m) => `${m.member.user_id === s.userId ? 'your' : `${m.member.display_name}'s`} ${m.paydaysLeft
              ? `${m.paydaysLeft} payday${m.paydaysLeft === 1 ? '' : 's'}` : 'next paycheck'}`).join(' and ')} until {formatDate(form.date)}.</span>
          </div>
        )}
        {over > 0 && myGoals && (
          <p className="sheet-warn">Your goals would need {formatCents(myGoals.perPaycheckCents)} each paycheck, {formatCents(over)} more than you have left after bills. You can still save it.</p>
        )}
        {error && <p className="small danger-text" role="alert">{error}</p>}
        <button className="btn primary block" type="submit" disabled={busy}>{busy ? 'Saving…' : goal ? 'Save goal' : 'Add goal'}</button>
        {goal && <AsyncButton className="btn danger-ghost block" disabled={busy} onClick={remove}>Delete goal</AsyncButton>}
      </form>
    </Sheet>
  );
}

/** "+ Add": prefilled with your share for this paycheck, showing what it does before you confirm. */
function AddSheet({ plan: p, onClose }: { plan: GoalPlan; onClose: () => void }) {
  const s = getState();
  const today = todayISO();
  const [busy, run] = useBusy();
  const [error, setError] = useState('');
  const mine = p.members.find((m) => m.member.user_id === s.userId)!;
  const [amount, setAmount] = useState(mine.perPaycheckCents ? centsToInput(mine.perPaycheckCents) : '');
  // The first payday your latest add doesn't already cover; no date when your paydays are only an estimate.
  const nextPayday = planGoals(s, today).members.find((b) => b.member.user_id === s.userId)?.nextPayday && mine.nextPayday;
  const cents = parseDollars(amount);
  const after = cents ? planGoals({ ...s, goalContributions: [...s.goalContributions, {
    id: '', household_id: s.household.id, goal_id: p.goal.id, member_id: s.userId, amount_cents: cents, added_on: today, created_at: '',
  }] }, today).goals.find((x) => x.goal.id === p.goal.id) : undefined;
  const next = after?.members.find((m) => m.member.user_id === s.userId)!.perPaycheckCents ?? 0;
  const now = mine.perPaycheckCents;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!cents || !after) return setError('Enter an amount like 400.00');
    setError('');
    run(async () => {
      await addToGoal(p.goal.id, cents);
      onClose();
      toast(after.status === 'reached' ? `${p.goal.name} reached!` : `Added ${formatCents(cents)}. Next paychecks: ${formatCents(next)}`);
    });
  };

  return (
    <Sheet title={`Add to ${p.goal.name}`} onClose={onClose}>
      <form className="sheet-body form" onSubmit={submit}>
        <p className="muted small">Your share for your {nextPayday ? `${formatShort(nextPayday)} ` : 'next '}paycheck is {formatCents(now)}. Change it if you put aside a different amount.</p>
        <label>Amount
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" />
        </label>
        {after && (
          <div>
            <div className="small">Saved: {formatCents(after.savedCents)} of {formatCents(p.goal.target_cents)}</div>
            <strong className="small">{after.status === 'reached' ? 'That reaches the goal!'
              : Math.abs(next - now) <= 1 ? `Your next paychecks: ${formatCents(next)} each. You're on track.`
              : `Your next paychecks: ${formatCents(next)} each (now ${formatCents(now)}).`}</strong>
          </div>
        )}
        {error && <p className="small danger-text" role="alert">{error}</p>}
        <button className="btn primary block" type="submit" disabled={busy}>{busy ? 'Saving…' : cents ? `Add ${formatCents(cents)}` : 'Add'}</button>
      </form>
    </Sheet>
  );
}
