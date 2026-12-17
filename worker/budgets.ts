/**
 * Global Workers-free-tier subrequest plan for the single 10-minute cron.
 *
 * The scanner, alerts and (future) history integration must not each run at
 * their individual maxima in the same invocation. These are upstream
 * subrequest allowances, not D1 operations.
 */
export const CRON_GLOBAL_BUDGET = {
  /** Hard Workers free-tier ceiling is 50; leave headroom for incidentals. */
  maxSubrequests: 50,
  scanner: 13,
  alerts: 24,
  /** Run history at a reduced budget when sharing the cron with scanner+alerts. */
  history: 10,
  /** One /mempool + one /fees/recommended snapshot call. */
  historySnapshots: 2,
  get total() {
    return this.scanner + this.alerts + this.history + this.historySnapshots;
  },
} as const;

export const CRON_BUDGET_PLAN = {
  ...CRON_GLOBAL_BUDGET,
  note:
    "scanner 13 + alerts 24 + history 10 + snapshots 2 = 49; do not run history at its 25-request maximum in the shared cron. Run extra history work in a separate invocation or reduce another allowance.",
} as const;