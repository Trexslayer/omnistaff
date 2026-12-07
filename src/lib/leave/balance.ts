import { Prisma, type LeavePolicyVersion, type PrismaClient } from "@prisma/client";

type DbClient = Prisma.TransactionClient | PrismaClient;

/** Balance is a projection of immutable ledger transactions. Pending requests are deliberately excluded. */
export async function getLeaveBalance(db: DbClient, tenantId: string, employeeId: string, leaveTypeId: string) {
  const result = await db.leaveTransaction.aggregate({
    where: { tenantId, employeeId, leaveTypeId },
    _sum: { quantity: true },
  });
  return result._sum.quantity ?? new Prisma.Decimal(0);
}

/** Calculates baseline policy entitlement days for an employee when no ledger grants exist yet. */
export function calculatePolicyEntitlementDays(
  policy: Pick<LeavePolicyVersion, "accountingMethod" | "annualEntitlement" | "accrualPerMonth" | "effectiveFrom" | "effectiveTo">,
  employeeStartDate: Date | null | undefined,
  asOfDate: Date = new Date(),
): Prisma.Decimal {
  if (policy.accountingMethod === "FIXED_ENTITLEMENT") {
    return new Prisma.Decimal(policy.annualEntitlement ?? 0);
  }
  if (policy.accountingMethod === "ACCRUAL") {
    const perMonth = new Prisma.Decimal(policy.accrualPerMonth ?? 0);
    if (perMonth.lte(0)) return new Prisma.Decimal(0);

    const effectiveStart = new Date(policy.effectiveFrom);
    effectiveStart.setUTCHours(0, 0, 0, 0);

    const anchor = employeeStartDate && employeeStartDate > effectiveStart
      ? new Date(employeeStartDate)
      : effectiveStart;
    anchor.setUTCHours(0, 0, 0, 0);

    const effectiveEnd = new Date(asOfDate);
    effectiveEnd.setUTCHours(0, 0, 0, 0);
    if (policy.effectiveTo) {
      const policyEnd = new Date(policy.effectiveTo);
      policyEnd.setUTCHours(0, 0, 0, 0);
      if (policyEnd < effectiveEnd) effectiveEnd.setTime(policyEnd.getTime());
    }

    if (effectiveEnd < anchor) return new Prisma.Decimal(0);

    const months =
      (effectiveEnd.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
      (effectiveEnd.getUTCMonth() - anchor.getUTCMonth()) +
      1;
    return perMonth.mul(Math.max(1, months));
  }
  return new Prisma.Decimal(0);
}

/**
 * Computes available balance from the ledger and whether a credit entry (grant/accrual/adjustment)
 * has already been materialized, using a single grouped query safe inside interactive transactions.
 */
export async function getEffectiveLeaveBalanceSummary(
  db: DbClient,
  params: {
    tenantId: string;
    employeeId: string;
    employeeStartDate?: Date | null;
    leaveTypeId: string;
    policy?: Pick<LeavePolicyVersion, "accountingMethod" | "annualEntitlement" | "accrualPerMonth" | "effectiveFrom" | "effectiveTo"> | null;
    asOfDate?: Date;
  },
): Promise<{ balance: Prisma.Decimal; hasCredit: boolean }> {
  const grouped = await db.leaveTransaction.groupBy({
    by: ["type"],
    where: {
      tenantId: params.tenantId,
      employeeId: params.employeeId,
      leaveTypeId: params.leaveTypeId,
    },
    _sum: { quantity: true },
    _count: { _all: true },
  });

  let ledgerSum = new Prisma.Decimal(0);
  let hasCredit = false;
  for (const row of grouped) {
    if (row._sum.quantity) {
      ledgerSum = ledgerSum.plus(row._sum.quantity);
    }
    if (
      (row.type === "GRANT" || row.type === "ACCRUAL" || row.type === "ADJUSTMENT") &&
      row._count._all > 0
    ) {
      hasCredit = true;
    }
  }

  if (hasCredit || !params.policy) {
    return { balance: ledgerSum, hasCredit };
  }

  const entitlement = calculatePolicyEntitlementDays(
    params.policy,
    params.employeeStartDate,
    params.asOfDate,
  );
  return { balance: ledgerSum.plus(entitlement), hasCredit: false };
}

/**
 * Computes available balance from the ledger, falling back to the active policy entitlement
 * if no initial grant, accrual, or adjustment transaction has been materialized yet.
 */
export async function getEffectiveLeaveBalance(
  db: DbClient,
  params: {
    tenantId: string;
    employeeId: string;
    employeeStartDate?: Date | null;
    leaveTypeId: string;
    policy?: Pick<LeavePolicyVersion, "accountingMethod" | "annualEntitlement" | "accrualPerMonth" | "effectiveFrom" | "effectiveTo"> | null;
    asOfDate?: Date;
  },
): Promise<Prisma.Decimal> {
  const { balance } = await getEffectiveLeaveBalanceSummary(db, params);
  return balance;
}

/**
 * Materializes the initial policy entitlement into the immutable leave ledger before
 * deducting an approved request, if no grant/accrual/adjustment exists yet.
 */
export async function ensureInitialPolicyGrant(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    employeeId: string;
    employeeStartDate?: Date | null;
    leaveTypeId: string;
    policy: Pick<LeavePolicyVersion, "id" | "version" | "accountingMethod" | "annualEntitlement" | "accrualPerMonth" | "effectiveFrom" | "effectiveTo">;
    asOfDate?: Date;
    hasCredit?: boolean;
  },
) {
  if (params.hasCredit === true) return;
  if (params.hasCredit === undefined) {
    const creditCount = await tx.leaveTransaction.count({
      where: {
        tenantId: params.tenantId,
        employeeId: params.employeeId,
        leaveTypeId: params.leaveTypeId,
        type: { in: ["GRANT", "ACCRUAL", "ADJUSTMENT"] },
      },
    });
    if (creditCount > 0) return;
  }

  const entitlement = calculatePolicyEntitlementDays(
    params.policy,
    params.employeeStartDate,
    params.asOfDate,
  );
  if (entitlement.lte(0)) return;

  const idempotencyKey = `leave-policy-entitlement:${params.tenantId}:${params.employeeId}:${params.leaveTypeId}:${params.policy.id}`;
  await tx.leaveTransaction.createMany({
    data: [
      {
        tenantId: params.tenantId,
        employeeId: params.employeeId,
        leaveTypeId: params.leaveTypeId,
        policyVersionId: params.policy.id,
        type: params.policy.accountingMethod === "ACCRUAL" ? "ACCRUAL" : "GRANT",
        quantity: entitlement,
        idempotencyKey,
        description: `Initial policy entitlement (v${params.policy.version})`,
      },
    ],
    skipDuplicates: true,
  });
}

/** Baseline weekday calculation. Production deployments should replace this with a tenant calendar-aware calculator. */
export function calculateWeekdays(start: Date, end: Date): number {
  let days = 0;
  const cursor = new Date(start);
  cursor.setUTCHours(0, 0, 0, 0);
  const last = new Date(end);
  last.setUTCHours(0, 0, 0, 0);
  while (cursor <= last) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) days++;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

export function calculatePolicyDays(start: Date, end: Date, options: { countingMode?: "WORKING_DAYS" | "CALENDAR_DAYS"; workWeekDays?: number[]; holidayDates?: string[] }) {
  const cursor = new Date(start); cursor.setUTCHours(0, 0, 0, 0);
  const last = new Date(end); last.setUTCHours(0, 0, 0, 0);
  const holidays = new Set(options.holidayDates ?? []);
  const workWeek = new Set(options.workWeekDays ?? [1, 2, 3, 4, 5]);
  let days = 0;
  while (cursor <= last) {
    const dateKey = cursor.toISOString().slice(0, 10);
    if (options.countingMode === "CALENDAR_DAYS") days++;
    else {
      const weekday = cursor.getUTCDay() === 0 ? 7 : cursor.getUTCDay();
      if (workWeek.has(weekday) && !holidays.has(dateKey)) days++;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}
