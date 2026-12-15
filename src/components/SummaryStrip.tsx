import type { OspfCostChange, OspfInterface, UiLang } from '../types/ospf';
import { UI_COPY } from '../i18n/labels';

interface SummaryStripProps {
  interfaces: OspfInterface[];
  changes: OspfCostChange[];
  lang: UiLang;
}

export function SummaryStrip({ interfaces, changes, lang }: SummaryStripProps) {
  const t = UI_COPY[lang];

  const totalCount = interfaces.length;
  const upCount = interfaces.filter((i) => i.oper_status === 'up').length;
  const highUtilCount = interfaces.filter(
    (i) => Math.max(i.util_in_pct, i.util_out_pct) >= 75
  ).length;
  const latencyAlertCount = interfaces.filter(
    (i) => i.latency_status === 'degraded' || i.latency_status === 'critical' || i.latency_status === 'down'
  ).length;
  const activeOverrides = changes.filter((c) => c.status === 'applied').length;

  const stats = [
    {
      label: t.kpiTotalInterfaces,
      value: totalCount,
      sub: `${new Set(interfaces.map((i) => i.router_id)).size} routers`,
      tone: 'text-slate-900',
    },
    {
      label: t.kpiLinksUp,
      value: upCount,
      sub: totalCount > 0 ? `${totalCount - upCount} down` : '0 down',
      tone: upCount === totalCount ? 'text-emerald-700' : 'text-slate-900',
    },
    {
      label: t.kpiHighUtil,
      value: highUtilCount,
      sub:
        latencyAlertCount > 0
          ? `${latencyAlertCount} /30 ping SLA alert(s)`
          : 'Peak >= 75% · /30 SLA healthy',
      tone: highUtilCount > 0 || latencyAlertCount > 0 ? 'text-amber-700' : 'text-slate-900',
    },
    {
      label: t.kpiAppliedChanges,
      value: activeOverrides,
      sub: `${changes.length} total logged`,
      tone: 'text-blue-700',
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {stats.map((stat) => (
        <div
          key={stat.label}
          className="rounded-lg border border-slate-200 bg-white px-5 py-4"
        >
          <p className="text-xs font-medium text-slate-500">{stat.label}</p>
          <p className={`mt-1.5 font-mono text-2xl font-semibold tabular-nums ${stat.tone}`}>
            {stat.value}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">{stat.sub}</p>
        </div>
      ))}
    </div>
  );
}
