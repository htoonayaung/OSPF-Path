import { CheckCircle2, Download, Eye, RotateCcw, X, XCircle } from 'lucide-react';
import { useState } from 'react';
import { UI_COPY } from '../i18n/labels';
import {
  VENDOR_LABELS,
  type ChangeStatus,
  type OspfCostChange,
  type RollbackResponse,
  type UiLang,
  type UserRole,
} from '../types/ospf';

interface ChangeHistoryTableProps {
  changes: OspfCostChange[];
  authToken: string;
  userRole: UserRole;
  onRollbackSuccess: (result: RollbackResponse) => void;
  lang: UiLang;
}

export function ChangeHistoryTable({
  changes,
  authToken,
  userRole,
  onRollbackSuccess,
  lang,
}: ChangeHistoryTableProps) {
  const t = UI_COPY[lang];
  const canOperate = userRole === 'operator' || userRole === 'admin';

  const [statusFilter, setStatusFilter] = useState<'all' | ChangeStatus>('all');
  const [inspecting, setInspecting] = useState<OspfCostChange | null>(null);
  const [confirmingRollback, setConfirmingRollback] = useState<OspfCostChange | null>(null);
  const [saveConfigOnRollback, setSaveConfigOnRollback] = useState<boolean>(true);
  const [isRollingBack, setIsRollingBack] = useState<boolean>(false);
  const [rollbackError, setRollbackError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'pdf' | 'report' | null>(null);

  const filtered =
    statusFilter === 'all' ? changes : changes.filter((c) => c.status === statusFilter);

  const formatDateTime = (iso: string | null) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString([], {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  const handleExport = async (format: 'csv' | 'pdf') => {
    setExportingFormat(format);
    try {
      const res = await fetch(
        `/api/ospf/changes/export?format=${format}&status=${encodeURIComponent(statusFilter)}`,
        {
          headers: { Authorization: `Bearer ${authToken}` },
        }
      );
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ospf-cost-audit.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExportingFormat(null);
    }
  };

  const handleExportFullReport = async () => {
    setExportingFormat('report');
    try {
      const res = await fetch(
        `/api/ospf/report/export?format=pdf&status=${encodeURIComponent(statusFilter)}`,
        {
          headers: { Authorization: `Bearer ${authToken}` },
        }
      );
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'ospf-full-operations-report.pdf';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExportingFormat(null);
    }
  };

  const executeRollback = async () => {
    if (!confirmingRollback) return;
    setIsRollingBack(true);
    setRollbackError(null);
    try {
      const res = await fetch(`/api/ospf/cost/${confirmingRollback.id}/rollback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ save_config: saveConfigOnRollback }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRollbackError(data.detail || 'Rollback failed');
        return;
      }
      onRollbackSuccess(data as RollbackResponse);
      setConfirmingRollback(null);
    } catch {
      setRollbackError('Network error while executing rollback.');
    } finally {
      setIsRollingBack(false);
    }
  };

  const renderStatus = (status: ChangeStatus) => {
    if (status === 'applied') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>Applied</span>
        </span>
      );
    }
    if (status === 'rolled_back') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
          <span>Rolled Back</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Failed</span>
      </span>
    );
  };

  const renderTrafficShift = (chg: OspfCostChange) => {
    if (chg.pre_util_in_pct === null || chg.post_util_in_pct === null) {
      return <span className="font-mono text-xs text-slate-400">—</span>;
    }
    const delta = Number((chg.post_util_in_pct - chg.pre_util_in_pct).toFixed(1));
    const deltaColor =
      delta < 0 ? 'text-emerald-700' : delta > 0 ? 'text-amber-700' : 'text-slate-500';
    return (
      <div className="font-mono text-xs tabular-nums">
        <div className="text-slate-800">
          {chg.pre_util_in_pct.toFixed(1)}% → {chg.post_util_in_pct.toFixed(1)}%
        </div>
        <div className={`text-[11px] font-semibold ${deltaColor}`}>
          {delta > 0 ? `+${delta.toFixed(1)}%` : `${delta.toFixed(1)}%`} In
        </div>
      </div>
    );
  };

  return (
    <>
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">{t.historyTitle}</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Pre/post traffic shift snapshots, guardrails audit trail, CSV/PDF export, and one-click SSH rollback
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['all', 'applied', 'rolled_back', 'failed'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'all'
                    ? 'All'
                    : st === 'applied'
                    ? 'Applied'
                    : st === 'rolled_back'
                    ? 'Rolled Back'
                    : 'Failed'}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => handleExport('csv')}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'csv' ? 'Exporting...' : t.exportCsv}</span>
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => handleExport('pdf')}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'pdf' ? 'Exporting...' : t.exportPdf}</span>
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={handleExportFullReport}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportingFormat === 'report' ? 'Generating...' : t.exportFullReport}</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <th className="py-3 pl-5 pr-4">Timestamp</th>
                <th className="px-4 py-3">Router &amp; Interface</th>
                <th className="px-4 py-3 text-right">Cost Change</th>
                <th className="px-4 py-3 text-right">Traffic Shift</th>
                <th className="px-4 py-3">Reason &amp; Operator</th>
                <th className="px-4 py-3">Status</th>
                <th className="py-3 pl-4 pr-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500">
                    No cost change records found for this filter.
                  </td>
                </tr>
              ) : (
                filtered.map((chg) => (
                  <tr key={chg.id} className="transition-colors hover:bg-slate-50/90">
                    <td className="py-3 pl-5 pr-4 align-middle">
                      <div className="font-mono text-xs text-slate-900 tabular-nums">
                        {formatDateTime(chg.created_at)}
                      </div>
                      {chg.rolled_back_at && (
                        <div className="mt-0.5 font-mono text-[11px] text-amber-700 tabular-nums">
                          Reverted {formatDateTime(chg.rolled_back_at)}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3 align-middle">
                      <div className="font-mono text-xs font-semibold text-slate-900">
                        {chg.hostname}
                      </div>
                      <div className="mt-0.5 font-mono text-xs text-slate-500">
                        {chg.if_name} · {VENDOR_LABELS[chg.vendor]}
                      </div>
                    </td>

                    <td className="px-4 py-3 align-middle text-right font-mono text-xs tabular-nums">
                      <span className="text-slate-500">{chg.old_cost}</span>
                      <span className="mx-1.5 text-slate-400">→</span>
                      <span className="font-semibold text-slate-900">{chg.new_cost}</span>
                    </td>

                    <td className="px-4 py-3 align-middle text-right">
                      {renderTrafficShift(chg)}
                    </td>

                    <td className="max-w-xs px-4 py-3 align-middle">
                      <p className="truncate text-xs text-slate-800" title={chg.reason}>
                        {chg.reason}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        by {chg.applied_by} · ID #{chg.id}
                      </p>
                    </td>

                    <td className="px-4 py-3 align-middle">{renderStatus(chg.status)}</td>

                    <td className="py-3 pl-4 pr-5 align-middle text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setInspecting(chg)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>{t.viewCli}</span>
                        </button>
                        {canOperate && chg.status === 'applied' && (
                          <button
                            type="button"
                            onClick={() => {
                              setRollbackError(null);
                              setConfirmingRollback(chg);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>{t.rollbackBtn}</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {inspecting && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Change #{inspecting.id} — CLI &amp; Post-Check
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {inspecting.hostname} · {inspecting.if_name} · {inspecting.old_cost} →{' '}
                  {inspecting.new_cost}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspecting(null)}
                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 px-6 py-5">
              {inspecting.pre_check_summary && (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-700">
                  <span className="font-semibold text-slate-900">Guardrails:</span>{' '}
                  <span className="font-mono">{inspecting.pre_check_summary}</span>
                </div>
              )}
              {inspecting.guardrail_warnings && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
                  {inspecting.guardrail_warnings}
                </div>
              )}
              {inspecting.pre_util_in_pct !== null && inspecting.post_util_in_pct !== null && (
                <div className="grid grid-cols-2 gap-3 rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-xs font-mono tabular-nums">
                  <div>
                    <span className="text-slate-500">Pre-Change Util (In / Out)</span>
                    <div className="mt-0.5 font-semibold text-slate-900">
                      {inspecting.pre_util_in_pct.toFixed(1)}% /{' '}
                      {(inspecting.pre_util_out_pct ?? 0).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500">Post-Change Util (In / Out)</span>
                    <div className="mt-0.5 font-semibold text-slate-900">
                      {inspecting.post_util_in_pct.toFixed(1)}% /{' '}
                      {(inspecting.post_util_out_pct ?? 0).toFixed(1)}%
                    </div>
                  </div>
                </div>
              )}
              <div>
                <p className="mb-1.5 text-xs font-medium text-slate-700">Rendered Config CLI</p>
                <pre className="overflow-x-auto rounded-md bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  {inspecting.rendered_cli}
                </pre>
              </div>
              {inspecting.post_check_output && (
                <div>
                  <p className="mb-1.5 text-xs font-medium text-slate-700">
                    Router Post-Check Output
                  </p>
                  <pre className="overflow-x-auto rounded-md bg-slate-900 p-4 font-mono text-xs leading-relaxed text-emerald-300">
                    {inspecting.post_check_output}
                  </pre>
                </div>
              )}
              {inspecting.error_message && (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  {inspecting.error_message}
                </div>
              )}
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setInspecting(null)}
                  className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                >
                  {t.close}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {confirmingRollback && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">{t.confirmRollbackTitle}</h3>
              <button
                type="button"
                onClick={() => setConfirmingRollback(null)}
                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 px-6 py-5">
              <p className="text-sm text-slate-600">{t.confirmRollbackBody}</p>
              <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-500">Device / Interface</span>
                  <span className="font-mono font-medium text-slate-900">
                    {confirmingRollback.hostname} · {confirmingRollback.if_name}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Restore Cost</span>
                  <span className="font-mono font-semibold text-amber-800 tabular-nums">
                    {confirmingRollback.new_cost} → {confirmingRollback.old_cost}
                  </span>
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={saveConfigOnRollback}
                  onChange={(e) => setSaveConfigOnRollback(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700"
                />
                <span>{t.saveConfigLabel}</span>
              </label>
              {rollbackError && (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  {rollbackError}
                </div>
              )}
              <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => setConfirmingRollback(null)}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  onClick={executeRollback}
                  disabled={isRollingBack}
                  className="rounded-md bg-amber-700 px-4 py-2 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  {isRollingBack ? 'Rolling back...' : t.confirmRollbackBtn}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
