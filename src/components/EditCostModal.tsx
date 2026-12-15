import { AlertTriangle, CheckCircle2, Link2, ShieldAlert, ShieldCheck, Terminal, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { UI_COPY } from '../i18n/labels';
import {
  VENDOR_LABELS,
  type ApplyCostResponse,
  type OspfCostPreviewResponse,
  type OspfInterface,
  type UiLang,
} from '../types/ospf';

interface EditCostModalProps {
  iface: OspfInterface;
  authToken: string;
  onClose: () => void;
  onApplied: (result: ApplyCostResponse) => void;
  lang: UiLang;
}

export function EditCostModal({
  iface,
  authToken,
  onClose,
  onApplied,
  lang,
}: EditCostModalProps) {
  const t = UI_COPY[lang];

  const [newCostInput, setNewCostInput] = useState<string>(String(iface.current_cost));
  const [reason, setReason] = useState<string>('');
  const [saveConfig, setSaveConfig] = useState<boolean>(true);
  const [applyToPair, setApplyToPair] = useState<boolean>(Boolean(iface.pair));
  const [ackDrainRisk, setAckDrainRisk] = useState<boolean>(false);
  const [preview, setPreview] = useState<OspfCostPreviewResponse | null>(null);
  const [applyResult, setApplyResult] = useState<ApplyCostResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPreviewing, setIsPreviewing] = useState<boolean>(false);
  const [isApplying, setIsApplying] = useState<boolean>(false);

  const parsedCost = Number(newCostInput);
  const isCostValid = Number.isInteger(parsedCost) && parsedCost >= 1 && parsedCost <= 65535;
  const isChanged = isCostValid && parsedCost !== iface.current_cost;

  const needsDrainAck = Boolean(
    preview?.pre_checks?.is_drain_cost && !preview?.pre_checks?.has_backup_path
  );
  const preCheckBlocked = Boolean(preview && !preview.pre_checks.neighbor_ok);

  const handlePreview = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setApplyResult(null);
    setAckDrainRisk(false);

    if (!isCostValid) {
      setErrorMsg('OSPF cost must be an integer between 1 and 65535.');
      return;
    }

    setIsPreviewing(true);
    try {
      const res = await fetch('/api/ospf/cost/preview', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          interface_id: iface.id,
          new_cost: parsedCost,
          save_config: saveConfig,
          apply_to_pair: Boolean(iface.pair && applyToPair),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.detail || 'Failed to generate CLI preview');
        return;
      }
      setPreview(data as OspfCostPreviewResponse);
    } catch {
      setErrorMsg('Network error while generating CLI preview.');
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleApply = async () => {
    setErrorMsg(null);
    if (!isCostValid) {
      setErrorMsg('OSPF cost must be an integer between 1 and 65535.');
      return;
    }
    if (!isChanged) {
      setErrorMsg(`Cost is already set to ${iface.current_cost}. Enter a different cost.`);
      return;
    }
    if (reason.trim().length < 3) {
      setErrorMsg('Please enter a brief change reason or ticket reference (at least 3 characters).');
      return;
    }
    if (needsDrainAck && !ackDrainRisk) {
      setErrorMsg('Confirm the link drain risk checkbox before pushing cost 65535 without a backup path.');
      return;
    }

    setIsApplying(true);
    try {
      const res = await fetch('/api/ospf/cost/apply', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          interface_id: iface.id,
          new_cost: parsedCost,
          reason: reason.trim(),
          save_config: saveConfig,
          apply_to_pair: Boolean(iface.pair && applyToPair),
          acknowledge_drain_risk: ackDrainRisk,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.detail || 'Failed to apply OSPF cost change');
        return;
      }
      const result = data as ApplyCostResponse;
      setApplyResult(result);
      onApplied(result);
    } catch {
      setErrorMsg('Network error while applying OSPF cost change.');
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-cost-modal-title"
    >
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="edit-cost-modal-title" className="text-base font-semibold text-slate-900">
              {t.modalTitle}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              <span className="font-mono font-medium text-slate-700">{iface.hostname}</span>
              {' · '}
              <span className="font-mono">{iface.if_name}</span>
              {' · '}
              <span>{VENDOR_LABELS[iface.vendor]}</span>
              {' · '}
              <span className="font-mono">Area {iface.area_id}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handlePreview} className="space-y-4 px-6 py-5">
          <div className="grid grid-cols-3 gap-3 rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
            <div>
              <span className="text-slate-500">Current Cost</span>
              <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {iface.current_cost}
              </p>
            </div>
            <div>
              <span className="text-slate-500">Default Cost</span>
              <p className="mt-0.5 font-mono text-sm font-medium text-slate-700 tabular-nums">
                {iface.default_cost}
              </p>
            </div>
            <div>
              <span className="text-slate-500">Current Util (In / Out)</span>
              <p className="mt-0.5 font-mono text-sm font-medium text-slate-700 tabular-nums">
                {iface.util_in_pct.toFixed(1)}% / {iface.util_out_pct.toFixed(1)}%
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="new-cost-input" className="block text-xs font-medium text-slate-700">
                {t.newCostLabel}
              </label>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  id="new-cost-input"
                  type="number"
                  min={1}
                  max={65535}
                  step={1}
                  value={newCostInput}
                  onChange={(e) => {
                    setNewCostInput(e.target.value);
                    setPreview(null);
                    setApplyResult(null);
                    setAckDrainRisk(false);
                  }}
                  disabled={Boolean(applyResult)}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600 disabled:bg-slate-100"
                />
                <button
                  type="button"
                  disabled={Boolean(applyResult)}
                  onClick={() => {
                    setNewCostInput('65535');
                    setPreview(null);
                    setApplyResult(null);
                    setAckDrainRisk(false);
                  }}
                  className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 font-mono text-[11px] font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  Drain (65535)
                </button>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={Boolean(applyResult)}
                  onClick={() => {
                    setNewCostInput(String(iface.default_cost));
                    setPreview(null);
                    setApplyResult(null);
                    setAckDrainRisk(false);
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  Default ({iface.default_cost})
                </button>
                <button
                  type="button"
                  disabled={Boolean(applyResult)}
                  onClick={() => {
                    setNewCostInput(String(Math.min(65535, iface.current_cost + 50)));
                    setPreview(null);
                    setApplyResult(null);
                    setAckDrainRisk(false);
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  +50
                </button>
                <button
                  type="button"
                  disabled={Boolean(applyResult)}
                  onClick={() => {
                    setNewCostInput(String(Math.min(65535, iface.current_cost + 200)));
                    setPreview(null);
                    setApplyResult(null);
                    setAckDrainRisk(false);
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  +200
                </button>
              </div>
              {!isCostValid && newCostInput !== '' && (
                <p className="mt-1 text-xs text-red-700">Must be an integer from 1 to 65535.</p>
              )}
            </div>

            <div>
              <label htmlFor="reason-input" className="block text-xs font-medium text-slate-700">
                {t.reasonLabel}
              </label>
              <input
                id="reason-input"
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. CHG-4821: Drain traffic off congested link"
                disabled={Boolean(applyResult)}
                className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600 disabled:bg-slate-100"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50/70 px-4 py-3">
            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={saveConfig}
                disabled={Boolean(applyResult)}
                onChange={(e) => {
                  setSaveConfig(e.target.checked);
                  setPreview(null);
                }}
                className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>{t.saveConfigLabel}</span>
            </label>

            {iface.pair && (
              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyToPair}
                  disabled={Boolean(applyResult)}
                  onChange={(e) => {
                    setApplyToPair(e.target.checked);
                    setPreview(null);
                  }}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>
                  <span className="inline-flex items-center gap-1 font-medium text-blue-800">
                    <Link2 className="h-3.5 w-3.5" />
                    {t.applyPairLabel}
                  </span>
                  <span className="mt-0.5 block font-mono text-[11px] text-slate-500">
                    Pair {iface.pair.pair_name} · Peer: {iface.pair.peer_label}
                  </span>
                </span>
              </label>
            )}
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {preview && !applyResult && (
            <div className="space-y-3">
              <div
                className={`rounded-md border px-4 py-3 text-xs ${
                  !preview.pre_checks.neighbor_ok
                    ? 'border-red-200 bg-red-50 text-red-900'
                    : preview.pre_checks.drain_warning
                    ? 'border-amber-200 bg-amber-50 text-amber-950'
                    : 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                }`}
              >
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    {preview.pre_checks.neighbor_ok ? (
                      <ShieldCheck className="h-4 w-4 text-emerald-700" />
                    ) : (
                      <ShieldAlert className="h-4 w-4 text-red-700" />
                    )}
                    <span>Pre-Check Guardrails</span>
                  </span>
                  <span className="font-mono text-[11px]">
                    Mode: {preview.pre_checks.commit_confirmed_mode}
                  </span>
                </div>

                <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px] sm:grid-cols-3">
                  <div>
                    Neighbor:{' '}
                    <strong className={preview.pre_checks.neighbor_ok ? 'text-emerald-800' : 'text-red-700'}>
                      {preview.pre_checks.neighbor_state}
                    </strong>
                  </div>
                  <div>
                    Alternate Paths:{' '}
                    <strong>{preview.pre_checks.alternate_paths_count}</strong>
                  </div>
                  <div>
                    Auto-Rollback: <strong>Armed</strong>
                  </div>
                </div>

                {preview.pre_checks.drain_warning && (
                  <p className="mt-2 border-t border-amber-200/80 pt-2 font-medium text-amber-900">
                    {preview.pre_checks.drain_warning}
                  </p>
                )}

                {needsDrainAck && (
                  <label className="mt-2 flex items-center gap-2 font-medium text-red-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ackDrainRisk}
                      onChange={(e) => setAckDrainRisk(e.target.checked)}
                      className="rounded border-red-400 text-red-700"
                    />
                    <span>Acknowledge link drain risk (no alternate OSPF path detected on router)</span>
                  </label>
                )}
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                    <Terminal className="h-3.5 w-3.5 text-slate-500" />
                    <span>
                      {t.cliPreviewTitle} ({preview.hostname} · {preview.if_name})
                    </span>
                  </span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    Cost {preview.old_cost} → {preview.new_cost}
                  </span>
                </div>
                <pre className="overflow-x-auto rounded-md bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  {preview.rendered_cli}
                </pre>
                <p className="mt-1 text-xs text-slate-500">
                  Post-check:{' '}
                  <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-800">
                    {preview.post_check_command}
                  </code>
                </p>
              </div>

              {preview.peer_preview && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-blue-800">
                      <Link2 className="h-3.5 w-3.5" />
                      <span>
                        Paired B-End CLI ({preview.peer_preview.hostname} ·{' '}
                        {preview.peer_preview.if_name})
                      </span>
                    </span>
                    <span className="font-mono text-slate-600 tabular-nums">
                      Cost {preview.peer_preview.old_cost} → {preview.peer_preview.new_cost}
                    </span>
                  </div>
                  <pre className="overflow-x-auto rounded-md bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
                    {preview.peer_preview.rendered_cli}
                  </pre>
                </div>
              )}
            </div>
          )}

          {applyResult && (
            <div className="space-y-3 rounded-md border border-emerald-200 bg-emerald-50/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800">
                <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                <span>
                  Change #{applyResult.change.id} applied ({applyResult.change.old_cost} →{' '}
                  {applyResult.change.new_cost})
                  {applyResult.peer_change
                    ? ` + Paired Change #${applyResult.peer_change.id} applied`
                    : ''}
                  .
                </span>
              </div>
              {applyResult.change.pre_check_summary && (
                <p className="font-mono text-[11px] text-emerald-900">
                  Guardrails: {applyResult.change.pre_check_summary}
                </p>
              )}
              {applyResult.change.pre_util_in_pct !== null &&
                applyResult.change.post_util_in_pct !== null && (
                  <p className="font-mono text-[11px] text-slate-700 tabular-nums">
                    Traffic Shift (In): {applyResult.change.pre_util_in_pct.toFixed(1)}% →{' '}
                    {applyResult.change.post_util_in_pct.toFixed(1)}%
                  </p>
                )}
              <div>
                <p className="mb-1 text-xs font-medium text-slate-700">{t.postCheckTitle}</p>
                <pre className="overflow-x-auto rounded-md bg-slate-900 p-3.5 font-mono text-xs leading-relaxed text-emerald-300">
                  {applyResult.post_check_output}
                </pre>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            {applyResult ? (
              <button
                type="button"
                onClick={onClose}
                className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
              >
                {t.close}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isPreviewing || !isCostValid}
                  className="rounded-md border border-slate-800 bg-white px-4 py-2 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                >
                  {isPreviewing ? 'Rendering...' : t.previewCli}
                </button>
                <button
                  type="button"
                  onClick={handleApply}
                  disabled={
                    !preview ||
                    !isChanged ||
                    isApplying ||
                    preCheckBlocked ||
                    (needsDrainAck && !ackDrainRisk)
                  }
                  className="rounded-md bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isApplying ? 'Applying...' : t.applyChange}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
