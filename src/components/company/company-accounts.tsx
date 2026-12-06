"use client";

import { useCallback, useEffect, useState } from "react";

type MemberRole =
  | "COMPANY_ADMIN"
  | "HR_MANAGER"
  | "REPORTING_MANAGER"
  | "EMPLOYEE";

type MemberStatus = "ACTIVE" | "INVITED" | "DISABLED";

const ROLE_LABELS: Record<MemberRole, string> = {
  COMPANY_ADMIN: "Company Admin",
  HR_MANAGER: "HR Manager",
  REPORTING_MANAGER: "Reporting Manager",
  EMPLOYEE: "Employee",
};

const STATUS_LABELS: Record<MemberStatus, string> = {
  ACTIVE: "Active",
  INVITED: "Pending approval",
  DISABLED: "Revoked",
};

const STATUS_BADGE_CLASSES: Record<MemberStatus, string> = {
  ACTIVE: "bg-emerald-50 text-emerald-700 border-emerald-200",
  INVITED: "bg-amber-50 text-amber-800 border-amber-200",
  DISABLED: "bg-red-50 text-red-700 border-red-200",
};

type MemberItem = {
  id: string;
  userId: string;
  role: MemberRole;
  status: MemberStatus;
  name: string | null;
  email: string | null;
  createdAt: string;
  isSelf: boolean;
  employee: {
    firstName: string;
    lastName: string;
    employeeNumber: string;
    jobTitle: string | null;
    active: boolean;
  } | null;
};

type StatusFilter = "ALL" | MemberStatus;

export default function CompanyAccounts({
  refreshKey = 0,
  onUpdated,
}: {
  refreshKey?: number;
  onUpdated?: () => void;
}) {
  const [items, setItems] = useState<MemberItem[]>([]);
  const [filter, setFilter] = useState<StatusFilter>("ALL");
  const [confirmId, setConfirmId] = useState("");
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const fetchMembers = useCallback(async (): Promise<MemberItem[]> => {
    const response = await fetch("/api/company/members", {
      cache: "no-store",
    });
    const json = await response.json();
    if (!response.ok) {
      throw new Error(json.error ?? "Could not load company accounts");
    }
    return json.data;
  }, []);

  const load = useCallback(async () => {
    setItems(await fetchMembers());
  }, [fetchMembers]);

  useEffect(() => {
    let active = true;
    fetchMembers()
      .then((data) => {
        if (active) setItems(data);
      })
      .catch((reason) => {
        if (active) {
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not load company accounts",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [fetchMembers, refreshKey]);

  async function revokeAccount(id: string) {
    setBusyId(id);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/company/members/${id}/revoke`, {
        method: "POST",
      });
      const json = await response.json();
      if (!response.ok) {
        throw new Error(json.error ?? "Could not revoke account");
      }
      setConfirmId("");
      setMessage(json.message ?? "Account access revoked.");
      await load();
      onUpdated?.();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not revoke account",
      );
    } finally {
      setBusyId("");
    }
  }

  const visibleItems = items.filter(
    (item) => filter === "ALL" || item.status === filter,
  );

  return (
    <section className="space-y-5">
      <div>
        <h2 className="text-xl font-semibold">Company accounts</h2>
        <p className="mt-1 text-sm text-slate-600">
          View all accounts in your company and revoke access for other users
          when needed.
        </p>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      {message && (
        <p
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {message}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {(
          [
            ["ALL", "All accounts"],
            ["ACTIVE", "Active"],
            ["INVITED", "Pending approval"],
            ["DISABLED", "Revoked"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setFilter(value)}
            aria-pressed={filter === value}
            className={`rounded-lg border px-4 py-2 text-sm ${
              filter === value
                ? "border-indigo-600 bg-indigo-600 text-white"
                : "border-slate-200 bg-white text-slate-700"
            }`}
          >
            {label}
            {" ("}
            {value === "ALL"
              ? items.length
              : items.filter((item) => item.status === value).length}
            {")"}
          </button>
        ))}
      </div>

      <div className="overflow-hidden rounded-xl border bg-white">
        <div className="border-b px-5 py-4">
          <h3 className="font-semibold">
            Accounts ({visibleItems.length})
          </h3>
        </div>

        {visibleItems.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">
            No accounts match this filter.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  {[
                    "Name",
                    "Role",
                    "Email",
                    "Employee number",
                    "Status",
                    "Added",
                    "Actions",
                  ].map((label) => (
                    <th key={label} className="px-4 py-3 font-medium">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody className="divide-y">
                {visibleItems.map((item) => (
                  <tr key={item.id}>
                    <td className="px-4 py-3">
                      {item.employee
                        ? `${item.employee.firstName} ${item.employee.lastName}`
                        : item.name ?? "—"}
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap">
                      {ROLE_LABELS[item.role] ?? item.role}
                    </td>

                    <td className="px-4 py-3">{item.email ?? "—"}</td>

                    <td className="px-4 py-3">
                      {item.employee?.employeeNumber ?? "—"}
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[item.status]}`}
                      >
                        {STATUS_LABELS[item.status]}
                      </span>
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap">
                      {new Date(item.createdAt).toLocaleDateString()}
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap">
                      {item.isSelf ? (
                        <span className="text-xs text-slate-500">
                          Your account
                        </span>
                      ) : item.status === "DISABLED" ? (
                        <span className="text-xs text-slate-400">
                          Access revoked
                        </span>
                      ) : confirmId === item.id ? (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busyId !== ""}
                            onClick={() => revokeAccount(item.id)}
                            className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                          >
                            {busyId === item.id
                              ? "Revoking..."
                              : "Confirm revoke"}
                          </button>
                          <button
                            type="button"
                            disabled={busyId !== ""}
                            onClick={() => setConfirmId("")}
                            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-700 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busyId !== ""}
                          onClick={() => setConfirmId(item.id)}
                          className="rounded-md border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          Revoke account
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
