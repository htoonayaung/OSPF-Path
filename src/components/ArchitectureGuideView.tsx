import { UserPlus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { UiLang, UserAccount, UserRole } from '../types/ospf';

interface ArchitectureGuideViewProps {
  lang: UiLang;
  authToken: string;
  currentUser: UserAccount;
  onToast: (type: 'success' | 'error', msg: string) => void;
}

export function ArchitectureGuideView({
  lang,
  authToken,
  currentUser,
  onToast,
}: ArchitectureGuideViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('operator');

  const fetchUsers = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const res = await fetch('/api/users', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.ok) {
        const data = await res.json();
        setUsers(data.users ?? []);
      }
    } catch {
      // silent
    }
  }, [authToken, isAdmin]);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          username: newUsername.trim(),
          password: newPassword,
          role: newRole,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Failed to create user');
        return;
      }
      setNewUsername('');
      setNewPassword('');
      await fetchUsers();
      onToast('success', `User ${data.username} (${data.role}) created.`);
    } catch {
      onToast('error', 'Failed to create user.');
    }
  };

  const handleToggleUser = async (user: UserAccount) => {
    try {
      const res = await fetch(`/api/users/${user.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ is_active: !user.is_active }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Update failed');
        return;
      }
      await fetchUsers();
      onToast('success', `Updated ${user.username}.`);
    } catch {
      onToast('error', 'Failed to update user.');
    }
  };

  return (
    <div className="space-y-6">
      {isAdmin && (
        <section className="rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-base font-semibold text-slate-900">
              RBAC User & Role Management
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              viewer (read-only) · operator (sync, preview, apply, rollback) · admin (router CRUD, discovery, pairs, users)
            </p>
          </div>

          <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-3">
            <form onSubmit={handleCreateUser} className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-4 text-xs">
              <h3 className="font-semibold text-slate-900">Add Operator / Viewer</h3>
              <div>
                <label className="block font-medium text-slate-700">Username</label>
                <input
                  required
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="e.g. noc.operator"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700">Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min 8 characters"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700">Role</label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5"
                >
                  <option value="viewer">viewer (Read-Only)</option>
                  <option value="operator">operator (Cost & Rollback)</option>
                  <option value="admin">admin (Full Control)</option>
                </select>
              </div>
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 font-medium text-white hover:bg-slate-800"
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>Create Account</span>
              </button>
            </form>

            <div className="lg:col-span-2 overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th className="py-2 pr-4 font-semibold">Username</th>
                    <th className="px-4 py-2 font-semibold">Role</th>
                    <th className="px-4 py-2 font-semibold">Status</th>
                    <th className="py-2 pl-4 text-right font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td className="py-2.5 pr-4 font-mono font-semibold text-slate-900">{u.username}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-700">{u.role}</td>
                      <td className="px-4 py-2.5">
                        <span className={u.is_active ? 'text-emerald-700 font-medium' : 'text-slate-400'}>
                          {u.is_active ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="py-2.5 pl-4 text-right">
                        {u.id !== currentUser.id && (
                          <button
                            type="button"
                            onClick={() => handleToggleUser(u)}
                            className="rounded border border-slate-300 px-2.5 py-1 text-slate-700 hover:bg-slate-50"
                          >
                            {u.is_active ? 'Disable' : 'Enable'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {lang === 'mm' ? (
        <section className="rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold text-slate-900">
            OSPF Link Cost Control (Phase 2 Production) — စနစ်ဖွဲ့စည်းပုံနှင့် အသုံးပြုနည်း
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Cisco IOS / IOS-XE / IOS-XR, Huawei VRP, H3C Comware နှင့် ZTE ZXR10 Router များပေါ်ရှိ OSPF Interface Cost များကို
            AES-256-GCM Encrypted SSH Vault, Neighbor FULL Pre-Check, Commit Confirmed Auto-Rollback နှင့် What-If SPF 2D/3D Chart များဖြင့်
            ဘေးကင်းစွာ စီမံနိုင်ပြီး OSPF Metrics နှင့် Change Audit များကို CSV / PDF Report အဖြစ် Download ပြုလုပ်နိုင်ပါသည်။
          </p>
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4 text-xs text-slate-700">
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-1">
              <h3 className="font-semibold text-slate-900">Safety Guardrails &amp; Vault</h3>
              <p>Neighbor <span className="font-mono">FULL</span> Pre-Check၊ Drain (<span className="font-mono">65535</span>) Backup Path စစ်ဆေးမှုနှင့် IOS-XR / Huawei <span className="font-mono">commit confirmed</span> စနစ်များ ပါဝင်ပါသည်။</p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-1">
              <h3 className="font-semibold text-slate-900">/30 P2P Ping &amp; SLA Alerts</h3>
              <p>Router Source IP/Interface မှ Peer <span className="font-mono">/30</span> IP သို့ ICMP Ping (<span className="font-mono">ping ... source</span>) စစ်ပြီး RTT (&ge;25ms/80ms) နှင့် Loss (&ge;2%/10%) ကျော်လျှင် Alert ပြသပါသည်။</p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-1">
              <h3 className="font-semibold text-slate-900">2D SPF &amp; 3D Chart</h3>
              <p>Topology Tab တွင် What-If SPF Simulator (N-1 link down) နှင့် 3D WebGL Utilization Matrix / Trunk Graph တို့ကို တိုက်ရိုက်ကြည့်ရှုနိုင်ပါသည်။</p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-1">
              <h3 className="font-semibold text-slate-900">Async Sync &amp; CSV/PDF Reports</h3>
              <p>LibreNMS / Zabbix / SNMP Auto-Polling နှင့်အတူ Interface Metrics CSV/PDF နှင့် Full Operations PDF Report များ ထုတ်ယူနိုင်ပါသည်။</p>
            </div>
          </div>
          <pre className="mt-4 overflow-x-auto rounded-md bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
{`cp .env.example .env
docker compose up --build`}
          </pre>
        </section>
      ) : (
        <section className="rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-semibold text-slate-900">
            Phase 2 Production Architecture &amp; Deployment Guide
          </h2>
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4 text-xs text-slate-700">
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4 space-y-1">
              <h3 className="font-semibold text-slate-900">Multi-Vendor &amp; TextFSM</h3>
              <p><span className="font-mono">cisco_ios / xe / xr</span>, <span className="font-mono">huawei</span>, <span className="font-mono">h3c</span>, <span className="font-mono">zte</span> with <span className="font-mono">vendor_parser.py</span> &amp; <span className="font-mono">templates_renderer.py</span>.</p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4 space-y-1">
              <h3 className="font-semibold text-slate-900">Vault &amp; Safety Guardrails</h3>
              <p>AES-256-GCM DB Vault, Neighbor <span className="font-mono">FULL</span> pre-check, Drain <span className="font-mono">65535</span> alternate-path validation, and <span className="font-mono">commit confirmed 60</span>.</p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4 space-y-1">
              <h3 className="font-semibold text-slate-900">/30 P2P Ping &amp; SLA Alerts</h3>
              <p>Source-pinned <span className="font-mono">/30</span> ICMP probes measure min/avg/max RTT and packet loss with configurable warning/critical SLA thresholds and Telegram alerts.</p>
            </div>
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4 space-y-1">
              <h3 className="font-semibold text-slate-900">Async Telemetry &amp; Reports</h3>
              <p>Background sync queue (<span className="font-mono">Zabbix / LibreNMS / SNMP</span>), 2D/3D topology, pre/post traffic shift audit, and CSV / PDF exports.</p>
            </div>
          </div>
          <pre className="mt-4 overflow-x-auto rounded-md bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
{`cp .env.example .env
docker compose up --build`}
          </pre>
        </section>
      )}
    </div>
  );
}
