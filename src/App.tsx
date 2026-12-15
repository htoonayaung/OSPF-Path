import { AlertCircle, AlertTriangle, CheckCircle2, KeyRound, LogOut, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArchitectureGuideView } from './components/ArchitectureGuideView';
import { AuthGate } from './components/AuthGate';
import { ChangeHistoryTable } from './components/ChangeHistoryTable';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { EditCostModal } from './components/EditCostModal';
import { InterfacesTable } from './components/InterfacesTable';
import { InventoryPairsView } from './components/InventoryPairsView';
import { PingProbeModal } from './components/PingProbeModal';
import { SummaryStrip } from './components/SummaryStrip';
import { TopBar } from './components/TopBar';
import { TopologySimulatorView } from './components/TopologySimulatorView';
import { UI_COPY } from './i18n/labels';
import type {
  ApplyCostResponse,
  LinkPair,
  NavTab,
  OspfCostChange,
  OspfInterface,
  PingThresholds,
  RollbackResponse,
  RouterDevice,
  SyncJob,
  UiLang,
  UserAccount,
} from './types/ospf';

interface ToastState {
  type: 'success' | 'error';
  message: string;
}

export default function App() {
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [needsBootstrap, setNeedsBootstrap] = useState<boolean>(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('interfaces');
  const [lang, setLang] = useState<UiLang>('en');

  const [routers, setRouters] = useState<RouterDevice[]>([]);
  const [interfaces, setInterfaces] = useState<OspfInterface[]>([]);
  const [pairs, setPairs] = useState<LinkPair[]>([]);
  const [changes, setChanges] = useState<OspfCostChange[]>([]);
  const [dryRun, setDryRun] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [search, setSearch] = useState<string>('');
  const [routerFilter, setRouterFilter] = useState<string>('');
  const [areaFilter, setAreaFilter] = useState<string>('');
  const [vendorFilter, setVendorFilter] = useState<string>('');
  const [highUtilOnly, setHighUtilOnly] = useState<boolean>(false);
  const [modifiedOnly, setModifiedOnly] = useState<boolean>(false);
  const [latencyAlertOnly, setLatencyAlertOnly] = useState<boolean>(false);
  const [pingThresholds, setPingThresholds] = useState<PingThresholds>({
    warn_rtt_ms: 25,
    crit_rtt_ms: 80,
    warn_loss_pct: 2,
    crit_loss_pct: 10,
  });

  const [editingInterface, setEditingInterface] = useState<OspfInterface | null>(null);
  const [probingInterface, setProbingInterface] = useState<OspfInterface | null>(null);
  const [showChangePassword, setShowChangePassword] = useState<boolean>(false);
  const [isSyncingAll, setIsSyncingAll] = useState<boolean>(false);
  const [isSweepingPing, setIsSweepingPing] = useState<boolean>(false);
  const [activeSyncJob, setActiveSyncJob] = useState<SyncJob | null>(null);
  const [latestSyncJob, setLatestSyncJob] = useState<SyncJob | null>(null);
  const [topologyRefreshKey, setTopologyRefreshKey] = useState<number>(0);
  const [toast, setToast] = useState<ToastState | null>(null);

  const syncPollTimerRef = useRef<number | null>(null);

  const t = UI_COPY[lang];

  const showToast = useCallback((type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 5000);
  }, []);

  const checkAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      const data = await res.json();
      setNeedsBootstrap(Boolean(data.needs_bootstrap));
      setDryRun(Boolean(data.dry_run ?? true));
    } catch {
      setNeedsBootstrap(false);
    } finally {
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    checkAuthStatus();
    return () => {
      if (syncPollTimerRef.current !== null) {
        window.clearInterval(syncPollTimerRef.current);
      }
    };
  }, [checkAuthStatus]);

  const fetchAllData = useCallback(async () => {
    if (!authToken) return;
    setLoading(true);
    setLoadError(null);
    const headers = { Authorization: `Bearer ${authToken}` };

    try {
      const [routersRes, interfacesRes, pairsRes, changesRes, latestJobRes] = await Promise.all([
        fetch('/api/routers', { headers }),
        fetch('/api/ospf/interfaces', { headers }),
        fetch('/api/link-pairs', { headers }),
        fetch('/api/ospf/changes', { headers }),
        fetch('/api/ospf/sync/jobs/latest', { headers }),
      ]);

      if (routersRes.status === 401 || interfacesRes.status === 401) {
        setAuthToken(null);
        setCurrentUser(null);
        return;
      }

      if (!routersRes.ok || !interfacesRes.ok || !pairsRes.ok || !changesRes.ok) {
        throw new Error('Failed to load OSPF inventory from backend');
      }

      const [routersJson, interfacesJson, pairsJson, changesJson, latestJobJson] =
        await Promise.all([
          routersRes.json(),
          interfacesRes.json(),
          pairsRes.json(),
          changesRes.json(),
          latestJobRes.ok ? latestJobRes.json() : Promise.resolve({ job: null }),
        ]);

      setRouters(routersJson.routers ?? []);
      setInterfaces(interfacesJson.interfaces ?? []);
      if (interfacesJson.ping_thresholds) {
        setPingThresholds(interfacesJson.ping_thresholds);
      }
      setPairs(pairsJson.pairs ?? []);
      setChanges(changesJson.changes ?? []);
      setDryRun(Boolean(interfacesJson.dry_run ?? true));
      setLatestSyncJob(latestJobJson.job ?? null);
      setTopologyRefreshKey((k) => k + 1);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach OSPF control API.');
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    if (authToken) {
      fetchAllData();
    }
  }, [authToken, fetchAllData]);

  const filteredInterfaces = useMemo(() => {
    const q = search.trim().toLowerCase();
    return interfaces.filter((iface) => {
      if (routerFilter && String(iface.router_id) !== routerFilter) return false;
      if (areaFilter && iface.area_id !== areaFilter) return false;
      if (vendorFilter && iface.vendor !== vendorFilter) return false;
      if (highUtilOnly && Math.max(iface.util_in_pct, iface.util_out_pct) < 75) return false;
      if (modifiedOnly && iface.current_cost === iface.default_cost) return false;
      if (
        latencyAlertOnly &&
        iface.latency_status !== 'degraded' &&
        iface.latency_status !== 'critical' &&
        iface.latency_status !== 'down'
      ) {
        return false;
      }
      if (q) {
        const hay = `${iface.hostname} ${iface.if_name} ${iface.area_id} ${iface.mgmt_ip} ${iface.local_p2p_ip ?? ''} ${iface.peer_p2p_ip ?? ''} ${iface.pair?.pair_name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    interfaces,
    search,
    routerFilter,
    areaFilter,
    vendorFilter,
    highUtilOnly,
    modifiedOnly,
    latencyAlertOnly,
  ]);

  const degradedLinks = useMemo(
    () =>
      interfaces.filter(
        (iface) =>
          iface.latency_status === 'degraded' ||
          iface.latency_status === 'critical' ||
          iface.latency_status === 'down'
      ),
    [interfaces]
  );

  const handleAuthenticated = (token: string, user: UserAccount) => {
    setAuthToken(token);
    setCurrentUser(user);
    setNeedsBootstrap(false);
  };

  const handleSignOut = () => {
    if (syncPollTimerRef.current !== null) {
      window.clearInterval(syncPollTimerRef.current);
      syncPollTimerRef.current = null;
    }
    setAuthToken(null);
    setCurrentUser(null);
    setRouters([]);
    setInterfaces([]);
    setPairs([]);
    setChanges([]);
    setActiveSyncJob(null);
    setLatestSyncJob(null);
    checkAuthStatus();
  };

  const handleSyncAll = async () => {
    if (!authToken || isSyncingAll) return;
    setIsSyncingAll(true);
    try {
      const res = await fetch('/api/ospf/sync/jobs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({}),
      });
      const job = (await res.json()) as SyncJob & { detail?: string };
      if (!res.ok) {
        showToast('error', job.detail || 'Failed to enqueue sync job');
        setIsSyncingAll(false);
        return;
      }

      setActiveSyncJob(job);
      if (syncPollTimerRef.current !== null) {
        window.clearInterval(syncPollTimerRef.current);
      }

      syncPollTimerRef.current = window.setInterval(async () => {
        try {
          const pollRes = await fetch(`/api/ospf/sync/jobs/${job.id}`, {
            headers: { Authorization: `Bearer ${authToken}` },
          });
          if (!pollRes.ok) return;
          const latest = (await pollRes.json()) as SyncJob;
          setActiveSyncJob(latest);

          if (latest.status === 'completed' || latest.status === 'failed') {
            if (syncPollTimerRef.current !== null) {
              window.clearInterval(syncPollTimerRef.current);
              syncPollTimerRef.current = null;
            }
            setIsSyncingAll(false);
            setLatestSyncJob(latest);
            await fetchAllData();

            if (latest.status === 'completed') {
              showToast(
                'success',
                `Job #${latest.id} synced ${latest.summary?.synced_interfaces ?? 0} interfaces across ${latest.completed_routers}/${latest.total_routers} routers (${latest.summary?.telemetry_provider ?? 'mock'} telemetry).`
              );
            } else {
              showToast('error', `Sync job #${latest.id} failed (${latest.error_count} errors).`);
            }
            window.setTimeout(() => {
              setActiveSyncJob((curr) => (curr?.id === latest.id ? null : curr));
            }, 3500);
          }
        } catch {
          // Keep polling until job finishes or component unmounts
        }
      }, 450);
    } catch {
      showToast('error', 'Network error while queuing telemetry sync.');
      setIsSyncingAll(false);
    }
  };

  const handleCostApplied = async (result: ApplyCostResponse) => {
    await fetchAllData();
    showToast(
      'success',
      `Updated ${result.interface.hostname} ${result.interface.if_name} cost (${result.change.old_cost} → ${result.change.new_cost}).`
    );
  };

  const handleRollbackSuccess = async (result: RollbackResponse) => {
    await fetchAllData();
    showToast(
      'success',
      `Rolled back ${result.interface.hostname} ${result.interface.if_name} to cost ${result.change.old_cost}.`
    );
  };

  const handleResetFilters = () => {
    setSearch('');
    setRouterFilter('');
    setAreaFilter('');
    setVendorFilter('');
    setHighUtilOnly(false);
    setModifiedOnly(false);
    setLatencyAlertOnly(false);
  };

  const handlePingSweep = async () => {
    if (!authToken || isSweepingPing) return;
    setIsSweepingPing(true);
    try {
      const res = await fetch('/api/ospf/ping/sweep', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast('error', data.detail || 'Failed to run /30 ping sweep');
        return;
      }
      await fetchAllData();
      const alertTotal = (data.degraded_count ?? 0) + (data.critical_count ?? 0);
      if (alertTotal > 0) {
        showToast(
          'error',
          `Probed ${data.probed_count} /30 links: ${data.degraded_count} degraded, ${data.critical_count} critical/down.`
        );
      } else {
        showToast(
          'success',
          `All ${data.probed_count} /30 P2P trunks passed ICMP SLA (<${pingThresholds.warn_rtt_ms}ms / <${pingThresholds.warn_loss_pct}% loss).`
        );
      }
    } catch {
      showToast('error', 'Network error running /30 ping sweep.');
    } finally {
      setIsSweepingPing(false);
    }
  };

  const handleDeleteInterface = async (iface: OspfInterface) => {
    if (!authToken) return;
    try {
      const res = await fetch(`/api/ospf/interfaces/${iface.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await res.json();
      if (!res.ok) {
        showToast('error', data.detail || 'Failed to delete interface');
        return;
      }
      await fetchAllData();
      showToast('success', `Removed ${iface.hostname} · ${iface.if_name}.`);
    } catch {
      showToast('error', 'Network error deleting OSPF interface.');
    }
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-xs text-slate-500">
        Initializing OSPF Link Cost Control...
      </div>
    );
  }

  if (!authToken || !currentUser) {
    return <AuthGate needsBootstrap={needsBootstrap} onAuthenticated={handleAuthenticated} />;
  }

  const syncPercent =
    activeSyncJob && activeSyncJob.total_routers > 0
      ? Math.round((activeSyncJob.completed_routers / activeSyncJob.total_routers) * 100)
      : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onSyncAll={handleSyncAll}
        isSyncing={isSyncingAll}
        userRole={currentUser.role}
        lang={lang}
      />

      <main className="mx-auto max-w-[1440px] space-y-6 px-6 py-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-slate-600">
              {dryRun ? (
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" />
              ) : (
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" />
              )}
              <span>{dryRun ? t.dryRunNotice : t.liveModeNotice}</span>
            </div>
            {latestSyncJob?.finished_at && (
              <p className="font-mono text-[11px] text-slate-500">
                Last telemetry sync ({latestSyncJob.job_type}):{' '}
                {new Date(latestSyncJob.finished_at).toLocaleTimeString()} ·{' '}
                {latestSyncJob.completed_routers}/{latestSyncJob.total_routers} routers
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 self-start sm:self-auto">
            <span className="text-xs text-slate-600">
              <span className="font-mono font-semibold text-slate-900">{currentUser.username}</span>
              {' · '}
              <span className="font-mono uppercase">{currentUser.role}</span>
            </span>

            <div
              role="group"
              aria-label="Interface language"
              className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5"
            >
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  lang === 'en' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => setLang('mm')}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  lang === 'mm' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                မြန်မာ
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowChangePassword(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{t.changePassword}</span>
            </button>

            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>

        {activeSyncJob && (
          <div className="rounded-lg border border-blue-200 bg-white px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-900">
                Async Telemetry Sync Job #{activeSyncJob.id}{' '}
                <span className="font-mono text-slate-600">
                  ({activeSyncJob.completed_routers}/{activeSyncJob.total_routers} routers)
                </span>
                {activeSyncJob.current_router && (
                  <span className="ml-2 font-mono text-blue-700">
                    · Polling {activeSyncJob.current_router}
                  </span>
                )}
              </span>
              <span className="font-mono font-semibold text-blue-800 tabular-nums">
                {syncPercent}%
              </span>
            </div>
            <progress
              value={syncPercent}
              max={100}
              aria-label="Telemetry sync progress"
              className="mt-2 block h-2 w-full overflow-hidden rounded bg-slate-100 [&::-webkit-progress-bar]:rounded [&::-webkit-progress-bar]:bg-slate-100 [&::-webkit-progress-value]:rounded [&::-webkit-progress-value]:bg-blue-700 [&::-moz-progress-bar]:rounded [&::-moz-progress-bar]:bg-blue-700"
            />
          </div>
        )}

        {toast && (
          <div
            role="status"
            className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-xs font-medium ${
              toast.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-red-200 bg-red-50 text-red-900'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 text-red-700" />
            )}
            <span>{toast.message}</span>
          </div>
        )}

        {loadError && (
          <div className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
            <span>{loadError}</span>
            <button
              type="button"
              onClick={fetchAllData}
              className="rounded border border-red-300 bg-white px-3 py-1 font-medium text-red-800 hover:bg-red-100"
            >
              Retry
            </button>
          </div>
        )}

        <SummaryStrip interfaces={interfaces} changes={changes} lang={lang} />

        {degradedLinks.length > 0 && (
          <div className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div>
                <span className="font-semibold">
                  /30 P2P Latency &amp; Loss Alert ({degradedLinks.length}{' '}
                  {degradedLinks.length === 1 ? 'trunk' : 'trunks'}):
                </span>{' '}
                <span className="font-mono">
                  {degradedLinks
                    .slice(0, 3)
                    .map(
                      (i) =>
                        `${i.hostname} ${i.if_name} (${
                          i.rtt_avg_ms !== null ? `${i.rtt_avg_ms.toFixed(1)}ms` : 'Timeout'
                        } / ${i.packet_loss_pct.toFixed(1)}% loss)`
                    )
                    .join(' · ')}
                  {degradedLinks.length > 3 ? ` +${degradedLinks.length - 3} more` : ''}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('interfaces');
                  setLatencyAlertOnly(true);
                }}
                className="rounded-md border border-amber-400 bg-white px-3 py-1 font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap"
              >
                Filter Alert Links
              </button>
              <button
                type="button"
                onClick={() => setProbingInterface(degradedLinks[0])}
                className="rounded-md bg-slate-900 px-3 py-1 font-medium text-white hover:bg-slate-800 whitespace-nowrap"
              >
                Inspect /30 Ping
              </button>
            </div>
          </div>
        )}

        {activeTab === 'interfaces' && (
          <InterfacesTable
            interfaces={filteredInterfaces}
            routers={routers}
            authToken={authToken}
            loading={loading}
            search={search}
            onSearchChange={setSearch}
            routerFilter={routerFilter}
            onRouterFilterChange={setRouterFilter}
            areaFilter={areaFilter}
            onAreaFilterChange={setAreaFilter}
            vendorFilter={vendorFilter}
            onVendorFilterChange={setVendorFilter}
            highUtilOnly={highUtilOnly}
            onHighUtilOnlyChange={setHighUtilOnly}
            modifiedOnly={modifiedOnly}
            onModifiedOnlyChange={setModifiedOnly}
            latencyAlertOnly={latencyAlertOnly}
            onLatencyAlertOnlyChange={setLatencyAlertOnly}
            pingThresholds={pingThresholds}
            onPingInterface={setProbingInterface}
            onPingSweep={handlePingSweep}
            isSweepingPing={isSweepingPing}
            onEditCost={setEditingInterface}
            onDeleteInterface={handleDeleteInterface}
            onResetFilters={handleResetFilters}
            userRole={currentUser.role}
            lang={lang}
          />
        )}

        {activeTab === 'topology' && (
          <TopologySimulatorView
            authToken={authToken}
            interfaces={interfaces}
            userRole={currentUser.role}
            onEditInterface={setEditingInterface}
            refreshKey={topologyRefreshKey}
          />
        )}

        {activeTab === 'history' && (
          <ChangeHistoryTable
            changes={changes}
            authToken={authToken}
            userRole={currentUser.role}
            onRollbackSuccess={handleRollbackSuccess}
            lang={lang}
          />
        )}

        {activeTab === 'inventory' && (
          <InventoryPairsView
            routers={routers}
            interfaces={interfaces}
            pairs={pairs}
            authToken={authToken}
            userRole={currentUser.role}
            onRefresh={fetchAllData}
            onToast={showToast}
          />
        )}

        {activeTab === 'guide' && (
          <ArchitectureGuideView
            lang={lang}
            authToken={authToken}
            currentUser={currentUser}
            onToast={showToast}
          />
        )}
      </main>

      {editingInterface && (
        <EditCostModal
          iface={editingInterface}
          authToken={authToken}
          onClose={() => setEditingInterface(null)}
          onApplied={handleCostApplied}
          lang={lang}
        />
      )}

      {probingInterface && (
        <PingProbeModal
          iface={probingInterface}
          authToken={authToken}
          userRole={currentUser.role}
          dryRun={dryRun}
          lang={lang}
          onClose={() => setProbingInterface(null)}
          onUpdated={fetchAllData}
          onOpenEditCost={setEditingInterface}
        />
      )}

      {showChangePassword && (
        <ChangePasswordModal
          authToken={authToken}
          username={currentUser.username}
          lang={lang}
          onClose={() => setShowChangePassword(false)}
          onSuccess={(msg) => showToast('success', msg)}
        />
      )}
    </div>
  );
}
