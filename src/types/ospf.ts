export type VendorType = 'cisco_ios' | 'cisco_xe' | 'cisco_xr' | 'huawei' | 'h3c' | 'zte';

export type ChangeStatus = 'applied' | 'rolled_back' | 'failed';

export type UserRole = 'viewer' | 'operator' | 'admin';

export type AuthMethod = 'env' | 'vault';

export type NavTab = 'interfaces' | 'topology' | 'history' | 'inventory' | 'guide';

export type UiLang = 'en' | 'mm';

export interface UserAccount {
  id: number;
  username: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
}

export interface RouterDevice {
  id: number;
  hostname: string;
  mgmt_ip: string;
  ssh_port: number;
  vendor: VendorType;
  username: string;
  auth_method: AuthMethod;
  secret_env_key: string;
  has_vault_secret: boolean;
  has_ssh_key: boolean;
  secret_updated_at: string | null;
  os_version: string;
  is_active: boolean;
  created_at: string;
}

export interface InterfacePairBadge {
  pair_id: number;
  pair_name: string;
  peer_interface_id: number;
  peer_label: string;
}

export type LatencyStatus = 'good' | 'degraded' | 'critical' | 'down' | 'unknown';

export interface PingThresholds {
  warn_rtt_ms: number;
  crit_rtt_ms: number;
  warn_loss_pct: number;
  crit_loss_pct: number;
}

export interface LinkPingSample {
  id: number;
  interface_id: number;
  local_p2p_ip: string | null;
  peer_p2p_ip: string | null;
  rtt_min_ms: number | null;
  rtt_avg_ms: number | null;
  rtt_max_ms: number | null;
  packet_loss_pct: number;
  latency_status: LatencyStatus;
  ping_command: string;
  raw_output: string;
  probed_by: string;
  created_at: string;
}

export interface P2pPingResponse {
  interface: OspfInterface | null;
  probe: {
    id: number;
    command: string;
    raw_output: string;
    rtt_min_ms: number | null;
    rtt_avg_ms: number | null;
    rtt_max_ms: number | null;
    packet_loss_pct: number;
    latency_status: LatencyStatus;
    alert_message: string | null;
    created_at: string;
  };
  thresholds: PingThresholds;
  dry_run: boolean;
}

export interface OspfInterface {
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
  latency_status: LatencyStatus;
  last_ping_at: string | null;
  last_synced_at: string;
  pair: InterfacePairBadge | null;
}

export interface LinkPair {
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

export interface PreCheckResult {
  neighbor_state: string;
  neighbor_ok: boolean;
  alternate_paths_count: number;
  has_backup_path: boolean;
  is_drain_cost: boolean;
  drain_warning: string | null;
  commit_confirmed_mode: string;
}

export interface PeerPreview {
  pair_name: string;
  interface_id: number;
  hostname: string;
  vendor: VendorType;
  if_name: string;
  old_cost: number;
  new_cost: number;
  rendered_cli: string;
  post_check_command: string;
  pre_checks?: PreCheckResult;
}

export interface OspfCostPreviewResponse {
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
  save_config: boolean;
  cli_commands: string[];
  rendered_cli: string;
  post_check_command: string;
  pre_checks: PreCheckResult;
  peer_preview: PeerPreview | null;
  dry_run: boolean;
}

export interface OspfCostChange {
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
  status: ChangeStatus;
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

export interface ApplyCostResponse {
  status: ChangeStatus;
  dry_run: boolean;
  post_check_command: string;
  post_check_output: string;
  pre_checks: PreCheckResult;
  change: OspfCostChange;
  peer_change: OspfCostChange | null;
  interface: OspfInterface;
}

export interface RollbackResponse {
  status: 'rolled_back';
  dry_run: boolean;
  rollback_cli: string;
  post_check_command: string;
  post_check_output: string;
  change: OspfCostChange;
  interface: OspfInterface;
}

export interface SyncJob {
  id: number;
  job_type: 'manual_sync' | 'auto_poll';
  status: 'queued' | 'running' | 'completed' | 'failed';
  total_routers: number;
  completed_routers: number;
  current_router: string | null;
  error_count: number;
  triggered_by: string;
  started_at: string;
  finished_at: string | null;
  summary: {
    synced_interfaces?: number;
    telemetry_provider?: string;
    dry_run?: boolean;
  } | null;
}

export interface TopologyNode {
  id: string;
  kind: 'router' | 'area_segment';
  router_id: number | null;
  label: string;
  mgmt_ip: string | null;
  vendor: VendorType | null;
  areas: string[];
  interface_count: number;
  avg_util_pct: number;
}

export interface TopologyEdge {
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
  local_p2p_ip?: string | null;
  peer_p2p_ip?: string | null;
  rtt_avg_ms?: number | null;
  packet_loss_pct?: number;
  latency_status?: LatencyStatus;
}

export interface TopologyResponse {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  areas: string[];
  dry_run: boolean;
}

export const VENDOR_LABELS: Record<VendorType, string> = {
  cisco_ios: 'Cisco IOS',
  cisco_xe: 'Cisco IOS-XE',
  cisco_xr: 'Cisco IOS-XR',
  huawei: 'Huawei VRP',
  h3c: 'H3C Comware',
  zte: 'ZTE ZXR10',
};
