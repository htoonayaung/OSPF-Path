import { Router, type Response } from 'express';
import {
  checkLoginRateLimit,
  clearLoginAttempts,
  hashPassword,
  recordFailedLogin,
  requireRole,
  signJwt,
  verifyPassword,
  type AuthenticatedRequest,
} from './auth.ts';
import { renderVendorOspfCli, simulatePostCheckOutput, type VendorType } from './cliTemplates.ts';
import {
  db,
  getAllLinkPairs,
  getAllRouters,
  getAllUsers,
  getCostChangeById,
  getCostChanges,
  getInterfaceById,
  getInterfaces,
  getLatestSyncJob,
  getPairForInterface,
  getPingSamplesForInterface,
  getRouterById,
  getSyncJobById,
  getUserById,
  getUserByUsername,
  getUserCount,
  type AuthMethod,
  type OspfInterfaceJoinedRow,
  type RouterRow,
  type SyncJobRow,
  type UserRole,
} from './db.ts';
import { sendTelegramNotification } from './notifier.ts';
import {
  buildChangesCsv,
  buildChangesPdf,
  buildFullOperationsReportPdf,
  buildInterfacesCsv,
  buildInterfacesPdf,
} from './pdfExport.ts';
import {
  buildVendorP2pPingCommand,
  evaluateLatencyStatus,
  getPingThresholds,
  isValidIpv4,
  isValidIpv4OrCidr,
  simulateVendorP2pPing,
} from './p2pPing.ts';
import { encryptVaultSecret, isPersistentVaultKeyConfigured } from './vault.ts';

const VALID_VENDORS = new Set<VendorType>([
  'cisco_ios',
  'cisco_xe',
  'cisco_xr',
  'huawei',
  'h3c',
  'zte',
]);
const VALID_ROLES = new Set<UserRole>(['viewer', 'operator', 'admin']);

const isDryRun = (): boolean => process.env.DRY_RUN !== 'false';
const getTelemetryProvider = (): string => process.env.TELEMETRY_PROVIDER || 'mock';
const getPollIntervalSeconds = (): number => {
  const parsed = Number.parseInt(process.env.TELEMETRY_POLL_INTERVAL_SECONDS || '120', 10);
  return Number.isFinite(parsed) && parsed >= 30 ? parsed : 120;
};

function serializeRouter(r: RouterRow) {
  return {
    id: r.id,
    hostname: r.hostname,
    mgmt_ip: r.mgmt_ip,
    ssh_port: r.ssh_port,
    vendor: r.vendor,
    username: r.username,
    auth_method: (r.auth_method || 'env') as AuthMethod,
    secret_env_key: r.secret_env_key,
    has_vault_secret: Boolean(r.encrypted_secret),
    has_ssh_key: Boolean(r.encrypted_ssh_key),
    secret_updated_at: r.secret_updated_at,
    os_version: r.os_version,
    is_active: Boolean(r.is_active),
    created_at: r.created_at,
  };
}

function serializeSyncJob(job: SyncJobRow) {
  return {
    ...job,
    summary: job.summary_json ? JSON.parse(job.summary_json) : null,
  };
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

function validateRangeInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return null;
  }
  return value;
}

export const apiRouter = Router();

apiRouter.get('/health', (_req, res: Response) => {
  res.json({
    status: 'ok',
    dry_run: isDryRun(),
    telemetry_provider: getTelemetryProvider(),
    poll_interval_seconds: getPollIntervalSeconds(),
    vault_persistent_key: isPersistentVaultKeyConfigured(),
    commit_confirmed_enabled: process.env.ENABLE_COMMIT_CONFIRMED !== 'false',
    telegram_enabled: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
    phase: 2,
  });
});

// ---------------- Auth & User Management ----------------

apiRouter.get('/auth/status', (_req, res: Response) => {
  res.json({
    needs_bootstrap: getUserCount() === 0,
    dry_run: isDryRun(),
  });
});

apiRouter.post('/auth/bootstrap', (req, res: Response) => {
  if (getUserCount() > 0) {
    res.status(409).json({ detail: 'Initial admin account has already been claimed' });
    return;
  }
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
    res.status(422).json({ detail: 'Username must be 3-32 characters (letters, numbers, ., _, -)' });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(422).json({ detail: 'Password must be at least 8 characters' });
    return;
  }

  const now = new Date().toISOString();
  const hash = hashPassword(password);
  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, role, is_active, created_at)
       VALUES (?, ?, 'admin', 1, ?)`
    )
    .run(username, hash, now);

  const userId = Number(info.lastInsertRowid);
  const token = signJwt({ sub: userId, username, role: 'admin' });
  res.status(201).json({
    access_token: token,
    token_type: 'bearer',
    user: { id: userId, username, role: 'admin', is_active: true, created_at: now },
  });
});

apiRouter.post('/auth/login', (req, res: Response) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!username || !password) {
    res.status(400).json({ detail: 'Username and password are required' });
    return;
  }

  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const rlKey = `${clientIp}:${username.toLowerCase()}`;
  const rateCheck = checkLoginRateLimit(rlKey);
  if (!rateCheck.allowed) {
    res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
    res.status(429).json({
      detail: `Too many failed login attempts. Try again in ${rateCheck.retryAfterSeconds} seconds.`,
      retry_after_seconds: rateCheck.retryAfterSeconds,
    });
    return;
  }

  const user = getUserByUsername(username);
  if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
    recordFailedLogin(rlKey);
    res.status(401).json({ detail: 'Invalid username or password' });
    return;
  }

  clearLoginAttempts(rlKey);
  const token = signJwt({ sub: user.id, username: user.username, role: user.role });
  res.json({
    access_token: token,
    token_type: 'bearer',
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      is_active: Boolean(user.is_active),
      created_at: user.created_at,
    },
  });
});

apiRouter.post('/auth/change-password', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const currentPassword = typeof req.body?.current_password === 'string' ? req.body.current_password : '';
  const newPassword = typeof req.body?.new_password === 'string' ? req.body.new_password : '';

  if (!currentPassword || !newPassword) {
    res.status(400).json({ detail: 'current_password and new_password are required' });
    return;
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    res.status(422).json({ detail: 'New password must be 8–128 characters' });
    return;
  }
  if (currentPassword === newPassword) {
    res.status(422).json({ detail: 'New password must be different from the current password' });
    return;
  }

  const user = req.user ? getUserById(req.user.sub) : undefined;
  if (!user || !user.is_active) {
    res.status(401).json({ detail: 'User session invalid' });
    return;
  }
  if (!verifyPassword(currentPassword, user.password_hash)) {
    res.status(401).json({ detail: 'Current password is incorrect' });
    return;
  }

  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), user.id);
  res.json({ updated: true, message: 'Password updated successfully.' });
});

apiRouter.get('/auth/me', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const user = req.user ? getUserById(req.user.sub) : undefined;
  if (!user) {
    res.status(401).json({ detail: 'User not found' });
    return;
  }
  res.json({
    id: user.id,
    username: user.username,
    role: user.role,
    is_active: Boolean(user.is_active),
    created_at: user.created_at,
  });
});

apiRouter.get('/users', requireRole('admin'), (_req: AuthenticatedRequest, res: Response) => {
  const users = getAllUsers().map((u) => ({
    ...u,
    is_active: Boolean(u.is_active),
  }));
  res.json({ users });
});

apiRouter.post('/users', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = req.body?.role as UserRole;

  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
    res.status(422).json({ detail: 'Username must be 3-32 valid characters' });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    res.status(422).json({ detail: 'Password must be at least 8 characters' });
    return;
  }
  if (!VALID_ROLES.has(role)) {
    res.status(422).json({ detail: 'Role must be viewer, operator, or admin' });
    return;
  }
  if (getUserByUsername(username)) {
    res.status(409).json({ detail: `Username '${username}' already exists` });
    return;
  }

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO users (username, password_hash, role, is_active, created_at)
       VALUES (?, ?, ?, 1, ?)`
    )
    .run(username, hashPassword(password), role, now);

  res.status(201).json({
    id: Number(info.lastInsertRowid),
    username,
    role,
    is_active: true,
    created_at: now,
  });
});

apiRouter.patch('/users/:id', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const userId = parsePositiveInt(req.params.id);
  if (!userId) {
    res.status(400).json({ detail: 'Invalid user id' });
    return;
  }
  const target = getUserById(userId);
  if (!target) {
    res.status(404).json({ detail: 'User not found' });
    return;
  }
  const nextRole = req.body?.role !== undefined ? (req.body.role as UserRole) : target.role;
  const nextActive =
    req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : target.is_active;

  if (!VALID_ROLES.has(nextRole)) {
    res.status(422).json({ detail: 'Invalid role' });
    return;
  }
  if (req.user?.sub === userId && !nextActive) {
    res.status(400).json({ detail: 'Cannot deactivate your own active session account' });
    return;
  }

  db.prepare('UPDATE users SET role = ?, is_active = ? WHERE id = ?').run(
    nextRole,
    nextActive,
    userId
  );
  res.json({
    id: target.id,
    username: target.username,
    role: nextRole,
    is_active: Boolean(nextActive),
    created_at: target.created_at,
  });
});

// ---------------- Routers CRUD & Discovery ----------------

apiRouter.get('/routers', requireRole('viewer'), (_req: AuthenticatedRequest, res: Response) => {
  const routers = getAllRouters().map(serializeRouter);
  res.json({ routers, dry_run: isDryRun() });
});

apiRouter.post('/routers', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const hostname = typeof req.body?.hostname === 'string' ? req.body.hostname.trim() : '';
  const mgmtIp = typeof req.body?.mgmt_ip === 'string' ? req.body.mgmt_ip.trim() : '';
  const sshPort = req.body?.ssh_port !== undefined ? validateRangeInt(Number(req.body.ssh_port), 1, 65535) : 22;
  const vendor = req.body?.vendor as VendorType;
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const authMethod: AuthMethod = req.body?.auth_method === 'vault' ? 'vault' : 'env';
  const rawSecretEnvKey = typeof req.body?.secret_env_key === 'string' ? req.body.secret_env_key.trim() : '';
  const vaultSecret = typeof req.body?.vault_secret === 'string' ? req.body.vault_secret : '';
  const vaultSshKey = typeof req.body?.vault_ssh_key === 'string' ? req.body.vault_ssh_key.trim() : '';
  const osVersion = typeof req.body?.os_version === 'string' ? req.body.os_version.trim() : '';

  if (!hostname || !mgmtIp || !username || !osVersion) {
    res.status(422).json({ detail: 'Hostname, mgmt_ip, username, and os_version are required' });
    return;
  }
  if (!sshPort) {
    res.status(422).json({ detail: 'ssh_port must be between 1 and 65535' });
    return;
  }
  if (!VALID_VENDORS.has(vendor)) {
    res.status(422).json({ detail: 'Unsupported vendor' });
    return;
  }

  let secretEnvKey = rawSecretEnvKey;
  let encryptedSecret: string | null = null;
  let encryptedSshKey: string | null = null;
  let secretUpdatedAt: string | null = null;
  const now = new Date().toISOString();

  if (authMethod === 'vault') {
    if (!vaultSecret && !vaultSshKey) {
      res.status(422).json({ detail: 'Provide a Vault SSH password or SSH private key' });
      return;
    }
    secretEnvKey = rawSecretEnvKey || 'VAULT_MANAGED';
    encryptedSecret = vaultSecret ? encryptVaultSecret(vaultSecret) : null;
    encryptedSshKey = vaultSshKey ? encryptVaultSecret(vaultSshKey) : null;
    secretUpdatedAt = now;
  } else {
    if (!/^[A-Z0-9_]{3,64}$/.test(secretEnvKey)) {
      res.status(422).json({
        detail: 'secret_env_key must be uppercase letters, numbers, or underscores (e.g. ROUTER_PASS_CORE_01)',
      });
      return;
    }
  }

  try {
    const info = db
      .prepare(
        `INSERT INTO routers (
          hostname, mgmt_ip, ssh_port, vendor, username, auth_method,
          secret_env_key, encrypted_secret, encrypted_ssh_key, secret_updated_at,
          os_version, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        hostname,
        mgmtIp,
        sshPort,
        vendor,
        username,
        authMethod,
        secretEnvKey,
        encryptedSecret,
        encryptedSshKey,
        secretUpdatedAt,
        osVersion,
        now
      );
    const created = getRouterById(Number(info.lastInsertRowid));
    res.status(201).json(created ? serializeRouter(created) : null);
  } catch (err) {
    res.status(409).json({
      detail: err instanceof Error && err.message.includes('UNIQUE') ? 'Hostname already exists' : 'Failed to create router',
    });
  }
});

apiRouter.put('/routers/:id', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = parsePositiveInt(req.params.id);
  if (!routerId) {
    res.status(400).json({ detail: 'Invalid router id' });
    return;
  }
  const existing = getRouterById(routerId);
  if (!existing) {
    res.status(404).json({ detail: 'Router not found' });
    return;
  }

  const mgmtIp = typeof req.body?.mgmt_ip === 'string' ? req.body.mgmt_ip.trim() : existing.mgmt_ip;
  const sshPort = req.body?.ssh_port !== undefined ? validateRangeInt(Number(req.body.ssh_port), 1, 65535) : existing.ssh_port;
  const vendor = (req.body?.vendor as VendorType) ?? existing.vendor;
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : existing.username;
  const authMethod: AuthMethod =
    req.body?.auth_method === 'vault'
      ? 'vault'
      : req.body?.auth_method === 'env'
      ? 'env'
      : existing.auth_method || 'env';
  const secretEnvKey = typeof req.body?.secret_env_key === 'string' && req.body.secret_env_key.trim()
    ? req.body.secret_env_key.trim()
    : existing.secret_env_key;
  const osVersion = typeof req.body?.os_version === 'string' ? req.body.os_version.trim() : existing.os_version;
  const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;

  let encryptedSecret = existing.encrypted_secret;
  let encryptedSshKey = existing.encrypted_ssh_key;
  let secretUpdatedAt = existing.secret_updated_at;
  const now = new Date().toISOString();

  if (typeof req.body?.vault_secret === 'string' && req.body.vault_secret.length > 0) {
    encryptedSecret = encryptVaultSecret(req.body.vault_secret);
    secretUpdatedAt = now;
  }
  if (typeof req.body?.vault_ssh_key === 'string' && req.body.vault_ssh_key.trim().length > 0) {
    encryptedSshKey = encryptVaultSecret(req.body.vault_ssh_key.trim());
    secretUpdatedAt = now;
  }

  if (!sshPort || !VALID_VENDORS.has(vendor)) {
    res.status(422).json({ detail: 'Invalid ssh_port or vendor' });
    return;
  }

  db.prepare(
    `UPDATE routers
     SET mgmt_ip = ?, ssh_port = ?, vendor = ?, username = ?, auth_method = ?,
         secret_env_key = ?, encrypted_secret = ?, encrypted_ssh_key = ?, secret_updated_at = ?,
         os_version = ?, is_active = ?
     WHERE id = ?`
  ).run(
    mgmtIp,
    sshPort,
    vendor,
    username,
    authMethod,
    secretEnvKey,
    encryptedSecret,
    encryptedSshKey,
    secretUpdatedAt,
    osVersion,
    isActive,
    routerId
  );

  const updated = getRouterById(routerId);
  res.json(updated ? serializeRouter(updated) : null);
});

apiRouter.post('/routers/:id/vault', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = parsePositiveInt(req.params.id);
  if (!routerId) {
    res.status(400).json({ detail: 'Invalid router id' });
    return;
  }
  const existing = getRouterById(routerId);
  if (!existing) {
    res.status(404).json({ detail: 'Router not found' });
    return;
  }

  const vaultSecret = typeof req.body?.vault_secret === 'string' ? req.body.vault_secret : '';
  const vaultSshKey = typeof req.body?.vault_ssh_key === 'string' ? req.body.vault_ssh_key.trim() : '';

  if (!vaultSecret && !vaultSshKey) {
    res.status(422).json({ detail: 'Provide a password or SSH private key to store in the encrypted vault' });
    return;
  }

  const now = new Date().toISOString();
  const nextSecret = vaultSecret ? encryptVaultSecret(vaultSecret) : existing.encrypted_secret;
  const nextKey = vaultSshKey ? encryptVaultSecret(vaultSshKey) : existing.encrypted_ssh_key;

  db.prepare(
    `UPDATE routers
     SET auth_method = 'vault', encrypted_secret = ?, encrypted_ssh_key = ?, secret_updated_at = ?
     WHERE id = ?`
  ).run(nextSecret, nextKey, now, routerId);

  const updated = getRouterById(routerId);
  res.json(updated ? serializeRouter(updated) : null);
});

apiRouter.delete('/routers/:id', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = parsePositiveInt(req.params.id);
  if (!routerId) {
    res.status(400).json({ detail: 'Invalid router id' });
    return;
  }
  const existing = getRouterById(routerId);
  if (!existing) {
    res.status(404).json({ detail: 'Router not found' });
    return;
  }
  db.prepare('DELETE FROM routers WHERE id = ?').run(routerId);
  res.json({ deleted: true, id: routerId });
});

apiRouter.post('/routers/:id/test-ssh', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = parsePositiveInt(req.params.id);
  if (!routerId) {
    res.status(400).json({ detail: 'Invalid router id' });
    return;
  }
  const router = getRouterById(routerId);
  if (!router) {
    res.status(404).json({ detail: 'Router not found' });
    return;
  }

  if (isDryRun()) {
    res.json({
      reachable: true,
      dry_run: true,
      hostname: router.hostname,
      mgmt_ip: router.mgmt_ip,
      ssh_port: router.ssh_port,
      latency_ms: 12,
      banner: `${router.vendor.toUpperCase()} SSH-2.0 simulated reachability OK (${router.os_version})`,
    });
    return;
  }

  res.status(502).json({
    reachable: false,
    detail: 'Live Netmiko SSH test requires the Python FastAPI backend container.',
  });
});

apiRouter.post('/routers/:id/discover', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = parsePositiveInt(req.params.id);
  if (!routerId) {
    res.status(400).json({ detail: 'Invalid router id' });
    return;
  }
  const router = getRouterById(routerId);
  if (!router) {
    res.status(404).json({ detail: 'Router not found' });
    return;
  }

  const nowIso = new Date().toISOString();
  const sampleName =
    router.vendor === 'cisco_xr'
      ? 'TenGigE0/0/0/19'
      : router.vendor === 'huawei'
      ? '10GE1/0/9'
      : router.vendor === 'h3c'
      ? 'Ten-GigabitEthernet1/0/9'
      : router.vendor === 'zte'
      ? 'xgei-0/1/0/9'
      : 'GigabitEthernet0/0/9';

  const existing = db
    .prepare('SELECT id FROM ospf_interfaces WHERE router_id = ? AND if_name = ?')
    .get(router.id, sampleName) as { id: number } | undefined;

  let added = 0;
  if (!existing) {
    db.prepare(
      `INSERT INTO ospf_interfaces (
        router_id, if_name, ospf_process_id, area_id,
        current_cost, default_cost, oper_status, util_in_pct, util_out_pct, last_synced_at
      ) VALUES (?, ?, ?, '0.0.0.0', 100, 100, 'up', 12.4, 15.8, ?)`
    ).run(router.id, sampleName, router.vendor === 'huawei' || router.vendor === 'h3c' || router.vendor === 'zte' ? '1' : '100', nowIso);
    added = 1;
  }

  res.json({
    router_id: router.id,
    hostname: router.hostname,
    discovered_new: added,
    dry_run: isDryRun(),
    interfaces: getInterfaces({ routerId: router.id }),
  });
});

apiRouter.get('/routers/:id/neighbors', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = parsePositiveInt(req.params.id);
  if (!routerId) {
    res.status(400).json({ detail: 'Invalid router id' });
    return;
  }
  const router = getRouterById(routerId);
  if (!router) {
    res.status(404).json({ detail: 'Router not found' });
    return;
  }

  const ifaces = getInterfaces({ routerId: router.id });
  const pairs = getAllLinkPairs();
  const command =
    router.vendor === 'cisco_xr'
      ? 'show ospf neighbor'
      : router.vendor === 'huawei' || router.vendor === 'h3c'
      ? 'display ospf peer brief'
      : 'show ip ospf neighbor';

  const neighbors = ifaces.map((iface, idx) => {
    const pair = pairs.find((p) => p.a_interface_id === iface.id || p.b_interface_id === iface.id);
    const peerLabel = pair
      ? pair.a_interface_id === iface.id
        ? `${pair.b_hostname} · ${pair.b_if_name}`
        : `${pair.a_hostname} · ${pair.a_if_name}`
      : null;
    return {
      local_interface: iface.if_name,
      area_id: iface.area_id,
      neighbor_router_id: `10.254.0.${101 + idx}`,
      neighbor_ip: `172.16.${router.id}.${idx * 4 + 2}`,
      state: iface.oper_status === 'up' ? 'FULL/P2P' : 'DOWN',
      paired_peer: peerLabel,
      pair_name: pair?.name ?? null,
    };
  });

  res.json({
    router_id: router.id,
    hostname: router.hostname,
    command,
    dry_run: isDryRun(),
    neighbors,
  });
});

apiRouter.post('/routers/import', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const items = Array.isArray(req.body?.routers) ? req.body.routers : null;
  if (!items || items.length === 0) {
    res.status(422).json({ detail: 'Provide a non-empty routers array to import' });
    return;
  }

  const now = new Date().toISOString();
  let importedRouters = 0;
  let importedInterfaces = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of items) {
      const hostname = typeof item?.hostname === 'string' ? item.hostname.trim() : '';
      const mgmtIp = typeof item?.mgmt_ip === 'string' ? item.mgmt_ip.trim() : '';
      const vendor = item?.vendor as VendorType;
      const username = typeof item?.username === 'string' ? item.username.trim() : 'netops_svc';
      const secretEnvKey = typeof item?.secret_env_key === 'string' ? item.secret_env_key.trim() : 'ROUTER_PASS_IMPORTED';
      const osVersion = typeof item?.os_version === 'string' ? item.os_version.trim() : 'Unknown';
      const sshPort = item?.ssh_port ? validateRangeInt(Number(item.ssh_port), 1, 65535) ?? 22 : 22;

      if (!hostname || !mgmtIp || !VALID_VENDORS.has(vendor)) continue;

      let routerRow = db.prepare('SELECT id FROM routers WHERE hostname = ?').get(hostname) as { id: number } | undefined;
      if (!routerRow) {
        const rInfo = db
          .prepare(
            `INSERT INTO routers (hostname, mgmt_ip, ssh_port, vendor, username, secret_env_key, os_version, is_active, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
          )
          .run(hostname, mgmtIp, sshPort, vendor, username, secretEnvKey, osVersion, now);
        routerRow = { id: Number(rInfo.lastInsertRowid) };
        importedRouters += 1;
      }

      if (Array.isArray(item.interfaces)) {
        for (const iface of item.interfaces) {
          const ifName = typeof iface?.if_name === 'string' ? iface.if_name.trim() : '';
          const cost = validateRangeInt(Number(iface?.current_cost ?? 100), 1, 65535) ?? 100;
          const areaId = typeof iface?.area_id === 'string' ? iface.area_id.trim() : '0.0.0.0';
          const procId = typeof iface?.ospf_process_id === 'string' ? iface.ospf_process_id.trim() : '1';
          if (!ifName) continue;

          const existsIf = db
            .prepare('SELECT id FROM ospf_interfaces WHERE router_id = ? AND if_name = ?')
            .get(routerRow.id, ifName);
          if (!existsIf) {
            db.prepare(
              `INSERT INTO ospf_interfaces (
                router_id, if_name, ospf_process_id, area_id,
                current_cost, default_cost, oper_status, util_in_pct, util_out_pct, last_synced_at
              ) VALUES (?, ?, ?, ?, ?, ?, 'up', 10.0, 10.0, ?)`
            ).run(routerRow.id, ifName, procId, areaId, cost, cost, now);
            importedInterfaces += 1;
          }
        }
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ detail: err instanceof Error ? err.message : 'Import failed' });
    return;
  }

  res.status(201).json({
    imported_routers: importedRouters,
    imported_interfaces: importedInterfaces,
  });
});

// ---------------- Link Pairs ----------------

apiRouter.get('/link-pairs', requireRole('viewer'), (_req: AuthenticatedRequest, res: Response) => {
  res.json({ pairs: getAllLinkPairs() });
});

apiRouter.post('/link-pairs', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const aId = parsePositiveInt(req.body?.a_interface_id);
  const bId = parsePositiveInt(req.body?.b_interface_id);

  if (!name || name.length < 3) {
    res.status(422).json({ detail: 'Link pair name must be at least 3 characters' });
    return;
  }
  if (!aId || !bId || aId === bId) {
    res.status(422).json({ detail: 'Choose two distinct OSPF interfaces for A-End and B-End' });
    return;
  }
  if (!getInterfaceById(aId) || !getInterfaceById(bId)) {
    res.status(404).json({ detail: 'One or both interfaces do not exist' });
    return;
  }

  try {
    const info = db
      .prepare('INSERT INTO link_pairs (name, a_interface_id, b_interface_id, created_at) VALUES (?, ?, ?, ?)')
      .run(name, aId, bId, new Date().toISOString());
    res.status(201).json({ id: Number(info.lastInsertRowid), name, a_interface_id: aId, b_interface_id: bId });
  } catch {
    res.status(409).json({ detail: `Link pair '${name}' already exists` });
  }
});

apiRouter.delete('/link-pairs/:id', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const pairId = parsePositiveInt(req.params.id);
  if (!pairId) {
    res.status(400).json({ detail: 'Invalid pair id' });
    return;
  }
  db.prepare('DELETE FROM link_pairs WHERE id = ?').run(pairId);
  res.json({ deleted: true, id: pairId });
});

// ---------------- OSPF Interfaces, Sync, Preview, Apply & Rollback ----------------

apiRouter.get('/ospf/interfaces', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
  const routerId = parsePositiveInt(req.query.router_id) ?? undefined;
  const areaId = typeof req.query.area_id === 'string' && req.query.area_id.trim() ? req.query.area_id.trim() : undefined;
  const vendor = typeof req.query.vendor === 'string' && req.query.vendor.trim() ? req.query.vendor.trim() : undefined;

  const interfaces = getInterfaces({ search, routerId, areaId, vendor });
  const pairs = getAllLinkPairs();
  const pairByIf = new Map<number, { pair_id: number; pair_name: string; peer_interface_id: number; peer_label: string }>();

  for (const p of pairs) {
    pairByIf.set(p.a_interface_id, {
      pair_id: p.id,
      pair_name: p.name,
      peer_interface_id: p.b_interface_id,
      peer_label: `${p.b_hostname} · ${p.b_if_name}`,
    });
    pairByIf.set(p.b_interface_id, {
      pair_id: p.id,
      pair_name: p.name,
      peer_interface_id: p.a_interface_id,
      peer_label: `${p.a_hostname} · ${p.a_if_name}`,
    });
  }

  const enriched = interfaces.map((iface) => ({
    ...iface,
    pair: pairByIf.get(iface.id) ?? null,
  }));

  res.json({
    interfaces: enriched,
    total: enriched.length,
    dry_run: isDryRun(),
    ping_thresholds: getPingThresholds(),
  });
});

apiRouter.post('/ospf/interfaces', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = parsePositiveInt(req.body?.router_id);
  const ifName = typeof req.body?.if_name === 'string' ? req.body.if_name.trim() : '';
  const procId = typeof req.body?.ospf_process_id === 'string' && req.body.ospf_process_id.trim()
    ? req.body.ospf_process_id.trim()
    : '1';
  const areaId = typeof req.body?.area_id === 'string' && req.body.area_id.trim()
    ? req.body.area_id.trim()
    : '0.0.0.0';
  const cost = req.body?.current_cost !== undefined ? validateRangeInt(Number(req.body.current_cost), 1, 65535) : 100;
  const operStatus = req.body?.oper_status === 'down' ? 'down' : 'up';
  const localP2pIp = typeof req.body?.local_p2p_ip === 'string' && req.body.local_p2p_ip.trim()
    ? req.body.local_p2p_ip.trim()
    : null;
  const peerP2pIp = typeof req.body?.peer_p2p_ip === 'string' && req.body.peer_p2p_ip.trim()
    ? req.body.peer_p2p_ip.trim()
    : null;

  if (!routerId || !getRouterById(routerId)) {
    res.status(404).json({ detail: 'Target router not found' });
    return;
  }
  if (!ifName || ifName.length > 64) {
    res.status(422).json({ detail: 'Valid interface name is required (e.g. GigabitEthernet0/0/1)' });
    return;
  }
  if (cost === null) {
    res.status(422).json({ detail: 'current_cost must be an integer between 1 and 65535' });
    return;
  }
  if (localP2pIp && !isValidIpv4OrCidr(localP2pIp)) {
    res.status(422).json({ detail: 'local_p2p_ip must be a valid IPv4 or CIDR address (e.g. 10.10.0.1/30)' });
    return;
  }
  if (peerP2pIp && !isValidIpv4(peerP2pIp)) {
    res.status(422).json({ detail: 'peer_p2p_ip must be a valid IPv4 address (e.g. 10.10.0.2)' });
    return;
  }

  const exists = db
    .prepare('SELECT id FROM ospf_interfaces WHERE router_id = ? AND if_name = ?')
    .get(routerId, ifName);
  if (exists) {
    res.status(409).json({ detail: `Interface '${ifName}' already exists on this router` });
    return;
  }

  const nowIso = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO ospf_interfaces (
        router_id, if_name, ospf_process_id, area_id,
        current_cost, default_cost, oper_status, util_in_pct, util_out_pct,
        local_p2p_ip, peer_p2p_ip, latency_status, last_synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0.0, 0.0, ?, ?, 'unknown', ?)`
    )
    .run(routerId, ifName, procId, areaId, cost, cost, operStatus, localP2pIp, peerP2pIp, nowIso);

  const created = getInterfaceById(Number(info.lastInsertRowid));
  res.status(201).json(created);
});

apiRouter.patch('/ospf/interfaces/:id/p2p', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const interfaceId = parsePositiveInt(req.params.id);
  if (!interfaceId) {
    res.status(400).json({ detail: 'Invalid interface id' });
    return;
  }
  const existing = getInterfaceById(interfaceId);
  if (!existing) {
    res.status(404).json({ detail: 'OSPF interface not found' });
    return;
  }

  const localP2pIp = typeof req.body?.local_p2p_ip === 'string' && req.body.local_p2p_ip.trim()
    ? req.body.local_p2p_ip.trim()
    : null;
  const peerP2pIp = typeof req.body?.peer_p2p_ip === 'string' && req.body.peer_p2p_ip.trim()
    ? req.body.peer_p2p_ip.trim()
    : null;

  if (localP2pIp && !isValidIpv4OrCidr(localP2pIp)) {
    res.status(422).json({ detail: 'local_p2p_ip must be a valid IPv4/CIDR address (e.g. 10.10.0.1/30)' });
    return;
  }
  if (peerP2pIp && !isValidIpv4(peerP2pIp)) {
    res.status(422).json({ detail: 'peer_p2p_ip must be a valid IPv4 address (e.g. 10.10.0.2)' });
    return;
  }

  db.prepare('UPDATE ospf_interfaces SET local_p2p_ip = ?, peer_p2p_ip = ? WHERE id = ?').run(
    localP2pIp,
    peerP2pIp,
    interfaceId
  );
  const updated = getInterfaceById(interfaceId);
  res.json({ interface: updated });
});

function executeInterfacePingInternal(
  iface: OspfInterfaceJoinedRow,
  probedBy: string,
  count = 5,
  forceDegraded = false
) {
  if (!iface.peer_p2p_ip || !isValidIpv4(iface.peer_p2p_ip)) {
    throw new Error(`No valid /30 peer IP configured on ${iface.hostname} ${iface.if_name}`);
  }

  const sim = simulateVendorP2pPing({
    vendor: iface.vendor,
    hostname: iface.hostname,
    ifName: iface.if_name,
    localP2pIp: iface.local_p2p_ip,
    peerP2pIp: iface.peer_p2p_ip,
    count,
    operStatus: iface.oper_status,
    prevAvgMs: iface.rtt_avg_ms,
    forceDegraded: isDryRun() && forceDegraded,
  });

  const evalRes = evaluateLatencyStatus(sim.rttAvgMs, sim.packetLossPct, iface.oper_status);
  const nowIso = new Date().toISOString();

  db.prepare(
    `UPDATE ospf_interfaces
     SET rtt_min_ms = ?, rtt_avg_ms = ?, rtt_max_ms = ?,
         packet_loss_pct = ?, latency_status = ?, last_ping_at = ?
     WHERE id = ?`
  ).run(sim.rttMinMs, sim.rttAvgMs, sim.rttMaxMs, sim.packetLossPct, evalRes.status, nowIso, iface.id);

  const sampleInfo = db
    .prepare(
      `INSERT INTO link_ping_samples (
        interface_id, local_p2p_ip, peer_p2p_ip,
        rtt_min_ms, rtt_avg_ms, rtt_max_ms,
        packet_loss_pct, latency_status, ping_command, raw_output, probed_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      iface.id,
      iface.local_p2p_ip,
      iface.peer_p2p_ip,
      sim.rttMinMs,
      sim.rttAvgMs,
      sim.rttMaxMs,
      sim.packetLossPct,
      evalRes.status,
      sim.command,
      sim.rawOutput,
      probedBy,
      nowIso
    );

  return {
    sampleId: Number(sampleInfo.lastInsertRowid),
    command: sim.command,
    rawOutput: sim.rawOutput,
    rttMinMs: sim.rttMinMs,
    rttAvgMs: sim.rttAvgMs,
    rttMaxMs: sim.rttMaxMs,
    packetLossPct: sim.packetLossPct,
    latencyStatus: evalRes.status,
    alertMessage: evalRes.alertMessage,
    probedAt: nowIso,
  };
}

apiRouter.post('/ospf/interfaces/:id/ping', requireRole('operator'), (req: AuthenticatedRequest, res: Response) => {
  const interfaceId = parsePositiveInt(req.params.id);
  if (!interfaceId) {
    res.status(400).json({ detail: 'Invalid interface id' });
    return;
  }
  const iface = getInterfaceById(interfaceId);
  if (!iface) {
    res.status(404).json({ detail: 'OSPF interface not found' });
    return;
  }
  if (!iface.peer_p2p_ip) {
    res.status(422).json({ detail: 'Configure a /30 peer IP on this interface before running P2P ping.' });
    return;
  }
  const count = req.body?.count !== undefined ? validateRangeInt(Number(req.body.count), 3, 20) : 5;
  if (count === null) {
    res.status(422).json({ detail: 'count must be between 3 and 20' });
    return;
  }
  const forceDegraded = Boolean(req.body?.simulate_degraded);

  const probe = executeInterfacePingInternal(
    iface,
    req.user?.username || 'operator',
    count,
    forceDegraded
  );
  const updated = getInterfaceById(interfaceId);
  const pair = getPairForInterface(interfaceId);

  res.json({
    interface: updated
      ? {
          ...updated,
          pair: pair
            ? {
                pair_id: pair.id,
                pair_name: pair.name,
                peer_interface_id: pair.a_interface_id === updated.id ? pair.b_interface_id : pair.a_interface_id,
                peer_label:
                  pair.a_interface_id === updated.id
                    ? `${pair.b_hostname} · ${pair.b_if_name}`
                    : `${pair.a_hostname} · ${pair.a_if_name}`,
              }
            : null,
        }
      : null,
    probe: {
      id: probe.sampleId,
      command: probe.command,
      raw_output: probe.rawOutput,
      rtt_min_ms: probe.rttMinMs,
      rtt_avg_ms: probe.rttAvgMs,
      rtt_max_ms: probe.rttMaxMs,
      packet_loss_pct: probe.packetLossPct,
      latency_status: probe.latencyStatus,
      alert_message: probe.alertMessage,
      created_at: probe.probedAt,
    },
    thresholds: getPingThresholds(),
    dry_run: isDryRun(),
  });
});

apiRouter.get('/ospf/interfaces/:id/ping-history', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const interfaceId = parsePositiveInt(req.params.id);
  if (!interfaceId) {
    res.status(400).json({ detail: 'Invalid interface id' });
    return;
  }
  const iface = getInterfaceById(interfaceId);
  if (!iface) {
    res.status(404).json({ detail: 'OSPF interface not found' });
    return;
  }
  const samples = getPingSamplesForInterface(interfaceId, 20);
  const recommendedCommand = iface.peer_p2p_ip
    ? buildVendorP2pPingCommand({
        vendor: iface.vendor,
        ifName: iface.if_name,
        localP2pIp: iface.local_p2p_ip,
        peerP2pIp: iface.peer_p2p_ip,
        count: 5,
      })
    : null;

  res.json({
    interface_id: interfaceId,
    local_p2p_ip: iface.local_p2p_ip,
    peer_p2p_ip: iface.peer_p2p_ip,
    recommended_command: recommendedCommand,
    thresholds: getPingThresholds(),
    samples,
  });
});

apiRouter.post('/ospf/ping/sweep', requireRole('operator'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = req.body?.router_id ? (parsePositiveInt(req.body.router_id) ?? undefined) : undefined;
  const targets = getInterfaces({ routerId }).filter((i) => i.peer_p2p_ip && isValidIpv4(i.peer_p2p_ip));
  if (targets.length === 0) {
    res.status(404).json({ detail: 'No interfaces with configured /30 peer IPs found' });
    return;
  }

  let degradedCount = 0;
  let criticalCount = 0;
  const alerts: Array<{ interface_id: number; hostname: string; if_name: string; status: string; message: string }> = [];

  for (const iface of targets) {
    const probe = executeInterfacePingInternal(iface, req.user?.username || 'operator', 5, false);
    if (probe.latencyStatus === 'degraded') degradedCount += 1;
    if (probe.latencyStatus === 'critical' || probe.latencyStatus === 'down') criticalCount += 1;
    if (probe.alertMessage) {
      alerts.push({
        interface_id: iface.id,
        hostname: iface.hostname,
        if_name: iface.if_name,
        status: probe.latencyStatus,
        message: probe.alertMessage,
      });
    }
  }

  res.json({
    probed_count: targets.length,
    degraded_count: degradedCount,
    critical_count: criticalCount,
    alerts,
    dry_run: isDryRun(),
  });
});

apiRouter.get('/ospf/interfaces/export', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const format = req.query.format === 'pdf' ? 'pdf' : 'csv';
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
  const routerId = parsePositiveInt(req.query.router_id) ?? undefined;
  const areaId = typeof req.query.area_id === 'string' && req.query.area_id.trim() ? req.query.area_id.trim() : undefined;
  const vendor = typeof req.query.vendor === 'string' && req.query.vendor.trim() ? req.query.vendor.trim() : undefined;
  const highUtilOnly = req.query.high_util === 'true';
  const modifiedOnly = req.query.modified_only === 'true';
  const latencyAlertOnly = req.query.latency_alert === 'true';

  let interfaces = getInterfaces({ search, routerId, areaId, vendor });
  if (highUtilOnly) {
    interfaces = interfaces.filter((i) => Math.max(i.util_in_pct, i.util_out_pct) >= 75);
  }
  if (modifiedOnly) {
    interfaces = interfaces.filter((i) => i.current_cost !== i.default_cost);
  }
  if (latencyAlertOnly) {
    interfaces = interfaces.filter((i) =>
      ['degraded', 'critical', 'down'].includes(i.latency_status)
    );
  }

  const pairNameByIfId = new Map<number, string>();
  for (const p of getAllLinkPairs()) {
    pairNameByIfId.set(p.a_interface_id, p.name);
    pairNameByIfId.set(p.b_interface_id, p.name);
  }

  if (format === 'pdf') {
    const pdfBuf = buildInterfacesPdf(interfaces, pairNameByIfId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="ospf-interface-metrics.pdf"');
    res.send(pdfBuf);
    return;
  }

  const csv = buildInterfacesCsv(interfaces, pairNameByIfId);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="ospf-interface-metrics.csv"');
  res.send(csv);
});

apiRouter.delete('/ospf/interfaces/:id', requireRole('admin'), (req: AuthenticatedRequest, res: Response) => {
  const interfaceId = parsePositiveInt(req.params.id);
  if (!interfaceId) {
    res.status(400).json({ detail: 'Invalid interface id' });
    return;
  }
  const existing = getInterfaceById(interfaceId);
  if (!existing) {
    res.status(404).json({ detail: 'OSPF interface not found' });
    return;
  }
  db.prepare('DELETE FROM ospf_interfaces WHERE id = ?').run(interfaceId);
  res.json({ deleted: true, id: interfaceId });
});

function syncRouterInterfacesInternal(routerId: number): number {
  const targetInterfaces = getInterfaces({ routerId });
  if (targetInterfaces.length === 0) return 0;

  const nowIso = new Date().toISOString();
  const updateStmt = db.prepare(`
    UPDATE ospf_interfaces
    SET util_in_pct = ?, util_out_pct = ?, last_synced_at = ?
    WHERE id = ?
  `);

  for (const iface of targetInterfaces) {
    if (iface.oper_status === 'down') {
      updateStmt.run(0.0, 0.0, nowIso, iface.id);
    } else {
      const deltaIn = Number(((Math.random() - 0.5) * 6).toFixed(1));
      const deltaOut = Number(((Math.random() - 0.5) * 6).toFixed(1));
      const nextIn = Math.min(98.5, Math.max(2.0, Number((iface.util_in_pct + deltaIn).toFixed(1))));
      const nextOut = Math.min(98.5, Math.max(2.0, Number((iface.util_out_pct + deltaOut).toFixed(1))));
      updateStmt.run(nextIn, nextOut, nowIso, iface.id);
    }
    if (iface.peer_p2p_ip && isValidIpv4(iface.peer_p2p_ip)) {
      executeInterfacePingInternal(iface, 'telemetry-sync', 5, false);
    }
  }
  return targetInterfaces.length;
}

async function executeSyncJob(jobId: number, routerIds: number[]): Promise<void> {
  let completed = 0;
  let errors = 0;
  let syncedInterfaces = 0;

  db.prepare("UPDATE sync_jobs SET status = 'running' WHERE id = ?").run(jobId);

  for (const rid of routerIds) {
    const router = getRouterById(rid);
    const hostname = router?.hostname ?? `router-${rid}`;
    db.prepare('UPDATE sync_jobs SET current_router = ? WHERE id = ?').run(hostname, jobId);

    try {
      await new Promise((resolve) => setTimeout(resolve, 140));
      syncedInterfaces += syncRouterInterfacesInternal(rid);
    } catch {
      errors += 1;
    }

    completed += 1;
    db.prepare(
      'UPDATE sync_jobs SET completed_routers = ?, error_count = ? WHERE id = ?'
    ).run(completed, errors, jobId);
  }

  const finishedAt = new Date().toISOString();
  const finalStatus = errors > 0 && completed === errors ? 'failed' : 'completed';
  db.prepare(
    `UPDATE sync_jobs
     SET status = ?, current_router = NULL, finished_at = ?, summary_json = ?
     WHERE id = ?`
  ).run(
    finalStatus,
    finishedAt,
    JSON.stringify({
      synced_interfaces: syncedInterfaces,
      telemetry_provider: getTelemetryProvider(),
      dry_run: isDryRun(),
    }),
    jobId
  );
}

let autoPollTimer: NodeJS.Timeout | null = null;

export function startTelemetryAutoPoller(): void {
  if (autoPollTimer) return;
  const intervalMs = getPollIntervalSeconds() * 1000;
  autoPollTimer = setInterval(() => {
    try {
      const running = db
        .prepare("SELECT id FROM sync_jobs WHERE status IN ('queued', 'running') LIMIT 1")
        .get();
      if (running) return;
      const activeRouters = getAllRouters().filter((r) => r.is_active);
      if (activeRouters.length === 0) return;
      const now = new Date().toISOString();
      const info = db
        .prepare(
          `INSERT INTO sync_jobs (
            job_type, status, total_routers, completed_routers, current_router, error_count, triggered_by, started_at
          ) VALUES ('auto_poll', 'queued', ?, 0, NULL, 0, 'scheduler', ?)`
        )
        .run(activeRouters.length, now);
      void executeSyncJob(
        Number(info.lastInsertRowid),
        activeRouters.map((r) => r.id)
      );
    } catch {
      // Ignore background scheduler errors cleanly
    }
  }, intervalMs);
  autoPollTimer.unref();
}

apiRouter.post('/ospf/sync/jobs', requireRole('operator'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = req.body?.router_id ? parsePositiveInt(req.body.router_id) : null;
  if (req.body?.router_id !== undefined && routerId === null) {
    res.status(400).json({ detail: 'Invalid router_id' });
    return;
  }

  const targetRouters = routerId
    ? (() => {
        const r = getRouterById(routerId);
        return r && r.is_active ? [r] : [];
      })()
    : getAllRouters().filter((r) => r.is_active);

  if (targetRouters.length === 0) {
    res.status(404).json({ detail: 'No active routers found to sync' });
    return;
  }

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO sync_jobs (
        job_type, status, total_routers, completed_routers, current_router, error_count, triggered_by, started_at
      ) VALUES ('manual_sync', 'queued', ?, 0, NULL, 0, ?, ?)`
    )
    .run(targetRouters.length, req.user?.username || 'operator', now);

  const jobId = Number(info.lastInsertRowid);
  void executeSyncJob(
    jobId,
    targetRouters.map((r) => r.id)
  );

  const job = getSyncJobById(jobId);
  res.status(202).json(job ? serializeSyncJob(job) : null);
});

apiRouter.get('/ospf/sync/jobs/latest', requireRole('viewer'), (_req: AuthenticatedRequest, res: Response) => {
  const job = getLatestSyncJob();
  res.json({ job: job ? serializeSyncJob(job) : null });
});

apiRouter.get('/ospf/sync/jobs/:id', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const jobId = parsePositiveInt(req.params.id);
  if (!jobId) {
    res.status(400).json({ detail: 'Invalid job id' });
    return;
  }
  const job = getSyncJobById(jobId);
  if (!job) {
    res.status(404).json({ detail: 'Sync job not found' });
    return;
  }
  res.json(serializeSyncJob(job));
});

apiRouter.post('/ospf/sync', requireRole('operator'), (req: AuthenticatedRequest, res: Response) => {
  const routerId = req.body?.router_id ? parsePositiveInt(req.body.router_id) : null;
  if (req.body?.router_id !== undefined && routerId === null) {
    res.status(400).json({ detail: 'Invalid router_id' });
    return;
  }

  const targetInterfaces = getInterfaces({ routerId: routerId ?? undefined });
  if (targetInterfaces.length === 0) {
    res.status(404).json({ detail: 'No matching OSPF interfaces found to sync' });
    return;
  }

  const nowIso = new Date().toISOString();
  const routerIds = Array.from(new Set(targetInterfaces.map((i) => i.router_id)));
  let syncedCount = 0;
  for (const rid of routerIds) {
    syncedCount += syncRouterInterfacesInternal(rid);
  }

  res.json({
    synced_count: syncedCount,
    synced_at: nowIso,
    telemetry_provider: getTelemetryProvider(),
    dry_run: isDryRun(),
  });
});

function evaluatePreChecks(iface: OspfInterfaceJoinedRow, newCost: number, commitConfirmedMode: string) {
  const neighborOk = iface.oper_status === 'up';
  const neighborState = neighborOk ? 'FULL/P2P' : 'DOWN';

  const altRow = db
    .prepare(
      `SELECT COUNT(*) as total
       FROM ospf_interfaces
       WHERE router_id = ? AND id != ? AND oper_status = 'up'`
    )
    .get(iface.router_id, iface.id) as { total: number } | undefined;

  const alternatePathsCount = altRow?.total ?? 0;
  const hasBackupPath = alternatePathsCount > 0;
  const isDrainCost = newCost === 65535;

  let drainWarning: string | null = null;
  if (isDrainCost) {
    drainWarning = hasBackupPath
      ? `Link drain (cost 65535) will shift traffic onto ${alternatePathsCount} alternate active OSPF interface(s) on ${iface.hostname}.`
      : `CRITICAL: Cost 65535 drain requested, and NO alternate active OSPF interface exists on ${iface.hostname}. Acknowledge drain risk to proceed.`;
  }

  return {
    neighbor_state: neighborState,
    neighbor_ok: neighborOk,
    alternate_paths_count: alternatePathsCount,
    has_backup_path: hasBackupPath,
    is_drain_cost: isDrainCost,
    drain_warning: drainWarning,
    commit_confirmed_mode: commitConfirmedMode,
  };
}

apiRouter.post('/ospf/cost/preview', requireRole('operator'), (req: AuthenticatedRequest, res: Response) => {
  const interfaceId = parsePositiveInt(req.body?.interface_id);
  const newCost = validateRangeInt(req.body?.new_cost, 1, 65535);
  const saveConfig = req.body?.save_config !== undefined ? Boolean(req.body.save_config) : true;
  const applyToPair = Boolean(req.body?.apply_to_pair);

  if (!interfaceId) {
    res.status(400).json({ detail: 'interface_id must be a positive integer' });
    return;
  }
  if (newCost === null) {
    res.status(422).json({ detail: 'new_cost must be an integer between 1 and 65535' });
    return;
  }

  const iface = getInterfaceById(interfaceId);
  if (!iface) {
    res.status(404).json({ detail: `OSPF interface ${interfaceId} not found` });
    return;
  }

  const primaryCli = renderVendorOspfCli({
    vendor: iface.vendor,
    ifName: iface.if_name,
    ospfProcessId: iface.ospf_process_id,
    areaId: iface.area_id,
    newCost,
    saveConfig,
  });

  const preChecks = evaluatePreChecks(iface, newCost, primaryCli.commitConfirmedMode);

  let peerPreview: Record<string, unknown> | null = null;
  if (applyToPair) {
    const pair = getPairForInterface(iface.id);
    if (pair) {
      const peerId = pair.a_interface_id === iface.id ? pair.b_interface_id : pair.a_interface_id;
      const peerIf = getInterfaceById(peerId);
      if (peerIf) {
        const peerCli = renderVendorOspfCli({
          vendor: peerIf.vendor,
          ifName: peerIf.if_name,
          ospfProcessId: peerIf.ospf_process_id,
          areaId: peerIf.area_id,
          newCost,
          saveConfig,
        });
        peerPreview = {
          pair_name: pair.name,
          interface_id: peerIf.id,
          hostname: peerIf.hostname,
          vendor: peerIf.vendor,
          if_name: peerIf.if_name,
          old_cost: peerIf.current_cost,
          new_cost: newCost,
          rendered_cli: peerCli.renderedCli,
          post_check_command: peerCli.postCheckCommand,
          pre_checks: evaluatePreChecks(peerIf, newCost, peerCli.commitConfirmedMode),
        };
      }
    }
  }

  res.json({
    interface_id: iface.id,
    router_id: iface.router_id,
    hostname: iface.hostname,
    mgmt_ip: iface.mgmt_ip,
    vendor: iface.vendor,
    if_name: iface.if_name,
    ospf_process_id: iface.ospf_process_id,
    area_id: iface.area_id,
    old_cost: iface.current_cost,
    new_cost: newCost,
    save_config: saveConfig,
    cli_commands: primaryCli.commands,
    rendered_cli: primaryCli.renderedCli,
    post_check_command: primaryCli.postCheckCommand,
    pre_checks: preChecks,
    peer_preview: peerPreview,
    dry_run: isDryRun(),
  });
});

function applySingleInterfaceDryRun(
  iface: OspfInterfaceJoinedRow,
  newCost: number,
  reason: string,
  appliedBy: string,
  saveConfig: boolean,
  preCheckSummary: string,
  guardrailWarnings: string | null
): { changeId: number; postCheckOutput: string; postCheckCommand: string } {
  const oldCost = iface.current_cost;
  const cli = renderVendorOspfCli({
    vendor: iface.vendor,
    ifName: iface.if_name,
    ospfProcessId: iface.ospf_process_id,
    areaId: iface.area_id,
    newCost,
    saveConfig,
  });

  const postCheckOutput = simulatePostCheckOutput({
    vendor: iface.vendor,
    hostname: iface.hostname,
    ifName: iface.if_name,
    ospfProcessId: iface.ospf_process_id,
    areaId: iface.area_id,
    verifiedCost: newCost,
    operStatus: iface.oper_status,
  });

  const nowIso = new Date().toISOString();
  const preUtilIn = iface.util_in_pct;
  const preUtilOut = iface.util_out_pct;
  const costRatio = oldCost / newCost;
  const shiftedIn =
    iface.oper_status === 'down'
      ? 0.0
      : Math.min(96.0, Math.max(4.0, Number((preUtilIn * Math.pow(costRatio, 0.35)).toFixed(1))));
  const shiftedOut =
    iface.oper_status === 'down'
      ? 0.0
      : Math.min(96.0, Math.max(4.0, Number((preUtilOut * Math.pow(costRatio, 0.35)).toFixed(1))));

  db.prepare(
    `UPDATE ospf_interfaces
     SET current_cost = ?, util_in_pct = ?, util_out_pct = ?, last_synced_at = ?
     WHERE id = ?`
  ).run(newCost, shiftedIn, shiftedOut, nowIso, iface.id);

  const insertRes = db
    .prepare(
      `INSERT INTO ospf_cost_changes (
        interface_id, router_id, if_name, old_cost, new_cost,
        reason, applied_by, rendered_cli, post_check_output, status, error_message,
        pre_util_in_pct, pre_util_out_pct, post_util_in_pct, post_util_out_pct, post_util_captured_at,
        pre_check_summary, guardrail_warnings, created_at, rolled_back_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    )
    .run(
      iface.id,
      iface.router_id,
      iface.if_name,
      oldCost,
      newCost,
      reason,
      appliedBy,
      cli.renderedCli,
      postCheckOutput,
      preUtilIn,
      preUtilOut,
      shiftedIn,
      shiftedOut,
      nowIso,
      preCheckSummary,
      guardrailWarnings,
      nowIso
    );

  return {
    changeId: Number(insertRes.lastInsertRowid),
    postCheckOutput,
    postCheckCommand: cli.postCheckCommand,
  };
}

apiRouter.post('/ospf/cost/apply', requireRole('operator'), async (req: AuthenticatedRequest, res: Response) => {
  const interfaceId = parsePositiveInt(req.body?.interface_id);
  const newCost = validateRangeInt(req.body?.new_cost, 1, 65535);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const saveConfig = req.body?.save_config !== undefined ? Boolean(req.body.save_config) : true;
  const applyToPair = Boolean(req.body?.apply_to_pair);
  const acknowledgeDrainRisk = Boolean(req.body?.acknowledge_drain_risk);
  const appliedBy = req.user?.username || 'netops-engineer';

  if (!interfaceId) {
    res.status(400).json({ detail: 'interface_id must be a positive integer' });
    return;
  }
  if (newCost === null) {
    res.status(422).json({ detail: 'new_cost must be an integer between 1 and 65535' });
    return;
  }
  if (reason.length < 3 || reason.length > 500) {
    res.status(422).json({ detail: 'reason must be between 3 and 500 characters' });
    return;
  }

  const iface = getInterfaceById(interfaceId);
  if (!iface) {
    res.status(404).json({ detail: `OSPF interface ${interfaceId} not found` });
    return;
  }
  if (iface.current_cost === newCost && !applyToPair) {
    res.status(409).json({ detail: `Interface ${iface.if_name} already has OSPF cost ${newCost}` });
    return;
  }

  const primaryCli = renderVendorOspfCli({
    vendor: iface.vendor,
    ifName: iface.if_name,
    ospfProcessId: iface.ospf_process_id,
    areaId: iface.area_id,
    newCost,
    saveConfig,
  });
  const preChecks = evaluatePreChecks(iface, newCost, primaryCli.commitConfirmedMode);

  if (!preChecks.neighbor_ok) {
    res.status(422).json({
      detail: `Pre-check failed: OSPF neighbor on ${iface.hostname} ${iface.if_name} is ${preChecks.neighbor_state}. FULL adjacency is required before pushing cost changes.`,
    });
    return;
  }
  if (preChecks.is_drain_cost && !preChecks.has_backup_path && !acknowledgeDrainRisk) {
    res.status(422).json({
      detail:
        preChecks.drain_warning ||
        'Drain guardrail triggered: no alternate active OSPF path detected. Acknowledge drain risk to proceed.',
    });
    return;
  }

  if (!isDryRun()) {
    res.status(502).json({
      detail: 'Live Netmiko SSH push requires running the Python FastAPI backend container.',
    });
    return;
  }

  const preCheckSummary = [
    `Neighbor ${preChecks.neighbor_state} verified`,
    preChecks.has_backup_path
      ? `${preChecks.alternate_paths_count} alternate active interface(s)`
      : 'Single-path link',
    preChecks.commit_confirmed_mode !== 'standard' ? preChecks.commit_confirmed_mode : null,
  ]
    .filter(Boolean)
    .join(' · ');

  let primaryResult: { changeId: number; postCheckOutput: string; postCheckCommand: string };
  let peerChangeId: number | null = null;

  db.exec('BEGIN IMMEDIATE');
  try {
    primaryResult = applySingleInterfaceDryRun(
      iface,
      newCost,
      reason,
      appliedBy,
      saveConfig,
      preCheckSummary,
      preChecks.drain_warning
    );

    if (applyToPair) {
      const pair = getPairForInterface(iface.id);
      if (pair) {
        const peerId = pair.a_interface_id === iface.id ? pair.b_interface_id : pair.a_interface_id;
        const peerIf = getInterfaceById(peerId);
        if (peerIf && peerIf.current_cost !== newCost) {
          if (peerIf.oper_status !== 'up') {
            throw new Error(
              `Paired B-End ${peerIf.hostname} ${peerIf.if_name} neighbor is DOWN; A-End transaction rolled back.`
            );
          }
          const peerCli = renderVendorOspfCli({
            vendor: peerIf.vendor,
            ifName: peerIf.if_name,
            ospfProcessId: peerIf.ospf_process_id,
            areaId: peerIf.area_id,
            newCost,
            saveConfig,
          });
          const peerChecks = evaluatePreChecks(peerIf, newCost, peerCli.commitConfirmedMode);
          const peerRes = applySingleInterfaceDryRun(
            peerIf,
            newCost,
            `${reason} [Paired: ${pair.name}]`,
            appliedBy,
            saveConfig,
            `Neighbor ${peerChecks.neighbor_state} verified · Paired B-End`,
            peerChecks.drain_warning
          );
          peerChangeId = peerRes.changeId;
        }
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(502).json({ detail: err instanceof Error ? err.message : 'Apply transaction failed' });
    return;
  }

  const primaryChange = getCostChangeById(primaryResult.changeId);
  await sendTelegramNotification(
    `[OSPF Cost Applied] ${iface.hostname} ${iface.if_name}: ${iface.current_cost} -> ${newCost} by ${appliedBy} (${reason})`
  );

  res.json({
    status: 'applied',
    dry_run: isDryRun(),
    post_check_command: primaryResult.postCheckCommand,
    post_check_output: primaryResult.postCheckOutput,
    pre_checks: preChecks,
    change: primaryChange,
    peer_change: peerChangeId ? getCostChangeById(peerChangeId) : null,
    interface: getInterfaceById(iface.id),
  });
});

apiRouter.post('/ospf/cost/:change_id/rollback', requireRole('operator'), async (req: AuthenticatedRequest, res: Response) => {
  const changeId = parsePositiveInt(req.params.change_id);
  const saveConfig = req.body?.save_config !== undefined ? Boolean(req.body.save_config) : true;
  if (!changeId) {
    res.status(400).json({ detail: 'Invalid change_id' });
    return;
  }

  const change = getCostChangeById(changeId);
  if (!change) {
    res.status(404).json({ detail: `Cost change record ${changeId} not found` });
    return;
  }
  if (change.status !== 'applied') {
    res.status(409).json({ detail: `Only 'applied' changes can be rolled back` });
    return;
  }

  const iface = getInterfaceById(change.interface_id);
  if (!iface) {
    res.status(404).json({ detail: 'Associated OSPF interface not found' });
    return;
  }

  const rollbackCli = renderVendorOspfCli({
    vendor: iface.vendor,
    ifName: iface.if_name,
    ospfProcessId: iface.ospf_process_id,
    areaId: iface.area_id,
    newCost: change.old_cost,
    saveConfig,
  });

  const postCheckOutput = simulatePostCheckOutput({
    vendor: iface.vendor,
    hostname: iface.hostname,
    ifName: iface.if_name,
    ospfProcessId: iface.ospf_process_id,
    areaId: iface.area_id,
    verifiedCost: change.old_cost,
    operStatus: iface.oper_status,
  });

  const nowIso = new Date().toISOString();
  const restoredUtilIn = change.pre_util_in_pct ?? iface.util_in_pct;
  const restoredUtilOut = change.pre_util_out_pct ?? iface.util_out_pct;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      'UPDATE ospf_interfaces SET current_cost = ?, util_in_pct = ?, util_out_pct = ?, last_synced_at = ? WHERE id = ?'
    ).run(change.old_cost, restoredUtilIn, restoredUtilOut, nowIso, iface.id);
    db.prepare(
      `UPDATE ospf_cost_changes SET status = 'rolled_back', rolled_back_at = ?, post_check_output = ? WHERE id = ?`
    ).run(nowIso, postCheckOutput, change.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  await sendTelegramNotification(
    `[OSPF Cost Rolled Back] ${iface.hostname} ${iface.if_name}: ${change.new_cost} -> ${change.old_cost} by ${req.user?.username || 'operator'}`
  );

  res.json({
    status: 'rolled_back',
    dry_run: isDryRun(),
    rollback_cli: rollbackCli.renderedCli,
    post_check_command: rollbackCli.postCheckCommand,
    post_check_output: postCheckOutput,
    change: getCostChangeById(change.id),
    interface: getInterfaceById(iface.id),
  });
});

apiRouter.get('/ospf/changes', requireRole('viewer'), (_req: AuthenticatedRequest, res: Response) => {
  const changes = getCostChanges();
  res.json({
    changes,
    total: changes.length,
    dry_run: isDryRun(),
  });
});

apiRouter.get('/ospf/changes/export', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const format = req.query.format === 'pdf' ? 'pdf' : 'csv';
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';

  let changes = getCostChanges();
  if (statusFilter === 'applied' || statusFilter === 'rolled_back' || statusFilter === 'failed') {
    changes = changes.filter((c) => c.status === statusFilter);
  }

  if (format === 'pdf') {
    const pdfBuf = buildChangesPdf(changes);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="ospf-cost-audit.pdf"');
    res.send(pdfBuf);
    return;
  }

  const csv = buildChangesCsv(changes);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="ospf-cost-audit.csv"');
  res.send(csv);
});

apiRouter.get('/ospf/report/export', requireRole('viewer'), (req: AuthenticatedRequest, res: Response) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
  const interfaces = getInterfaces({});
  let changes = getCostChanges();
  if (statusFilter === 'applied' || statusFilter === 'rolled_back' || statusFilter === 'failed') {
    changes = changes.filter((c) => c.status === statusFilter);
  }
  const pairNameByIfId = new Map<number, string>();
  for (const p of getAllLinkPairs()) {
    pairNameByIfId.set(p.a_interface_id, p.name);
    pairNameByIfId.set(p.b_interface_id, p.name);
  }

  const pdfBuf = buildFullOperationsReportPdf(interfaces, changes, pairNameByIfId);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="ospf-full-operations-report.pdf"');
  res.send(pdfBuf);
});

apiRouter.get('/topology', requireRole('viewer'), (_req: AuthenticatedRequest, res: Response) => {
  const routers = getAllRouters().filter((r) => r.is_active);
  const interfaces = getInterfaces({});
  const pairs = getAllLinkPairs();

  const ifById = new Map(interfaces.map((i) => [i.id, i]));
  const pairedIfIds = new Set<number>();
  const areaSet = new Set<string>();

  const edges: Array<{
    id: string;
    source: string;
    target: string;
    is_paired: boolean;
    pair_id: number | null;
    label: string;
    area_id: string;
    a_interface_id: number;
    b_interface_id: number | null;
    a_hostname: string;
    a_if_name: string;
    a_cost: number;
    b_hostname: string | null;
    b_if_name: string | null;
    b_cost: number;
    util_in_pct: number;
    util_out_pct: number;
    max_util_pct: number;
    oper_status: string;
    local_p2p_ip: string | null;
    peer_p2p_ip: string | null;
    rtt_avg_ms: number | null;
    packet_loss_pct: number;
    latency_status: string;
  }> = [];

  for (const p of pairs) {
    const aIf = ifById.get(p.a_interface_id);
    const bIf = ifById.get(p.b_interface_id);
    if (!aIf || !bIf) continue;

    pairedIfIds.add(aIf.id);
    pairedIfIds.add(bIf.id);
    areaSet.add(aIf.area_id);

    const utilIn = Math.max(aIf.util_in_pct, bIf.util_in_pct);
    const utilOut = Math.max(aIf.util_out_pct, bIf.util_out_pct);
    const worstRtt =
      aIf.rtt_avg_ms !== null || bIf.rtt_avg_ms !== null
        ? Math.max(aIf.rtt_avg_ms ?? 0, bIf.rtt_avg_ms ?? 0)
        : null;
    const worstLoss = Math.max(aIf.packet_loss_pct, bIf.packet_loss_pct);
    const edgeLatencyStatus =
      aIf.oper_status !== 'up' || bIf.oper_status !== 'up'
        ? 'down'
        : [aIf.latency_status, bIf.latency_status].includes('critical')
        ? 'critical'
        : [aIf.latency_status, bIf.latency_status].includes('degraded')
        ? 'degraded'
        : aIf.latency_status;

    edges.push({
      id: `pair-${p.id}`,
      source: `r-${aIf.router_id}`,
      target: `r-${bIf.router_id}`,
      is_paired: true,
      pair_id: p.id,
      label: p.name,
      area_id: aIf.area_id,
      a_interface_id: aIf.id,
      b_interface_id: bIf.id,
      a_hostname: aIf.hostname,
      a_if_name: aIf.if_name,
      a_cost: aIf.current_cost,
      b_hostname: bIf.hostname,
      b_if_name: bIf.if_name,
      b_cost: bIf.current_cost,
      util_in_pct: utilIn,
      util_out_pct: utilOut,
      max_util_pct: Math.max(utilIn, utilOut),
      oper_status: aIf.oper_status === 'up' && bIf.oper_status === 'up' ? 'up' : 'down',
      local_p2p_ip: aIf.local_p2p_ip,
      peer_p2p_ip: aIf.peer_p2p_ip,
      rtt_avg_ms: worstRtt,
      packet_loss_pct: worstLoss,
      latency_status: edgeLatencyStatus,
    });
  }

  const segmentAreas = new Set<string>();
  for (const iface of interfaces) {
    areaSet.add(iface.area_id);
    if (pairedIfIds.has(iface.id)) continue;
    segmentAreas.add(iface.area_id);

    edges.push({
      id: `if-${iface.id}`,
      source: `r-${iface.router_id}`,
      target: `seg-${iface.area_id}`,
      is_paired: false,
      pair_id: null,
      label: iface.if_name,
      area_id: iface.area_id,
      a_interface_id: iface.id,
      b_interface_id: null,
      a_hostname: iface.hostname,
      a_if_name: iface.if_name,
      a_cost: iface.current_cost,
      b_hostname: `Area ${iface.area_id} Segment`,
      b_if_name: null,
      b_cost: iface.current_cost,
      util_in_pct: iface.util_in_pct,
      util_out_pct: iface.util_out_pct,
      max_util_pct: Math.max(iface.util_in_pct, iface.util_out_pct),
      oper_status: iface.oper_status,
      local_p2p_ip: iface.local_p2p_ip,
      peer_p2p_ip: iface.peer_p2p_ip,
      rtt_avg_ms: iface.rtt_avg_ms,
      packet_loss_pct: iface.packet_loss_pct,
      latency_status: iface.latency_status,
    });
  }

  const routerNodes = routers.map((r) => {
    const rIfs = interfaces.filter((i) => i.router_id === r.id);
    const areas = Array.from(new Set(rIfs.map((i) => i.area_id)));
    const avgUtil =
      rIfs.length > 0
        ? Number((rIfs.reduce((acc, i) => acc + Math.max(i.util_in_pct, i.util_out_pct), 0) / rIfs.length).toFixed(1))
        : 0;
    return {
      id: `r-${r.id}`,
      kind: 'router' as const,
      router_id: r.id,
      label: r.hostname,
      mgmt_ip: r.mgmt_ip,
      vendor: r.vendor,
      areas,
      interface_count: rIfs.length,
      avg_util_pct: avgUtil,
    };
  });

  const segmentNodes = Array.from(segmentAreas)
    .sort()
    .map((areaId) => ({
      id: `seg-${areaId}`,
      kind: 'area_segment' as const,
      router_id: null,
      label: `Area ${areaId} Transit`,
      mgmt_ip: null,
      vendor: null,
      areas: [areaId],
      interface_count: interfaces.filter((i) => !pairedIfIds.has(i.id) && i.area_id === areaId).length,
      avg_util_pct: 0,
    }));

  res.json({
    nodes: [...routerNodes, ...segmentNodes],
    edges,
    areas: Array.from(areaSet).sort(),
    dry_run: isDryRun(),
  });
});

