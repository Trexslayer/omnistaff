import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { requireTenantContext } from "@/lib/tenancy/context";
import { handleRouteError } from "@/lib/tenancy/errors";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireTenantContext(["COMPANY_ADMIN"]);
    const { id } = await params;

    const result = await prisma.$transaction(async (tx) => {
      const membership = await tx.tenantMembership.findFirst({
        where: {
          id,
          tenantId: ctx.tenantId,
        },
        select: {
          id: true,
          userId: true,
          role: true,
          status: true,
          user: {
            select: {
              email: true,
              name: true,
            },
          },
        },
      });

      if (!membership) {
        throw new Error("MEMBER_NOT_FOUND");
      }

      if (membership.userId === ctx.userId) {
        throw new Error("CANNOT_REVOKE_SELF");
      }

      if (membership.role === "PLATFORM_ADMIN") {
        throw new Error("CANNOT_REVOKE_PLATFORM_ADMIN");
      }

      if (membership.status === "DISABLED") {
        throw new Error("ALREADY_REVOKED");
      }

      const updated = await tx.tenantMembership.updateMany({
        where: {
          id: membership.id,
          tenantId: ctx.tenantId,
          status: { in: ["ACTIVE", "INVITED"] },
        },
        data: {
          status: "DISABLED",
        },
      });

      if (updated.count !== 1) {
        throw new Error("ALREADY_REVOKED");
      }

      await tx.employee.updateMany({
        where: {
          tenantId: ctx.tenantId,
          userId: membership.userId,
        },
        data: {
          active: false,
        },
      });

      if (membership.user.email) {
        await tx.employeeInvitation.updateMany({
          where: {
            tenantId: ctx.tenantId,
            email: membership.user.email.toLowerCase(),
            status: "PENDING",
          },
          data: {
            status: "REVOKED",
          },
        });
      }

      await tx.auditEvent.create({
        data: {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: "MEMBER_ACCOUNT_REVOKED",
          entityType: "TenantMembership",
          entityId: membership.id,
          metadata: {
            revokedUserId: membership.userId,
            role: membership.role,
            previousStatus: membership.status,
          },
        },
      });

      return {
        id: membership.id,
        userId: membership.userId,
        role: membership.role,
        status: "DISABLED" as const,
      };
    });

    return NextResponse.json({
      data: result,
      message: "Account access revoked.",
    });
  } catch (error) {
    if (error instanceof Error) {
      const errorMap: Record<string, { message: string; status: number }> = {
        MEMBER_NOT_FOUND: {
          message: "Company member not found.",
          status: 404,
        },
        CANNOT_REVOKE_SELF: {
          message: "You cannot revoke your own account.",
          status: 400,
        },
        CANNOT_REVOKE_PLATFORM_ADMIN: {
          message: "Platform administrator accounts cannot be revoked here.",
          status: 403,
        },
        ALREADY_REVOKED: {
          message: "This account has already been revoked.",
          status: 409,
        },
      };
      const mapped = errorMap[error.message];
      if (mapped) {
        return NextResponse.json(
          { error: mapped.message },
          { status: mapped.status },
        );
      }
    }

    return handleRouteError(error);
  }
}
