import { RefreshCw } from 'lucide-react';
import { UI_COPY } from '../i18n/labels';
import type { NavTab, UiLang, UserRole } from '../types/ospf';

interface TopBarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onSyncAll: () => void;
  isSyncing: boolean;
  userRole: UserRole;
  lang: UiLang;
}

export function TopBar({
  activeTab,
  onSelectTab,
  onSyncAll,
  isSyncing,
  userRole,
  lang,
}: TopBarProps) {
  const t = UI_COPY[lang];

  const navItems: Array<{ id: NavTab; label: string }> = [
    { id: 'interfaces', label: t.navInterfaces },
    { id: 'topology', label: t.navTopology },
    { id: 'history', label: t.navHistory },
    { id: 'inventory', label: t.navInventory },
    { id: 'guide', label: t.navGuide },
  ];

  const canOperate = userRole === 'operator' || userRole === 'admin';

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-6">
        <button
          type="button"
          onClick={() => onSelectTab('interfaces')}
          className="text-left text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
        >
          OSPF Link Cost Control
        </button>

        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-6">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded ${
                  isActive
                    ? 'text-slate-900 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-blue-700'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center shrink-0">
          {canOperate ? (
            <button
              type="button"
              onClick={onSyncAll}
              disabled={isSyncing}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? t.syncing : t.syncAll}</span>
            </button>
          ) : (
            <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
              Read-Only Viewer
            </span>
          )}
        </div>
      </div>

      <nav aria-label="Mobile navigation" className="flex md:hidden items-center gap-4 overflow-x-auto border-t border-slate-100 px-6 py-2">
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                isActive ? 'text-blue-700 underline underline-offset-4' : 'text-slate-600'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
