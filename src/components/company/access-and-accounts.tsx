"use client";

import { useState } from "react";
import HrAccessRequests from "@/components/company/hr-access-requests";
import CompanyAccounts from "@/components/company/company-accounts";

export default function AccessAndAccounts() {
  const [refreshKey, setRefreshKey] = useState(0);

  function triggerRefresh() {
    setRefreshKey((current) => current + 1);
  }

  return (
    <div className="space-y-10">
      <HrAccessRequests refreshKey={refreshKey} onUpdated={triggerRefresh} />
      <CompanyAccounts refreshKey={refreshKey} onUpdated={triggerRefresh} />
    </div>
  );
}
