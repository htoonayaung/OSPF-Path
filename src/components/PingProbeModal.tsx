import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Play,
  Sliders,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { UI_COPY } from '../i18n/labels';
import {
  VENDOR_LABELS,
  type LatencyStatus,
  type LinkPingSample,
  type OspfInterface,
  type P2pPingResponse,
  type PingThresholds,
  type UiLang,
  type UserRole,
} from '../types/ospf';

interface PingProbeModalProps {
  iface: OspfInterface;
  authToken: string;
  userRole: UserRole;
  dryRun: boolean;
  lang: UiLang;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onOpenEditCost: (iface: OspfInterface) => void;
}

function formatLatencyMeta(status: LatencyStatus) {
  switch (status) {
    case 'good':
      return { label: 'GOOD', tone: 'text-emerald-700', Icon: CheckCircle2 };
    case 'degraded':
      return { label: 'DEGRADED', tone: 'text-amber-700', Icon: AlertTriangle };
    case 'critical':
      return { label: 'CRITICAL', tone: 'text-red-700', Icon: AlertTriangle };
    case 'down':
      return { label: 'DOWN', tone: 'text-red-700', Icon: XCircle };
    default:
      return { label: 'UNPROBED', tone: 'text-slate-500', Icon: Activity };
  }
}

export function PingProbeModal({
  iface,
  authToken,
  userRole,
  dryRun,
  lang,
  onClose,
  onUpdated,
  onOpenEditCost,
}: PingProbeModalProps) {
  const t = UI_COPY[lang];
  const canOperate = userRole === 'operator' || userRole === 'admin';
  const isAdmin = userRole === 'admin';

  const [currentIface, setCurrentIface] = useState<OspfInterface>(iface);
  const [samples, setSamples] = useState<LinkPingSample[]>([]);
  const [recommendedCmd, setRecommendedCmd] = useState<string | null>(null);
  const [thresholds, setThresholds] = useState<PingThresholds>({
    warn_rtt_ms: 25,
    crit_rtt_ms: 80,
    warn_loss_pct: 2,
    crit_loss_pct: 10,
  });

  const [count, setCount] = useState<number>(5);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(true);
  const [probing, setProbing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latestOutput, setLatestOutput] = useState<string | null>(null);
  const [latestAlert, setLatestAlert] = useState<string | null>(null);

  const [editingP2p, setEditingP2p] = useState<boolean>(false);
  const [localIpInput, setLocalIpInput] = useState<string>(iface.local_p2p_ip ?? '');
  const [peerIpInput, setPeerIpInput] = useState<string>(iface.peer_p2p_ip ?? '');
  const [savingP2p, setSavingP2p] = useState<boolean>(false);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/ospf/interfaces/${iface.id}/ping-history`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.detail || 'Failed to load /30 ping probe history');
        return;
      }
      setRecommendedCmd(data.recommended_command ?? null);
      if (data.thresholds) setThresholds(data.thresholds);
      const list = (data.samples ?? []) as LinkPingSample[];
      setSamples(list);
      if (list[0]?.raw_output) {
        setLatestOutput(list[0].raw_output);
      }
    } catch {
      setErrorMsg('Network error loading /30 ping history.');
    } finally {
      setLoadingHistory(false);
    }
  }, [iface.id, authToken]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleRunPing = async (simulateDegraded: boolean) => {
    if (!canOperate) return;
    setProbing(true);
    setErrorMsg(null);
    setLatestAlert(null);
    try {
      const res = await fetch(`/api/ospf/interfaces/${currentIface.id}/ping`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          count,
          simulate_degraded: simulateDegraded,
        }),
      });
      const data = (await res.json()) as P2pPingResponse & { detail?: string };
      if (!res.ok) {
        setErrorMsg(data.detail || 'Failed to execute /30 P2P ping probe');
        return;
      }
      if (data.interface) {
        setCurrentIface(data.interface);
      }
      setLatestOutput(data.probe.raw_output);
      setLatestAlert(data.probe.alert_message);
      await loadHistory();
      await onUpdated();
    } catch {
      setErrorMsg('Network error executing /30 P2P ping probe.');
    } finally {
      setProbing(false);
    }
  };

  const handleSaveP2pIps = async (e: FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSavingP2p(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/ospf/interfaces/${currentIface.id}/p2p`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          local_p2p_ip: localIpInput.trim() || null,
          peer_p2p_ip: peerIpInput.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.detail || 'Failed to update /30 P2P IP addresses');
        return;
      }
      if (data.interface) {
        setCurrentIface(data.interface);
      }
      setEditingP2p(false);
      await loadHistory();
      await onUpdated();
    } catch {
      setErrorMsg('Network error saving /30 P2P IPs.');
    } finally {
      setSavingP2p(false);
    }
  };

  const statusMeta = formatLatencyMeta(currentIface.latency_status);
  const StatusIcon = statusMeta.Icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ping-probe-title"
    >
      <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="ping-probe-title" className="text-base font-semibold text-slate-900">
              {t.pingModalTitle}
            </h2>
            <p className="mt-0.5 font-mono text-xs text-slate-500">
              {currentIface.hostname} ({VENDOR_LABELS[currentIface.vendor]}) · {currentIface.if_name} · Area {currentIface.area_id}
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

        <div className="space-y-5 px-6 py-5 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="text-slate-500">/30 Endpoint Pair</div>
              <div className="mt-1 font-mono font-semibold text-slate-900 tabular-nums">
                {currentIface.local_p2p_ip || '—'} → {currentIface.peer_p2p_ip || '—'}
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setEditingP2p((v) => !v)}
                  className="mt-1 text-[11px] font-medium text-blue-700 hover:underline"
                >
                  {editingP2p ? 'Cancel edit' : 'Edit /30 IPs'}
                </button>
              )}
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="text-slate-500">RTT (Min / Avg / Max)</div>
              <div className="mt-1 font-mono font-semibold text-slate-900 tabular-nums">
                {currentIface.rtt_avg_ms !== null
                  ? `${currentIface.rtt_min_ms?.toFixed(1)} / ${currentIface.rtt_avg_ms.toFixed(1)} / ${currentIface.rtt_max_ms?.toFixed(1)} ms`
                  : 'Timeout / No Reply'}
              </div>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="text-slate-500">Packet Loss</div>
              <div
                className={`mt-1 font-mono font-semibold tabular-nums ${
                  currentIface.packet_loss_pct >= thresholds.crit_loss_pct
                    ? 'text-red-700'
                    : currentIface.packet_loss_pct >= thresholds.warn_loss_pct
                    ? 'text-amber-700'
                    : 'text-slate-900'
                }`}
              >
                {currentIface.packet_loss_pct.toFixed(1)}%
              </div>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="text-slate-500">SLA Latency State</div>
              <div className={`mt-1 inline-flex items-center gap-1.5 font-mono font-semibold ${statusMeta.tone}`}>
                <StatusIcon className="h-3.5 w-3.5 shrink-0" />
                <span>{statusMeta.label}</span>
              </div>
            </div>
          </div>

          {editingP2p && isAdmin && (
            <form
              onSubmit={handleSaveP2pIps}
              className="grid grid-cols-1 gap-3 rounded-md border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3"
            >
              <div>
                <label className="block font-medium text-slate-700">Local /30 IP (or CIDR)</label>
                <input
                  value={localIpInput}
                  onChange={(e) => setLocalIpInput(e.target.value)}
                  placeholder="10.10.0.1/30"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700">Peer /30 IP</label>
                <input
                  value={peerIpInput}
                  onChange={(e) => setPeerIpInput(e.target.value)}
                  placeholder="10.10.0.2"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={savingP2p}
                  className="w-full rounded-md bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {savingP2p ? 'Saving...' : 'Save /30 Endpoints'}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-slate-700">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">
                Source-Pinned Router ICMP Check &amp; SLA Thresholds
              </span>
              <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                Warn &ge;{thresholds.warn_rtt_ms}ms or &ge;{thresholds.warn_loss_pct}% loss · Crit &ge;{thresholds.crit_rtt_ms}ms or &ge;{thresholds.crit_loss_pct}% loss
              </span>
            </div>
            <div className="mt-2 flex items-center gap-2 font-mono text-[11px] text-slate-800">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-slate-500" />
              <span className="truncate">
                {recommendedCmd || 'Configure Local & Peer /30 IP addresses to generate source-pinned ping CLI.'}
              </span>
            </div>
          </div>

          {latestAlert && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                <span>{latestAlert}</span>
              </div>
              {canOperate && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenEditCost(currentIface);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-amber-400 bg-white px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  <span>Shift Traffic via Edit Cost</span>
                </button>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-red-800">
              {errorMsg}
            </div>
          )}

          {canOperate && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-y border-slate-200 py-3">
              <div className="flex items-center gap-2">
                <Sliders className="h-3.5 w-3.5 text-slate-500" />
                <label htmlFor="ping-count-select" className="font-medium text-slate-700">
                  ICMP Count:
                </label>
                <select
                  id="ping-count-select"
                  value={count}
                  onChange={(e) => setCount(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-mono text-xs tabular-nums"
                >
                  <option value={5}>5 packets</option>
                  <option value={10}>10 packets</option>
                  <option value={20}>20 packets</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {dryRun && (
                  <button
                    type="button"
                    disabled={probing || !currentIface.peer_p2p_ip}
                    onClick={() => handleRunPing(true)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>Simulate High RTT / Loss</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={probing || !currentIface.peer_p2p_ip}
                  onClick={() => handleRunPing(false)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{probing ? 'Probing /30...' : 'Run /30 Ping Now'}</span>
                </button>
              </div>
            </div>
          )}

          {latestOutput && (
            <div>
              <div className="mb-1.5 font-semibold text-slate-800">Latest Router ICMP Output</div>
              <pre className="overflow-x-auto rounded-md border border-slate-800 bg-slate-900 p-3 font-mono text-[11px] leading-relaxed text-slate-100">
                {latestOutput}
              </pre>
            </div>
          )}

          <div>
            <div className="mb-2 font-semibold text-slate-800">Recent /30 Probe History</div>
            {loadingHistory ? (
              <p className="text-slate-500">Loading probe samples...</p>
            ) : samples.length === 0 ? (
              <p className="rounded-md border border-slate-200 bg-slate-50 px-4 py-4 text-slate-500">
                No /30 ping probe history recorded yet for this link.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border border-slate-200">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="py-2 pl-3 pr-2 font-semibold">Time</th>
                      <th className="px-2 py-2 font-semibold">Target /30</th>
                      <th className="px-2 py-2 text-right font-semibold">Min / Avg / Max (ms)</th>
                      <th className="px-2 py-2 text-right font-semibold">Loss</th>
                      <th className="px-2 py-2 font-semibold">SLA Status</th>
                      <th className="py-2 pl-2 pr-3 font-semibold">Probed By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {samples.map((s) => {
                      const sm = formatLatencyMeta(s.latency_status);
                      const SIcon = sm.Icon;
                      return (
                        <tr key={s.id}>
                          <td className="py-2 pl-3 pr-2 font-mono text-slate-500 tabular-nums">
                            {new Date(s.created_at).toLocaleTimeString()}
                          </td>
                          <td className="px-2 py-2 font-mono text-slate-700 tabular-nums">
                            {s.local_p2p_ip || '—'} → {s.peer_p2p_ip || '—'}
                          </td>
                          <td className="px-2 py-2 text-right font-mono text-slate-900 tabular-nums">
                            {s.rtt_avg_ms !== null
                              ? `${s.rtt_min_ms?.toFixed(1)} / ${s.rtt_avg_ms.toFixed(1)} / ${s.rtt_max_ms?.toFixed(1)}`
                              : 'Timeout'}
                          </td>
                          <td className="px-2 py-2 text-right font-mono text-slate-700 tabular-nums">
                            {s.packet_loss_pct.toFixed(1)}%
                          </td>
                          <td className="px-2 py-2">
                            <span className={`inline-flex items-center gap-1 font-mono font-medium ${sm.tone}`}>
                              <SIcon className="h-3 w-3 shrink-0" />
                              <span>{sm.label}</span>
                            </span>
                          </td>
                          <td className="py-2 pl-2 pr-3 font-mono text-slate-600">{s.probed_by}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
