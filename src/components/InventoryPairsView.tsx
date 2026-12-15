import {
  CheckCircle2,
  KeyRound,
  Link2,
  Network,
  Plus,
  Radar,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  VENDOR_LABELS,
  type AuthMethod,
  type LinkPair,
  type OspfInterface,
  type RouterDevice,
  type UserRole,
  type VendorType,
} from '../types/ospf';

interface InventoryPairsViewProps {
  routers: RouterDevice[];
  interfaces: OspfInterface[];
  pairs: LinkPair[];
  authToken: string;
  userRole: UserRole;
  onRefresh: () => Promise<void>;
  onToast: (type: 'success' | 'error', msg: string) => void;
}

export function InventoryPairsView({
  routers,
  interfaces,
  pairs,
  authToken,
  userRole,
  onRefresh,
  onToast,
}: InventoryPairsViewProps) {
  const isAdmin = userRole === 'admin';
  const canOperate = userRole === 'operator' || userRole === 'admin';

  const [showAddRouter, setShowAddRouter] = useState(false);
  const [showAddInterface, setShowAddInterface] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showAddPair, setShowAddPair] = useState(false);
  const [vaultRouter, setVaultRouter] = useState<RouterDevice | null>(null);

  const [newIfRouterId, setNewIfRouterId] = useState('');
  const [newIfName, setNewIfName] = useState('');
  const [newIfProcId, setNewIfProcId] = useState('1');
  const [newIfAreaId, setNewIfAreaId] = useState('0.0.0.0');
  const [newIfCost, setNewIfCost] = useState('100');
  const [newIfOperStatus, setNewIfOperStatus] = useState<'up' | 'down'>('up');
  const [newIfLocalP2pIp, setNewIfLocalP2pIp] = useState('');
  const [newIfPeerP2pIp, setNewIfPeerP2pIp] = useState('');
  const [savingIf, setSavingIf] = useState(false);

  const [hostname, setHostname] = useState('');
  const [mgmtIp, setMgmtIp] = useState('');
  const [sshPort, setSshPort] = useState('22');
  const [vendor, setVendor] = useState<VendorType>('cisco_xe');
  const [username, setUsername] = useState('netops_svc');
  const [authMethod, setAuthMethod] = useState<AuthMethod>('vault');
  const [secretEnvKey, setSecretEnvKey] = useState('');
  const [vaultSecret, setVaultSecret] = useState('');
  const [vaultSshKey, setVaultSshKey] = useState('');
  const [osVersion, setOsVersion] = useState('');

  const [rotatePassword, setRotatePassword] = useState('');
  const [rotateSshKey, setRotateSshKey] = useState('');
  const [savingVault, setSavingVault] = useState(false);

  const [importJson, setImportJson] = useState(
    JSON.stringify(
      [
        {
          hostname: 'dist-rtr-07.npt',
          mgmt_ip: '10.254.0.17',
          ssh_port: 22,
          vendor: 'zte',
          username: 'netops_svc',
          secret_env_key: 'ROUTER_PASS_ZTE_07',
          os_version: 'ZXR10 ROS 5.02.10',
          interfaces: [
            { if_name: 'xgei-0/1/0/2', ospf_process_id: '1', area_id: '0.0.0.0', current_cost: 60 },
          ],
        },
      ],
      null,
      2
    )
  );

  const [pairName, setPairName] = useState('');
  const [pairAId, setPairAId] = useState('');
  const [pairBId, setPairBId] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [neighborView, setNeighborView] = useState<{
    hostname: string;
    command: string;
    neighbors: Array<{
      local_interface: string;
      area_id?: string;
      neighbor_router_id: string;
      neighbor_ip: string;
      state: string;
      paired_peer?: string | null;
      pair_name?: string | null;
    }>;
  } | null>(null);

  const handleCreateRouter = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const payload: Record<string, unknown> = {
        hostname: hostname.trim(),
        mgmt_ip: mgmtIp.trim(),
        ssh_port: Number(sshPort),
        vendor,
        username: username.trim(),
        auth_method: authMethod,
        os_version: osVersion.trim(),
      };
      if (authMethod === 'vault') {
        if (vaultSecret) payload.vault_secret = vaultSecret;
        if (vaultSshKey.trim()) payload.vault_ssh_key = vaultSshKey.trim();
        payload.secret_env_key = 'VAULT_MANAGED';
      } else {
        payload.secret_env_key = secretEnvKey.trim().toUpperCase();
      }

      const res = await fetch('/api/routers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Failed to add router');
        return;
      }
      setShowAddRouter(false);
      setHostname('');
      setMgmtIp('');
      setSecretEnvKey('');
      setVaultSecret('');
      setVaultSshKey('');
      setOsVersion('');
      await onRefresh();
      onToast(
        'success',
        `Router ${data.hostname} added (${authMethod === 'vault' ? 'Encrypted DB Vault' : 'Env Secret Ref'}).`
      );
    } catch {
      onToast('error', 'Network error adding router.');
    }
  };

  const handleCreateInterface = async (e: FormEvent) => {
    e.preventDefault();
    const targetRouterId = Number(newIfRouterId || routers[0]?.id || 0);
    if (!targetRouterId) {
      onToast('error', 'Select a target router first.');
      return;
    }
    setSavingIf(true);
    try {
      const res = await fetch('/api/ospf/interfaces', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          router_id: targetRouterId,
          if_name: newIfName.trim(),
          ospf_process_id: newIfProcId.trim() || '1',
          area_id: newIfAreaId.trim() || '0.0.0.0',
          current_cost: Number(newIfCost || 100),
          oper_status: newIfOperStatus,
          local_p2p_ip: newIfLocalP2pIp.trim() || undefined,
          peer_p2p_ip: newIfPeerP2pIp.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Failed to add OSPF interface');
        return;
      }
      setShowAddInterface(false);
      setNewIfName('');
      setNewIfCost('100');
      setNewIfLocalP2pIp('');
      setNewIfPeerP2pIp('');
      await onRefresh();
      onToast('success', `Added OSPF interface ${data.hostname} · ${data.if_name}.`);
    } catch {
      onToast('error', 'Network error adding OSPF interface.');
    } finally {
      setSavingIf(false);
    }
  };

  const handleSaveVaultCredentials = async (e: FormEvent) => {
    e.preventDefault();
    if (!vaultRouter) return;
    if (!rotatePassword && !rotateSshKey.trim()) {
      onToast('error', 'Enter a new SSH password or SSH private key to encrypt in the vault.');
      return;
    }

    setSavingVault(true);
    try {
      const res = await fetch(`/api/routers/${vaultRouter.id}/vault`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          vault_secret: rotatePassword || undefined,
          vault_ssh_key: rotateSshKey.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Failed to save vault credentials');
        return;
      }
      setVaultRouter(null);
      setRotatePassword('');
      setRotateSshKey('');
      await onRefresh();
      onToast('success', `Encrypted SSH credentials saved in DB Vault for ${data.hostname}.`);
    } catch {
      onToast('error', 'Network error saving vault credentials.');
    } finally {
      setSavingVault(false);
    }
  };

  const handleTestSsh = async (router: RouterDevice) => {
    setBusyId(router.id);
    try {
      const res = await fetch(`/api/routers/${router.id}/test-ssh`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'SSH reachability failed');
        return;
      }
      onToast('success', `${router.hostname}: ${data.banner} (${data.latency_ms}ms)`);
    } catch {
      onToast('error', 'SSH test request failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDiscover = async (router: RouterDevice) => {
    setBusyId(router.id);
    try {
      const res = await fetch(`/api/routers/${router.id}/discover`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Discovery failed');
        return;
      }
      await onRefresh();
      onToast(
        'success',
        `Discovery on ${router.hostname} finished (${data.discovered_new} new OSPF interfaces found).`
      );
    } catch {
      onToast('error', 'OSPF discovery request failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncRouter = async (router: RouterDevice) => {
    setBusyId(router.id);
    try {
      const res = await fetch('/api/ospf/sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ router_id: router.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Sync failed');
        return;
      }
      await onRefresh();
      onToast('success', `Synced ${data.synced_count} interfaces on ${router.hostname}.`);
    } catch {
      onToast('error', 'Router sync failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCheckNeighbors = async (router: RouterDevice) => {
    setBusyId(router.id);
    try {
      const res = await fetch(`/api/routers/${router.id}/neighbors`, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Failed to fetch OSPF neighbors');
        return;
      }
      setNeighborView({
        hostname: data.hostname,
        command: data.command,
        neighbors: data.neighbors ?? [],
      });
    } catch {
      onToast('error', 'Network error checking OSPF neighbors.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRouter = async (router: RouterDevice) => {
    try {
      const res = await fetch(`/api/routers/${router.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) {
        const data = await res.json();
        onToast('error', data.detail || 'Delete failed');
        return;
      }
      await onRefresh();
      onToast('success', `Removed router ${router.hostname}.`);
    } catch {
      onToast('error', 'Failed to delete router.');
    }
  };

  const handleImportSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const parsed = JSON.parse(importJson);
      const routersPayload = Array.isArray(parsed) ? parsed : parsed.routers;
      const res = await fetch('/api/routers/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ routers: routersPayload }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Import failed');
        return;
      }
      setShowImport(false);
      await onRefresh();
      onToast(
        'success',
        `Imported ${data.imported_routers} routers and ${data.imported_interfaces} OSPF interfaces.`
      );
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Invalid JSON payload.');
    }
  };

  const handleCreatePair = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/link-pairs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          name: pairName.trim(),
          a_interface_id: Number(pairAId),
          b_interface_id: Number(pairBId),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast('error', data.detail || 'Failed to create link pair');
        return;
      }
      setShowAddPair(false);
      setPairName('');
      setPairAId('');
      setPairBId('');
      await onRefresh();
      onToast('success', `Link pair ${data.name} created.`);
    } catch {
      onToast('error', 'Network error creating link pair.');
    }
  };

  const handleDeletePair = async (pair: LinkPair) => {
    try {
      const res = await fetch(`/api/link-pairs/${pair.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) {
        onToast('error', 'Failed to delete link pair');
        return;
      }
      await onRefresh();
      onToast('success', `Removed link pair ${pair.name}.`);
    } catch {
      onToast('error', 'Failed to delete link pair.');
    }
  };

  const renderSecretStatus = (router: RouterDevice) => {
    if (router.auth_method === 'vault') {
      const labels: string[] = [];
      if (router.has_vault_secret) labels.push('Vault Password');
      if (router.has_ssh_key) labels.push('SSH Key');
      return (
        <div className="space-y-0.5 text-xs">
          <div className="inline-flex items-center gap-1 font-mono font-medium text-emerald-800">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
            <span>
              {router.username} · {labels.length > 0 ? labels.join(' + ') : 'Vault Empty'}
            </span>
          </div>
          {router.secret_updated_at && (
            <div className="font-mono text-[11px] text-slate-500">AES-256-GCM Encrypted</div>
          )}
        </div>
      );
    }
    return (
      <div className="font-mono text-xs text-slate-600">
        {router.username} · ${router.secret_env_key}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Multi-Vendor Router Inventory &amp; Encrypted SSH Vault
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Supports Cisco IOS / IOS-XE / IOS-XR, Huawei VRP, H3C Comware, and ZTE ZXR10 via AES-256-GCM Vault or Env secrets
            </p>
          </div>
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowImport(true)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Import JSON</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!newIfRouterId && routers[0]) setNewIfRouterId(String(routers[0].id));
                  setShowAddInterface(true);
                }}
                disabled={routers.length === 0}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add OSPF Interface</span>
              </button>
              <button
                type="button"
                onClick={() => setShowAddRouter(true)}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Router</span>
              </button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <th className="py-3 pl-5 pr-4">Hostname</th>
                <th className="px-4 py-3">Mgmt IP / Port</th>
                <th className="px-4 py-3">Vendor / OS</th>
                <th className="px-4 py-3">SSH Auth / Vault</th>
                <th className="px-4 py-3">Status</th>
                <th className="py-3 pl-4 pr-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {routers.map((router) => (
                <tr key={router.id} className="hover:bg-slate-50/90">
                  <td className="py-3 pl-5 pr-4 font-mono text-xs font-semibold text-slate-900">
                    {router.hostname}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-700 tabular-nums">
                    {router.mgmt_ip}:{router.ssh_port}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    <div className="font-medium">{VENDOR_LABELS[router.vendor]}</div>
                    <div className="font-mono text-[11px] text-slate-500">{router.os_version}</div>
                  </td>
                  <td className="px-4 py-3">{renderSecretStatus(router)}</td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>{router.is_active ? 'Active' : 'Disabled'}</span>
                    </span>
                  </td>
                  <td className="py-3 pl-4 pr-5 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      {canOperate && (
                        <button
                          type="button"
                          onClick={() => handleSyncRouter(router)}
                          disabled={busyId === router.id}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className={`h-3 w-3 ${busyId === router.id ? 'animate-spin' : ''}`} />
                          <span>Sync</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleCheckNeighbors(router)}
                        disabled={busyId === router.id}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <Network className="h-3 w-3" />
                        <span>Neighbors</span>
                      </button>
                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setVaultRouter(router);
                              setRotatePassword('');
                              setRotateSshKey('');
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                          >
                            <KeyRound className="h-3 w-3" />
                            <span>Vault</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleTestSsh(router)}
                            disabled={busyId === router.id}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                          >
                            <Terminal className="h-3 w-3" />
                            <span>Test SSH</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDiscover(router)}
                            disabled={busyId === router.id}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 whitespace-nowrap shrink-0"
                          >
                            <Radar className="h-3 w-3" />
                            <span>Discover</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteRouter(router)}
                            aria-label={`Delete ${router.hostname}`}
                            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-400 hover:border-red-200 hover:text-red-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Symmetrical Link Pairs (A-End / B-End)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Pair opposite ends of a point-to-point trunk so OSPF cost updates apply symmetrically with auto-rollback on partial failure
            </p>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowAddPair(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>Create Link Pair</span>
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <th className="py-3 pl-5 pr-4">Pair Name</th>
                <th className="px-4 py-3">A-End Interface</th>
                <th className="px-4 py-3 text-right">A Cost</th>
                <th className="px-4 py-3">B-End Interface</th>
                <th className="px-4 py-3 text-right">B Cost</th>
                {isAdmin && <th className="py-3 pl-4 pr-5 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {pairs.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 6 : 5} className="px-6 py-8 text-center text-xs text-slate-500">
                    No link pairs configured yet.
                  </td>
                </tr>
              ) : (
                pairs.map((pair) => (
                  <tr key={pair.id} className="hover:bg-slate-50/90">
                    <td className="py-3 pl-5 pr-4 font-mono text-xs font-semibold text-slate-900">
                      {pair.name}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {pair.a_hostname} · {pair.a_if_name}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {pair.a_current_cost}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">
                      {pair.b_hostname} · {pair.b_if_name}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {pair.b_current_cost}
                    </td>
                    {isAdmin && (
                      <td className="py-3 pl-4 pr-5 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeletePair(pair)}
                          className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-400 hover:border-red-200 hover:text-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {showAddRouter && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">Add Network Router</h3>
              <button type="button" onClick={() => setShowAddRouter(false)} className="rounded p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateRouter} className="space-y-4 px-6 py-5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700">Hostname</label>
                  <input required value={hostname} onChange={(e) => setHostname(e.target.value)} placeholder="core-rtr-07.ygn" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs" />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Management IP</label>
                  <input required value={mgmtIp} onChange={(e) => setMgmtIp(e.target.value)} placeholder="10.254.0.17" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs" />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Vendor</label>
                  <select value={vendor} onChange={(e) => setVendor(e.target.value as VendorType)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-xs">
                    <option value="cisco_xe">Cisco IOS-XE</option>
                    <option value="cisco_ios">Cisco IOS</option>
                    <option value="cisco_xr">Cisco IOS-XR</option>
                    <option value="huawei">Huawei VRP</option>
                    <option value="h3c">H3C Comware</option>
                    <option value="zte">ZTE ZXR10</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700">SSH Port</label>
                  <input type="number" min={1} max={65535} required value={sshPort} onChange={(e) => setSshPort(e.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs" />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">SSH Username</label>
                  <input required value={username} onChange={(e) => setUsername(e.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs" />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">OS Version</label>
                  <input required value={osVersion} onChange={(e) => setOsVersion(e.target.value)} placeholder="e.g. ZXR10 ROS 5.02.10" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs" />
                </div>
              </div>

              <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">Credential Storage Mode</span>
                  <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => setAuthMethod('vault')}
                      className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                        authMethod === 'vault' ? 'bg-slate-900 text-white' : 'text-slate-600'
                      }`}
                    >
                      Encrypted DB Vault
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuthMethod('env')}
                      className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                        authMethod === 'env' ? 'bg-slate-900 text-white' : 'text-slate-600'
                      }`}
                    >
                      Env Secret Key
                    </button>
                  </div>
                </div>

                {authMethod === 'vault' ? (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block font-medium text-slate-700">SSH Password (AES-256-GCM encrypted)</label>
                      <input
                        type="password"
                        value={vaultSecret}
                        onChange={(e) => setVaultSecret(e.target.value)}
                        placeholder="Enter router SSH password"
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700">Or SSH Private Key (optional)</label>
                      <textarea
                        rows={3}
                        value={vaultSshKey}
                        onChange={(e) => setVaultSshKey(e.target.value)}
                        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-[11px]"
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <label className="block font-medium text-slate-700">Secret Env Key</label>
                    <input
                      required
                      value={secretEnvKey}
                      onChange={(e) => setSecretEnvKey(e.target.value)}
                      placeholder="ROUTER_PASS_07"
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button type="button" onClick={() => setShowAddRouter(false)} className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700">Cancel</button>
                <button type="submit" className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white">Save Router</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {vaultRouter && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-slate-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Update Encrypted Vault — {vaultRouter.hostname}
                </h3>
              </div>
              <button type="button" onClick={() => setVaultRouter(null)} className="rounded p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveVaultCredentials} className="space-y-4 px-6 py-5 text-xs">
              <p className="text-slate-600">
                Secrets are encrypted server-side with AES-256-GCM (<code className="font-mono">VAULT_MASTER_KEY</code>) and are never returned to the browser.
              </p>
              <div>
                <label className="block font-medium text-slate-700">New SSH Password</label>
                <input
                  type="password"
                  value={rotatePassword}
                  onChange={(e) => setRotatePassword(e.target.value)}
                  placeholder="Leave blank to keep existing password"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700">New SSH Private Key (PEM / OpenSSH)</label>
                <textarea
                  rows={4}
                  value={rotateSshKey}
                  onChange={(e) => setRotateSshKey(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-[11px]"
                />
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button type="button" onClick={() => setVaultRouter(null)} className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700">Cancel</button>
                <button type="submit" disabled={savingVault} className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-50">
                  {savingVault ? 'Encrypting...' : 'Encrypt & Store in Vault'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showImport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-xl rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">Import Routers &amp; OSPF Interfaces (JSON)</h3>
              <button type="button" onClick={() => setShowImport(false)} className="rounded p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleImportSubmit} className="space-y-4 px-6 py-5">
              <textarea
                rows={12}
                value={importJson}
                onChange={(e) => setImportJson(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-slate-900 p-3 font-mono text-xs text-slate-100"
              />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowImport(false)} className="rounded-md border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700">Cancel</button>
                <button type="submit" className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white">Import Inventory</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showAddPair && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">Create Symmetrical Link Pair</h3>
              <button type="button" onClick={() => setShowAddPair(false)} className="rounded p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreatePair} className="space-y-4 px-6 py-5 text-xs">
              <div>
                <label className="block font-medium text-slate-700">Pair Name</label>
                <input required value={pairName} onChange={(e) => setPairName(e.target.value)} placeholder="SIN-HKG-TRUNK-10G" className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs" />
              </div>
              <div>
                <label className="block font-medium text-slate-700">A-End Interface</label>
                <select required value={pairAId} onChange={(e) => setPairAId(e.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs">
                  <option value="">Select A-End interface...</option>
                  {interfaces.map((i) => (
                    <option key={i.id} value={String(i.id)}>
                      {i.hostname} · {i.if_name} (Cost {i.current_cost})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700">B-End Interface</label>
                <select required value={pairBId} onChange={(e) => setPairBId(e.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs">
                  <option value="">Select B-End interface...</option>
                  {interfaces.map((i) => (
                    <option key={i.id} value={String(i.id)}>
                      {i.hostname} · {i.if_name} (Cost {i.current_cost})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button type="button" onClick={() => setShowAddPair(false)} className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700">Cancel</button>
                <button type="submit" className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white">Create Pair</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {neighborView && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-3xl rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  OSPF Adjacencies — {neighborView.hostname}
                </h3>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  Command: {neighborView.command}
                </p>
              </div>
              <button type="button" onClick={() => setNeighborView(null)} className="rounded p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-x-auto p-6">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th className="py-2 pr-4 font-semibold">Local Interface</th>
                    <th className="px-4 py-2 font-semibold">Neighbor Router ID</th>
                    <th className="px-4 py-2 font-semibold">Neighbor IP</th>
                    <th className="px-4 py-2 font-semibold">OSPF State</th>
                    <th className="py-2 pl-4 font-semibold">Configured Pair</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {neighborView.neighbors.map((n, i) => (
                    <tr key={i}>
                      <td className="py-2.5 pr-4 font-mono font-medium text-slate-900">{n.local_interface}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-700 tabular-nums">{n.neighbor_router_id}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-700 tabular-nums">{n.neighbor_ip}</td>
                      <td className="px-4 py-2.5 font-mono font-medium text-emerald-700">{n.state}</td>
                      <td className="py-2.5 pl-4 font-mono text-slate-600">
                        {n.paired_peer ? `${n.pair_name} (${n.paired_peer})` : 'Unpaired'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  onClick={() => setNeighborView(null)}
                  className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {showAddInterface && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h3 className="text-base font-semibold text-slate-900">Add OSPF Interface</h3>
              <button type="button" onClick={() => setShowAddInterface(false)} className="rounded p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateInterface} className="space-y-4 px-6 py-5 text-xs">
              <div>
                <label className="block font-medium text-slate-700">Target Router</label>
                <select
                  required
                  value={newIfRouterId || (routers[0] ? String(routers[0].id) : '')}
                  onChange={(e) => setNewIfRouterId(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
                >
                  {routers.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.hostname} ({r.mgmt_ip} · {VENDOR_LABELS[r.vendor]})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700">Interface Name</label>
                  <input
                    required
                    value={newIfName}
                    onChange={(e) => setNewIfName(e.target.value)}
                    placeholder="e.g. GigabitEthernet0/0/3"
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">OSPF Process ID</label>
                  <input
                    required
                    value={newIfProcId}
                    onChange={(e) => setNewIfProcId(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">OSPF Area</label>
                  <input
                    required
                    value={newIfAreaId}
                    onChange={(e) => setNewIfAreaId(e.target.value)}
                    placeholder="0.0.0.0"
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Initial Cost (1–65535)</label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    required
                    value={newIfCost}
                    onChange={(e) => setNewIfCost(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs tabular-nums"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700">Local /30 IP (optional)</label>
                  <input
                    value={newIfLocalP2pIp}
                    onChange={(e) => setNewIfLocalP2pIp(e.target.value)}
                    placeholder="10.10.0.1/30"
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700">Peer /30 IP (optional)</label>
                  <input
                    value={newIfPeerP2pIp}
                    onChange={(e) => setNewIfPeerP2pIp(e.target.value)}
                    placeholder="10.10.0.2"
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700">Operational Status</label>
                <select
                  value={newIfOperStatus}
                  onChange={(e) => setNewIfOperStatus(e.target.value === 'down' ? 'down' : 'up')}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
                >
                  <option value="up">up</option>
                  <option value="down">down</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button type="button" onClick={() => setShowAddInterface(false)} className="rounded-md border border-slate-300 px-4 py-2 font-medium text-slate-700">Cancel</button>
                <button type="submit" disabled={savingIf} className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-50">
                  {savingIf ? 'Saving...' : 'Create Interface'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
