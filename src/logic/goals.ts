// Savings goals: every number the goal screens show, worked out from the raw rows.
// UI only. Never import this from split, income, dates, money or recurrence: the deposit-credit
// edge function imports those, and goal money is not bill-account money.
import type { Goal, GoalContribution, Household, ISODate, Member, Paycheck } from '../types.ts';
import { addDays, addMonths, weekStart } from './dates.ts';
import { paydays, PER_YEAR } from './income.ts';
import { splitByRatio } from './money.ts';
import { incomeShares, payWindow } from './split.ts';

/** The slice of the store's State goals need. */
export interface GoalData {
  household: Pick<Household, 'weekly_mode' | 'split_member' | 'split_percent'>;
  members: Member[];
  paychecks: Paycheck[];
  goals: Goal[];
  goalContributions: GoalContribution[];
}

/** reached: saved >= target. passed: not reached and the date is before today. Neither asks for money. */
export type GoalStatus = 'active' | 'reached' | 'passed';

/** One member's side of one goal. */
export interface MemberGoalPlan {
  member: Member;
  /** Sum of this member's adds, all time. */
  addedCents: number;
  /** What's still theirs to put in, never more than the goal has left. */
  partCents: number;
  /** Rounded up to the cent; 0 unless the goal is active. */
  perPaycheckCents: number;
  /** Their paydays from today through the date, minus the one their latest add already covers. */
  paydaysLeft: number;
  /** The first of those paydays; null when none is left before the date. */
  nextPayday: ISODate | null;
  /** Active, and shared or their own (the rule RLS enforces). */
  canAdd: boolean;
}

export interface GoalPlan {
  goal: Goal;
  /** Newest first. */
  adds: GoalContribution[];
  /** Start amount plus every add, a former partner's included. */
  savedCents: number;
  remainingCents: number;
  status: GoalStatus;
  /** Same order as GoalData.members. */
  members: MemberGoalPlan[];
}

/** One member's set-aside over all active goals, in the periods the This week card uses. */
export interface GoalBudget {
  member: Member;
  perPaycheckCents: number;
  /** Comes off weekLeftover's leftCents: one paycheck when that week is a pay window, else a calendar week's worth. */
  weekCents: number;
  weekIsPaycheck: boolean;
  /**
   * Comes off the calendar month's leftover: each goal's per paycheck × its paydays this month up to
   * its date, or × 1 when it has none left and the next payday is this month.
   */
  monthCents: number;
  paydaysInMonth: number;
  /** null when their paydays are only an estimate (no saved payday, no logged paycheck). */
  nextPayday: ISODate | null;
}

export interface GoalsPlan {
  /** Active first, then passed, then reached; each by date, then by when it was added. */
  goals: GoalPlan[];
  /** Same order as GoalData.members. */
  members: GoalBudget[];
}

const RANK: Record<GoalStatus, number> = { active: 0, passed: 1, reached: 2 };
const total = (xs: { amount_cents: number }[]) => xs.reduce((sum, x) => sum + x.amount_cents, 0);

/** Everything the goal screens show. Previews call it on a what-if state. */
export function planGoals(s: GoalData, today: ISODate): GoalsPlan {
  const ratios = incomeShares(s.members, s.paychecks, today, s.household).map((x) => x.ratio);
  const sched = s.members.map((m) => schedule(m, s.paychecks, today));
  const goals = s.goals.map((g) => planOne(g, s, ratios, sched.map((x) => x.member), today))
    .sort((a, b) => RANK[a.status] - RANK[b.status]
      || a.goal.target_date.localeCompare(b.goal.target_date) || a.goal.created_at.localeCompare(b.goal.created_at));
  const monthStart = today.slice(0, 8) + '01';
  const monthEnd = addDays(addMonths(monthStart, 1), -1);
  const members = s.members.map((member, i): GoalBudget => {
    const anchored = sched[i].member;
    const next = paydays(anchored, today, addDays(today, 62))[0];
    const per = goals.reduce((sum, p) => sum + p.members[i].perPaycheckCents, 0);
    const monthCents = goals.reduce((sum, p) => {
      const m = p.members[i];
      const count = m.paydaysLeft
        ? paydays(anchored, monthStart, p.goal.target_date < monthEnd ? p.goal.target_date : monthEnd).length
        : next && next <= monthEnd ? 1 : 0;
      return sum + m.perPaycheckCents * count;
    }, 0);
    // Same test as weekLeftover (split.ts) and homeName (store.ts): Pay as due with a pay window is one paycheck.
    const weekIsPaycheck = s.household.weekly_mode === 'due' && payWindow(member, today) !== null;
    return {
      member, perPaycheckCents: per, weekIsPaycheck, monthCents,
      paydaysInMonth: paydays(anchored, monthStart, monthEnd).length,
      weekCents: weekIsPaycheck ? per : Math.round((per * PER_YEAR[member.pay_frequency]) / 52),
      nextPayday: sched[i].estimated ? null : next ?? null,
    };
  });
  return { goals, members };
}

/**
 * The member with a payday paydays() can count from: saved payday, else their latest logged
 * paycheck, else this week's Sunday (the pretend payday split.ts uses). paydays() itself stays
 * saved-payday-only because deposits depend on it.
 */
function schedule(m: Member, paychecks: Paycheck[], today: ISODate): { member: Member; estimated: boolean } {
  const logged = paychecks.filter((p) => p.member_id === m.user_id && p.paid_on <= today).map((p) => p.paid_on).sort().at(-1);
  const payday = m.payday ?? logged ?? null;
  return { member: { ...m, payday: payday ?? weekStart(today) }, estimated: !payday };
}

/** Paydays from today through `date`, skipping the payday the latest own add covers (the first on or after it). */
function paydaysLeft(member: Member, today: ISODate, date: ISODate, lastAdd: ISODate | undefined): ISODate[] {
  const covered = lastAdd && paydays(member, lastAdd, addDays(lastAdd, 62))[0];
  return paydays(member, today, date).filter((d) => d !== covered);
}

function planOne(g: Goal, s: GoalData, ratios: number[], anchored: Member[], today: ISODate): GoalPlan {
  const adds = s.goalContributions.filter((a) => a.goal_id === g.id)
    .sort((a, b) => b.added_on.localeCompare(a.added_on) || b.created_at.localeCompare(a.created_at));
  const savedCents = g.start_cents + total(adds);
  const remainingCents = Math.max(0, g.target_cents - savedCents);
  const status: GoalStatus = savedCents >= g.target_cents ? 'reached' : g.target_date < today ? 'passed' : 'active';
  // A former partner's adds stay saved, so nobody is asked for that money again.
  const former = total(adds.filter((a) => !s.members.some((m) => m.user_id === a.member_id)));
  // splitByRatio, not a rounded ratio each: the parts sum exactly, so no cent is asked for twice.
  const shared = splitByRatio(Math.max(0, g.target_cents - g.start_cents - former), ratios);
  const members = s.members.map((member, i): MemberGoalPlan => {
    const mine = adds.filter((a) => a.member_id === member.user_id);
    const addedCents = total(mine);
    const partCents = g.owner_id === null ? Math.min(remainingCents, Math.max(0, shared[i] - addedCents))
      : g.owner_id === member.user_id ? remainingCents : 0;
    const left = paydaysLeft(anchored[i], today, g.target_date, mine[0]?.added_on);
    const active = status === 'active';
    return {
      member, addedCents, partCents, paydaysLeft: left.length, nextPayday: left[0] ?? null,
      // No paydays left before the date: all of it is due next paycheck.
      perPaycheckCents: active ? Math.ceil(partCents / Math.max(1, left.length)) : 0,
      canAdd: active && (g.owner_id === null || g.owner_id === member.user_id),
    };
  });
  return { goal: g, adds, savedCents, remainingCents, status, members };
}
