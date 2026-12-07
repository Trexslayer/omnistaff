import { Prisma, type LeaveRequestStatus, type PrismaClient, type Role } from "@prisma/client";

type DbClient = Prisma.TransactionClient | PrismaClient;

export type ApplicantRole = "EMPLOYEE" | "REPORTING_MANAGER" | "HR_MANAGER" | "COMPANY_ADMIN";

export type DecisionSummary = {
  outcome: string;
  actorRoles: Role[];
};

export type WorkflowState = {
  applicantRole: ApplicantRole;
  managerApproved: boolean;
  requiredNextActorRole: "REPORTING_MANAGER" | "HR_MANAGER" | "COMPANY_ADMIN" | null;
  stageLabel: string;
};

/**
 * Resolves a single employee's tenant role, defaulting to EMPLOYEE when unlinked
 * or when no tenant membership exists.
 */
export async function resolveApplicantRole(
  db: DbClient,
  tenantId: string,
  employeeUserId: string | null | undefined,
): Promise<ApplicantRole> {
  if (!employeeUserId) return "EMPLOYEE";
  const membership = await db.tenantMembership.findFirst({
    where: {
      tenantId,
      userId: employeeUserId,
      status: { in: ["ACTIVE", "INVITED"] },
    },
    select: { role: true },
  });
  if (!membership || membership.role === "PLATFORM_ADMIN") return "EMPLOYEE";
  return membership.role;
}

/**
 * Batch-resolves tenant roles for a list of employee user IDs to avoid N+1 queries.
 */
export async function resolveApplicantRolesByUserId(
  db: DbClient,
  tenantId: string,
  userIds: Array<string | null | undefined>,
): Promise<Map<string, ApplicantRole>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id): id is string => Boolean(id))));
  const map = new Map<string, ApplicantRole>();
  if (!uniqueIds.length) return map;

  const memberships = await db.tenantMembership.findMany({
    where: {
      tenantId,
      userId: { in: uniqueIds },
      status: { in: ["ACTIVE", "INVITED"] },
    },
    select: { userId: true, role: true },
  });
  for (const m of memberships) {
    map.set(m.userId, m.role === "PLATFORM_ADMIN" ? "EMPLOYEE" : m.role);
  }
  return map;
}

/**
 * Computes the current workflow stage and required next approver for a leave request:
 * - Employee leave: Reporting Manager reviews/forwards first, then HR Manager approves.
 * - Reporting Manager leave: HR Manager approves directly.
 * - HR Manager leave: Company Admin approves directly.
 */
export function resolveRequestWorkflowState(params: {
  applicantRole: ApplicantRole;
  status: LeaveRequestStatus;
  decisions: DecisionSummary[];
}): WorkflowState {
  const { applicantRole, status, decisions } = params;
  const managerApproved = decisions.some(
    (d) => d.outcome === "APPROVED" && d.actorRoles.includes("REPORTING_MANAGER"),
  );

  if (status !== "PENDING" && status !== "NEEDS_REVIEW") {
    return {
      applicantRole,
      managerApproved,
      requiredNextActorRole: null,
      stageLabel: status.replaceAll("_", " "),
    };
  }

  if (applicantRole === "HR_MANAGER") {
    return {
      applicantRole,
      managerApproved,
      requiredNextActorRole: "COMPANY_ADMIN",
      stageLabel:
        status === "NEEDS_REVIEW"
          ? "Needs review · Awaiting Company Admin"
          : "Awaiting Company Admin approval",
    };
  }

  if (applicantRole === "REPORTING_MANAGER") {
    return {
      applicantRole,
      managerApproved,
      requiredNextActorRole: "HR_MANAGER",
      stageLabel:
        status === "NEEDS_REVIEW"
          ? "Needs review · Awaiting HR approval"
          : "Awaiting HR approval",
    };
  }

  if (!managerApproved) {
    return {
      applicantRole,
      managerApproved: false,
      requiredNextActorRole: "REPORTING_MANAGER",
      stageLabel:
        status === "NEEDS_REVIEW"
          ? "Needs review · Awaiting Reporting Manager"
          : "Awaiting Reporting Manager",
    };
  }

  return {
    applicantRole,
    managerApproved: true,
    requiredNextActorRole: "HR_MANAGER",
    stageLabel:
      status === "NEEDS_REVIEW"
        ? "Manager endorsed · Needs HR review"
        : "Manager endorsed · Awaiting HR approval",
  };
}

export type DecisionAuthorization =
  | { allowed: true }
  | { allowed: false; code: string; message: string; httpStatus: number };

/**
 * Enforces role-based leave approval rules and prevents self-approval.
 */
export function canActorDecide(params: {
  actorRole: Role;
  actorUserId: string;
  employeeUserId: string | null | undefined;
  applicantRole: ApplicantRole;
  managerApproved: boolean;
  outcome: "APPROVED" | "REJECTED" | "EXCEPTION_APPROVED";
}): DecisionAuthorization {
  const { actorRole, actorUserId, employeeUserId, applicantRole, managerApproved, outcome } = params;

  if (employeeUserId && employeeUserId === actorUserId) {
    return {
      allowed: false,
      code: "SELF_DECISION_FORBIDDEN",
      message: "You cannot approve or reject your own leave request",
      httpStatus: 403,
    };
  }

  if (applicantRole === "HR_MANAGER") {
    if (actorRole !== "COMPANY_ADMIN") {
      return {
        allowed: false,
        code: "COMPANY_ADMIN_APPROVAL_REQUIRED",
        message: "HR Manager leave requests can only be decided by a Company Admin",
        httpStatus: 403,
      };
    }
    return { allowed: true };
  }

  if (applicantRole === "REPORTING_MANAGER") {
    if (actorRole !== "HR_MANAGER") {
      return {
        allowed: false,
        code: "HR_APPROVAL_REQUIRED",
        message: "Reporting Manager leave requests can only be decided by an HR Manager",
        httpStatus: 403,
      };
    }
    return { allowed: true };
  }

  if (applicantRole === "EMPLOYEE") {
    if (actorRole === "REPORTING_MANAGER") {
      if (outcome === "EXCEPTION_APPROVED") {
        return {
          allowed: false,
          code: "EXCEPTION_FORBIDDEN",
          message: "Only an HR Manager may approve a balance exception for an employee",
          httpStatus: 403,
        };
      }
      if (managerApproved) {
        return {
          allowed: false,
          code: "MANAGER_ALREADY_APPROVED",
          message: "The manager approval stage has already been completed",
          httpStatus: 409,
        };
      }
      return { allowed: true };
    }

    if (actorRole === "HR_MANAGER") {
      if (!managerApproved && outcome !== "REJECTED") {
        return {
          allowed: false,
          code: "MANAGER_APPROVAL_REQUIRED",
          message: "A Reporting Manager must submit or approve this request before HR approval",
          httpStatus: 409,
        };
      }
      return { allowed: true };
    }

    return {
      allowed: false,
      code: "HR_OR_MANAGER_REQUIRED",
      message: "Employee leave requests must be reviewed by a Reporting Manager and approved by an HR Manager",
      httpStatus: 403,
    };
  }

  return {
    allowed: false,
    code: "UNSUPPORTED_APPLICANT_ROLE",
    message: "This account role is not eligible for leave decisions",
    httpStatus: 403,
  };
}
