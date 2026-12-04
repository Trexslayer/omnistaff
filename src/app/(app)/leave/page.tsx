import { redirect } from "next/navigation";
import { requireTenantContext } from "@/lib/tenancy/context";
import { prisma } from "@/lib/db/prisma";
export default async function LeavePage() {
  let ctx;
  try {
    ctx = await requireTenantContext(["COMPANY_ADMIN", "HR_MANAGER", "REPORTING_MANAGER", "EMPLOYEE"]);
  } catch {
    redirect("/dashboard");
  }
  const ownEmployee = ctx.role === "EMPLOYEE" ? await prisma.employee.findFirst({ where: { tenantId: ctx.tenantId, userId: ctx.userId } }) : null;
  const requests = await prisma.leaveRequest.findMany({ where: { tenantId: ctx.tenantId, ...(ctx.role === "EMPLOYEE" ? { employeeId: ownEmployee?.id ?? "__no_employee__" } : ctx.role === "REPORTING_MANAGER" ? { employee: { managerUserId: ctx.userId } } : {}) }, include: { employee: { select: { firstName: true, lastName: true } }, leaveType: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 100 });
  return <><h1 className="text-3xl font-semibold">Leave requests</h1><p className="mt-2 mb-6 text-slate-600">Requests do not affect balances until approved.</p><div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full text-left text-sm"><thead className="bg-slate-50"><tr>{["Employee","Leave type","Dates","Days","Status"].map(h=><th key={h} className="px-4 py-3 font-medium">{h}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{requests.map(r=><tr key={r.id}><td className="px-4 py-3">{r.employee.firstName} {r.employee.lastName}</td><td className="px-4 py-3">{r.leaveType.name}</td><td className="px-4 py-3">{r.startDate.toISOString().slice(0,10)} – {r.endDate.toISOString().slice(0,10)}</td><td className="px-4 py-3">{r.calculatedDays.toString()}</td><td className="px-4 py-3">{r.status.replaceAll("_"," ")}</td></tr>)}{!requests.length && <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No leave requests yet.</td></tr>}</tbody></table></div></>;
}
