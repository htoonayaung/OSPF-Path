import { ArrowRight, Box, GitBranch, RefreshCw, RotateCcw, Sliders, Wrench } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  VENDOR_LABELS,
  type OspfInterface,
  type TopologyEdge,
  type TopologyNode,
  type TopologyResponse,
  type UserRole,
} from '../types/ospf';
import { Ospf3dChart } from './Ospf3dChart';

interface TopologySimulatorViewProps {
  authToken: string;
  interfaces: OspfInterface[];
  userRole: UserRole;
  onEditInterface: (iface: OspfInterface) => void;
  refreshKey: number;
}

interface ShortestPathResult {
  reachable: boolean;
  totalCost: number;
  paths: string[][];
  edgeIds: Set<string>;
}

function edgeStepWeight(
  edge: TopologyEdge,
  fromNodeId: string,
  overrides: Record<string, number>,
  downEdges: Set<string>
): number | null {
  if (edge.oper_status !== 'up' || downEdges.has(edge.id)) {
    return null;
  }
  const override = overrides[edge.id];
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1) {
    return override;
  }
  return edge.source === fromNodeId ? edge.a_cost : edge.b_cost;
}

function computeShortestPaths(
  nodes: TopologyNode[],
  edges: TopologyEdge[],
  startId: string,
  endId: string,
  overrides: Record<string, number>,
  downEdges: Set<string>
): ShortestPathResult {
  if (!startId || !endId || startId === endId) {
    return { reachable: false, totalCost: 0, paths: [], edgeIds: new Set() };
  }

  const dist = new Map<string, number>();
  const preds = new Map<string, Array<{ prev: string; edgeId: string }>>();
  const visited = new Set<string>();

  for (const n of nodes) {
    dist.set(n.id, Number.POSITIVE_INFINITY);
    preds.set(n.id, []);
  }
  dist.set(startId, 0);

  while (visited.size < nodes.length) {
    let bestNode: string | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const [id, d] of dist.entries()) {
      if (!visited.has(id) && d < bestDist) {
        bestDist = d;
        bestNode = id;
      }
    }
    if (!bestNode || !Number.isFinite(bestDist)) break;
    visited.add(bestNode);

    for (const edge of edges) {
      let neighbor: string | null = null;
      if (edge.source === bestNode) neighbor = edge.target;
      else if (edge.target === bestNode) neighbor = edge.source;
      if (!neighbor) continue;

      const weight = edgeStepWeight(edge, bestNode, overrides, downEdges);
      if (weight === null) continue;

      const cand = bestDist + weight;
      const prevBest = dist.get(neighbor) ?? Number.POSITIVE_INFINITY;
      if (cand < prevBest) {
        dist.set(neighbor, cand);
        preds.set(neighbor, [{ prev: bestNode, edgeId: edge.id }]);
      } else if (cand === prevBest) {
        const list = preds.get(neighbor) ?? [];
        if (!list.some((p) => p.prev === bestNode && p.edgeId === edge.id)) {
          list.push({ prev: bestNode, edgeId: edge.id });
          preds.set(neighbor, list);
        }
      }
    }
  }

  const totalCost = dist.get(endId) ?? Number.POSITIVE_INFINITY;
  if (!Number.isFinite(totalCost)) {
    return { reachable: false, totalCost: 0, paths: [], edgeIds: new Set() };
  }

  const paths: string[][] = [];
  const usedEdgeIds = new Set<string>();

  const backtrack = (curr: string, accNodes: string[], depth: number) => {
    if (paths.length >= 6 || depth > nodes.length + 2) return;
    if (curr === startId) {
      paths.push([startId, ...accNodes]);
      return;
    }
    const entries = preds.get(curr) ?? [];
    for (const entry of entries) {
      usedEdgeIds.add(entry.edgeId);
      backtrack(entry.prev, [curr, ...accNodes], depth + 1);
    }
  };

  backtrack(endId, [], 0);
  return { reachable: true, totalCost, paths, edgeIds: usedEdgeIds };
}

export function TopologySimulatorView({
  authToken,
  interfaces,
  userRole,
  onEditInterface,
  refreshKey,
}: TopologySimulatorViewProps) {
  const [topology, setTopology] = useState<TopologyResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'2d' | '3d'>('2d');
  const [sourceId, setSourceId] = useState<string>('');
  const [targetId, setTargetId] = useState<string>('');
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [areaFilter, setAreaFilter] = useState<string>('');
  const [costOverrides, setCostOverrides] = useState<Record<string, number>>({});
  const [downEdges, setDownEdges] = useState<Set<string>>(new Set());

  const canOperate = userRole === 'operator' || userRole === 'admin';

  const fetchTopology = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/topology', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.detail || 'Failed to load OSPF topology');
        return;
      }
      const topo = data as TopologyResponse;
      setTopology(topo);

      const routersOnly = topo.nodes.filter((n) => n.kind === 'router');
      setSourceId((prev) =>
        prev && routersOnly.some((r) => r.id === prev) ? prev : routersOnly[0]?.id ?? ''
      );
      setTargetId((prev) =>
        prev && routersOnly.some((r) => r.id === prev)
          ? prev
          : routersOnly[Math.min(3, Math.max(0, routersOnly.length - 1))]?.id ?? routersOnly[1]?.id ?? ''
      );
      setSelectedEdgeId((prev) =>
        prev && topo.edges.some((e) => e.id === prev) ? prev : topo.edges[0]?.id ?? null
      );
    } catch {
      setErrorMsg('Network error loading OSPF topology graph.');
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    fetchTopology();
  }, [fetchTopology, refreshKey]);

  const routerNodes = useMemo(
    () => (topology?.nodes ?? []).filter((n) => n.kind === 'router'),
    [topology]
  );

  const nodeById = useMemo(
    () => new Map((topology?.nodes ?? []).map((n) => [n.id, n])),
    [topology]
  );

  const visibleEdges = useMemo(() => {
    const all = topology?.edges ?? [];
    return areaFilter ? all.filter((e) => e.area_id === areaFilter) : all;
  }, [topology, areaFilter]);

  const filtered3dInterfaces = useMemo(
    () => (areaFilter ? interfaces.filter((i) => i.area_id === areaFilter) : interfaces),
    [interfaces, areaFilter]
  );

  const visibleNodes = useMemo(() => {
    const all = topology?.nodes ?? [];
    if (!areaFilter) return all;
    const edgeNodeIds = new Set(visibleEdges.flatMap((e) => [e.source, e.target]));
    return all.filter((n) => n.kind === 'router' || edgeNodeIds.has(n.id));
  }, [topology, areaFilter, visibleEdges]);

  const nodePositions = useMemo(() => {
    const positions = new Map<string, { x: number; y: number }>();
    if (!topology) return positions;

    const routers = topology.nodes.filter((n) => n.kind === 'router');
    const segments = topology.nodes.filter((n) => n.kind === 'area_segment');
    const cx = 440;
    const cy = 260;
    const rx = 290;
    const ry = 175;

    routers.forEach((node, idx) => {
      const angle = (idx / Math.max(1, routers.length)) * Math.PI * 2 - Math.PI / 2;
      positions.set(node.id, {
        x: Math.round(cx + rx * Math.cos(angle)),
        y: Math.round(cy + ry * Math.sin(angle)),
      });
    });

    segments.forEach((node, idx) => {
      const offset = (idx - (segments.length - 1) / 2) * 145;
      positions.set(node.id, {
        x: Math.round(cx + offset),
        y: cy,
      });
    });

    return positions;
  }, [topology]);

  const baselineSpf = useMemo(() => {
    if (!topology) return { reachable: false, totalCost: 0, paths: [], edgeIds: new Set<string>() };
    return computeShortestPaths(topology.nodes, visibleEdges, sourceId, targetId, {}, new Set());
  }, [topology, visibleEdges, sourceId, targetId]);

  const simulatedSpf = useMemo(() => {
    if (!topology) return { reachable: false, totalCost: 0, paths: [], edgeIds: new Set<string>() };
    return computeShortestPaths(
      topology.nodes,
      visibleEdges,
      sourceId,
      targetId,
      costOverrides,
      downEdges
    );
  }, [topology, visibleEdges, sourceId, targetId, costOverrides, downEdges]);

  const selectedEdge = useMemo(
    () => visibleEdges.find((e) => e.id === selectedEdgeId) ?? visibleEdges[0] ?? null,
    [visibleEdges, selectedEdgeId]
  );

  const hasOverrides = Object.keys(costOverrides).length > 0 || downEdges.size > 0;
  const pathChanged =
    hasOverrides &&
    (baselineSpf.totalCost !== simulatedSpf.totalCost ||
      baselineSpf.reachable !== simulatedSpf.reachable ||
      JSON.stringify(baselineSpf.paths) !== JSON.stringify(simulatedSpf.paths));

  const setEdgeOverrideCost = (edgeId: string, value: number) => {
    const clamped = Math.min(65535, Math.max(1, Math.round(value)));
    setCostOverrides((prev) => ({ ...prev, [edgeId]: clamped }));
  };

  const toggleEdgeDown = (edgeId: string) => {
    setDownEdges((prev) => {
      const next = new Set(prev);
      if (next.has(edgeId)) next.delete(edgeId);
      else next.add(edgeId);
      return next;
    });
  };

  const resetSimulation = () => {
    setCostOverrides({});
    setDownEdges(new Set());
  };

  const handleOpenLiveCostEditor = (edge: TopologyEdge) => {
    const targetIface = interfaces.find((i) => i.id === edge.a_interface_id);
    if (targetIface) {
      onEditInterface(targetIface);
    }
  };

  const formatPathLabels = (path: string[]) =>
    path.map((id) => nodeById.get(id)?.label ?? id).join(' → ');

  if (loading && !topology) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white px-6 py-12 text-center text-xs text-slate-500">
        Loading OSPF topology graph...
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-5 py-4 text-xs text-red-800">
        <span>{errorMsg}</span>
        <button
          type="button"
          onClick={fetchTopology}
          className="rounded border border-red-300 bg-white px-3 py-1 font-medium text-red-800 hover:bg-red-100"
        >
          Retry
        </button>
      </div>
    );
  }

  const effectiveSelectedCost = selectedEdge
    ? costOverrides[selectedEdge.id] ?? selectedEdge.a_cost
    : 100;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-slate-200 bg-white px-5 py-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Phase 2 — OSPF Topology Map &amp; What-If SPF Simulator
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Simulate OSPF link cost changes or N-1 link failures locally before pushing CLI to live routers.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Topology visualization mode"
              className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewMode('2d')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === '2d'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                <span>2D What-If SPF Map</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('3d')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === '3d'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Box className="h-3.5 w-3.5" />
                <span>3D Utilization &amp; Topology</span>
              </button>
            </div>

            <select
              aria-label="Filter topology by OSPF Area"
              value={areaFilter}
              onChange={(e) => setAreaFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700"
            >
              <option value="">All OSPF Areas</option>
              {(topology?.areas ?? []).map((a) => (
                <option key={a} value={a}>
                  Area {a}
                </option>
              ))}
            </select>

            {viewMode === '2d' && hasOverrides && (
              <button
                type="button"
                onClick={resetSimulation}
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset What-If</span>
              </button>
            )}

            <button
              type="button"
              onClick={fetchTopology}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh Graph</span>
            </button>
          </div>
        </div>
      </section>

      {viewMode === '3d' ? (
        <Ospf3dChart
          interfaces={filtered3dInterfaces}
          nodes={visibleNodes}
          edges={visibleEdges}
          userRole={userRole}
          onEditInterface={onEditInterface}
        />
      ) : (
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="rounded-lg border border-slate-200 bg-white p-4 lg:col-span-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3 text-xs">
            <div className="flex flex-wrap items-center gap-4 text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-5 bg-blue-700" />
                <span>Active SPF Path</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-amber-600" />
                <span>Previous Path (Rerouted)</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-5 bg-red-600" />
                <span>High Util (&ge;75%) / Down</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-5 bg-slate-300" />
                <span>Alternate Trunk</span>
              </span>
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              Click any link to simulate cost
            </span>
          </div>

          <div className="overflow-x-auto">
            <svg
              viewBox="0 0 880 520"
              className="h-auto w-full min-w-[680px] rounded-md border border-slate-100 bg-slate-50/70"
              role="img"
              aria-label="OSPF Network Topology Graph"
            >
              {visibleEdges.map((edge, idx) => {
                const p1 = nodePositions.get(edge.source);
                const p2 = nodePositions.get(edge.target);
                if (!p1 || !p2) return null;

                // Spread parallel links cleanly if multiple edges connect the same pair
                const parallelIdx = visibleEdges
                  .slice(0, idx)
                  .filter(
                    (e) =>
                      (e.source === edge.source && e.target === edge.target) ||
                      (e.source === edge.target && e.target === edge.source)
                  ).length;

                const dx = p2.x - p1.x;
                const dy = p2.y - p1.y;
                const len = Math.hypot(dx, dy) || 1;
                const nx = -dy / len;
                const ny = dx / len;
                const curveOffset = parallelIdx === 0 ? 0 : (parallelIdx % 2 === 1 ? 1 : -1) * 28 * Math.ceil(parallelIdx / 2);

                const mx = (p1.x + p2.x) / 2 + nx * curveOffset;
                const my = (p1.y + p2.y) / 2 + ny * curveOffset;

                const isSelected = selectedEdge?.id === edge.id;
                const isDown = edge.oper_status !== 'up' || downEdges.has(edge.id);
                const isSimPath = simulatedSpf.edgeIds.has(edge.id);
                const wasBaseOnly = pathChanged && baselineSpf.edgeIds.has(edge.id) && !isSimPath;
                const isHighUtil = edge.max_util_pct >= 75;
                const isBadLatency =
                  edge.latency_status === 'degraded' || edge.latency_status === 'critical';
                const overriddenCost = costOverrides[edge.id];
                const displayCost = overriddenCost ?? edge.a_cost;
                const rttText =
                  typeof edge.rtt_avg_ms === 'number' ? ` · ${edge.rtt_avg_ms.toFixed(0)}ms` : '';

                let stroke = '#cbd5e1';
                let strokeWidth = 2.5;
                let dashArray: string | undefined;

                if (isDown) {
                  stroke = '#dc2626';
                  strokeWidth = 2.5;
                  dashArray = '6 4';
                } else if (isSimPath) {
                  stroke = '#1d4ed8';
                  strokeWidth = 4;
                } else if (wasBaseOnly) {
                  stroke = '#d97706';
                  strokeWidth = 3;
                  dashArray = '6 4';
                } else if (isHighUtil || edge.latency_status === 'critical') {
                  stroke = '#e11d48';
                  strokeWidth = 3;
                } else if (isBadLatency) {
                  stroke = '#d97706';
                  strokeWidth = 3;
                }

                const pathD =
                  curveOffset === 0
                    ? `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`
                    : `M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`;

                return (
                  <g
                    key={edge.id}
                    onClick={() => setSelectedEdgeId(edge.id)}
                    className="cursor-pointer"
                  >
                    <path d={pathD} fill="none" stroke="transparent" strokeWidth={16} />
                    {isSelected && (
                      <path d={pathD} fill="none" stroke="#93c5fd" strokeWidth={8} opacity={0.75} />
                    )}
                    <path
                      d={pathD}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={strokeWidth}
                      strokeDasharray={dashArray}
                      strokeLinecap="round"
                    />
                    <g transform={`translate(${mx}, ${my})`}>
                      <rect
                        x={-62}
                        y={-13}
                        width={124}
                        height={26}
                        rx={4}
                        fill={isSelected ? '#0f172a' : '#ffffff'}
                        stroke={
                          overriddenCost !== undefined
                            ? '#2563eb'
                            : isDown || edge.latency_status === 'critical'
                            ? '#dc2626'
                            : isBadLatency
                            ? '#d97706'
                            : '#cbd5e1'
                        }
                        strokeWidth={overriddenCost !== undefined || isSelected || isBadLatency ? 1.5 : 1}
                      />
                      <text
                        x={0}
                        y={4}
                        textAnchor="middle"
                        fontSize={10}
                        fontFamily="JetBrains Mono, monospace"
                        fontWeight={600}
                        fill={
                          isSelected
                            ? '#ffffff'
                            : isDown || edge.latency_status === 'critical'
                            ? '#b91c1c'
                            : isBadLatency
                            ? '#b45309'
                            : '#0f172a'
                        }
                      >
                        {isDown ? 'DOWN' : `C:${displayCost}`} · {edge.max_util_pct.toFixed(0)}%{rttText}
                      </text>
                    </g>
                  </g>
                );
              })}

              {(topology?.nodes ?? []).map((node) => {
                const pos = nodePositions.get(node.id);
                if (!pos) return null;
                const isSrc = node.id === sourceId;
                const isDst = node.id === targetId;

                if (node.kind === 'area_segment') {
                  return (
                    <g key={node.id} transform={`translate(${pos.x}, ${pos.y})`}>
                      <rect
                        x={-68}
                        y={-22}
                        width={136}
                        height={44}
                        rx={6}
                        fill="#f8fafc"
                        stroke="#94a3b8"
                        strokeDasharray="4 3"
                        strokeWidth={1.5}
                      />
                      <text
                        x={0}
                        y={-2}
                        textAnchor="middle"
                        fontSize={10.5}
                        fontWeight={600}
                        fill="#334155"
                      >
                        {node.label}
                      </text>
                      <text
                        x={0}
                        y={13}
                        textAnchor="middle"
                        fontSize={9.5}
                        fontFamily="JetBrains Mono, monospace"
                        fill="#64748b"
                      >
                        {node.interface_count} unpaired link(s)
                      </text>
                    </g>
                  );
                }

                return (
                  <g key={node.id} transform={`translate(${pos.x}, ${pos.y})`}>
                    <rect
                      x={-76}
                      y={-28}
                      width={152}
                      height={56}
                      rx={6}
                      fill="#ffffff"
                      stroke={isSrc ? '#1d4ed8' : isDst ? '#0f766e' : '#334155'}
                      strokeWidth={isSrc || isDst ? 2.5 : 1.5}
                    />
                    {(isSrc || isDst) && (
                      <rect
                        x={-76}
                        y={-28}
                        width={152}
                        height={15}
                        rx={4}
                        fill={isSrc ? '#1d4ed8' : '#0f766e'}
                      />
                    )}
                    {(isSrc || isDst) && (
                      <text
                        x={0}
                        y={-17}
                        textAnchor="middle"
                        fontSize={9}
                        fontWeight={700}
                        fill="#ffffff"
                      >
                        {isSrc ? 'SOURCE ROUTER' : 'DESTINATION'}
                      </text>
                    )}
                    <text
                      x={0}
                      y={isSrc || isDst ? 3 : -3}
                      textAnchor="middle"
                      fontSize={11.5}
                      fontFamily="JetBrains Mono, monospace"
                      fontWeight={700}
                      fill="#0f172a"
                    >
                      {node.label}
                    </text>
                    <text
                      x={0}
                      y={isSrc || isDst ? 19 : 14}
                      textAnchor="middle"
                      fontSize={9.5}
                      fontFamily="JetBrains Mono, monospace"
                      fill="#64748b"
                    >
                      {node.mgmt_ip} · {node.vendor ? VENDOR_LABELS[node.vendor] : ''}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </section>

        <aside className="space-y-4 lg:col-span-4">
          <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <GitBranch className="h-4 w-4 text-blue-700" />
              <h3 className="text-sm font-semibold text-slate-900">SPF Path Calculator</h3>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1">
              <div>
                <label htmlFor="spf-source" className="block text-xs font-medium text-slate-700">
                  Source Router
                </label>
                <select
                  id="spf-source"
                  value={sourceId}
                  onChange={(e) => setSourceId(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                >
                  {routerNodes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label} ({r.mgmt_ip})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="spf-target" className="block text-xs font-medium text-slate-700">
                  Destination Router
                </label>
                <select
                  id="spf-target"
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                >
                  {routerNodes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label} ({r.mgmt_ip})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs">
              <div>
                <span className="text-slate-500">Baseline SPF Cost</span>
                <p className="mt-0.5 font-mono text-base font-bold text-slate-900 tabular-nums">
                  {baselineSpf.reachable ? baselineSpf.totalCost : 'Unreachable'}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Simulated SPF Cost</span>
                <p
                  className={`mt-0.5 font-mono text-base font-bold tabular-nums ${
                    !simulatedSpf.reachable
                      ? 'text-red-700'
                      : pathChanged
                      ? 'text-blue-700'
                      : 'text-slate-900'
                  }`}
                >
                  {simulatedSpf.reachable ? simulatedSpf.totalCost : 'Unreachable'}
                </p>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-medium text-slate-700">
                Active Shortest Path{simulatedSpf.paths.length > 1 ? 's (ECMP)' : ''}
              </div>
              {simulatedSpf.paths.length === 0 ? (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">
                  No active OSPF path exists between selected routers under current simulation.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {simulatedSpf.paths.map((p, idx) => (
                    <div
                      key={idx}
                      className="rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 font-mono text-[11px] text-blue-950"
                    >
                      {formatPathLabels(p)}
                    </div>
                  ))}
                </div>
              )}

              {pathChanged && baselineSpf.paths.length > 0 && (
                <div className="pt-1">
                  <div className="font-medium text-amber-800">Previous Baseline Path</div>
                  {baselineSpf.paths.map((p, idx) => (
                    <div
                      key={idx}
                      className="mt-1 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 font-mono text-[11px] text-amber-900"
                    >
                      {formatPathLabels(p)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {selectedEdge && (
            <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div className="flex items-center gap-2">
                  <Sliders className="h-4 w-4 text-slate-700" />
                  <h3 className="text-sm font-semibold text-slate-900">Selected Link What-If</h3>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  Area {selectedEdge.area_id}
                </span>
              </div>

              <div className="space-y-1 text-xs">
                <div className="font-mono font-semibold text-slate-900">{selectedEdge.label}</div>
                <div className="font-mono text-[11px] text-slate-600">
                  {selectedEdge.a_hostname} · {selectedEdge.a_if_name}
                  {selectedEdge.b_hostname && selectedEdge.b_if_name && (
                    <>
                      {' '}
                      <ArrowRight className="inline h-3 w-3" /> {selectedEdge.b_hostname} ·{' '}
                      {selectedEdge.b_if_name}
                    </>
                  )}
                </div>
                <div className="flex items-center justify-between pt-1 text-[11px] text-slate-500">
                  <span>
                    Live Cost: <strong className="font-mono text-slate-800">{selectedEdge.a_cost}</strong>
                  </span>
                  <span className="font-mono tabular-nums">
                    Util {selectedEdge.util_in_pct.toFixed(1)}% / {selectedEdge.util_out_pct.toFixed(1)}%
                  </span>
                </div>
                {selectedEdge.peer_p2p_ip && (
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-mono tabular-nums">
                      /30: {selectedEdge.local_p2p_ip ? selectedEdge.local_p2p_ip.split('/')[0] : '—'} → {selectedEdge.peer_p2p_ip}
                    </span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        selectedEdge.latency_status === 'critical' || selectedEdge.latency_status === 'down'
                          ? 'text-red-700'
                          : selectedEdge.latency_status === 'degraded'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {typeof selectedEdge.rtt_avg_ms === 'number'
                        ? `${selectedEdge.rtt_avg_ms.toFixed(1)}ms`
                        : 'Timeout'}{' '}
                      · {(selectedEdge.packet_loss_pct ?? 0).toFixed(1)}% loss
                    </span>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="sim-cost-input" className="block text-xs font-medium text-slate-700">
                  Simulated Cost (1–65535)
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    id="sim-cost-input"
                    type="number"
                    min={1}
                    max={65535}
                    value={effectiveSelectedCost}
                    onChange={(e) => setEdgeOverrideCost(selectedEdge.id, Number(e.target.value || 1))}
                    className="w-full rounded-md border border-slate-300 px-3 py-1.5 font-mono text-xs tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => setEdgeOverrideCost(selectedEdge.id, 65535)}
                    className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 font-mono text-[11px] font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
                  >
                    Drain (65535)
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={downEdges.has(selectedEdge.id)}
                  onChange={() => toggleEdgeDown(selectedEdge.id)}
                  className="rounded border-slate-300 text-red-700"
                />
                <span>Simulate N-1 Link Down / Fiber Cut</span>
              </label>

              {canOperate && (
                <button
                  type="button"
                  onClick={() => handleOpenLiveCostEditor(selectedEdge)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800"
                >
                  <Wrench className="h-3.5 w-3.5" />
                  <span>Open Live Cost Change Modal ({selectedEdge.a_hostname})</span>
                </button>
              )}
            </section>
          )}
        </aside>
      </div>
      )}
    </div>
  );
}
