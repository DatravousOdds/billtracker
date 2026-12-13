export type PayFrequency = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly';
export type Recurrence = 'once' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly';
export type WeeklyMode = 'smoothed' | 'due';
export type IncomeMode = 'fixed' | 'per_paycheck';
export type PaycheckAverage = 'auto' | 'per_paycheck';

/** Dates are plain calendar dates: 'YYYY-MM-DD'. */
export type ISODate = string;

export interface Household {
  id: string;
  name: string;
  invite_code: string;
  weekly_mode: WeeklyMode;
  /** Agreed split: split_member pays split_percent%. null = split by income. */
  split_member: string | null;
  split_percent: number | null;
  /** Waiting for the partner. A null percent with a proposer = back to income. */
  split_proposed_by: string | null;
  split_proposed_percent: number | null;
}

export interface Member {
  user_id: string;
  household_id: string;
  display_name: string;
  pay_amount_cents: number;
  pay_frequency: PayFrequency;
  income_mode: IncomeMode;
  paycheck_average: PaycheckAverage;
  /** Any one payday; the others follow from pay_frequency. null = deposit every week. */
  payday: ISODate | null;
  created_at: string;
}

export interface Bill {
  id: string;
  household_id: string;
  name: string;
  amount_cents: number;
  category: string;
  recurrence: Recurrence;
  start_date: ISODate;
  autopay: boolean;
  owner_id: string | null; // null = shared
  active: boolean;
  created_at: string;
}

export interface Payment {
  id: string;
  household_id: string;
  bill_id: string;
  due_date: ISODate;
  paid_on: ISODate;
  amount_cents: number;
  paid_by: string | null; // null = shared account
}

export interface Contribution {
  id: string;
  household_id: string;
  member_id: string;
  week_start: ISODate;
  amount_cents: number;
}

/** The real bank balance a partner typed. One per partner per payday week. */
export interface AccountBalance {
  id: string;
  household_id: string;
  member_id: string;
  /** The payday week, the same key deposits use. No payday saved: that week's Sunday. */
  week_start: ISODate;
  amount_cents: number;
  /** Frozen: the balance minus what deposits held for unpaid bills then. Negative = account short. */
  spare_cents: number;
  entered_at: string;
}

export interface Paycheck {
  id: string;
  household_id: string;
  member_id: string;
  amount_cents: number;
  paid_on: ISODate;
}

export interface BillRequest {
  id: string;
  household_id: string;
  bill_id: string;
  kind: 'make_personal' | 'make_shared';
  owner_id: string | null;
  requested_by: string;
  status: 'pending' | 'approved' | 'declined' | 'cancelled';
  created_at: string;
}

export interface ActivityEntry {
  id: number;
  actor: string | null;
  message: string;
  created_at: string;
}

/** A savings goal. owner_id null = shared; otherwise one partner's personal goal. */
export interface Goal {
  id: string;
  household_id: string;
  name: string;
  target_cents: number;
  /** "Already saved" when the goal was added. Counts toward saved, never toward anyone's adds. */
  start_cents: number;
  target_date: ISODate;
  owner_id: string | null; // null = shared
  created_at: string;
}

/** One "+ Add" to a goal. Never edited; only the partner who added it can remove it. Not bill-account money. */
export interface GoalContribution {
  id: string;
  household_id: string;
  goal_id: string;
  /** No foreign key: kept after that partner leaves ("Former partner"). */
  member_id: string;
  amount_cents: number;
  /** The adder's local date. It covers their next payday on or after it. */
  added_on: ISODate;
  created_at: string;
}
