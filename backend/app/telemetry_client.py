import random
from dataclasses import dataclass
import httpx

from .config import get_settings
from .models import OspfInterface, Router


@dataclass
class InterfaceUtilization:
    util_in_pct: float
    util_out_pct: float
    source: str


class TelemetryClient:
    """Fetches live link utilization from Zabbix API, LibreNMS API, SNMP, or Dry-Run simulation."""

    def __init__(self) -> None:
        self.settings = get_settings()

    def fetch_interface_utilization(self, router: Router, iface: OspfInterface) -> InterfaceUtilization:
        if self.settings.dry_run or self.settings.telemetry_provider == "mock":
            if iface.oper_status == "down":
                return InterfaceUtilization(util_in_pct=0.0, util_out_pct=0.0, source="dry_run")
            jitter_in = round(random.uniform(-3.0, 3.0), 1)
            jitter_out = round(random.uniform(-3.0, 3.0), 1)
            return InterfaceUtilization(
                util_in_pct=min(98.5, max(2.0, round(iface.util_in_pct + jitter_in, 1))),
                util_out_pct=min(98.5, max(2.0, round(iface.util_out_pct + jitter_out, 1))),
                source="dry_run",
            )

        provider = self.settings.telemetry_provider.lower()
        if provider == "zabbix" and self.settings.zabbix_url and self.settings.zabbix_api_token:
            return self._fetch_from_zabbix(router, iface)
        if provider == "librenms" and self.settings.librenms_url and self.settings.librenms_api_token:
            return self._fetch_from_librenms(router, iface)

        return InterfaceUtilization(
            util_in_pct=iface.util_in_pct,
            util_out_pct=iface.util_out_pct,
            source="cached",
        )

    def _fetch_from_zabbix(self, router: Router, iface: OspfInterface) -> InterfaceUtilization:
        payload = {
            "jsonrpc": "2.0",
            "method": "item.get",
            "params": {
                "output": ["name", "lastvalue"],
                "host": router.hostname,
                "search": {"name": iface.if_name},
            },
            "id": 1,
        }
        headers = {
            "Authorization": f"Bearer {self.settings.zabbix_api_token}",
            "Content-Type": "application/json-rpc",
        }
        try:
            resp = httpx.post(self.settings.zabbix_url, json=payload, headers=headers, timeout=8.0)
            resp.raise_for_status()
            items = resp.json().get("result", [])
            in_pct = iface.util_in_pct
            out_pct = iface.util_out_pct
            for item in items:
                name = str(item.get("name", "")).lower()
                val = float(item.get("lastvalue", 0))
                if "in" in name and "%" in name:
                    in_pct = round(val, 1)
                elif "out" in name and "%" in name:
                    out_pct = round(val, 1)
            return InterfaceUtilization(util_in_pct=in_pct, util_out_pct=out_pct, source="zabbix")
        except Exception:
            return InterfaceUtilization(util_in_pct=iface.util_in_pct, util_out_pct=iface.util_out_pct, source="zabbix_fallback")

    def _fetch_from_librenms(self, router: Router, iface: OspfInterface) -> InterfaceUtilization:
        base = self.settings.librenms_url.rstrip("/")
        url = f"{base}/api/v0/devices/{router.hostname}/ports"
        headers = {"X-Auth-Token": self.settings.librenms_api_token}
        try:
            resp = httpx.get(url, headers=headers, timeout=8.0)
            resp.raise_for_status()
            ports = resp.json().get("ports", [])
            for port in ports:
                if port.get("ifName") == iface.if_name:
                    speed = float(port.get("ifSpeed") or 1_000_000_000)
                    in_bps = float(port.get("ifInOctets_rate") or 0) * 8
                    out_bps = float(port.get("ifOutOctets_rate") or 0) * 8
                    return InterfaceUtilization(
                        util_in_pct=min(100.0, round((in_bps / speed) * 100.0, 1)),
                        util_out_pct=min(100.0, round((out_bps / speed) * 100.0, 1)),
                        source="librenms",
                    )
        except Exception:
            pass
        return InterfaceUtilization(util_in_pct=iface.util_in_pct, util_out_pct=iface.util_out_pct, source="librenms_fallback")
