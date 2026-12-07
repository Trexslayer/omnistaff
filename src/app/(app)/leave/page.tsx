import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import { requireTenantContext } from "@/lib/tenancy/context";
import { prisma } from "@/lib/db/prisma";
import { getEffectiveLeaveBalance } from "@/lib/leave/balance";
import {
  canActorDecide,
  resolveApplicantRolesByUserId,
  resolveRequestWorkflowState,
} from "@/lib/leave/workflow";
import LeaveWorkspace, {
  type LeaveRequestRow,
  type PolicyOption,
  type TeamEmployeeOption,
} from "@/components/leave/leave-workspace";

export default async function LeavePage() {
  let ctx;
  try {
    ctx = await requireTenantContext([
      "COMPANY_ADMIN",
      "HR_MANAGER",
      "REPORTING_MANAGER",
      "EMPLOYEE",
    ]);
  } catch {
    redirect("/dashboard");
  }

  const ownEmployee = await prisma.employee.findFirst({
    where: { tenantId: ctx.tenantId, userId: ctx.userId, active: true },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      startDate: true,
    },
  });

  const whereRequests: Prisma.LeaveRequestWhereInput =
    ctx.role === "EMPLOYEE"
      ? {
          tenantId: ctx.tenantId,
          employeeId: ownEmployee?.id ?? "__no_employee__",
        }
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

  const [leaveTypes, requests, teamEmployees] = await Promise.all([
    prisma.leaveType.findMany({
      where: { tenantId: ctx.tenantId, active: true },
      orderBy: { name: "asc" },
      include: {
        policies: {
          orderBy: { version: "desc" },
        },
      },
    }),
    prisma.leaveRequest.findMany({
      where: whereRequests,
      include: {
        employee: {
          select: {
            id: true,
            userId: true,
            firstName: true,
            lastName: true,
            employeeNumber: true,
          },
        },
        leaveType: { select: { name: true, code: true } },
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
      take: 150,
    }),
    ctx.role === "REPORTING_MANAGER"
      ? prisma.employee.findMany({
          where: {
            tenantId: ctx.tenantId,
            active: true,
            OR: [
              { userId: null },
              {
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
            ],
          },
          orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
          select: {
            id: true,
            firstName: true,
            lastName: true,
            employeeNumber: true,
            workEmail: true,
          },
          take: 500,
        })
      : Promise.resolve<TeamEmployeeOption[]>([]),
  ]);

  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);

  const policyOptions: PolicyOption[] = await Promise.all(
    leaveTypes.map(async (lt) => {
      const latestPolicy =
        lt.policies.find(
          (p) =>
            p.effectiveFrom <= now &&
            (!p.effectiveTo || p.effectiveTo >= now),
        ) ??
        lt.policies[0] ??
        null;

      const ownBalance =
        ownEmployee && latestPolicy
          ? (
              await getEffectiveLeaveBalance(prisma, {
                tenantId: ctx.tenantId,
                employeeId: ownEmployee.id,
                employeeStartDate: ownEmployee.startDate,
                leaveTypeId: lt.id,
                policy: latestPolicy,
              })
            ).toString()
          : null;

      const cfg =
        latestPolicy?.config &&
        typeof latestPolicy.config === "object" &&
        !Array.isArray(latestPolicy.config)
          ? (latestPolicy.config as Record<string, unknown>)
          : {};

      return {
        leaveTypeId: lt.id,
        leaveTypeName: lt.name,
        leaveTypeCode: lt.code,
        paid: lt.paid,
        requiresApproval: lt.requiresApproval,
        latestPolicy: latestPolicy
          ? {
              id: latestPolicy.id,
              version: latestPolicy.version,
              accountingMethod: latestPolicy.accountingMethod,
              annualEntitlement:
                latestPolicy.annualEntitlement?.toString() ?? null,
              accrualPerMonth: latestPolicy.accrualPerMonth?.toString() ?? null,
              allowNegative: latestPolicy.allowNegative,
              allowUnpaid: latestPolicy.allowUnpaid,
              effectiveFrom: latestPolicy.effectiveFrom.toISOString(),
              effectiveTo: latestPolicy.effectiveTo?.toISOString() ?? null,
              countingMode:
                typeof cfg.countingMode === "string"
                  ? cfg.countingMode
                  : "WORKING_DAYS",
              minimumNoticeDays:
                typeof cfg.minimumNoticeDays === "number"
                  ? cfg.minimumNoticeDays
                  : 0,
              maxConsecutiveDays:
                typeof cfg.maxConsecutiveDays === "number"
                  ? cfg.maxConsecutiveDays
                  : null,
            }
          : null,
        ownBalance,
      };
    }),
  );

  const roleMap = await resolveApplicantRolesByUserId(
    prisma,
    ctx.tenantId,
    requests.map((r) => r.employee.userId),
  );

  const serializedRequests: LeaveRequestRow[] = requests.map((r) => {
    const applicantRole = r.employee.userId
      ? (roleMap.get(r.employee.userId) ?? "EMPLOYEE")
      : "EMPLOYEE";
    const workflow = resolveRequestWorkflowState({
      applicantRole,
      status: r.status,
      decisions: r.decisions.map((d) => ({
        outcome: d.outcome,
        actorRoles: d.actor.memberships.map((m) => m.role),
      })),
    });
    const isPending = r.status === "PENDING" || r.status === "NEEDS_REVIEW";
    const canDecide =
      isPending &&
      canActorDecide({
        actorRole: ctx.role,
        actorUserId: ctx.userId,
        employeeUserId: r.employee.userId,
        applicantRole,
        managerApproved: workflow.managerApproved,
        outcome: "APPROVED",
      }).allowed;
    const canExceptionApprove =
      isPending &&
      canActorDecide({
        actorRole: ctx.role,
        actorUserId: ctx.userId,
        employeeUserId: r.employee.userId,
        applicantRole,
        managerApproved: workflow.managerApproved,
        outcome: "EXCEPTION_APPROVED",
      }).allowed;

    return {
      id: r.id,
      leaveTypeName: r.leaveType.name,
      leaveTypeCode: r.leaveType.code,
      employeeId: r.employee.id,
      employeeName: `${r.employee.firstName} ${r.employee.lastName}`,
      employeeNumber: r.employee.employeeNumber,
      isOwnRequest: Boolean(ownEmployee && r.employee.id === ownEmployee.id),
      applicantRole: workflow.applicantRole,
      startDate: r.startDate.toISOString().slice(0, 10),
      endDate: r.endDate.toISOString().slice(0, 10),
      calculatedDays: r.calculatedDays.toString(),
      reason: r.reason,
      status: r.status,
      stageLabel: workflow.stageLabel,
      canDecide,
      canExceptionApprove,
      isManagerStageOnly:
        ctx.role === "REPORTING_MANAGER" && applicantRole === "EMPLOYEE",
      decisions: r.decisions.map((d) => ({
        id: d.id,
        outcome: d.outcome,
        comment: d.comment,
        exceptionType: d.exceptionType,
        actorName: d.actor.name,
        createdAt: d.createdAt.toISOString(),
      })),
    };
  });

  return (
    <LeaveWorkspace
      role={
        ctx.role as
          | "COMPANY_ADMIN"
          | "HR_MANAGER"
          | "REPORTING_MANAGER"
          | "EMPLOYEE"
      }
      hasOwnEmployee={Boolean(ownEmployee)}
      ownEmployeeName={
        ownEmployee ? `${ownEmployee.firstName} ${ownEmployee.lastName}` : null
      }
      policies={policyOptions}
      teamEmployees={teamEmployees}
      requests={serializedRequests}
    />
  );
}
