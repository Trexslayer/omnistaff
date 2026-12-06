import { requireTenantContext } from "@/lib/tenancy/context";
import { redirect } from "next/navigation";
import InvitationsManager from "@/components/company/invitations-manager";
export default async function InvitationsPage() {
    let ctx;
    try {
        ctx = await requireTenantContext(["COMPANY_ADMIN", "HR_MANAGER"]);
    } catch {
        redirect("/dashboard");
    }
    const canInviteHr = ctx.role === "COMPANY_ADMIN";
    return (
        <div>
            <p className="text-sm font-medium text-indigo-600">
                PEOPLE OPERATIONS
            </p>
            <h1 className="mt-1 text-3xl font-semibold">
                Team invitations
            </h1>
            <p className="mt-2 text-slate-600">
                {canInviteHr
                    ? "Invite HR Managers, Reporting Managers, and Employees to join the active company workspace. Company Admin approval is required before invited users gain access."
                    : "Invite Reporting Managers and Employees to join the active company workspace. Company Admin approval is required before invited users gain access."}
            </p>
            <InvitationsManager canInviteHr={canInviteHr} />
        </div>
    );
}
