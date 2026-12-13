import { describe, expect, it } from 'vitest';
import { planGoals, type GoalData, type GoalsPlan } from '../src/logic/goals';
import type { Goal, GoalContribution, Member, Paycheck } from '../src/types';

// Tue 2026-12-08. Weekly members paid on Fridays (2026-12-04) have 8 paydays through Fri 2027-01-29:
// Dec 11, 18, 25, Jan 1, 8, 15, 22, 29.
const TODAY = '2026-12-08';
const JAN29 = '2027-01-29';

const member = (id: string, payday: string | null = '2026-12-04', freq: Member['pay_frequency'] = 'weekly', pay = 100000): Member => ({
  user_id: id, household_id: 'h', display_name: id, pay_amount_cents: pay, pay_frequency: freq,
  income_mode: 'fixed', paycheck_average: 'auto', payday, created_at: '',
});
const goal = (id: string, target: number, date = JAN29, extra: Partial<Goal> = {}): Goal => ({
  id, household_id: 'h', name: id, target_cents: target, start_cents: 0, target_date: date, owner_id: null, created_at: '', ...extra,
});
const add = (goalId: string, memberId: string, cents: number, on: string, created = ''): GoalContribution => ({
  id: `${goalId}-${memberId}-${on}-${cents}-${created}`, household_id: 'h', goal_id: goalId, member_id: memberId,
  amount_cents: cents, added_on: on, created_at: created,
});
const data = (members: Member[], goals: Goal[], adds: GoalContribution[] = [], extra: Partial<GoalData> = {}): GoalData => ({
  household: { weekly_mode: 'smoothed', split_member: null, split_percent: null },
  members, paychecks: [], goals, goalContributions: adds, ...extra,
});
const side = (plan: GoalsPlan, goalId: string, memberId: string) =>
  plan.goals.find((p) => p.goal.id === goalId)!.members.find((m) => m.member.user_id === memberId)!;
const per = (d: GoalData, goalId: string, memberId: string, today = TODAY) => side(planGoals(d, today), goalId, memberId).perPaycheckCents;

const A = member('a', '2026-12-04', 'weekly', 300000);
const B = member('b', '2026-12-04', 'weekly', 200000);
const even = [member('a'), member('b')];

describe('planGoals: who owes what', () => {
  it('shared part is the bill ratio of (target − start) minus your own adds, split exactly, rounded up per paycheck', () => {
    // 60/40 by income. 100,001¢ to split: 60,000.6 / 40,000.4 → the odd cent goes to the larger remainder.
    const plan = planGoals(data([A, B], [goal('g', 120001, JAN29, { start_cents: 20000 })], [add('g', 'a', 10000, '2026-12-04')]), TODAY);
    expect(side(plan, 'g', 'a').partCents).toBe(60001 - 10000);
    expect(side(plan, 'g', 'b').partCents).toBe(40000);
    expect(side(plan, 'g', 'a').perPaycheckCents).toBe(6251); // 50,001 / 8 = 6,250.125
    expect(side(plan, 'g', 'b').perPaycheckCents).toBe(5000);
  });

  it('uses the agreed custom split for the shared part', () => {
    const plan = planGoals(data([A, B], [goal('g', 100000)], [], {
      household: { weekly_mode: 'smoothed', split_member: 'a', split_percent: 70 },
    }), TODAY);
    expect([side(plan, 'g', 'a').partCents, side(plan, 'g', 'b').partCents]).toEqual([70000, 30000]);
  });

  it('personal goal: the owner gets everything left, the partner 0 and cannot add', () => {
    const plan = planGoals(data(even, [goal('car', 100000, JAN29, { start_cents: 10000, owner_id: 'a' })], [add('car', 'a', 20000, '2026-12-04')]), TODAY);
    expect(side(plan, 'car', 'a')).toMatchObject({ partCents: 70000, canAdd: true });
    expect(side(plan, 'car', 'b')).toMatchObject({ partCents: 0, perPaycheckCents: 0, canAdd: false });
  });

  it('one partner over-adding caps the other at what the goal has left', () => {
    const plan = planGoals(data(even, [goal('g', 100000)], [add('g', 'a', 90000, TODAY)]), TODAY);
    expect(side(plan, 'g', 'a').partCents).toBe(0);
    expect(side(plan, 'g', 'b').partCents).toBe(10000);
  });

  it('one-member household: the shared part is everything left', () => {
    const plan = planGoals(data([member('a')], [goal('g', 100000, JAN29, { start_cents: 5000 })], [add('g', 'a', 15000, '2026-12-04')]), TODAY);
    expect(side(plan, 'g', 'a').partCents).toBe(80000);
  });

  it("a former partner's adds count as saved and come off the total before the split", () => {
    const plan = planGoals(data(even, [goal('g', 100000)], [add('g', 'gone', 20000, '2026-11-20'), add('g', 'a', 5000, '2026-12-04')]), TODAY);
    expect(plan.goals[0].savedCents).toBe(25000);
    expect(side(plan, 'g', 'a').partCents).toBe(40000 - 5000);
    expect(side(plan, 'g', 'b').partCents).toBe(40000);
  });
});

describe('planGoals: paydays and adds', () => {
  const g = goal('g', 160000); // 80,000 each, 8 paydays → 10,000 a paycheck
  it('an add covers your next payday: adding your share keeps your number', () => {
    expect(per(data(even, [g]), 'g', 'a')).toBe(10000);
    expect(per(data(even, [g], [add('g', 'a', 10000, TODAY)]), 'g', 'a')).toBe(10000);
    expect(side(planGoals(data(even, [g], [add('g', 'a', 10000, TODAY)]), TODAY), 'g', 'a').paydaysLeft).toBe(7);
  });

  it("adding extra lowers only your own number; your partner's never moves", () => {
    const d = data(even, [g], [add('g', 'a', 24000, TODAY)]);
    expect(per(d, 'g', 'a')).toBe(8000); // 56,000 / 7
    expect(per(d, 'g', 'b')).toBe(10000);
  });

  it("an add on payday covers that day's payday, not the next one", () => {
    // Added Fri Dec 11; seen on Sat Dec 12, Dec 18 is still to come.
    expect(side(planGoals(data(even, [g], [add('g', 'a', 10000, '2026-12-11')]), '2026-12-12'), 'g', 'a').paydaysLeft).toBe(7);
  });

  it('paydays come from the saved payday, else the latest logged check on or before today', () => {
    const checks = (on: string[]): Paycheck[] => on.map((paid_on) => ({ id: paid_on, household_id: 'h', member_id: 'a', amount_cents: 1, paid_on }));
    const next = (m: Member, on: string[]) => planGoals(data([m], [g], [], { paychecks: checks(on) }), TODAY).members[0].nextPayday;
    expect(next(member('a', null), ['2026-11-27', '2026-12-04'])).toBe('2026-12-11');
    expect(next(member('a', '2026-12-07'), ['2026-12-04'])).toBe('2026-12-14'); // saved payday wins
    expect(next(member('a', null), ['2026-12-04', '2026-12-10'])).toBe('2026-12-11'); // a future-dated check isn't used
  });

  it('no payday and no checks: an estimated count from Sundays, and no next payday', () => {
    const plan = planGoals(data([member('a', null)], [g]), TODAY);
    expect(plan.members[0].nextPayday).toBeNull();
    expect(side(plan, 'g', 'a').paydaysLeft).toBe(7); // Sundays Dec 13 … Jan 24
  });

  it('zero paydays left before the date: the whole part is due next paycheck', () => {
    const plan = planGoals(data(even, [goal('soon', 30001, '2026-12-10')]), TODAY);
    expect(side(plan, 'soon', 'a')).toMatchObject({ paydaysLeft: 0, partCents: 15001, perPaycheckCents: 15001 });
  });
});

describe('planGoals: status and order', () => {
  it('reached and passed goals ask for nothing and keep their adds', () => {
    const plan = planGoals(data(even, [goal('done', 10000, JAN29, { start_cents: 5000 }), goal('late', 50000, '2026-12-01')],
      [add('done', 'a', 5000, '2026-12-04'), add('late', 'b', 1000, '2026-11-20')]), TODAY);
    const [late, done] = plan.goals;
    expect(done).toMatchObject({ status: 'reached', savedCents: 10000, remainingCents: 0 });
    expect(late).toMatchObject({ status: 'passed', savedCents: 1000, remainingCents: 49000 });
    for (const p of plan.goals) {
      expect(p.adds).toHaveLength(1);
      expect(p.members.map((m) => [m.perPaycheckCents, m.canAdd])).toEqual([[0, false], [0, false]]);
    }
  });

  it('sorts active, passed, reached; then by date; ties by when the goal was added', () => {
    const plan = planGoals(data(even, [
      goal('reached', 100, '2026-12-01', { start_cents: 100 }),
      goal('passed', 100, '2026-11-01'),
      goal('later', 100, '2027-06-01'),
      goal('soon-b', 100, '2027-01-01', { created_at: '2026-12-02' }),
      goal('soon-a', 100, '2027-01-01', { created_at: '2026-12-01' }),
    ]), TODAY);
    expect(plan.goals.map((p) => p.goal.id)).toEqual(['soon-a', 'soon-b', 'later', 'passed', 'reached']);
  });

  it('returns adds newest first, whatever order they arrive in', () => {
    const plan = planGoals(data(even, [goal('g', 100000)], [
      add('g', 'a', 1, '2026-11-20'), add('g', 'b', 2, '2026-12-04', '2026-12-04T10:00'),
      add('g', 'a', 3, '2026-12-04', '2026-12-04T12:00'), add('g', 'b', 4, '2026-11-27'),
    ]), TODAY);
    expect(plan.goals[0].adds.map((a) => a.amount_cents)).toEqual([3, 2, 4, 1]);
  });
});

describe('planGoals: set-aside per member', () => {
  // Alex every 2 weeks, last paid Fri Dec 4: paydays Dec 18, Jan 1, 15, 29 → 70,004 / 4 = 17,501 a paycheck.
  const alex = member('a', '2026-12-04', 'biweekly');
  const car = goal('car', 70004, JAN29, { owner_id: 'a' });
  const budget = (mode: 'smoothed' | 'due', members: Member[] = [alex, member('b', null)]) =>
    planGoals(data(members, [car], [], { household: { weekly_mode: mode, split_member: null, split_percent: null } }), TODAY).members;

  it('Pay as due with a pay window: the week is one paycheck', () => {
    const [a, b] = budget('due');
    expect(a).toMatchObject({ perPaycheckCents: 17501, weekIsPaycheck: true, weekCents: 17501 });
    expect(b.weekIsPaycheck).toBe(false); // no saved payday: a calendar week
  });

  it('smoothed: per paycheck × paychecks a year ÷ 52, rounded', () => {
    expect(budget('smoothed')[0]).toMatchObject({ weekIsPaycheck: false, weekCents: 8751 }); // 17,501 × 26/52 = 8,750.5
  });

  it('month: per paycheck × paydays in the calendar month', () => {
    expect(budget('smoothed')[0]).toMatchObject({ paydaysInMonth: 2, monthCents: 35002 }); // Dec 4, Dec 18
    const weekly = planGoals(data([member('a')], [goal('g', 80000)]), TODAY).members[0];
    expect(weekly).toMatchObject({ perPaycheckCents: 10000, paydaysInMonth: 4, monthCents: 40000 }); // Dec 4, 11, 18, 25
  });

  it('month: a goal ending mid-month counts only its paydays up to its date; with none left, the next payday once', () => {
    // $400 due Dec 14: $200 added on Dec 4, $200 more on Dec 11. December counts those two paydays, not Dec 18 or 25.
    const mid = planGoals(data([member('a')], [goal('g', 40000, '2026-12-14')], [add('g', 'a', 20000, '2026-12-04')]), TODAY).members[0];
    expect(mid).toMatchObject({ perPaycheckCents: 20000, paydaysInMonth: 4, monthCents: 40000 });
    const none = planGoals(data([member('a')], [goal('g', 20000, '2026-12-10')]), TODAY).members[0];
    expect(none).toMatchObject({ perPaycheckCents: 20000, monthCents: 20000 }); // all of it on Dec 11, once
  });

  it('only active goals count toward the set-aside', () => {
    const plan = planGoals(data([member('a')], [
      goal('g', 80000), goal('late', 50000, '2026-12-01'), goal('done', 100, JAN29, { start_cents: 100 }),
    ]), TODAY);
    expect(plan.members[0].perPaycheckCents).toBe(10000);
  });
});
