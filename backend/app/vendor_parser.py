from dataclasses import dataclass
from io import StringIO
from pathlib import Path
import re

try:
    import textfsm  # type: ignore
except ImportError:  # pragma: no cover - fallback when textfsm not installed locally
    textfsm = None

TEMPLATES_DIR = Path(__file__).resolve().parent / "textfsm_templates"

VENDOR_TEXTFSM_MAP: dict[str, str] = {
    "cisco_ios": "cisco_ios_ospf_interface.textfsm",
    "cisco_xe": "cisco_ios_ospf_interface.textfsm",
    "cisco_xr": "cisco_xr_ospf_interface.textfsm",
    "huawei": "vrp_ospf_interface.textfsm",
    "h3c": "vrp_ospf_interface.textfsm",
    "zte": "zte_ospf_interface.textfsm",
}


@dataclass
class ParsedOspfInterface:
    if_name: str
    ospf_process_id: str
    area_id: str
    current_cost: int
    oper_status: str


def parse_ospf_cost_from_output(output: str) -> int | None:
    patterns = [
        r"Cost:\s*(\d+)",
        r"Topology-MTID\s+Cost[^\n]*\n\s*\d+\s+(\d+)",
        r"\bCost\s*=\s*(\d+)",
    ]
    for pattern in patterns:
        match = re.search(pattern, output, re.IGNORECASE | re.MULTILINE)
        if match:
            val = int(match.group(1))
            if 1 <= val <= 65535:
                return val
    return None


def _parse_interfaces_with_textfsm(vendor: str, output: str) -> list[ParsedOspfInterface]:
    if textfsm is None:
        return []
    tmpl_file = VENDOR_TEXTFSM_MAP.get(vendor)
    if not tmpl_file:
        return []
    tmpl_path = TEMPLATES_DIR / tmpl_file
    if not tmpl_path.exists():
        return []

    with tmpl_path.open("r", encoding="utf-8") as fh:
        fsm = textfsm.TextFSM(StringIO(fh.read()))
    rows = fsm.ParseText(output)
    headers = [h.lower() for h in fsm.header]

    parsed: list[ParsedOspfInterface] = []
    for row in rows:
        data = dict(zip(headers, row))
        if_name = str(data.get("interface", "")).strip()
        cost_str = str(data.get("cost", "")).strip()
        if not if_name or not cost_str.isdigit():
            continue
        cost = int(cost_str)
        if not (1 <= cost <= 65535):
            continue
        status_raw = str(data.get("line_status", "up")).lower()
        oper_status = "down" if "down" in status_raw else "up"
        parsed.append(
            ParsedOspfInterface(
                if_name=if_name,
                ospf_process_id=str(data.get("process_id", "")).strip() or "1",
                area_id=str(data.get("area", "")).strip() or "0.0.0.0",
                current_cost=cost,
                oper_status=oper_status,
            )
        )
    return parsed


def _parse_interfaces_fallback(vendor: str, output: str) -> list[ParsedOspfInterface]:
    parsed: list[ParsedOspfInterface] = []
    proc_global = re.search(r"OSPF\s+Process\s+(\d+)", output, re.IGNORECASE)
    area_global = re.search(r"Area:\s*([0-9.]+)", output, re.IGNORECASE)

    if vendor in ("huawei", "h3c"):
        blocks = re.split(r"(?=^\s*Interface:)", output, flags=re.MULTILINE)
        for block in blocks:
            m_if = re.search(r"Interface:\s*(?:[\d.]+\s+\()?([A-Za-z0-9_./-]+)\)?", block)
            cost_val = parse_ospf_cost_from_output(block)
            if not m_if or not cost_val:
                continue
            m_area = re.search(r"Area:\s*([0-9.]+)", block, re.IGNORECASE)
            m_proc = re.search(r"OSPF\s+Process\s+(\d+)", block, re.IGNORECASE)
            oper = "down" if "down" in block.lower() else "up"
            parsed.append(
                ParsedOspfInterface(
                    if_name=m_if.group(1),
                    ospf_process_id=m_proc.group(1) if m_proc else (proc_global.group(1) if proc_global else "1"),
                    area_id=m_area.group(1) if m_area else (area_global.group(1) if area_global else "0.0.0.0"),
                    current_cost=cost_val,
                    oper_status=oper,
                )
            )
        return parsed

    blocks = re.split(r"(?=^(?:Interface\s+)?[A-Za-z0-9_./-]+\s+is\s+(?:up|down|administratively\s+down))", output, flags=re.MULTILINE)
    for block in blocks:
        m_if = re.match(r"^(?:Interface\s+)?([A-Za-z0-9_./-]+)\s+is\s+(up|down|administratively\s+down)", block.strip(), re.IGNORECASE)
        cost_val = parse_ospf_cost_from_output(block)
        if not m_if or not cost_val:
            continue
        m_proc = re.search(r"(?:Process(?:\s+ID)?|OSPF\s+Process)\s+(\d+)", block, re.IGNORECASE)
        m_area = re.search(r"Area\s+([0-9.]+)", block, re.IGNORECASE)
        oper = "down" if "down" in m_if.group(2).lower() else "up"
        parsed.append(
            ParsedOspfInterface(
                if_name=m_if.group(1),
                ospf_process_id=m_proc.group(1) if m_proc else "100",
                area_id=m_area.group(1) if m_area else "0.0.0.0",
                current_cost=cost_val,
                oper_status=oper,
            )
        )
    return parsed


def parse_ospf_interfaces_output(vendor: str, output: str) -> list[ParsedOspfInterface]:
    fsm_rows = _parse_interfaces_with_textfsm(vendor, output)
    if fsm_rows:
        return fsm_rows
    return _parse_interfaces_fallback(vendor, output)


def parse_ospf_neighbors_output(vendor: str, output: str) -> list[dict[str, str]]:
    neighbors: list[dict[str, str]] = []
    if vendor in ("huawei", "h3c"):
        for line in output.splitlines():
            # e.g. "0.0.0.0         100GE1/0/1               10.254.0.12     Full"
            m = re.search(
                r"^\s*([0-9.]+)\s+([A-Za-z0-9_./-]+)\s+(\d+\.\d+\.\d+\.\d+)\s+(Full|2Way|ExStart|Exchange|Loading|Init|Down)[^\s]*",
                line,
                re.IGNORECASE,
            )
            if m:
                neighbors.append(
                    {
                        "area_id": m.group(1),
                        "local_interface": m.group(2),
                        "neighbor_router_id": m.group(3),
                        "neighbor_ip": m.group(3),
                        "state": m.group(4).upper(),
                    }
                )
        return neighbors

    for line in output.splitlines():
        # Cisco IOS/XE/XR/ZTE standard neighbor table (handles "FULL/  -" and "FULL/DR")
        m = re.search(
            r"(\d+\.\d+\.\d+\.\d+)\s+\d+\s+((?:FULL|2WAY|DOWN|INIT|EXSTART|EXCHANGE|LOADING)(?:/\s*[^\s]+)?)\s+\S+\s+(\d+\.\d+\.\d+\.\d+)\s+([A-Za-z0-9_./-]+)",
            line,
            re.IGNORECASE,
        )
        if m:
            neighbors.append(
                {
                    "neighbor_router_id": m.group(1),
                    "state": re.sub(r"\s+", "", m.group(2).upper()),
                    "neighbor_ip": m.group(3),
                    "local_interface": m.group(4),
                }
            )
    return neighbors
