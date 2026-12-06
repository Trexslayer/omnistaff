import { requireTenantContext } from "@/lib/tenancy/context";
import { redirect } from "next/navigation";
import AccessAndAccounts from "@/components/company/access-and-accounts";

export default async function CompanyAccessRequestsPage() {
  try {
    await requireTenantContext(["COMPANY_ADMIN"]);
  } catch {
    redirect("/dashboard");
  }
  return <AccessAndAccounts />;
}
