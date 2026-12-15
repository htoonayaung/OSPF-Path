import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { VendorType } from './cliTemplates.ts';

export type UserRole = 'viewer' | 'operator' | 'admin';

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: UserRole;
  is_active: number;
  created_at: string;
}

export type AuthMethod = 'env' | 'vault';

export interface RouterRow {
  id: number;
  hostname: string;
  mgmt_ip: string;
  ssh_port: number;
  vendor: VendorType;
  username: string;
  auth_method: AuthMethod;
  secret_env_key: string;
  encrypted_secret: string | null;
  encrypted_ssh_key: string | null;
  secret_updated_at: string | null;
  os_version: string;
  is_active: number;
  created_at: string;
}

export interface OspfInterfaceJoinedRow {
  id: number;
  router_id: number;
  hostname: string;
  mgmt_ip: string;
  ssh_port: number;
  vendor: VendorType;
  os_version: string;
  if_name: string;
  ospf_process_id: string;
  area_id: string;
  current_cost: number;
  default_cost: number;
  oper_status: string;
  util_in_pct: number;
  util_out_pct: number;
  local_p2p_ip: string | null;
  peer_p2p_ip: string | null;
  rtt_min_ms: number | null;
  rtt_avg_ms: number | null;
  rtt_max_ms: number | null;
  packet_loss_pct: number;
  latency_status: string;
  last_ping_at: string | null;
  last_synced_at: string;
}

export interface LinkPingSampleRow {
  id: number;
  interface_id: number;
  local_p2p_ip: string | null;
  peer_p2p_ip: string;
  rtt_min_ms: number | null;
  rtt_avg_ms: number | null;
  rtt_max_ms: number | null;
  packet_loss_pct: number;
  latency_status: string;
  ping_command: string;
  raw_output: string;
  probed_by: string;
  created_at: string;
}

export interface LinkPairJoinedRow {
  id: number;
  name: string;
  a_interface_id: number;
  b_interface_id: number;
  a_hostname: string;
  a_if_name: string;
  a_vendor: VendorType;
  a_current_cost: number;
  b_hostname: string;
  b_if_name: string;
  b_vendor: VendorType;
  b_current_cost: number;
  created_at: string;
}

export interface OspfCostChangeJoinedRow {
  id: number;
  interface_id: number;
  router_id: number;
  hostname: string;
  mgmt_ip: string;
  vendor: VendorType;
  if_name: string;
  ospf_process_id: string;
  area_id: string;
  old_cost: number;
  new_cost: number;
  reason: string;
  applied_by: string;
  rendered_cli: string;
  post_check_output: string | null;
  status: 'applied' | 'rolled_back' | 'failed';
  error_message: string | null;
  pre_util_in_pct: number | null;
  pre_util_out_pct: number | null;
  post_util_in_pct: number | null;
  post_util_out_pct: number | null;
  post_util_captured_at: string | null;
  pre_check_summary: string | null;
  guardrail_warnings: string | null;
  created_at: string;
  rolled_back_at: string | null;
}

export interface SyncJobRow {
  id: number;
  job_type: 'manual_sync' | 'auto_poll';
  status: 'queued' | 'running' | 'completed' | 'failed';
  total_routers: number;
  completed_routers: number;
  current_router: string | null;
  error_count: number;
  summary_json: string | null;
  triggered_by: string;
  started_at: string;
  finished_at: string | null;
}

const dbPath = path.resolve(process.cwd(), process.env.SQLITE_DB_PATH || './data/ospf_control.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);

function needsSchemaUpgrade(): boolean {
  const usersTable = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
    .get();
  if (!usersTable) return true;

  const cols = db.prepare('PRAGMA table_info(routers)').all() as Array<{ name: string }>;
  const hasSecretEnvKey = cols.some((c) => c.name === 'secret_env_key');
  const hasSshPort = cols.some((c) => c.name === 'ssh_port');
  return !hasSecretEnvKey || !hasSshPort;
}

function ensureColumn(table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

export function initDatabase(): void {
  if (needsSchemaUpgrade()) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE IF EXISTS ospf_cost_changes;
      DROP TABLE IF EXISTS link_pairs;
      DROP TABLE IF EXISTS ospf_interfaces;
      DROP TABLE IF EXISTS routers;
      DROP TABLE IF EXISTS users;
      PRAGMA foreign_keys = ON;
    `);
  }

  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('viewer', 'operator', 'admin')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS routers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hostname TEXT NOT NULL UNIQUE,
      mgmt_ip TEXT NOT NULL,
      ssh_port INTEGER NOT NULL DEFAULT 22 CHECK(ssh_port BETWEEN 1 AND 65535),
      vendor TEXT NOT NULL CHECK(vendor IN ('cisco_ios', 'cisco_xe', 'cisco_xr', 'huawei', 'h3c', 'zte')),
      username TEXT NOT NULL,
      auth_method TEXT NOT NULL DEFAULT 'env',
      secret_env_key TEXT NOT NULL,
      encrypted_secret TEXT,
      encrypted_ssh_key TEXT,
      secret_updated_at TEXT,
      os_version TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ospf_interfaces (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      router_id INTEGER NOT NULL,
      if_name TEXT NOT NULL,
      ospf_process_id TEXT NOT NULL,
      area_id TEXT NOT NULL,
      current_cost INTEGER NOT NULL CHECK(current_cost BETWEEN 1 AND 65535),
      default_cost INTEGER NOT NULL CHECK(default_cost BETWEEN 1 AND 65535),
      oper_status TEXT NOT NULL DEFAULT 'up',
      util_in_pct REAL NOT NULL DEFAULT 0.0,
      util_out_pct REAL NOT NULL DEFAULT 0.0,
      local_p2p_ip TEXT,
      peer_p2p_ip TEXT,
      rtt_min_ms REAL,
      rtt_avg_ms REAL,
      rtt_max_ms REAL,
      packet_loss_pct REAL NOT NULL DEFAULT 0.0,
      latency_status TEXT NOT NULL DEFAULT 'unknown',
      last_ping_at TEXT,
      last_synced_at TEXT NOT NULL,
      FOREIGN KEY (router_id) REFERENCES routers(id) ON DELETE CASCADE,
      UNIQUE(router_id, if_name)
    );

    CREATE TABLE IF NOT EXISTS link_ping_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      interface_id INTEGER NOT NULL,
      local_p2p_ip TEXT,
      peer_p2p_ip TEXT NOT NULL,
      rtt_min_ms REAL,
      rtt_avg_ms REAL,
      rtt_max_ms REAL,
      packet_loss_pct REAL NOT NULL DEFAULT 0.0,
      latency_status TEXT NOT NULL DEFAULT 'unknown',
      ping_command TEXT NOT NULL,
      raw_output TEXT NOT NULL,
      probed_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (interface_id) REFERENCES ospf_interfaces(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS link_pairs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      a_interface_id INTEGER NOT NULL,
      b_interface_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (a_interface_id) REFERENCES ospf_interfaces(id) ON DELETE CASCADE,
      FOREIGN KEY (b_interface_id) REFERENCES ospf_interfaces(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ospf_cost_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      interface_id INTEGER NOT NULL,
      router_id INTEGER NOT NULL,
      if_name TEXT NOT NULL,
      old_cost INTEGER NOT NULL,
      new_cost INTEGER NOT NULL,
      reason TEXT NOT NULL,
      applied_by TEXT NOT NULL,
      rendered_cli TEXT NOT NULL,
      post_check_output TEXT,
      status TEXT NOT NULL CHECK(status IN ('applied', 'rolled_back', 'failed')),
      error_message TEXT,
      pre_util_in_pct REAL,
      pre_util_out_pct REAL,
      post_util_in_pct REAL,
      post_util_out_pct REAL,
      post_util_captured_at TEXT,
      pre_check_summary TEXT,
      guardrail_warnings TEXT,
      created_at TEXT NOT NULL,
      rolled_back_at TEXT,
      FOREIGN KEY (interface_id) REFERENCES ospf_interfaces(id) ON DELETE CASCADE,
      FOREIGN KEY (router_id) REFERENCES routers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sync_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_type TEXT NOT NULL CHECK(job_type IN ('manual_sync', 'auto_poll')),
      status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed')),
      total_routers INTEGER NOT NULL DEFAULT 0,
      completed_routers INTEGER NOT NULL DEFAULT 0,
      current_router TEXT,
      error_count INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT,
      triggered_by TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
  `);

  ensureColumn('routers', 'auth_method', "auth_method TEXT NOT NULL DEFAULT 'env'");
  ensureColumn('routers', 'encrypted_secret', 'encrypted_secret TEXT');
  ensureColumn('routers', 'encrypted_ssh_key', 'encrypted_ssh_key TEXT');
  ensureColumn('routers', 'secret_updated_at', 'secret_updated_at TEXT');

  ensureColumn('ospf_interfaces', 'local_p2p_ip', 'local_p2p_ip TEXT');
  ensureColumn('ospf_interfaces', 'peer_p2p_ip', 'peer_p2p_ip TEXT');
  ensureColumn('ospf_interfaces', 'rtt_min_ms', 'rtt_min_ms REAL');
  ensureColumn('ospf_interfaces', 'rtt_avg_ms', 'rtt_avg_ms REAL');
  ensureColumn('ospf_interfaces', 'rtt_max_ms', 'rtt_max_ms REAL');
  ensureColumn('ospf_interfaces', 'packet_loss_pct', 'packet_loss_pct REAL NOT NULL DEFAULT 0.0');
  ensureColumn('ospf_interfaces', 'latency_status', "latency_status TEXT NOT NULL DEFAULT 'unknown'");
  ensureColumn('ospf_interfaces', 'last_ping_at', 'last_ping_at TEXT');

  ensureColumn('ospf_cost_changes', 'pre_util_in_pct', 'pre_util_in_pct REAL');
  ensureColumn('ospf_cost_changes', 'pre_util_out_pct', 'pre_util_out_pct REAL');
  ensureColumn('ospf_cost_changes', 'post_util_in_pct', 'post_util_in_pct REAL');
  ensureColumn('ospf_cost_changes', 'post_util_out_pct', 'post_util_out_pct REAL');
  ensureColumn('ospf_cost_changes', 'post_util_captured_at', 'post_util_captured_at TEXT');
  ensureColumn('ospf_cost_changes', 'pre_check_summary', 'pre_check_summary TEXT');
  ensureColumn('ospf_cost_changes', 'guardrail_warnings', 'guardrail_warnings TEXT');

  const countRow = db.prepare('SELECT COUNT(*) as total FROM routers').get() as { total: number } | undefined;
  if (!countRow || countRow.total === 0) {
    seedInitialData();
  } else {
    backfillSeededP2pTelemetry();
  }
}

const SEEDED_P2P_DEFAULTS: Array<{
  hostname: string;
  ifName: string;
  localIp: string;
  peerIp: string;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  lossPct: number;
  status: string;
}> = [
  { hostname: 'core-rtr-01.sin', ifName: 'TenGigabitEthernet0/1/0', localIp: '10.10.0.1/30', peerIp: '10.10.0.2', minMs: 12.8, avgMs: 14.6, maxMs: 18.2, lossPct: 0.0, status: 'good' },
  { hostname: 'core-rtr-01.sin', ifName: 'TenGigabitEthernet0/1/1', localIp: '10.10.0.5/30', peerIp: '10.10.0.6', minMs: 5.1, avgMs: 6.4, maxMs: 8.0, lossPct: 0.0, status: 'good' },
  { hostname: 'core-rtr-01.sin', ifName: 'GigabitEthernet0/0/2', localIp: '10.10.1.1/30', peerIp: '10.10.1.2', minMs: 2.0, avgMs: 2.4, maxMs: 3.1, lossPct: 0.0, status: 'good' },
  { hostname: 'pe-rtr-02.bkk', ifName: 'HundredGigE0/0/0/0', localIp: '10.10.0.2/30', peerIp: '10.10.0.1', minMs: 12.9, avgMs: 14.7, maxMs: 18.5, lossPct: 0.0, status: 'good' },
  { hostname: 'pe-rtr-02.bkk', ifName: 'TenGigE0/0/0/4', localIp: '10.10.0.17/30', peerIp: '10.10.0.18', minMs: 29.4, avgMs: 36.8, maxMs: 51.2, lossPct: 2.0, status: 'degraded' },
  { hostname: 'pe-rtr-02.bkk', ifName: 'TenGigE0/0/0/8', localIp: '10.10.2.1/30', peerIp: '10.10.2.2', minMs: null, avgMs: null, maxMs: null, lossPct: 100.0, status: 'down' },
  { hostname: 'agg-rtr-03.ygn', ifName: '100GE1/0/1', localIp: '10.10.0.21/30', peerIp: '10.10.0.22', minMs: 24.5, avgMs: 29.4, maxMs: 42.1, lossPct: 0.0, status: 'degraded' },
  { hostname: 'agg-rtr-03.ygn', ifName: '40GE1/0/2', localIp: '10.10.0.9/30', peerIp: '10.10.0.10', minMs: 6.8, avgMs: 8.2, maxMs: 10.4, lossPct: 0.0, status: 'good' },
  { hostname: 'agg-rtr-03.ygn', ifName: 'GE2/0/15', localIp: '10.10.1.5/30', peerIp: '10.10.1.6', minMs: 3.1, avgMs: 3.9, maxMs: 5.0, lossPct: 0.0, status: 'good' },
  { hostname: 'dc-gw-04.hkg', ifName: 'GigabitEthernet0/1', localIp: '10.10.0.25/30', peerIp: '10.10.0.26', minMs: 16.4, avgMs: 19.2, maxMs: 23.7, lossPct: 0.0, status: 'good' },
  { hostname: 'edge-rtr-05.kul', ifName: 'Ten-GigabitEthernet1/0/1', localIp: '10.10.0.6/30', peerIp: '10.10.0.5', minMs: 5.2, avgMs: 6.5, maxMs: 8.1, lossPct: 0.0, status: 'good' },
  { hostname: 'edge-rtr-05.kul', ifName: 'Ten-GigabitEthernet1/0/2', localIp: '10.10.2.5/30', peerIp: '10.10.2.6', minMs: 4.0, avgMs: 4.8, maxMs: 6.1, lossPct: 0.0, status: 'good' },
  { hostname: 'metro-rtr-06.mdl', ifName: 'xgei-0/1/0/1', localIp: '10.10.0.10/30', peerIp: '10.10.0.9', minMs: 6.9, avgMs: 8.3, maxMs: 10.5, lossPct: 0.0, status: 'good' },
  { hostname: 'metro-rtr-06.mdl', ifName: 'gei-0/2/0/3', localIp: '10.10.1.9/30', peerIp: '10.10.1.10', minMs: 2.5, avgMs: 3.2, maxMs: 4.1, lossPct: 0.0, status: 'good' },
];

function backfillSeededP2pTelemetry(): void {
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(`
    UPDATE ospf_interfaces
    SET local_p2p_ip = COALESCE(local_p2p_ip, ?),
        peer_p2p_ip = COALESCE(peer_p2p_ip, ?),
        rtt_min_ms = COALESCE(rtt_min_ms, ?),
        rtt_avg_ms = COALESCE(rtt_avg_ms, ?),
        rtt_max_ms = COALESCE(rtt_max_ms, ?),
        packet_loss_pct = CASE WHEN last_ping_at IS NULL THEN ? ELSE packet_loss_pct END,
        latency_status = CASE WHEN latency_status = 'unknown' THEN ? ELSE latency_status END,
        last_ping_at = COALESCE(last_ping_at, ?)
    WHERE if_name = ?
      AND router_id = (SELECT id FROM routers WHERE hostname = ?)
      AND local_p2p_ip IS NULL
  `);

  for (const s of SEEDED_P2P_DEFAULTS) {
    stmt.run(s.localIp, s.peerIp, s.minMs, s.avgMs, s.maxMs, s.lossPct, s.status, nowIso, s.ifName, s.hostname);
  }
}

function seedInitialData(): void {
  const now = new Date();
  const iso = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

  const insertRouter = db.prepare(`
    INSERT INTO routers (hostname, mgmt_ip, ssh_port, vendor, username, secret_env_key, os_version, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const routers: Array<[string, string, number, VendorType, string, string, string, number, string]> = [
    ['core-rtr-01.sin', '10.254.0.11', 22, 'cisco_xe', 'netops_svc', 'ROUTER_PASS_CORE_01', 'IOS-XE 17.9.4a', 1, iso(1440)],
    ['pe-rtr-02.bkk', '10.254.0.12', 22, 'cisco_xr', 'netops_svc', 'ROUTER_PASS_PE_02', 'IOS-XR 7.9.2', 1, iso(1440)],
    ['agg-rtr-03.ygn', '10.254.0.13', 22, 'huawei', 'netops_svc', 'ROUTER_PASS_AGG_03', 'VRP 8.220 (NE40E)', 1, iso(1440)],
    ['dc-gw-04.hkg', '10.254.0.14', 22, 'cisco_ios', 'netops_svc', 'ROUTER_PASS_DC_04', 'IOS 15.9(3)M8', 1, iso(1440)],
    ['edge-rtr-05.kul', '10.254.0.15', 22, 'h3c', 'netops_svc', 'ROUTER_PASS_EDGE_05', 'Comware 7.1.070', 1, iso(1440)],
    ['metro-rtr-06.mdl', '10.254.0.16', 22, 'zte', 'netops_svc', 'ROUTER_PASS_ZTE_06', 'ZXR10 ROS 5.02.10', 1, iso(1440)],
  ];

  const routerIds: Record<string, number> = {};
  for (const r of routers) {
    const res = insertRouter.run(...r);
    routerIds[r[0]] = Number(res.lastInsertRowid);
  }

  const insertIf = db.prepare(`
    INSERT INTO ospf_interfaces (
      router_id, if_name, ospf_process_id, area_id,
      current_cost, default_cost, oper_status,
      util_in_pct, util_out_pct, last_synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const interfaces: Array<[string, string, string, string, number, number, string, number, number, string]> = [
    ['core-rtr-01.sin', 'TenGigabitEthernet0/1/0', '100', '0.0.0.0', 250, 100, 'up', 84.2, 79.6, iso(4)],
    ['core-rtr-01.sin', 'TenGigabitEthernet0/1/1', '100', '0.0.0.0', 100, 100, 'up', 42.1, 38.4, iso(4)],
    ['core-rtr-01.sin', 'GigabitEthernet0/0/2', '100', '0.0.0.10', 1000, 1000, 'up', 21.8, 17.5, iso(4)],
    ['pe-rtr-02.bkk', 'HundredGigE0/0/0/0', '100', '0.0.0.0', 250, 100, 'up', 79.8, 83.9, iso(6)],
    ['pe-rtr-02.bkk', 'TenGigE0/0/0/4', '100', '0.0.0.0', 120, 100, 'up', 73.5, 71.2, iso(6)],
    ['pe-rtr-02.bkk', 'TenGigE0/0/0/8', '100', '0.0.0.20', 200, 200, 'down', 0.0, 0.0, iso(6)],
    ['agg-rtr-03.ygn', '100GE1/0/1', '1', '0.0.0.0', 100, 100, 'up', 88.4, 82.7, iso(3)],
    ['agg-rtr-03.ygn', '40GE1/0/2', '1', '0.0.0.10', 40, 40, 'up', 34.0, 29.5, iso(3)],
    ['agg-rtr-03.ygn', 'GE2/0/15', '1', '0.0.0.10', 500, 500, 'up', 14.2, 11.9, iso(3)],
    ['dc-gw-04.hkg', 'GigabitEthernet0/1', '100', '0.0.0.0', 150, 100, 'up', 55.6, 49.1, iso(8)],
    ['edge-rtr-05.kul', 'Ten-GigabitEthernet1/0/1', '1', '0.0.0.0', 100, 100, 'up', 47.8, 52.3, iso(5)],
    ['edge-rtr-05.kul', 'Ten-GigabitEthernet1/0/2', '1', '0.0.0.20', 300, 300, 'up', 19.4, 22.1, iso(5)],
    ['metro-rtr-06.mdl', 'xgei-0/1/0/1', '1', '0.0.0.0', 40, 40, 'up', 31.2, 35.6, iso(5)],
    ['metro-rtr-06.mdl', 'gei-0/2/0/3', '1', '0.0.0.10', 120, 120, 'up', 16.5, 14.1, iso(5)],
  ];

  const ifIds: Record<string, number> = {};
  for (const iface of interfaces) {
    const rid = routerIds[iface[0]];
    const res = insertIf.run(
      rid,
      iface[1],
      iface[2],
      iface[3],
      iface[4],
      iface[5],
      iface[6],
      iface[7],
      iface[8],
      iface[9]
    );
    ifIds[`${iface[0]}:${iface[1]}`] = Number(res.lastInsertRowid);
  }

  backfillSeededP2pTelemetry();

  const insertPair = db.prepare(`
    INSERT INTO link_pairs (name, a_interface_id, b_interface_id, created_at)
    VALUES (?, ?, ?, ?)
  `);

  insertPair.run(
    'SIN-BKK-CORE-100G-01',
    ifIds['core-rtr-01.sin:TenGigabitEthernet0/1/0'],
    ifIds['pe-rtr-02.bkk:HundredGigE0/0/0/0'],
    iso(1200)
  );
  insertPair.run(
    'SIN-KUL-BACKBONE-10G',
    ifIds['core-rtr-01.sin:TenGigabitEthernet0/1/1'],
    ifIds['edge-rtr-05.kul:Ten-GigabitEthernet1/0/1'],
    iso(1200)
  );
  insertPair.run(
    'YGN-MDL-TRUNK-40G',
    ifIds['agg-rtr-03.ygn:40GE1/0/2'],
    ifIds['metro-rtr-06.mdl:xgei-0/1/0/1'],
    iso(1200)
  );

  const insertChange = db.prepare(`
    INSERT INTO ospf_cost_changes (
      interface_id, router_id, if_name, old_cost, new_cost,
      reason, applied_by, rendered_cli, post_check_output, status, error_message,
      pre_util_in_pct, pre_util_out_pct, post_util_in_pct, post_util_out_pct, post_util_captured_at,
      pre_check_summary, guardrail_warnings, created_at, rolled_back_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertChange.run(
    ifIds['core-rtr-01.sin:TenGigabitEthernet0/1/0'],
    routerIds['core-rtr-01.sin'],
    'TenGigabitEthernet0/1/0',
    100,
    250,
    'Shift SIN-BKK primary transit traffic to secondary path during subsea maintenance',
    'aung.kyaw',
    'configure terminal\ninterface TenGigabitEthernet0/1/0\n ip ospf cost 250\nend\nwrite memory',
    'core-rtr-01.sin# show ip ospf interface TenGigabitEthernet0/1/0\nTenGigabitEthernet0/1/0 is up, line protocol is up\n  Process ID 100, Cost: 250',
    'applied',
    null,
    92.4,
    88.1,
    84.2,
    79.6,
    iso(40),
    'Neighbor FULL/P2P verified · Alternate active path present',
    null,
    iso(42),
    null
  );

  insertChange.run(
    ifIds['pe-rtr-02.bkk:TenGigE0/0/0/4'],
    routerIds['pe-rtr-02.bkk'],
    'TenGigE0/0/0/4',
    100,
    120,
    'Balance ECMP egress ratio across BKK metro aggregation rings',
    'thida.win',
    'configure terminal\nrouter ospf 100\n area 0.0.0.0\n  interface TenGigE0/0/0/4\n   cost 120\ncommit confirmed 60\ncommit\nend',
    'RP/0/RP0/CPU0:pe-rtr-02.bkk# show ospf 100 interface TenGigE0/0/0/4\n  Cost: 120',
    'applied',
    null,
    81.0,
    78.4,
    73.5,
    71.2,
    iso(113),
    'Neighbor FULL/P2P verified · Commit Confirmed 60s applied',
    null,
    iso(115),
    null
  );

  insertChange.run(
    ifIds['agg-rtr-03.ygn:100GE1/0/1'],
    routerIds['agg-rtr-03.ygn'],
    '100GE1/0/1',
    100,
    300,
    'Temporary optical power attenuation test on YGN-SIN trunk',
    'netops-engineer',
    'system-view\ninterface 100GE1/0/1\n ospf cost 300\n quit\ncommit trial 60\ncommit\nreturn\nsave',
    '<agg-rtr-03.ygn> display ospf interface 100GE1/0/1\n Cost: 100       State: P-2-P        Type: P2P',
    'rolled_back',
    null,
    68.5,
    62.0,
    88.4,
    82.7,
    iso(209),
    'Neighbor FULL/P2P verified · Commit Trial 60s applied',
    null,
    iso(260),
    iso(210)
  );
}

export function getUserCount(): number {
  const row = db.prepare('SELECT COUNT(*) as total FROM users').get() as { total: number } | undefined;
  return row?.total ?? 0;
}

export function getUserByUsername(username: string): UserRow | undefined {
  return db
    .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?)')
    .get(username) as unknown as UserRow | undefined;
}

export function getUserById(id: number): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow | undefined;
}

export function getAllUsers(): Array<Omit<UserRow, 'password_hash'>> {
  return db
    .prepare('SELECT id, username, role, is_active, created_at FROM users ORDER BY id ASC')
    .all() as unknown as Array<Omit<UserRow, 'password_hash'>>;
}

export function getAllRouters(): RouterRow[] {
  return db.prepare('SELECT * FROM routers ORDER BY hostname ASC').all() as unknown as RouterRow[];
}

export function getRouterById(id: number): RouterRow | undefined {
  return db.prepare('SELECT * FROM routers WHERE id = ?').get(id) as unknown as RouterRow | undefined;
}

export function getInterfaces(filters: {
  search?: string;
  routerId?: number;
  areaId?: string;
  vendor?: string;
}): OspfInterfaceJoinedRow[] {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.routerId) {
    conditions.push('i.router_id = ?');
    params.push(filters.routerId);
  }
  if (filters.areaId) {
    conditions.push('i.area_id = ?');
    params.push(filters.areaId);
  }
  if (filters.vendor) {
    conditions.push('r.vendor = ?');
    params.push(filters.vendor);
  }
  if (filters.search) {
    conditions.push('(LOWER(r.hostname) LIKE ? OR LOWER(i.if_name) LIKE ? OR LOWER(i.area_id) LIKE ? OR LOWER(r.mgmt_ip) LIKE ?)');
    const q = `%${filters.search.toLowerCase()}%`;
    params.push(q, q, q, q);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `
    SELECT
      i.*,
      r.hostname,
      r.mgmt_ip,
      r.ssh_port,
      r.vendor,
      r.os_version
    FROM ospf_interfaces i
    INNER JOIN routers r ON r.id = i.router_id
    ${whereClause}
    ORDER BY r.hostname ASC, i.if_name ASC
  `;

  return db.prepare(sql).all(...params) as unknown as OspfInterfaceJoinedRow[];
}

export function getInterfaceById(interfaceId: number): OspfInterfaceJoinedRow | undefined {
  return db
    .prepare(
      `
      SELECT
        i.*,
        r.hostname,
        r.mgmt_ip,
        r.ssh_port,
        r.vendor,
        r.os_version
      FROM ospf_interfaces i
      INNER JOIN routers r ON r.id = i.router_id
      WHERE i.id = ?
    `
    )
    .get(interfaceId) as unknown as OspfInterfaceJoinedRow | undefined;
}

export function getAllLinkPairs(): LinkPairJoinedRow[] {
  return db
    .prepare(
      `
      SELECT
        p.id,
        p.name,
        p.a_interface_id,
        p.b_interface_id,
        p.created_at,
        ra.hostname as a_hostname,
        ia.if_name as a_if_name,
        ra.vendor as a_vendor,
        ia.current_cost as a_current_cost,
        rb.hostname as b_hostname,
        ib.if_name as b_if_name,
        rb.vendor as b_vendor,
        ib.current_cost as b_current_cost
      FROM link_pairs p
      INNER JOIN ospf_interfaces ia ON ia.id = p.a_interface_id
      INNER JOIN routers ra ON ra.id = ia.router_id
      INNER JOIN ospf_interfaces ib ON ib.id = p.b_interface_id
      INNER JOIN routers rb ON rb.id = ib.router_id
      ORDER BY p.name ASC
    `
    )
    .all() as unknown as LinkPairJoinedRow[];
}

export function getPairForInterface(interfaceId: number): LinkPairJoinedRow | undefined {
  return db
    .prepare(
      `
      SELECT
        p.id,
        p.name,
        p.a_interface_id,
        p.b_interface_id,
        p.created_at,
        ra.hostname as a_hostname,
        ia.if_name as a_if_name,
        ra.vendor as a_vendor,
        ia.current_cost as a_current_cost,
        rb.hostname as b_hostname,
        ib.if_name as b_if_name,
        rb.vendor as b_vendor,
        ib.current_cost as b_current_cost
      FROM link_pairs p
      INNER JOIN ospf_interfaces ia ON ia.id = p.a_interface_id
      INNER JOIN routers ra ON ra.id = ia.router_id
      INNER JOIN ospf_interfaces ib ON ib.id = p.b_interface_id
      INNER JOIN routers rb ON rb.id = ib.router_id
      WHERE p.a_interface_id = ? OR p.b_interface_id = ?
      LIMIT 1
    `
    )
    .get(interfaceId, interfaceId) as unknown as LinkPairJoinedRow | undefined;
}

export function getCostChanges(): OspfCostChangeJoinedRow[] {
  return db
    .prepare(
      `
      SELECT
        c.*,
        r.hostname,
        r.mgmt_ip,
        r.vendor,
        i.ospf_process_id,
        i.area_id
      FROM ospf_cost_changes c
      INNER JOIN routers r ON r.id = c.router_id
      INNER JOIN ospf_interfaces i ON i.id = c.interface_id
      ORDER BY c.id DESC
    `
    )
    .all() as unknown as OspfCostChangeJoinedRow[];
}

export function getCostChangeById(changeId: number): OspfCostChangeJoinedRow | undefined {
  return db
    .prepare(
      `
      SELECT
        c.*,
        r.hostname,
        r.mgmt_ip,
        r.vendor,
        i.ospf_process_id,
        i.area_id
      FROM ospf_cost_changes c
      INNER JOIN routers r ON r.id = c.router_id
      INNER JOIN ospf_interfaces i ON i.id = c.interface_id
      WHERE c.id = ?
    `
    )
    .get(changeId) as unknown as OspfCostChangeJoinedRow | undefined;
}

export function getSyncJobById(jobId: number): SyncJobRow | undefined {
  return db.prepare('SELECT * FROM sync_jobs WHERE id = ?').get(jobId) as unknown as SyncJobRow | undefined;
}

export function getLatestSyncJob(): SyncJobRow | undefined {
  return db.prepare('SELECT * FROM sync_jobs ORDER BY id DESC LIMIT 1').get() as unknown as SyncJobRow | undefined;
}

export function getPingSamplesForInterface(interfaceId: number, limit = 20): LinkPingSampleRow[] {
  return db
    .prepare('SELECT * FROM link_ping_samples WHERE interface_id = ? ORDER BY id DESC LIMIT ?')
    .all(interfaceId, limit) as unknown as LinkPingSampleRow[];
}

