from dataclasses import dataclass
import os
import random
import re

IPV4_RE = re.compile(r"^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$")
IPV4_CIDR_RE = re.compile(
    r"^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(/(3[0-2]|[12]?\d))?$"
)
IF_NAME_RE = re.compile(r"^[A-Za-z0-9_./:-]{1,64}$")


def get_ping_thresholds() -> dict[str, float]:
    def _num(key: str, default: float) -> float:
        try:
            val = float(os.getenv(key, str(default)))
            return val if val > 0 else default
        except ValueError:
            return default

    return {
        "warn_rtt_ms": _num("PING_WARN_RTT_MS", 25.0),
        "crit_rtt_ms": _num("PING_CRIT_RTT_MS", 80.0),
        "warn_loss_pct": _num("PING_WARN_LOSS_PCT", 2.0),
        "crit_loss_pct": _num("PING_CRIT_LOSS_PCT", 10.0),
    }


def is_valid_ipv4(ip: str) -> bool:
    return bool(IPV4_RE.match(ip.strip()))


def is_valid_ipv4_or_cidr(ip: str) -> bool:
    return bool(IPV4_CIDR_RE.match(ip.strip()))


def strip_cidr_mask(ip_with_mask: str | None) -> str | None:
    if not ip_with_mask:
        return None
    bare = ip_with_mask.strip().split("/")[0]
    return bare if is_valid_ipv4(bare) else None


def evaluate_latency_status(
    rtt_avg_ms: float | None, loss_pct: float, oper_status: str
) -> tuple[str, str | None]:
    th = get_ping_thresholds()
    if oper_status == "down" or loss_pct >= 100.0 or rtt_avg_ms is None:
        return "down", f"CRITICAL: P2P /30 reachability down ({loss_pct:.1f}% packet loss)."
    if rtt_avg_ms >= th["crit_rtt_ms"] or loss_pct >= th["crit_loss_pct"]:
        return (
            "critical",
            f"CRITICAL: P2P /30 RTT {rtt_avg_ms:.1f}ms / {loss_pct:.1f}% loss exceeds critical SLA.",
        )
    if rtt_avg_ms >= th["warn_rtt_ms"] or loss_pct >= th["warn_loss_pct"]:
        return (
            "degraded",
            f"WARNING: P2P /30 RTT {rtt_avg_ms:.1f}ms / {loss_pct:.1f}% loss exceeds warning threshold.",
        )
    return "good", None


def build_vendor_p2p_ping_command(
    vendor: str, if_name: str, local_p2p_ip: str | None, peer_p2p_ip: str, count: int = 5
) -> str:
    peer = peer_p2p_ip.strip()
    if not is_valid_ipv4(peer):
        raise ValueError("peer_p2p_ip must be a valid IPv4 address")
    safe_if = if_name.strip()
    if not IF_NAME_RE.match(safe_if):
        raise ValueError("Invalid interface name")
    cnt = max(3, min(20, int(count)))
    src_ip = strip_cidr_mask(local_p2p_ip)
    src_tok = src_ip or safe_if

    if vendor in ("cisco_ios", "cisco_xe"):
        return f"ping {peer} source {src_tok} repeat {cnt} timeout 2"
    if vendor == "cisco_xr":
        return f"ping {peer} source {src_tok} count {cnt} timeout 2"
    if vendor in ("huawei", "h3c"):
        if src_ip:
            return f"ping -a {src_ip} -c {cnt} -t 2000 {peer}"
        return f"ping -i {safe_if} -c {cnt} -t 2000 {peer}"
    if src_ip:
        return f"ping {peer} source {src_ip} count {cnt}"
    return f"ping {peer} count {cnt}"


@dataclass
class ParsedPingResult:
    rtt_min_ms: float | None
    rtt_avg_ms: float | None
    rtt_max_ms: float | None
    packet_loss_pct: float


def parse_vendor_ping_output(output: str) -> ParsedPingResult:
    cisco_success = re.search(r"Success rate is\s+(\d+)\s+percent\s*\((\d+)/(\d+)\)", output, re.IGNORECASE)
    loss_match = re.search(r"(\d+(?:\.\d+)?)%\s+packet\s+loss", output, re.IGNORECASE)

    loss_pct = 0.0
    if loss_match:
        loss_pct = float(loss_match.group(1))
    elif cisco_success:
        loss_pct = max(0.0, 100.0 - float(cisco_success.group(1)))

    rtt_match = re.search(
        r"round-trip\s+min/avg/max(?:\s*/\w+)?\s*=\s*(\d+(?:\.\d+)?)/(\d+(?:\.\d+)?)/(\d+(?:\.\d+)?)\s*ms",
        output,
        re.IGNORECASE,
    )
    if rtt_match:
        return ParsedPingResult(
            rtt_min_ms=round(float(rtt_match.group(1)), 1),
            rtt_avg_ms=round(float(rtt_match.group(2)), 1),
            rtt_max_ms=round(float(rtt_match.group(3)), 1),
            packet_loss_pct=round(loss_pct, 1),
        )
    return ParsedPingResult(
        rtt_min_ms=None,
        rtt_avg_ms=None,
        rtt_max_ms=None,
        packet_loss_pct=round(loss_pct, 1),
    )


def simulate_vendor_p2p_ping(
    vendor: str,
    hostname: str,
    if_name: str,
    local_p2p_ip: str | None,
    peer_p2p_ip: str,
    count: int,
    oper_status: str,
    prev_avg_ms: float | None,
    force_degraded: bool = False,
) -> tuple[str, str, ParsedPingResult]:
    cmd = build_vendor_p2p_ping_command(vendor, if_name, local_p2p_ip, peer_p2p_ip, count)
    if oper_status == "down":
        raw = (
            f"<{hostname}> {cmd}\n  PING {peer_p2p_ip}: 56 data bytes\n  {count} packet(s) transmitted, 0 packet(s) received, 100.00% packet loss"
            if vendor in ("huawei", "h3c")
            else f"{hostname}# {cmd}\n{'.' * count}\nSuccess rate is 0 percent (0/{count})"
        )
        return cmd, raw, ParsedPingResult(None, None, None, 100.0)

    if force_degraded:
        avg_ms = round(68.0 + random.uniform(0.0, 28.0), 1)
        loss_pct = round(100.0 / count, 1)
    else:
        base = prev_avg_ms if prev_avg_ms is not None else 8.5
        avg_ms = round(max(1.2, min(140.0, base + random.uniform(-1.6, 1.6))), 1)
        loss_pct = round(100.0 / count, 1) if (avg_ms >= 35.0 and random.random() < 0.45) else 0.0

    min_ms = round(max(0.8, avg_ms * 0.84), 1)
    max_ms = round(avg_ms * (1.48 if force_degraded else 1.24), 1)
    received = max(0, round(count * (1.0 - loss_pct / 100.0)))
    success_rate = round((received / count) * 100)

    if vendor in ("huawei", "h3c"):
        raw = (
            f"<{hostname}> {cmd}\n"
            f"  PING {peer_p2p_ip}: 56 data bytes, press CTRL_C to break\n"
            f"    Reply from {peer_p2p_ip}: bytes=56 Sequence=1 ttl=255 time={min_ms} ms\n"
            f"  --- {peer_p2p_ip} ping statistics ---\n"
            f"    {count} packet(s) transmitted, {received} packet(s) received, {loss_pct:.2f}% packet loss\n"
            f"    round-trip min/avg/max = {min_ms}/{avg_ms}/{max_ms} ms"
        )
    else:
        bangs = "!" * received + "." * (count - received)
        raw = (
            f"{hostname}# {cmd}\n"
            f"Sending {count}, 100-byte ICMP Echos to {peer_p2p_ip}, timeout is 2 seconds:\n"
            f"{bangs}\n"
            f"Success rate is {success_rate} percent ({received}/{count}), round-trip min/avg/max = {round(min_ms)}/{round(avg_ms)}/{round(max_ms)} ms"
        )
    return cmd, raw, ParsedPingResult(min_ms, avg_ms, max_ms, loss_pct)
