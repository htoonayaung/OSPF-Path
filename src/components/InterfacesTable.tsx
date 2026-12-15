import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  Download,
  Link2,
  Search,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { UI_COPY } from '../i18n/labels';
import {
  VENDOR_LABELS,
  type OspfInterface,
  type PingThresholds,
  type RouterDevice,
  type UiLang,
  type UserRole,
} from '../types/ospf';

type SortKey = 'router' | 'interface' | 'area' | 'status' | 'util' | 'rtt' | 'cost';
type SortDir = 'asc' | 'desc';

interface InterfacesTableProps {
  interfaces: OspfInterface[];
  routers: RouterDevice[];
  authToken: string;
  loading: boolean;
  search: string;
  onSearchChange: (val: string) => void;
  routerFilter: string;
  onRouterFilterChange: (val: string) => void;
  areaFilter: string;
  onAreaFilterChange: (val: string) => void;
  vendorFilter: string;
  onVendorFilterChange: (val: string) => void;
  highUtilOnly: boolean;
  onHighUtilOnlyChange: (val: boolean) => void;
  modifiedOnly: boolean;
  onModifiedOnlyChange: (val: boolean) => void;
  latencyAlertOnly: boolean;
  onLatencyAlertOnlyChange: (val: boolean) => void;
  pingThresholds: PingThresholds;
  onPingInterface: (iface: OspfInterface) => void;
  onPingSweep: () => void;
  isSweepingPing: boolean;
  onEditCost: (iface: OspfInterface) => void;
  onDeleteInterface: (iface: OspfInterface) => void;
  onResetFilters: () => void;
  userRole: UserRole;
  lang: UiLang;
}

export function InterfacesTable({
  interfaces,
  routers,
  authToken,
  loading,
  search,
  onSearchChange,
  routerFilter,
  onRouterFilterChange,
  areaFilter,
  onAreaFilterChange,
  vendorFilter,
  onVendorFilterChange,
  highUtilOnly,
  onHighUtilOnlyChange,
  modifiedOnly,
  onModifiedOnlyChange,
  latencyAlertOnly,
  onLatencyAlertOnlyChange,
  pingThresholds,
  onPingInterface,
  onPingSweep,
  isSweepingPing,
  onEditCost,
  onDeleteInterface,
  onResetFilters,
  userRole,
  lang,
}: InterfacesTableProps) {
  const t = UI_COPY[lang];
  const canOperate = userRole === 'operator' || userRole === 'admin';
  const isAdmin = userRole === 'admin';

  const [sortKey, setSortKey] = useState<SortKey>('router');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'pdf' | null>(null);

  const areas = Array.from(new Set(interfaces.map((i) => i.area_id))).sort();
  const displayAreas = areas.length > 0 ? areas : ['0.0.0.0', '0.0.0.10', '0.0.0.20'];

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'util' || key === 'cost' || key === 'rtt' ? 'desc' : 'asc');
    }
  };

  const sortedInterfaces = useMemo(() => {
    const mult = sortDir === 'asc' ? 1 : -1;
    return [...interfaces].sort((a, b) => {
      switch (sortKey) {
        case 'router':
          return mult * (a.hostname.localeCompare(b.hostname) || a.if_name.localeCompare(b.if_name));
        case 'interface':
          return mult * a.if_name.localeCompare(b.if_name);
        case 'area':
          return mult * a.area_id.localeCompare(b.area_id);
        case 'status':
          return mult * a.oper_status.localeCompare(b.oper_status);
        case 'util': {
          const ua = Math.max(a.util_in_pct, a.util_out_pct);
          const ub = Math.max(b.util_in_pct, b.util_out_pct);
          return mult * (ua - ub);
        }
        case 'rtt': {
          const ra = a.rtt_avg_ms ?? (a.latency_status === 'down' ? 9999 : -1);
          const rb = b.rtt_avg_ms ?? (b.latency_status === 'down' ? 9999 : -1);
          return mult * (ra - rb);
        }
        case 'cost':
          return mult * (a.current_cost - b.current_cost);
      }
    });
  }, [interfaces, sortKey, sortDir]);

  const handleExport = async (format: 'csv' | 'pdf') => {
    setExportingFormat(format);
    try {
      const params = new URLSearchParams({ format });
      if (search.trim()) params.set('search', search.trim());
      if (routerFilter) params.set('router_id', routerFilter);
      if (areaFilter) params.set('area_id', areaFilter);
      if (vendorFilter) params.set('vendor', vendorFilter);
      if (highUtilOnly) params.set('high_util', 'true');
      if (modifiedOnly) params.set('modified_only', 'true');
      if (latencyAlertOnly) params.set('latency_alert', 'true');

      const res = await fetch(`/api/ospf/interfaces/export?${params.toString()}`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ospf-interface-metrics.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExportingFormat(null);
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return <ArrowUpDown className="h-3 w-3 text-slate-400" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-blue-700" />
    ) : (
      <ArrowDown className="h-3 w-3 text-blue-700" />
    );
  };

  const formatTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  return (
    <section className="rounded-lg border border-slate-200 bg-white">
      <div className="space-y-3 border-b border-slate-200 px-5 py-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={t.searchPlaceholder}
              aria-label={t.searchPlaceholder}
              className="w-full rounded-md border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 text-xs text-slate-500 mr-1">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Filter:</span>
            </div>

            <select
              value={routerFilter}
              onChange={(e) => onRouterFilterChange(e.target.value)}
              aria-label={t.allRouters}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-blue-600 focus:outline-none"
            >
              <option value="">{t.allRouters}</option>
              {routers.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.hostname}
                </option>
              ))}
            </select>

            <select
              value={areaFilter}
              onChange={(e) => onAreaFilterChange(e.target.value)}
              aria-label={t.allAreas}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 font-mono focus:border-blue-600 focus:outline-none"
            >
              <option value="">{t.allAreas}</option>
              {displayAreas.map((area) => (
                <option key={area} value={area}>
                  Area {area}
                </option>
              ))}
            </select>

            <select
              value={vendorFilter}
              onChange={(e) => onVendorFilterChange(e.target.value)}
              aria-label={t.allVendors}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-blue-600 focus:outline-none"
            >
              <option value="">{t.allVendors}</option>
              <option value="cisco_xe">Cisco IOS-XE</option>
              <option value="cisco_xr">Cisco IOS-XR</option>
              <option value="cisco_ios">Cisco IOS</option>
              <option value="huawei">Huawei VRP</option>
              <option value="h3c">H3C Comware</option>
              <option value="zte">ZTE ZXR10</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onHighUtilOnlyChange(!highUtilOnly)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                highUtilOnly
                  ? 'border-amber-400 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {t.highUtilFilter}
            </button>
            <button
              type="button"
              onClick={() => onModifiedOnlyChange(!modifiedOnly)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                modifiedOnly
                  ? 'border-blue-400 bg-blue-50 text-blue-900'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {t.modifiedCostFilter}
            </button>
            <button
              type="button"
              onClick={() => onLatencyAlertOnlyChange(!latencyAlertOnly)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                latencyAlertOnly
                  ? 'border-red-400 bg-red-50 text-red-900'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {t.latencyAlertsFilter}
            </button>
            <span className="ml-1 font-mono text-[11px] text-slate-500 tabular-nums">
              {sortedInterfaces.length} interfaces shown
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canOperate && (
              <button
                type="button"
                disabled={isSweepingPing}
                onClick={onPingSweep}
                title={`Warn >=${pingThresholds.warn_rtt_ms}ms / >=${pingThresholds.warn_loss_pct}% · Crit >=${pingThresholds.crit_rtt_ms}ms / >=${pingThresholds.crit_loss_pct}%`}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Activity className="h-3.5 w-3.5 text-blue-700" />
                <span>{isSweepingPing ? t.pingingAll : t.pingAllP2p}</span>
              </button>
            )}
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
          </div>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
              <th className="py-3 pl-5 pr-4">
                <button
                  type="button"
                  onClick={() => toggleSort('router')}
                  className="inline-flex items-center gap-1 hover:text-slate-900"
                >
                  <span>{t.colRouter}</span>
                  {renderSortIcon('router')}
                </button>
              </th>
              <th className="px-4 py-3">
                <button
                  type="button"
                  onClick={() => toggleSort('interface')}
                  className="inline-flex items-center gap-1 hover:text-slate-900"
                >
                  <span>{t.colInterface}</span>
                  {renderSortIcon('interface')}
                </button>
              </th>
              <th className="px-4 py-3">
                <button
                  type="button"
                  onClick={() => toggleSort('area')}
                  className="inline-flex items-center gap-1 hover:text-slate-900"
                >
                  <span>{t.colArea}</span>
                  {renderSortIcon('area')}
                </button>
              </th>
              <th className="px-4 py-3">
                <button
                  type="button"
                  onClick={() => toggleSort('status')}
                  className="inline-flex items-center gap-1 hover:text-slate-900"
                >
                  <span>{t.colStatus}</span>
                  {renderSortIcon('status')}
                </button>
              </th>
              <th className="px-4 py-3 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('util')}
                  className="inline-flex items-center justify-end gap-1 hover:text-slate-900"
                >
                  <span>{t.colUtil}</span>
                  {renderSortIcon('util')}
                </button>
              </th>
              <th className="px-4 py-3 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('rtt')}
                  className="inline-flex items-center justify-end gap-1 hover:text-slate-900"
                >
                  <span>{t.colP2pPing}</span>
                  {renderSortIcon('rtt')}
                </button>
              </th>
              <th className="px-4 py-3 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('cost')}
                  className="inline-flex items-center justify-end gap-1 hover:text-slate-900"
                >
                  <span>{t.colCurrentCost}</span>
                  {renderSortIcon('cost')}
                </button>
              </th>
              <th className="py-3 pl-4 pr-5 text-right">{t.colAction}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {loading ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={idx} className="h-11">
                  <td className="py-3 pl-5 pr-4">
                    <div className="h-4 w-36 animate-pulse rounded bg-slate-200" />
                  </td>
                  <td className="px-4 py-3">
                    <div className="h-4 w-44 animate-pulse rounded bg-slate-200" />
                  </td>
                  <td className="px-4 py-3">
                    <div className="h-4 w-20 animate-pulse rounded bg-slate-200" />
                  </td>
                  <td className="px-4 py-3">
                    <div className="h-4 w-16 animate-pulse rounded bg-slate-200" />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="ml-auto h-4 w-24 animate-pulse rounded bg-slate-200" />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="ml-auto h-4 w-24 animate-pulse rounded bg-slate-200" />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="ml-auto h-4 w-16 animate-pulse rounded bg-slate-200" />
                  </td>
                  <td className="py-3 pl-4 pr-5 text-right">
                    <div className="ml-auto h-7 w-24 animate-pulse rounded bg-slate-200" />
                  </td>
                </tr>
              ))
            ) : sortedInterfaces.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-6 py-12 text-center">
                  <p className="text-sm text-slate-600">{t.noResults}</p>
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="mt-3 rounded-md border border-slate-300 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {t.resetFilters}
                  </button>
                </td>
              </tr>
            ) : (
              sortedInterfaces.map((iface) => {
                const peakUtil = Math.min(100, Math.max(0, Math.max(iface.util_in_pct, iface.util_out_pct)));
                const utilTone =
                  peakUtil >= 85
                    ? 'text-red-700'
                    : peakUtil >= 75
                    ? 'text-amber-700'
                    : 'text-slate-700';
                const progressBarTone =
                  peakUtil >= 85
                    ? '[&::-webkit-progress-value]:bg-red-600 [&::-moz-progress-bar]:bg-red-600'
                    : peakUtil >= 75
                    ? '[&::-webkit-progress-value]:bg-amber-500 [&::-moz-progress-bar]:bg-amber-500'
                    : '[&::-webkit-progress-value]:bg-blue-600 [&::-moz-progress-bar]:bg-blue-600';
                const isUp = iface.oper_status === 'up';
                const isModified = iface.current_cost !== iface.default_cost;

                return (
                  <tr key={iface.id} className="transition-colors hover:bg-slate-50/90">
                    <td className="py-2.5 pl-5 pr-4 align-middle">
                      <div className="font-mono text-xs font-semibold text-slate-900">
                        {iface.hostname}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                        <span>{VENDOR_LABELS[iface.vendor]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{iface.mgmt_ip}</span>
                      </div>
                    </td>

                    <td className="px-4 py-2.5 align-middle">
                      <div className="font-mono text-xs font-medium text-slate-900">
                        {iface.if_name}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 tabular-nums">
                        <span>Proc {iface.ospf_process_id}</span>
                        <span aria-hidden="true">·</span>
                        <span>Synced {formatTime(iface.last_synced_at)}</span>
                        {iface.pair && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
                              <Link2 className="h-3 w-3" />
                              <span>{iface.pair.pair_name}</span>
                            </span>
                          </>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-2.5 align-middle font-mono text-xs text-slate-700 tabular-nums">
                      {iface.area_id}
                    </td>

                    <td className="px-4 py-2.5 align-middle">
                      <div
                        className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                          isUp ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {isUp ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="font-mono">{iface.oper_status}</span>
                      </div>
                    </td>

                    <td className="px-4 py-2.5 align-middle text-right">
                      <div className={`font-mono text-xs font-medium tabular-nums ${utilTone}`}>
                        {iface.util_in_pct.toFixed(1)}% / {iface.util_out_pct.toFixed(1)}%
                      </div>
                      <progress
                        value={peakUtil}
                        max={100}
                        aria-label={`${iface.if_name} peak utilization`}
                        className={`ml-auto mt-1 block h-1.5 w-28 overflow-hidden rounded-sm bg-slate-100 [&::-webkit-progress-bar]:rounded-sm [&::-webkit-progress-bar]:bg-slate-100 [&::-webkit-progress-value]:rounded-sm [&::-moz-progress-bar]:rounded-sm ${progressBarTone}`}
                      />
                    </td>

                    <td className="px-4 py-2.5 align-middle text-right">
                      {iface.peer_p2p_ip ? (
                        <div>
                          <div
                            className={`inline-flex items-center justify-end gap-1 font-mono text-xs font-medium tabular-nums ${
                              iface.latency_status === 'critical' || iface.latency_status === 'down'
                                ? 'text-red-700'
                                : iface.latency_status === 'degraded'
                                ? 'text-amber-700'
                                : iface.latency_status === 'good'
                                ? 'text-emerald-700'
                                : 'text-slate-600'
                            }`}
                          >
                            {iface.latency_status === 'critical' || iface.latency_status === 'degraded' ? (
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                            ) : iface.latency_status === 'down' ? (
                              <XCircle className="h-3 w-3 shrink-0" />
                            ) : iface.latency_status === 'good' ? (
                              <CheckCircle2 className="h-3 w-3 shrink-0" />
                            ) : null}
                            <span>
                              {iface.rtt_avg_ms !== null ? `${iface.rtt_avg_ms.toFixed(1)} ms` : 'Timeout'}
                            </span>
                            <span className="text-slate-400">·</span>
                            <span>{iface.packet_loss_pct.toFixed(1)}%</span>
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                            {iface.local_p2p_ip ? iface.local_p2p_ip.split('/')[0] : '—'} → {iface.peer_p2p_ip}
                          </div>
                        </div>
                      ) : (
                        <span className="font-mono text-[11px] text-slate-400">No /30 IP</span>
                      )}
                    </td>

                    <td className="px-4 py-2.5 align-middle text-right">
                      <div className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {iface.current_cost}
                      </div>
                      {isModified ? (
                        <div className="mt-0.5 font-mono text-[11px] text-amber-700 tabular-nums">
                          default {iface.default_cost}
                        </div>
                      ) : (
                        <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                          default
                        </div>
                      )}
                    </td>

                    <td className="py-2.5 pl-4 pr-5 align-middle text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => onPingInterface(iface)}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0"
                        >
                          {t.pingBtn}
                        </button>
                        {canOperate && (
                          <button
                            type="button"
                            onClick={() => onEditCost(iface)}
                            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:border-blue-700 hover:text-blue-700 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                          >
                            {t.editCost}
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => onDeleteInterface(iface)}
                            aria-label={`Delete ${iface.hostname} ${iface.if_name}`}
                            title="Delete link"
                            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-400 hover:border-red-200 hover:text-red-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
