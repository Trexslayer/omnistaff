import { NextResponse } from "next/server";
import { Prisma, type Role } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireTenantContext } from "@/lib/tenancy/context";
import { handleRouteError } from "@/lib/tenancy/errors";
import { decisionInput } from "@/lib/validation/leave";
import {
  ensureInitialPolicyGrant,
  getEffectiveLeaveBalanceSummary,
} from "@/lib/leave/balance";
import {
  type ApplicantRole,
  canActorDecide,
  resolveRequestWorkflowState,
} from "@/lib/leave/workflow";
import { inngest } from "@/inngest/client";

class DecisionRuleError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function runSerializableDecisionTx<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10_000,
        timeout: 25_000,
      });
    } catch (error) {
      const isSerializationConflict =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034";
      if (!isSerializationConflict || attempt >= maxAttempts) {
        throw error;
      }
    }
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireTenantContext([
      "COMPANY_ADMIN",
      "HR_MANAGER",
      "REPORTING_MANAGER",
    ]);
    const { id } = await params;
    const parsed = decisionInput.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid decision", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    const input = parsed.data;

    const result = await runSerializableDecisionTx(async (tx) => {
      const row = await tx.leaveRequest.findFirst({
        where: { id, tenantId: ctx.tenantId },
        include: {
          policyVersion: true,
          employee: true,
        },
      });
      if (!row) {
        throw new DecisionRuleError("Leave request not found", 404);
      }
      if (row.status !== "PENDING" && row.status !== "NEEDS_REVIEW") {
        throw new DecisionRuleError("Request is no longer pending", 409);
      }

      // Fetch decisions and memberships sequentially to avoid concurrent queries on a single pg transaction client.
      const decisions = await tx.approvalDecision.findMany({
        where: { requestId: row.id, tenantId: ctx.tenantId },
        select: { actorUserId: true, outcome: true },
      });

      const membershipUserIds = Array.from(
        new Set([
          ...(row.employee.userId ? [row.employee.userId] : []),
          ...decisions.map((d) => d.actorUserId),
        ]),
      );
      const memberships = membershipUserIds.length
        ? await tx.tenantMembership.findMany({
            where: {
              tenantId: ctx.tenantId,
              userId: { in: membershipUserIds },
              status: { in: ["ACTIVE", "INVITED"] },
            },
            select: { userId: true, role: true, status: true },
          })
        : [];

      const applicantMembership = row.employee.userId
        ? memberships.find((m) => m.userId === row.employee.userId)
        : undefined;
      const applicantRole: ApplicantRole =
        !applicantMembership || applicantMembership.role === "PLATFORM_ADMIN"
          ? "EMPLOYEE"
          : applicantMembership.role;

      const activeRoleByUserId = new Map<string, Role[]>();
      for (const m of memberships) {
        if (m.status === "ACTIVE" && !activeRoleByUserId.has(m.userId)) {
          activeRoleByUserId.set(m.userId, [m.role]);
        }
      }

      const workflowState = resolveRequestWorkflowState({
        applicantRole,
        status: row.status,
        decisions: decisions.map((d) => ({
          outcome: d.outcome,
          actorRoles: activeRoleByUserId.get(d.actorUserId) ?? [],
        })),
      });

      const auth = canActorDecide({
        actorRole: ctx.role,
        actorUserId: ctx.userId,
        employeeUserId: row.employee.userId,
        applicantRole,
        managerApproved: workflowState.managerApproved,
        outcome: input.outcome,
      });
      if (!auth.allowed) {
        throw new DecisionRuleError(auth.message, auth.httpStatus);
      }

      // Stage 1 for Employee leave: Reporting Manager endorses and forwards to HR.
      if (
        ctx.role === "REPORTING_MANAGER" &&
        applicantRole === "EMPLOYEE" &&
        input.outcome === "APPROVED"
      ) {
        await tx.approvalDecision.create({
          data: {
            tenantId: ctx.tenantId,
            requestId: row.id,
            actorUserId: ctx.userId,
            outcome: "APPROVED",
            comment:
              input.comment || "Reporting manager approval stage completed.",
          },
        });
        await tx.auditEvent.create({
          data: {
            tenantId: ctx.tenantId,
            actorUserId: ctx.userId,
            action: "LEAVE_REQUEST_MANAGER_STAGE_APPROVED",
            entityType: "LeaveRequest",
            entityId: row.id,
            metadata: { applicantRole },
          },
        });
        return { row, awaitingHrReview: true };
      }

      const { balance, hasCredit } = await getEffectiveLeaveBalanceSummary(tx, {
        tenantId: ctx.tenantId,
        employeeId: row.employeeId,
        employeeStartDate: row.employee.startDate,
        leaveTypeId: row.leaveTypeId,
        policy: row.policyVersion,
      });
      const required = new Prisma.Decimal(row.calculatedDays);
      const insufficient = balance.lessThan(required);
      if (
        input.outcome === "APPROVED" &&
        insufficient &&
        !row.policyVersion.allowNegative &&
        !row.policyVersion.allowUnpaid
      ) {
        throw new DecisionRuleError(
          applicantRole === "HR_MANAGER"
            ? "Insufficient balance. Use an authorized exception approval or update the policy."
            : "Insufficient balance. An HR-manager exception or an applicable policy exception is required.",
          422,
        );
      }
      if (input.outcome === "EXCEPTION_APPROVED" && !input.exceptionType) {
        throw new DecisionRuleError("Exception type is required", 400);
      }

      const approved = input.outcome !== "REJECTED";
      const updated = await tx.leaveRequest.update({
        where: { id: row.id },
        data: {
          status: approved ? "APPROVED" : "REJECTED",
          decidedAt: new Date(),
        },
      });
      await tx.approvalDecision.create({
        data: {
          tenantId: ctx.tenantId,
          requestId: row.id,
          actorUserId: ctx.userId,
          outcome: input.outcome,
          comment: input.comment,
          exceptionType: input.exceptionType,
        },
      });
      if (approved) {
        await ensureInitialPolicyGrant(tx, {
          tenantId: ctx.tenantId,
          employeeId: row.employeeId,
          employeeStartDate: row.employee.startDate,
          leaveTypeId: row.leaveTypeId,
          policy: row.policyVersion,
          hasCredit,
        });
        await tx.leaveTransaction.create({
          data: {
            tenantId: ctx.tenantId,
            employeeId: row.employeeId,
            leaveTypeId: row.leaveTypeId,
            policyVersionId: row.policyVersionId,
            requestId: row.id,
            type: "APPROVAL",
            quantity: required.neg(),
            idempotencyKey: `leave-approval:${row.id}`,
            description: `Approved leave request ${row.id}`,
          },
        });
      }
      await tx.auditEvent.create({
        data: {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: `LEAVE_REQUEST_${input.outcome}`,
          entityType: "LeaveRequest",
          entityId: row.id,
          metadata: {
            previousBalance: balance.toString(),
            days: required.toString(),
            exceptionType: input.exceptionType ?? null,
            applicantRole,
            deciderRole: ctx.role,
          },
        },
      });
      await tx.outboxEvent.create({
        data: {
          tenantId: ctx.tenantId,
          eventName: "leave/request.decided",
          payload: {
            requestId: row.id,
            tenantId: ctx.tenantId,
            outcome: input.outcome,
          },
        },
      });
      return { row: updated, awaitingHrReview: false };
    });

    if (result.awaitingHrReview) {
      return NextResponse.json({
        data: result.row,
        message:
          "Manager endorsement recorded. The request now awaits HR approval.",
      });
    }

    try {
      await inngest.send({
        name: "leave/request.decided",
        data: {
          requestId: id,
          tenantId: ctx.tenantId,
          outcome: input.outcome,
        },
      });
    } catch (inngestError) {
      console.error("Unable to enqueue leave decision event", inngestError);
    }

    return NextResponse.json({
      data: result.row,
      message:
        input.outcome === "REJECTED"
          ? "Leave request rejected."
          : "Leave request approved and balance updated.",
    });
  } catch (error) {
    if (error instanceof DecisionRuleError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    return handleRouteError(error);
  }
}
