"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

export type PolicyOption = {
  leaveTypeId: string;
  leaveTypeName: string;
  leaveTypeCode: string;
  paid: boolean;
  requiresApproval: boolean;
  latestPolicy: {
    id: string;
    version: number;
    accountingMethod: string;
    annualEntitlement: string | null;
    accrualPerMonth: string | null;
    allowNegative: boolean;
    allowUnpaid: boolean;
    effectiveFrom: string;
    effectiveTo: string | null;
    countingMode: string;
    minimumNoticeDays: number;
    maxConsecutiveDays: number | null;
  } | null;
  ownBalance: string | null;
};

export type TeamEmployeeOption = {
  id: string;
  firstName: string;
  lastName: string;
  employeeNumber: string;
  workEmail: string;
};

export type LeaveRequestRow = {
  id: string;
  leaveTypeName: string;
  leaveTypeCode: string;
  employeeId: string;
  employeeName: string;
  employeeNumber: string;
  isOwnRequest: boolean;
  applicantRole: string;
  startDate: string;
  endDate: string;
  calculatedDays: string;
  reason: string | null;
  status: string;
  stageLabel: string;
  canDecide: boolean;
  canExceptionApprove: boolean;
  isManagerStageOnly: boolean;
  decisions: Array<{
    id: string;
    outcome: string;
    comment: string | null;
    exceptionType: string | null;
    actorName: string | null;
    createdAt: string;
  }>;
};

type Props = {
  role: "COMPANY_ADMIN" | "HR_MANAGER" | "REPORTING_MANAGER" | "EMPLOYEE";
  hasOwnEmployee: boolean;
  ownEmployeeName: string | null;
  policies: PolicyOption[];
  teamEmployees: TeamEmployeeOption[];
  requests: LeaveRequestRow[];
};

const ROLE_LABELS: Record<string, string> = {
  COMPANY_ADMIN: "Company Admin",
  HR_MANAGER: "HR Manager",
  REPORTING_MANAGER: "Reporting Manager",
  EMPLOYEE: "Employee",
};

const today = () => new Date().toISOString().slice(0, 10);

export default function LeaveWorkspace({
  role,
  hasOwnEmployee,
  ownEmployeeName,
  policies,
  teamEmployees,
  requests,
}: Props) {
  const router = useRouter();
  const canApply =
    role === "EMPLOYEE" || role === "REPORTING_MANAGER" || role === "HR_MANAGER";
  const applicablePolicies = policies.filter((p) => p.latestPolicy !== null);

  const [applyTarget, setApplyTarget] = useState<"SELF" | "EMPLOYEE">(
    hasOwnEmployee ? "SELF" : "EMPLOYEE",
  );
  const [selectedEmployeeId, setSelectedEmployeeId] = useState(
    teamEmployees[0]?.id ?? "",
  );
  const [leaveTypeId, setLeaveTypeId] = useState(
    applicablePolicies[0]?.leaveTypeId ?? "",
  );
  const [startDate, setStartDate] = useState(today());
  const [endDate, setEndDate] = useState(today());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [decidingId, setDecidingId] = useState("");
  const [commentById, setCommentById] = useState<Record<string, string>>({});
  const [exceptionOpenId, setExceptionOpenId] = useState("");
  const [exceptionType, setExceptionType] = useState<
    "NEGATIVE_BALANCE" | "UNPAID_LEAVE" | "POLICY_OVERRIDE"
  >("NEGATIVE_BALANCE");
  const [filter, setFilter] = useState<
    "ALL" | "ACTION_NEEDED" | "MINE" | "DECIDED"
  >("ALL");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function submitLeave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const payload: Record<string, unknown> = {
        leaveTypeId,
        startDate,
        endDate,
        reason: reason.trim() || undefined,
      };
      if (role === "REPORTING_MANAGER" && applyTarget === "EMPLOYEE") {
        payload.employeeId = selectedEmployeeId;
      }

      const res = await fetch("/api/leave-requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Could not submit leave request");
      }
      setReason("");
      setMessage(json.message ?? "Leave request submitted.");
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not submit leave request",
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitDecision(
    requestId: string,
    outcome: "APPROVED" | "REJECTED" | "EXCEPTION_APPROVED",
  ) {
    setDecidingId(requestId);
    setError("");
    setMessage("");
    try {
      const payload: Record<string, unknown> = {
        outcome,
        comment: commentById[requestId]?.trim() || undefined,
      };
      if (outcome === "EXCEPTION_APPROVED") {
        payload.exceptionType = exceptionType;
      }

      const res = await fetch(`/api/leave-requests/${requestId}/decisions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Could not record decision");
      }
      setExceptionOpenId("");
      setCommentById((prev) => ({ ...prev, [requestId]: "" }));
      setMessage(json.message ?? "Decision recorded.");
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not record decision",
      );
    } finally {
      setDecidingId("");
    }
  }

  const visibleRequests = requests.filter((r) => {
    if (filter === "ACTION_NEEDED") return r.canDecide;
    if (filter === "MINE") return r.isOwnRequest;
    if (filter === "DECIDED")
      return r.status === "APPROVED" || r.status === "REJECTED" || r.status === "CANCELLED";
    return true;
  });

  const actionNeededCount = requests.filter((r) => r.canDecide).length;
  const selectedPolicy = policies.find((p) => p.leaveTypeId === leaveTypeId);

  const workflowSummary =
    role === "EMPLOYEE"
      ? "Apply for leave under active company policies. Requests are reviewed by a Reporting Manager and approved by HR."
      : role === "REPORTING_MANAGER"
        ? "Apply for your own leave (approved by HR) or submit leave on behalf of an employee. Review pending employee requests before HR final approval."
        : role === "HR_MANAGER"
          ? "Apply for your own leave (approved by Company Admin). Give final approval to manager-endorsed employee requests and manager leave requests."
          : "Review and approve or reject leave requests submitted by HR Managers. Leave policies are configured under Leave policies.";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-indigo-600">
            {ROLE_LABELS[role] ?? role}
          </p>
          <h1 className="mt-1 text-3xl font-semibold">Leave management</h1>
          <p className="mt-2 max-w-3xl text-slate-600">{workflowSummary}</p>
        </div>
        {(role === "HR_MANAGER" || role === "COMPANY_ADMIN") && (
          <Link
            href="/company/leave-policies"
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Manage leave policies
          </Link>
        )}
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

      {canApply && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">
            Active leave policies{hasOwnEmployee ? " & your balances" : ""}
          </h2>
          {!applicablePolicies.length ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
              No active leave policies have been configured yet. An HR Manager
              or Company Admin must create a leave type and policy version
              before leave can be requested.
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {applicablePolicies.map((p) => {
                const pol = p.latestPolicy!;
                const entitlementText =
                  pol.accountingMethod === "FIXED_ENTITLEMENT"
                    ? `${pol.annualEntitlement ?? "0"} days/year`
                    : pol.accountingMethod === "ACCRUAL"
                      ? `${pol.accrualPerMonth ?? "0"} days/month`
                      : "Manual assignment";
                return (
                  <div
                    key={p.leaveTypeId}
                    className="rounded-xl border border-slate-200 bg-white p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-semibold">{p.leaveTypeName}</h3>
                        <p className="text-xs text-slate-500">
                          {p.leaveTypeCode} · {p.paid ? "Paid" : "Unpaid"} · v
                          {pol.version}
                        </p>
                      </div>
                      {hasOwnEmployee && p.ownBalance !== null && (
                        <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700">
                          Balance: {p.ownBalance}d
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-xs text-slate-600">
                      {entitlementText} ·{" "}
                      {pol.countingMode.replaceAll("_", " ").toLowerCase()}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Notice: {pol.minimumNoticeDays}d
                      {pol.maxConsecutiveDays !== null
                        ? ` · Max: ${pol.maxConsecutiveDays}d`
                        : ""}
                      {pol.allowNegative ? " · Negative allowed" : ""}
                      {pol.allowUnpaid ? " · Unpaid fallback" : ""}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {canApply && (
        <form
          onSubmit={submitLeave}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Apply for leave</h2>
            {ownEmployeeName && (
              <span className="text-xs text-slate-500">
                Signed in as {ownEmployeeName}
              </span>
            )}
          </div>

          {!hasOwnEmployee && role !== "REPORTING_MANAGER" ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
              Your account is not linked to an active employee record yet.
              Contact your Company Admin or HR Manager.
            </p>
          ) : (
            <>
              {role === "REPORTING_MANAGER" && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <span className="block text-sm font-medium">Apply for</span>
                    <div className="mt-2 flex flex-wrap gap-4 text-sm">
                      {hasOwnEmployee && (
                        <label className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="applyTarget"
                            checked={applyTarget === "SELF"}
                            onChange={() => setApplyTarget("SELF")}
                          />
                          Myself (approved by HR)
                        </label>
                      )}
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="applyTarget"
                          checked={applyTarget === "EMPLOYEE"}
                          onChange={() => setApplyTarget("EMPLOYEE")}
                        />
                        On behalf of employee (approved by HR)
                      </label>
                    </div>
                  </div>
                  {applyTarget === "EMPLOYEE" && (
                    <label className="block text-sm font-medium">
                      Select employee
                      <select
                        required
                        value={selectedEmployeeId}
                        onChange={(e) => setSelectedEmployeeId(e.target.value)}
                        className="mt-1 w-full rounded-lg border px-3 py-2 font-normal"
                      >
                        <option value="">Choose an employee</option>
                        {teamEmployees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {emp.firstName} {emp.lastName} (#
                            {emp.employeeNumber})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-3">
                <label className="block text-sm font-medium">
                  Leave policy / type
                  <select
                    required
                    value={leaveTypeId}
                    onChange={(e) => setLeaveTypeId(e.target.value)}
                    className="mt-1 w-full rounded-lg border px-3 py-2 font-normal"
                  >
                    <option value="">Select leave type</option>
                    {applicablePolicies.map((p) => (
                      <option key={p.leaveTypeId} value={p.leaveTypeId}>
                        {p.leaveTypeName} ({p.leaveTypeCode})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-sm font-medium">
                  Start date
                  <input
                    required
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border px-3 py-2 font-normal"
                  />
                </label>
                <label className="block text-sm font-medium">
                  End date
                  <input
                    required
                    type="date"
                    min={startDate}
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border px-3 py-2 font-normal"
                  />
                </label>
              </div>

              {selectedPolicy?.latestPolicy && (
                <p className="text-xs text-slate-500">
                  Policy v{selectedPolicy.latestPolicy.version} effective from{" "}
                  {selectedPolicy.latestPolicy.effectiveFrom.slice(0, 10)}
                  {selectedPolicy.latestPolicy.effectiveTo
                    ? ` to ${selectedPolicy.latestPolicy.effectiveTo.slice(0, 10)}`
                    : ""}
                  . Chargeable days are calculated using company working days
                  and holidays.
                </p>
              )}

              <label className="block text-sm font-medium">
                Reason (optional)
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={2000}
                  rows={2}
                  placeholder="Provide context for the reviewer..."
                  className="mt-1 w-full rounded-lg border px-3 py-2 font-normal"
                />
              </label>

              <button
                type="submit"
                disabled={
                  busy ||
                  !applicablePolicies.length ||
                  !leaveTypeId ||
                  (role === "REPORTING_MANAGER" &&
                    applyTarget === "EMPLOYEE" &&
                    !selectedEmployeeId)
                }
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {busy ? "Submitting…" : "Submit leave request"}
              </button>
            </>
          )}
        </form>
      )}

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Leave requests</h2>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["ALL", `All (${requests.length})`],
                ["ACTION_NEEDED", `Needs my action (${actionNeededCount})`],
                ...(canApply
                  ? [
                      [
                        "MINE",
                        `My requests (${requests.filter((r) => r.isOwnRequest).length})`,
                      ] as const,
                    ]
                  : []),
                ["DECIDED", "Decided"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                className={`rounded-lg border px-3 py-1.5 text-sm ${
                  filter === value
                    ? "border-indigo-600 bg-indigo-600 text-white"
                    : "border-slate-200 bg-white text-slate-700"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                {[
                  "Applicant",
                  "Leave type",
                  "Dates",
                  "Days",
                  "Stage & status",
                  "Actions",
                ].map((h) => (
                  <th key={h} className="px-4 py-3 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRequests.map((r) => (
                <tr key={r.id} className="align-top">
                  <td className="px-4 py-3">
                    <div className="font-medium">
                      {r.employeeName}
                      {r.isOwnRequest ? " (You)" : ""}
                    </div>
                    <div className="text-xs text-slate-500">
                      {ROLE_LABELS[r.applicantRole] ?? r.applicantRole} · #
                      {r.employeeNumber}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div>{r.leaveTypeName}</div>
                    {r.reason && (
                      <p className="mt-1 max-w-xs text-xs text-slate-500">
                        {r.reason}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {r.startDate} – {r.endDate}
                  </td>
                  <td className="px-4 py-3">{r.calculatedDays}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        r.status === "APPROVED"
                          ? "bg-emerald-50 text-emerald-700"
                          : r.status === "REJECTED"
                            ? "bg-red-50 text-red-700"
                            : "bg-amber-50 text-amber-800"
                      }`}
                    >
                      {r.stageLabel}
                    </span>
                    {r.decisions.length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-xs text-slate-500">
                        {r.decisions.map((d) => (
                          <li key={d.id}>
                            {d.actorName ?? "Reviewer"}:{" "}
                            {d.outcome.replaceAll("_", " ")}
                            {d.comment ? ` — ${d.comment}` : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {r.canDecide ? (
                      <div className="min-w-52 space-y-2">
                        <input
                          type="text"
                          placeholder="Optional note..."
                          value={commentById[r.id] ?? ""}
                          onChange={(e) =>
                            setCommentById((prev) => ({
                              ...prev,
                              [r.id]: e.target.value,
                            }))
                          }
                          className="w-full rounded-md border border-slate-200 px-2.5 py-1 text-xs"
                        />
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={decidingId !== ""}
                            onClick={() => submitDecision(r.id, "APPROVED")}
                            className="rounded-md bg-indigo-600 px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
                          >
                            {decidingId === r.id
                              ? "Saving…"
                              : r.isManagerStageOnly
                                ? "Approve & forward to HR"
                                : "Approve"}
                          </button>
                          <button
                            type="button"
                            disabled={decidingId !== ""}
                            onClick={() => submitDecision(r.id, "REJECTED")}
                            className="rounded-md border border-red-200 px-3 py-1 text-xs font-medium text-red-700 disabled:opacity-50"
                          >
                            Reject
                          </button>
                          {r.canExceptionApprove && (
                            <button
                              type="button"
                              disabled={decidingId !== ""}
                              onClick={() =>
                                setExceptionOpenId(
                                  exceptionOpenId === r.id ? "" : r.id,
                                )
                              }
                              className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-700"
                            >
                              Exception
                            </button>
                          )}
                        </div>
                        {exceptionOpenId === r.id && (
                          <div className="flex flex-wrap items-center gap-2 rounded-md bg-slate-50 p-2">
                            <select
                              value={exceptionType}
                              onChange={(e) =>
                                setExceptionType(
                                  e.target.value as
                                    | "NEGATIVE_BALANCE"
                                    | "UNPAID_LEAVE"
                                    | "POLICY_OVERRIDE",
                                )
                              }
                              className="rounded border px-2 py-1 text-xs"
                            >
                              <option value="NEGATIVE_BALANCE">
                                Negative balance
                              </option>
                              <option value="UNPAID_LEAVE">Unpaid leave</option>
                              <option value="POLICY_OVERRIDE">
                                Policy override
                              </option>
                            </select>
                            <button
                              type="button"
                              disabled={decidingId !== ""}
                              onClick={() =>
                                submitDecision(r.id, "EXCEPTION_APPROVED")
                              }
                              className="rounded bg-amber-600 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50"
                            >
                              Confirm exception
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400">
                        {r.status === "PENDING" || r.status === "NEEDS_REVIEW"
                          ? "No action for your role"
                          : "Completed"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {!visibleRequests.length && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-8 text-center text-slate-500"
                  >
                    No leave requests match this view.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
