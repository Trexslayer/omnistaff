import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireTenantContext } from "@/lib/tenancy/context";
import { handleRouteError } from "@/lib/tenancy/errors";
import { leaveRequestInput } from "@/lib/validation/leave";
import {
  calculatePolicyDays,
  ensureInitialPolicyGrant,
  getEffectiveLeaveBalance,
} from "@/lib/leave/balance";
import {
  canActorDecide,
  resolveApplicantRole,
  resolveApplicantRolesByUserId,
  resolveRequestWorkflowState,
} from "@/lib/leave/workflow";
import { inngest } from "@/inngest/client";

export async function GET() {
  try {
    const ctx = await requireTenantContext([
      "COMPANY_ADMIN",
      "HR_MANAGER",
      "REPORTING_MANAGER",
      "EMPLOYEE",
    ]);
    const ownEmployee = await prisma.employee.findFirst({
      where: { tenantId: ctx.tenantId, userId: ctx.userId },
      select: { id: true },
    });
    if (ctx.role === "EMPLOYEE" && !ownEmployee) {
      return NextResponse.json(
        { error: "No employee record is linked to this account" },
        { status: 403 },
      );
    }

    const whereClause: Prisma.LeaveRequestWhereInput =
      ctx.role === "EMPLOYEE"
        ? { tenantId: ctx.tenantId, employeeId: ownEmployee!.id }
        : ctx.role === "REPORTING_MANAGER"
          ? {
              tenantId: ctx.tenantId,
              OR: [
                ...(ownEmployee ? [{ employeeId: ownEmployee.id }] : []),
                { employee: { userId: null } },
                {
                  employee: {
                    user: {
                      memberships: {
                        some: {
                          tenantId: ctx.tenantId,
                          role: "EMPLOYEE",
                          status: { in: ["ACTIVE", "INVITED"] },
                        },
                      },
                    },
                  },
                },
              ],
            }
          : { tenantId: ctx.tenantId };

    const requests = await prisma.leaveRequest.findMany({
      where: whereClause,
      include: {
        leaveType: { select: { name: true, code: true } },
        employee: {
          select: {
            id: true,
            userId: true,
            firstName: true,
            lastName: true,
            employeeNumber: true,
          },
        },
        decisions: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            outcome: true,
            comment: true,
            exceptionType: true,
            createdAt: true,
            actor: {
              select: {
                name: true,
                memberships: {
                  where: { tenantId: ctx.tenantId, status: "ACTIVE" },
                  select: { role: true },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });

    const roleMap = await resolveApplicantRolesByUserId(
      prisma,
      ctx.tenantId,
      requests.map((r) => r.employee.userId),
    );

    const enriched = requests.map((req) => {
      const applicantRole = req.employee.userId
        ? (roleMap.get(req.employee.userId) ?? "EMPLOYEE")
        : "EMPLOYEE";
      const workflow = resolveRequestWorkflowState({
        applicantRole,
        status: req.status,
        decisions: req.decisions.map((d) => ({
          outcome: d.outcome,
          actorRoles: d.actor.memberships.map((m) => m.role),
        })),
      });
      const canApprove =
        (req.status === "PENDING" || req.status === "NEEDS_REVIEW") &&
        canActorDecide({
          actorRole: ctx.role,
          actorUserId: ctx.userId,
          employeeUserId: req.employee.userId,
          applicantRole,
          managerApproved: workflow.managerApproved,
          outcome: "APPROVED",
        }).allowed;

      return {
        ...req,
        applicantRole: workflow.applicantRole,
        managerApproved: workflow.managerApproved,
        requiredNextActorRole: workflow.requiredNextActorRole,
        stageLabel: workflow.stageLabel,
        canDecide: canApprove,
      };
    });

    return NextResponse.json({ data: enriched });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireTenantContext([
      "EMPLOYEE",
      "REPORTING_MANAGER",
      "HR_MANAGER",
    ]);
    const parsed = leaveRequestInput.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid leave request", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    const input = parsed.data;
    const startDate = new Date(input.startDate);
    startDate.setUTCHours(0, 0, 0, 0);
    const endDate = new Date(input.endDate);
    endDate.setUTCHours(0, 0, 0, 0);

    const ownEmployee = await prisma.employee.findFirst({
      where: { tenantId: ctx.tenantId, userId: ctx.userId, active: true },
    });

    let targetEmployee = ownEmployee;
    let isManagerOnBehalf = false;

    if (input.employeeId && input.employeeId !== ownEmployee?.id) {
      if (ctx.role !== "REPORTING_MANAGER") {
        return NextResponse.json(
          {
            error:
              ctx.role === "EMPLOYEE"
                ? "Employees can only apply for their own leave"
                : "HR managers can only apply for their own leave",
          },
          { status: 403 },
        );
      }
      const requestedEmployee = await prisma.employee.findFirst({
        where: { id: input.employeeId, tenantId: ctx.tenantId, active: true },
      });
      if (!requestedEmployee) {
        return NextResponse.json(
          { error: "Target employee not found" },
          { status: 404 },
        );
      }
      const targetRole = await resolveApplicantRole(
        prisma,
        ctx.tenantId,
        requestedEmployee.userId,
      );
      if (targetRole !== "EMPLOYEE") {
        return NextResponse.json(
          {
            error:
              "Reporting managers can only apply for their own leave or on behalf of an employee",
          },
          { status: 403 },
        );
      }
      targetEmployee = requestedEmployee;
      isManagerOnBehalf = true;
    }

    if (!targetEmployee) {
      return NextResponse.json(
        { error: "No active employee record is linked to this account" },
        { status: 403 },
      );
    }

    const leaveType = await prisma.leaveType.findFirst({
      where: { id: input.leaveTypeId, tenantId: ctx.tenantId, active: true },
    });
    if (!leaveType) {
      return NextResponse.json(
        { error: "Leave type not found" },
        { status: 404 },
      );
    }

    const policy = await prisma.leavePolicyVersion.findFirst({
      where: {
        tenantId: ctx.tenantId,
        leaveTypeId: leaveType.id,
        effectiveFrom: { lte: startDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: startDate } }],
      },
      orderBy: { version: "desc" },
    });
    if (!policy) {
      return NextResponse.json(
        { error: "No applicable leave policy for the requested start date" },
        { status: 422 },
      );
    }

    const policyConfig =
      policy.config &&
      typeof policy.config === "object" &&
      !Array.isArray(policy.config)
        ? (policy.config as Record<string, unknown>)
        : {};
    const tenantSettings =
      ctx.tenant.settings &&
      typeof ctx.tenant.settings === "object" &&
      !Array.isArray(ctx.tenant.settings)
        ? (ctx.tenant.settings as Record<string, unknown>)
        : {};
    const workWeekDays = Array.isArray(tenantSettings.workWeekDays)
      ? tenantSettings.workWeekDays.filter(
          (v): v is number => typeof v === "number",
        )
      : [1, 2, 3, 4, 5];
    const holidays = await prisma.tenantHoliday.findMany({
      where: {
        tenantId: ctx.tenantId,
        date: { gte: startDate, lte: endDate },
      },
      select: { date: true },
    });
    const countingMode =
      policyConfig.countingMode === "CALENDAR_DAYS"
        ? "CALENDAR_DAYS"
        : "WORKING_DAYS";
    const days = calculatePolicyDays(startDate, endDate, {
      countingMode,
      workWeekDays,
      holidayDates: holidays.map((h) => h.date.toISOString().slice(0, 10)),
    });
    if (days <= 0) {
      return NextResponse.json(
        { error: "The selected dates contain no chargeable leave days" },
        { status: 422 },
      );
    }

    const minimumNoticeDays =
      typeof policyConfig.minimumNoticeDays === "number"
        ? policyConfig.minimumNoticeDays
        : typeof tenantSettings.minimumNoticeDays === "number"
          ? tenantSettings.minimumNoticeDays
          : 0;
    const noticeDays = Math.floor(
      (startDate.getTime() - new Date().setUTCHours(0, 0, 0, 0)) / 86400000,
    );
    if (noticeDays < minimumNoticeDays) {
      return NextResponse.json(
        {
          error: `This leave policy requires at least ${minimumNoticeDays} calendar day(s) of notice.`,
        },
        { status: 422 },
      );
    }

    const maxConsecutiveDays =
      typeof policyConfig.maxConsecutiveDays === "number"
        ? policyConfig.maxConsecutiveDays
        : null;
    if (maxConsecutiveDays !== null && days > maxConsecutiveDays) {
      return NextResponse.json(
        {
          error: `This policy allows at most ${maxConsecutiveDays} consecutive leave day(s).`,
        },
        { status: 422 },
      );
    }

    const probationMonths =
      typeof tenantSettings.probationPeriodMonths === "number"
        ? tenantSettings.probationPeriodMonths
        : 0;
    if (
      policyConfig.probationRestricted === true &&
      targetEmployee.startDate &&
      probationMonths > 0
    ) {
      const probationEnd = new Date(targetEmployee.startDate);
      probationEnd.setUTCMonth(probationEnd.getUTCMonth() + probationMonths);
      if (startDate < probationEnd) {
        return NextResponse.json(
          {
            error:
              "This leave type is restricted during the employee probation period.",
          },
          { status: 422 },
        );
      }
    }

    const balance = await getEffectiveLeaveBalance(prisma, {
      tenantId: ctx.tenantId,
      employeeId: targetEmployee.id,
      employeeStartDate: targetEmployee.startDate,
      leaveTypeId: leaveType.id,
      policy,
    });
    // Requests do not reserve balance. This is an early validation only; final approval rechecks atomically.
    if (
      balance.toNumber() < days &&
      !policy.allowNegative &&
      !policy.allowUnpaid
    ) {
      return NextResponse.json(
        {
          error:
            "Insufficient leave balance. An authorized exception or a policy permitting negative/unpaid leave is required.",
        },
        { status: 422 },
      );
    }

    const noApprovalRequired =
      !leaveType.requiresApproval || policyConfig.approvalMode === "NONE";
    const autoApprove =
      noApprovalRequired &&
      (balance.greaterThanOrEqualTo(days) || policy.allowNegative);

    const created = await prisma.$transaction(async (tx) => {
      const row = await tx.leaveRequest.create({
        data: {
          tenantId: ctx.tenantId,
          employeeId: targetEmployee.id,
          leaveTypeId: leaveType.id,
          policyVersionId: policy.id,
          startDate,
          endDate,
          requestedDays: days,
          calculatedDays: days,
          reason: input.reason,
          status: autoApprove ? "APPROVED" : "PENDING",
          decidedAt: autoApprove ? new Date() : null,
          calculation: { method: "POLICY_CALENDAR_V1", days },
          policySnapshot: {
            version: policy.version,
            accountingMethod: policy.accountingMethod,
            allowNegative: policy.allowNegative,
            allowUnpaid: policy.allowUnpaid,
            config: policyConfig as Prisma.InputJsonValue,
            workWeekDays,
            countingMode,
            holidayDates: holidays.map((h) => h.date.toISOString().slice(0, 10)),
          },
        },
      });

      if (autoApprove) {
        await ensureInitialPolicyGrant(tx, {
          tenantId: ctx.tenantId,
          employeeId: targetEmployee.id,
          employeeStartDate: targetEmployee.startDate,
          leaveTypeId: leaveType.id,
          policy,
        });
        await tx.approvalDecision.create({
          data: {
            tenantId: ctx.tenantId,
            requestId: row.id,
            actorUserId: ctx.userId,
            outcome: "APPROVED",
            comment: "Automatically approved by the applicable leave policy.",
          },
        });
        await tx.leaveTransaction.create({
          data: {
            tenantId: ctx.tenantId,
            employeeId: targetEmployee.id,
            leaveTypeId: leaveType.id,
            policyVersionId: policy.id,
            requestId: row.id,
            type: "APPROVAL",
            quantity: new Prisma.Decimal(days).neg(),
            idempotencyKey: `leave-approval:${row.id}`,
            description: `Auto-approved leave request ${row.id}`,
          },
        });
      } else if (isManagerOnBehalf) {
        await tx.approvalDecision.create({
          data: {
            tenantId: ctx.tenantId,
            requestId: row.id,
            actorUserId: ctx.userId,
            outcome: "APPROVED",
            comment:
              "Applied and endorsed by reporting manager on behalf of employee.",
          },
        });
      }

      await tx.auditEvent.create({
        data: {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: autoApprove
            ? "LEAVE_REQUEST_AUTO_APPROVED"
            : isManagerOnBehalf
              ? "LEAVE_REQUEST_SUBMITTED_BY_MANAGER"
              : "LEAVE_REQUEST_SUBMITTED",
          entityType: "LeaveRequest",
          entityId: row.id,
          metadata: {
            days,
            autoApprove,
            submittedByRole: ctx.role,
            isManagerOnBehalf,
            targetEmployeeId: targetEmployee.id,
          },
        },
      });
      await tx.outboxEvent.create({
        data: {
          tenantId: ctx.tenantId,
          eventName: autoApprove
            ? "leave/request.decided"
            : "leave/request.submitted",
          payload: {
            requestId: row.id,
            tenantId: ctx.tenantId,
            ...(autoApprove ? { outcome: "APPROVED" } : {}),
          },
        },
      });
      return row;
    }, { maxWait: 10_000, timeout: 20_000 });

    try {
      await inngest.send({
        name: autoApprove ? "leave/request.decided" : "leave/request.submitted",
        data: {
          requestId: created.id,
          tenantId: ctx.tenantId,
          ...(autoApprove ? { outcome: "APPROVED" } : {}),
        },
      });
    } catch (inngestError) {
      console.error("Unable to enqueue leave request event", inngestError);
    }

    const message = autoApprove
      ? "Request auto-approved by policy and leave balance updated."
      : isManagerOnBehalf
        ? "Leave applied on behalf of employee and forwarded for HR approval."
        : ctx.role === "HR_MANAGER"
          ? "Leave request submitted for Company Admin approval."
          : ctx.role === "REPORTING_MANAGER"
            ? "Leave request submitted for HR approval."
            : "Leave request submitted for Reporting Manager review and HR approval.";

    return NextResponse.json({ data: created, message }, { status: 201 });
  } catch (error) {
    return handleRouteError(error);
  }
}
