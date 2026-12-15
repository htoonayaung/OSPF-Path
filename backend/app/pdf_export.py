import csv
import io
from datetime import datetime, timezone
from .models import OspfCostChange, OspfInterface


def _sanitize_csv_cell(raw: object) -> str:
    text = "" if raw is None else str(raw)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{text}"
    return text


def build_interfaces_csv(
    interfaces: list[OspfInterface], pair_name_by_if_id: dict[int, str]
) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(
        [
            "Interface ID",
            "Router",
            "Mgmt IP",
            "Vendor",
            "OSPF Process",
            "Area ID",
            "Interface",
            "Oper Status",
            "Current Cost",
            "Default Cost",
            "Cost Modified",
            "Util In %",
            "Util Out %",
            "Peak Util %",
            "Local /30 IP",
            "Peer /30 IP",
            "RTT Avg (ms)",
            "Packet Loss %",
            "Latency SLA",
            "Link Pair",
            "Last Synced (UTC)",
        ]
    )
    for i in interfaces:
        peak = max(i.util_in_pct, i.util_out_pct)
        writer.writerow(
            [
                _sanitize_csv_cell(x)
                for x in [
                    i.id,
                    i.router.hostname,
                    i.router.mgmt_ip,
                    i.router.vendor,
                    i.ospf_process_id,
                    i.area_id,
                    i.if_name,
                    i.oper_status,
                    i.current_cost,
                    i.default_cost,
                    "yes" if i.current_cost != i.default_cost else "no",
                    f"{i.util_in_pct:.1f}",
                    f"{i.util_out_pct:.1f}",
                    f"{peak:.1f}",
                    i.local_p2p_ip or "",
                    i.peer_p2p_ip or "",
                    f"{i.rtt_avg_ms:.1f}" if i.rtt_avg_ms is not None else "",
                    f"{i.packet_loss_pct:.1f}",
                    i.latency_status,
                    pair_name_by_if_id.get(i.id, ""),
                    i.last_synced_at.isoformat() if i.last_synced_at else "",
                ]
            ]
        )
    return buf.getvalue()


def build_changes_csv(changes: list[OspfCostChange]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(
        [
            "Change ID",
            "Timestamp (UTC)",
            "Router",
            "Mgmt IP",
            "Vendor",
            "Interface",
            "OSPF Area",
            "Old Cost",
            "New Cost",
            "Pre Util In %",
            "Pre Util Out %",
            "Post Util In %",
            "Post Util Out %",
            "Status",
            "Operator",
            "Pre-Check Summary",
            "Reason",
            "Rolled Back At",
        ]
    )
    for c in changes:
        writer.writerow(
            [
                _sanitize_csv_cell(x)
                for x in [
                    c.id,
                    c.created_at.isoformat() if c.created_at else "",
                    c.router.hostname,
                    c.router.mgmt_ip,
                    c.router.vendor,
                    c.if_name,
                    c.interface.area_id,
                    c.old_cost,
                    c.new_cost,
                    c.pre_util_in_pct if c.pre_util_in_pct is not None else "",
                    c.pre_util_out_pct if c.pre_util_out_pct is not None else "",
                    c.post_util_in_pct if c.post_util_in_pct is not None else "",
                    c.post_util_out_pct if c.post_util_out_pct is not None else "",
                    c.status,
                    c.applied_by,
                    c.pre_check_summary or "",
                    c.reason,
                    c.rolled_back_at.isoformat() if c.rolled_back_at else "",
                ]
            ]
        )
    return buf.getvalue()


def _escape_pdf_text(text: str) -> str:
    ascii_safe = "".join(ch if 32 <= ord(ch) <= 126 else "?" for ch in text)
    return ascii_safe.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _render_monospace_pdf(lines: list[str]) -> bytes:
    lines_per_page = 48
    pages = [lines[i : i + lines_per_page] for i in range(0, len(lines), lines_per_page)] or [["No records found."]]

    objects = ["", "", "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n"]
    page_ids: list[int] = []
    next_id = 4

    for page_lines in pages:
        content_id = next_id
        page_id = next_id + 1
        next_id += 2
        page_ids.append(page_id)

        ops = ["BT", "/F1 8.5 Tf", "36 760 Td", "13 TL"]
        for idx, line in enumerate(page_lines):
            escaped = _escape_pdf_text(line)
            ops.append(f"({escaped}) Tj" if idx == 0 else f"T* ({escaped}) Tj")
        ops.append("ET")
        stream = "\n".join(ops)
        stream_bytes = stream.encode("utf-8")
        objects.append(f"{content_id} 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n{stream}\nendstream\nendobj\n")
        objects.append(
            f"{page_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>\nendobj\n"
        )

    objects[0] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects[1] = f"2 0 obj\n<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>\nendobj\n"

    pdf_parts = ["%PDF-1.4\n"]
    offsets = [0]
    current_len = len(pdf_parts[0].encode("utf-8"))
    for obj in objects:
        offsets.append(current_len)
        pdf_parts.append(obj)
        current_len += len(obj.encode("utf-8"))

    xref_offset = current_len
    pdf_parts.append(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n")
    for off in offsets[1:]:
        pdf_parts.append(f"{off:010d} 00000 n \n")
    pdf_parts.append(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n")
    return "".join(pdf_parts).encode("utf-8")


def _append_interface_lines(
    lines: list[str],
    interfaces: list[OspfInterface],
    pair_name_by_if_id: dict[int, str],
) -> None:
    lines.extend(
        [
            "-" * 108,
            "Router               Interface              State Cost(Def)    Util In/Out    P2P RTT/Loss     Pair",
            "-" * 108,
        ]
    )
    for i in interfaces[:260]:
        router = i.router.hostname[:19].ljust(20)
        iface = i.if_name[:21].ljust(22)
        st = i.oper_status[:4].ljust(5)
        cost = f"{i.current_cost}({i.default_cost})"[:12].ljust(13)
        util = f"{i.util_in_pct:.1f}/{i.util_out_pct:.1f}%".ljust(14)
        rtt_part = f"{i.rtt_avg_ms:.1f}ms/{i.packet_loss_pct:.0f}%" if i.rtt_avg_ms is not None else f"N/A/{i.packet_loss_pct:.0f}%"
        rtt_col = f"{rtt_part} {i.latency_status[:4].upper()}"[:16].ljust(17)
        pair_name = pair_name_by_if_id.get(i.id, "-")[:16]
        lines.append(f"{router} {iface} {st} {cost} {util} {rtt_col} {pair_name}")


def _append_change_lines(lines: list[str], changes: list[OspfCostChange]) -> None:
    lines.extend(
        [
            "-" * 100,
            "ID   Timestamp            Router               Interface              Cost        Traffic Shift        Status",
            "-" * 100,
        ]
    )
    for c in changes[:220]:
        ts = c.created_at.strftime("%Y-%m-%d %H:%M:%S") if c.created_at else ""
        router = c.router.hostname[:19].ljust(20)
        iface = c.if_name[:21].ljust(22)
        cost = f"{c.old_cost}->{c.new_cost}".ljust(11)
        shift = (
            f"{c.pre_util_in_pct:.1f}%->{c.post_util_in_pct:.1f}%".ljust(20)
            if c.pre_util_in_pct is not None and c.post_util_in_pct is not None
            else "N/A".ljust(20)
        )
        lines.append(f"{str(c.id).ljust(4)} {ts}  {router} {iface} {cost} {shift} {c.status}")
        lines.append(f"     By: {c.applied_by} | Reason: {c.reason[:78]}")


def build_interfaces_pdf(
    interfaces: list[OspfInterface], pair_name_by_if_id: dict[int, str]
) -> bytes:
    up_count = sum(1 for i in interfaces if i.oper_status == "up")
    high_util = sum(1 for i in interfaces if max(i.util_in_pct, i.util_out_pct) >= 75)
    lines = [
        "OSPF Link Cost Control - Interface Metrics Snapshot",
        f"Generated UTC: {datetime.now(timezone.utc).isoformat()} | Links: {len(interfaces)} (Up: {up_count}, HighUtil>=75%: {high_util})",
    ]
    _append_interface_lines(lines, interfaces, pair_name_by_if_id)
    return _render_monospace_pdf(lines)


def build_changes_pdf(changes: list[OspfCostChange]) -> bytes:
    lines = [
        "OSPF Link Cost Control - Audit Trail Report",
        f"Generated UTC: {datetime.now(timezone.utc).isoformat()} | Total Records: {len(changes)}",
    ]
    _append_change_lines(lines, changes)
    return _render_monospace_pdf(lines)


def build_full_operations_report_pdf(
    interfaces: list[OspfInterface],
    changes: list[OspfCostChange],
    pair_name_by_if_id: dict[int, str],
) -> bytes:
    up_count = sum(1 for i in interfaces if i.oper_status == "up")
    high_util = sum(1 for i in interfaces if max(i.util_in_pct, i.util_out_pct) >= 75)
    applied_count = sum(1 for c in changes if c.status == "applied")
    lines = [
        "OSPF Link Cost Control - Combined Operations & Audit Report",
        f"Generated UTC: {datetime.now(timezone.utc).isoformat()}",
        f"KPIs: {len(interfaces)} OSPF Links ({up_count} up) | High Util (>=75%): {high_util} | Active Overrides: {applied_count} / {len(changes)} logged",
        "",
        "SECTION 1: CURRENT OSPF INTERFACE METRICS",
    ]
    _append_interface_lines(lines, interfaces, pair_name_by_if_id)
    lines.extend(["", "SECTION 2: OSPF COST CHANGE & TRAFFIC SHIFT AUDIT HISTORY"])
    _append_change_lines(lines, changes)
    return _render_monospace_pdf(lines)
