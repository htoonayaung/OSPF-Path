import type { VendorType } from './cliTemplates.ts';

export type LatencyStatus = 'good' | 'degraded' | 'critical' | 'down' | 'unknown';

export interface PingThresholds {
  warn_rtt_ms: number;
  crit_rtt_ms: number;
  warn_loss_pct: number;
  crit_loss_pct: number;
}

export function getPingThresholds(): PingThresholds {
  const num = (key: string, fallback: number) => {
    const val = Number(process.env[key]);
    return Number.isFinite(val) && val > 0 ? val : fallback;
  };
  return {
    warn_rtt_ms: num('PING_WARN_RTT_MS', 25),
    crit_rtt_ms: num('PING_CRIT_RTT_MS', 80),
    warn_loss_pct: num('PING_WARN_LOSS_PCT', 2),
    crit_loss_pct: num('PING_CRIT_LOSS_PCT', 10),
  };
}

const IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV4_CIDR_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(\/(3[0-2]|[12]?\d))?$/;
const IF_NAME_REGEX = /^[A-Za-z0-9_./:-]{1,64}$/;

export function isValidIpv4(ip: string): boolean {
  return IPV4_REGEX.test(ip.trim());
}

export function isValidIpv4OrCidr(ip: string): boolean {
  return IPV4_CIDR_REGEX.test(ip.trim());
}

export function stripCidrMask(ipWithMask: string | null | undefined): string | null {
  if (!ipWithMask) return null;
  const bare = ipWithMask.trim().split('/')[0];
  return isValidIpv4(bare) ? bare : null;
}

export function sanitizeInterfaceName(ifName: string): string {
  const trimmed = ifName.trim();
  if (!IF_NAME_REGEX.test(trimmed)) {
    throw new Error('Invalid interface name characters');
  }
  return trimmed;
}

export function evaluateLatencyStatus(
  rttAvgMs: number | null,
  lossPct: number,
  operStatus: string
): { status: LatencyStatus; alertMessage: string | null } {
  const th = getPingThresholds();

  if (operStatus === 'down' || lossPct >= 100 || rttAvgMs === null) {
    return {
      status: 'down',
      alertMessage: `CRITICAL: P2P /30 reachability down (${lossPct.toFixed(1)}% packet loss).`,
    };
  }

  if (rttAvgMs >= th.crit_rtt_ms || lossPct >= th.crit_loss_pct) {
    return {
      status: 'critical',
      alertMessage: `CRITICAL: P2P /30 RTT ${rttAvgMs.toFixed(1)}ms / ${lossPct.toFixed(1)}% loss exceeds critical SLA (>=${th.crit_rtt_ms}ms or >=${th.crit_loss_pct}% loss).`,
    };
  }

  if (rttAvgMs >= th.warn_rtt_ms || lossPct >= th.warn_loss_pct) {
    return {
      status: 'degraded',
      alertMessage: `WARNING: P2P /30 RTT ${rttAvgMs.toFixed(1)}ms / ${lossPct.toFixed(1)}% loss exceeds warning threshold (>=${th.warn_rtt_ms}ms or >=${th.warn_loss_pct}% loss).`,
    };
  }

  return { status: 'good', alertMessage: null };
}

export function buildVendorP2pPingCommand(params: {
  vendor: VendorType;
  ifName: string;
  localP2pIp: string | null;
  peerP2pIp: string;
  count: number;
}): string {
  const peer = params.peerP2pIp.trim();
  if (!isValidIpv4(peer)) {
    throw new Error('peer_p2p_ip must be a valid IPv4 address');
  }
  const count = Math.min(20, Math.max(3, Math.round(params.count)));
  const sourceIp = stripCidrMask(params.localP2pIp);
  const safeIf = sanitizeInterfaceName(params.ifName);
  const sourceToken = sourceIp || safeIf;

  if (params.vendor === 'cisco_ios' || params.vendor === 'cisco_xe') {
    return `ping ${peer} source ${sourceToken} repeat ${count} timeout 2`;
  }
  if (params.vendor === 'cisco_xr') {
    return `ping ${peer} source ${sourceToken} count ${count} timeout 2`;
  }
  if (params.vendor === 'huawei' || params.vendor === 'h3c') {
    if (sourceIp) {
      return `ping -a ${sourceIp} -c ${count} -t 2000 ${peer}`;
    }
    return `ping -i ${safeIf} -c ${count} -t 2000 ${peer}`;
  }
  // ZTE ZXR10
  return sourceIp
    ? `ping ${peer} source ${sourceIp} count ${count}`
    : `ping ${peer} count ${count}`;
}

export interface ParsedPingResult {
  rtt_min_ms: number | null;
  rtt_avg_ms: number | null;
  rtt_max_ms: number | null;
  packet_loss_pct: number;
}

export function parseVendorPingOutput(output: string): ParsedPingResult {
  // Cisco IOS/XE/XR/ZTE format:
  // "Success rate is 100 percent (5/5), round-trip min/avg/max = 12/14/18 ms"
  const ciscoSuccess = output.match(/Success rate is\s+(\d+)\s+percent\s*\((\d+)\/(\d+)\)/i);
  const lossMatch = output.match(/(\d+(?:\.\d+)?)%\s+packet\s+loss/i);

  let lossPct = 0;
  if (lossMatch) {
    lossPct = Number(lossMatch[1]);
  } else if (ciscoSuccess) {
    lossPct = Math.max(0, 100 - Number(ciscoSuccess[1]));
  }

  const rttMatch = output.match(
    /round-trip\s+min\/avg\/max(?:\s*\/\w+)?\s*=\s*(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)\s*ms/i
  );

  if (rttMatch) {
    return {
      rtt_min_ms: Number(Number(rttMatch[1]).toFixed(1)),
      rtt_avg_ms: Number(Number(rttMatch[2]).toFixed(1)),
      rtt_max_ms: Number(Number(rttMatch[3]).toFixed(1)),
      packet_loss_pct: Number(lossPct.toFixed(1)),
    };
  }

  return {
    rtt_min_ms: null,
    rtt_avg_ms: null,
    rtt_max_ms: null,
    packet_loss_pct: Number(lossPct.toFixed(1)),
  };
}

export function simulateVendorP2pPing(params: {
  vendor: VendorType;
  hostname: string;
  ifName: string;
  localP2pIp: string | null;
  peerP2pIp: string;
  count: number;
  operStatus: string;
  prevAvgMs: number | null;
  forceDegraded?: boolean;
}): {
  command: string;
  rawOutput: string;
  rttMinMs: number | null;
  rttAvgMs: number | null;
  rttMaxMs: number | null;
  packetLossPct: number;
} {
  const command = buildVendorP2pPingCommand({
    vendor: params.vendor,
    ifName: params.ifName,
    localP2pIp: params.localP2pIp,
    peerP2pIp: params.peerP2pIp,
    count: params.count,
  });

  if (params.operStatus === 'down') {
    const rawOutput =
      params.vendor === 'huawei' || params.vendor === 'h3c'
        ? `<${params.hostname}> ${command}\n  PING ${params.peerP2pIp}: 56 data bytes, press CTRL_C to break\n    Request time out\n--- ${params.peerP2pIp} ping statistics ---\n  ${params.count} packet(s) transmitted, 0 packet(s) received, 100.00% packet loss`
        : `${params.hostname}# ${command}\nType escape sequence to abort.\nSending ${params.count}, 100-byte ICMP Echos to ${params.peerP2pIp}, timeout is 2 seconds:\n${'.'.repeat(params.count)}\nSuccess rate is 0 percent (0/${params.count})`;
    return {
      command,
      rawOutput,
      rttMinMs: null,
      rttAvgMs: null,
      rttMaxMs: null,
      packetLossPct: 100.0,
    };
  }

  let avgMs: number;
  let lossPct = 0.0;
  if (params.forceDegraded) {
    avgMs = Number((68 + Math.random() * 28).toFixed(1));
    lossPct = Number((100 / params.count).toFixed(1));
  } else {
    const base = params.prevAvgMs ?? 8.5;
    const jitter = (Math.random() - 0.5) * 3.2;
    avgMs = Number(Math.max(1.2, Math.min(140, base + jitter)).toFixed(1));
    lossPct = avgMs >= 35 ? Number((Math.random() < 0.45 ? (100 / params.count) : 0).toFixed(1)) : 0.0;
  }

  const minMs = Number(Math.max(0.8, avgMs * 0.84).toFixed(1));
  const maxMs = Number((avgMs * (params.forceDegraded ? 1.48 : 1.24)).toFixed(1));
  const received = Math.max(0, Math.round(params.count * (1 - lossPct / 100)));
  const successRate = Math.round((received / params.count) * 100);

  let rawOutput: string;
  if (params.vendor === 'huawei' || params.vendor === 'h3c') {
    rawOutput = [
      `<${params.hostname}> ${command}`,
      `  PING ${params.peerP2pIp}: 56 data bytes, press CTRL_C to break`,
      `    Reply from ${params.peerP2pIp}: bytes=56 Sequence=1 ttl=255 time=${minMs} ms`,
      `    Reply from ${params.peerP2pIp}: bytes=56 Sequence=${received || 1} ttl=255 time=${maxMs} ms`,
      `  --- ${params.peerP2pIp} ping statistics ---`,
      `    ${params.count} packet(s) transmitted, ${received} packet(s) received, ${lossPct.toFixed(2)}% packet loss`,
      `    round-trip min/avg/max = ${minMs}/${avgMs}/${maxMs} ms`,
    ].join('\n');
  } else {
    const bangs = '!'.repeat(received) + '.'.repeat(params.count - received);
    rawOutput = [
      `${params.hostname}# ${command}`,
      `Type escape sequence to abort.`,
      `Sending ${params.count}, 100-byte ICMP Echos to ${params.peerP2pIp}, timeout is 2 seconds:`,
      bangs,
      `Success rate is ${successRate} percent (${received}/${params.count}), round-trip min/avg/max = ${Math.round(minMs)}/${Math.round(avgMs)}/${Math.round(maxMs)} ms`,
    ].join('\n');
  }

  return {
    command,
    rawOutput,
    rttMinMs: minMs,
    rttAvgMs: avgMs,
    rttMaxMs: maxMs,
    packetLossPct: lossPct,
  };
}
