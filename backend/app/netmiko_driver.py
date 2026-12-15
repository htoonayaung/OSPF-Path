from contextlib import contextmanager
from dataclasses import dataclass
import os
import tempfile
import time
from netmiko import ConnectHandler

from .config import get_settings
from .models import OspfInterface, Router
from .vault import decrypt_vault_secret
from .vendor_parser import (
    ParsedOspfInterface,
    parse_ospf_cost_from_output,
    parse_ospf_interfaces_output,
    parse_ospf_neighbors_output,
)

NETMIKO_DEVICE_TYPE_MAP: dict[str, str] = {
    "cisco_ios": "cisco_ios",
    "cisco_xe": "cisco_xe",
    "cisco_xr": "cisco_xr",
    "huawei": "huawei",
    "h3c": "hp_comware",
    "zte": "zte_zxros",
}


@dataclass
class PushResult:
    success: bool
    post_check_output: str
    verified_cost: int | None
    neighbor_ok: bool = True
    auto_rolled_back: bool = False
    error_message: str | None = None


def _resolve_credentials(router: Router) -> tuple[str | None, str | None]:
    """Returns (password, ssh_private_key_pem) resolved from Encrypted Vault or Env fallback."""
    if router.auth_method == "vault":
        password = decrypt_vault_secret(router.encrypted_secret) if router.encrypted_secret else None
        ssh_key = decrypt_vault_secret(router.encrypted_ssh_key) if router.encrypted_ssh_key else None
        if password or ssh_key:
            return password, ssh_key

    password = os.environ.get(router.secret_env_key, "")
    if not password:
        raise RuntimeError(
            f"Missing router secret (Vault empty and env '{router.secret_env_key}' unset) for {router.hostname}"
        )
    return password, None


def _simulate_post_check(router: Router, iface: OspfInterface, expected_cost: int, post_cmd: str) -> str:
    if router.vendor in ("cisco_ios", "cisco_xe", "zte"):
        return (
            f"{router.hostname}# {post_cmd}\n"
            f"{iface.if_name} is {iface.oper_status}, line protocol is {iface.oper_status}\n"
            f"  Process ID {iface.ospf_process_id}, Area {iface.area_id}, Cost: {expected_cost}"
        )
    if router.vendor == "cisco_xr":
        return (
            f"RP/0/RP0/CPU0:{router.hostname}# {post_cmd}\n"
            f"{iface.if_name} is {iface.oper_status}, line protocol is {iface.oper_status}\n"
            f"  Area {iface.area_id}, Process ID {iface.ospf_process_id}, Cost: {expected_cost}"
        )
    return (
        f"<{router.hostname}> {post_cmd}\n"
        f" Area: {iface.area_id}\n"
        f" Interface: {iface.if_name} ({iface.oper_status})\n"
        f" Cost: {expected_cost}       State: P-2-P        Type: P2P"
    )


class NetmikoOspfDriver:
    def __init__(self, dry_run: bool = True) -> None:
        self.dry_run = dry_run

    @contextmanager
    def _connect(self, router: Router):
        device_type = NETMIKO_DEVICE_TYPE_MAP[router.vendor]
        password, ssh_key_pem = _resolve_credentials(router)
        key_file_path: str | None = None

        try:
            kwargs: dict = {
                "device_type": device_type,
                "host": router.mgmt_ip,
                "port": router.ssh_port,
                "username": router.username,
                "conn_timeout": 15,
            }
            if ssh_key_pem:
                with tempfile.NamedTemporaryFile("w", delete=False, encoding="utf-8") as tmp:
                    tmp.write(ssh_key_pem.strip() + "\n")
                    key_file_path = tmp.name
                os.chmod(key_file_path, 0o600)
                kwargs["use_keys"] = True
                kwargs["key_file"] = key_file_path
                if password:
                    kwargs["passphrase"] = password
            else:
                kwargs["password"] = password

            conn = ConnectHandler(**kwargs)
            try:
                yield conn
            finally:
                conn.disconnect()
        finally:
            if key_file_path and os.path.exists(key_file_path):
                os.unlink(key_file_path)

    def test_ssh_reachability(self, router: Router) -> dict:
        if self.dry_run:
            return {
                "reachable": True,
                "dry_run": True,
                "hostname": router.hostname,
                "mgmt_ip": router.mgmt_ip,
                "ssh_port": router.ssh_port,
                "auth_method": router.auth_method,
                "latency_ms": 12,
                "banner": f"{router.vendor.upper()} SSH-2.0 simulated OK ({router.os_version})",
            }
        start = time.monotonic()
        with self._connect(router) as conn:
            prompt = conn.find_prompt()
        elapsed_ms = int((time.monotonic() - start) * 1000)
        return {
            "reachable": True,
            "dry_run": False,
            "hostname": router.hostname,
            "mgmt_ip": router.mgmt_ip,
            "ssh_port": router.ssh_port,
            "auth_method": router.auth_method,
            "latency_ms": elapsed_ms,
            "banner": f"Authenticated prompt: {prompt}",
        }

    def discover_ospf_interfaces(self, router: Router) -> list[ParsedOspfInterface]:
        if self.dry_run:
            sample = {
                "cisco_xr": ("TenGigE0/0/0/19", "100"),
                "huawei": ("10GE1/0/9", "1"),
                "h3c": ("Ten-GigabitEthernet1/0/9", "1"),
                "zte": ("xgei-0/1/0/9", "1"),
            }.get(router.vendor, ("GigabitEthernet0/0/9", "100"))
            return [
                ParsedOspfInterface(
                    if_name=sample[0],
                    ospf_process_id=sample[1],
                    area_id="0.0.0.0",
                    current_cost=100,
                    oper_status="up",
                )
            ]

        cmd = (
            "show ip ospf interface"
            if router.vendor in ("cisco_ios", "cisco_xe", "zte")
            else "show ospf interface"
            if router.vendor == "cisco_xr"
            else "display ospf interface"
        )
        with self._connect(router) as conn:
            output = conn.send_command(cmd)
        return parse_ospf_interfaces_output(router.vendor, output)

    def get_ospf_neighbors(self, router: Router, ifaces: list[OspfInterface]) -> tuple[str, list[dict]]:
        cmd = (
            "show ospf neighbor"
            if router.vendor == "cisco_xr"
            else "display ospf peer brief"
            if router.vendor in ("huawei", "h3c")
            else "show ip ospf neighbor"
        )
        if self.dry_run:
            return cmd, [
                {
                    "local_interface": iface.if_name,
                    "area_id": iface.area_id,
                    "neighbor_router_id": f"10.254.0.{101 + idx}",
                    "neighbor_ip": f"172.16.{router.id}.{idx * 4 + 2}",
                    "state": "FULL/P2P" if iface.oper_status == "up" else "DOWN",
                }
                for idx, iface in enumerate(ifaces)
            ]

        with self._connect(router) as conn:
            output = conn.send_command(cmd)
        return cmd, parse_ospf_neighbors_output(router.vendor, output)

    def _neighbor_is_full_on_conn(self, conn, router: Router, if_name: str) -> bool:
        cmd = (
            "show ospf neighbor"
            if router.vendor == "cisco_xr"
            else "display ospf peer brief"
            if router.vendor in ("huawei", "h3c")
            else "show ip ospf neighbor"
        )
        output = conn.send_command(cmd)
        neighbors = parse_ospf_neighbors_output(router.vendor, output)
        for n in neighbors:
            if n.get("local_interface", "").lower() == if_name.lower() and "FULL" in n.get("state", "").upper():
                return True
        return False

    def verify_neighbor_full(self, router: Router, iface: OspfInterface) -> tuple[bool, str]:
        if self.dry_run:
            ok = iface.oper_status == "up"
            return ok, "FULL/P2P" if ok else "DOWN"
        with self._connect(router) as conn:
            ok = self._neighbor_is_full_on_conn(conn, router, iface.if_name)
            return ok, "FULL" if ok else "NOT_FULL"

    def push_ospf_cost_and_verify(
        self,
        router: Router,
        iface: OspfInterface,
        commands: list[str],
        post_check_command: str,
        expected_cost: int,
        save_config: bool = True,
        rollback_commands: list[str] | None = None,
    ) -> PushResult:
        if self.dry_run:
            simulated = _simulate_post_check(router, iface, expected_cost, post_check_command)
            return PushResult(
                success=True,
                post_check_output=simulated,
                verified_cost=expected_cost,
                neighbor_ok=iface.oper_status == "up",
            )

        use_commit_confirmed = get_settings().enable_commit_confirmed
        skip = {
            "configure terminal",
            "end",
            "system-view",
            "return",
            "write memory",
            "save",
            "save force",
            "write",
            "commit",
            "commit confirmed 60",
            "commit trial 60",
            "abort",
        }
        config_lines = [cmd for cmd in commands if cmd.strip() not in skip]

        try:
            with self._connect(router) as conn:
                pre_neighbor_full = self._neighbor_is_full_on_conn(conn, router, iface.if_name)
                if not pre_neighbor_full:
                    return PushResult(
                        success=False,
                        post_check_output="",
                        verified_cost=None,
                        neighbor_ok=False,
                        error_message=f"Pre-check aborted: OSPF neighbor on {iface.if_name} is not FULL.",
                    )

                if router.vendor in ("cisco_ios", "cisco_xe"):
                    conn.send_config_set(config_lines, exit_config_mode=True)
                    post_output = conn.send_command(post_check_command)
                    verified = parse_ospf_cost_from_output(post_output)
                    post_neighbor_full = self._neighbor_is_full_on_conn(conn, router, iface.if_name)
                    if verified == expected_cost and post_neighbor_full and save_config:
                        conn.save_config()

                elif router.vendor == "cisco_xr":
                    conn.send_config_set(config_lines, exit_config_mode=False)
                    if use_commit_confirmed:
                        conn.send_command_timing("commit confirmed 60")
                    else:
                        conn.commit()
                    conn.exit_config_mode()
                    post_output = conn.send_command(post_check_command)
                    verified = parse_ospf_cost_from_output(post_output)
                    post_neighbor_full = self._neighbor_is_full_on_conn(conn, router, iface.if_name)
                    if verified == expected_cost and post_neighbor_full and save_config and use_commit_confirmed:
                        conn.config_mode()
                        conn.commit()
                        conn.exit_config_mode()

                elif router.vendor == "huawei":
                    conn.send_config_set(config_lines, exit_config_mode=False)
                    if use_commit_confirmed:
                        conn.send_command_timing("commit trial 60")
                    else:
                        conn.commit()
                    conn.exit_config_mode()
                    post_output = conn.send_command(post_check_command)
                    verified = parse_ospf_cost_from_output(post_output)
                    post_neighbor_full = self._neighbor_is_full_on_conn(conn, router, iface.if_name)
                    if verified == expected_cost and post_neighbor_full:
                        if use_commit_confirmed:
                            conn.send_config_set([], exit_config_mode=False)
                            conn.commit()
                            conn.exit_config_mode()
                        if save_config:
                            conn.send_command_timing("save\ny")

                elif router.vendor == "h3c":
                    conn.send_config_set(config_lines, exit_config_mode=True)
                    post_output = conn.send_command(post_check_command)
                    verified = parse_ospf_cost_from_output(post_output)
                    post_neighbor_full = self._neighbor_is_full_on_conn(conn, router, iface.if_name)
                    if verified == expected_cost and post_neighbor_full and save_config:
                        conn.send_command("save force")

                else:  # zte
                    conn.send_config_set(config_lines, exit_config_mode=True)
                    post_output = conn.send_command(post_check_command)
                    verified = parse_ospf_cost_from_output(post_output)
                    post_neighbor_full = self._neighbor_is_full_on_conn(conn, router, iface.if_name)
                    if verified == expected_cost and post_neighbor_full and save_config:
                        conn.send_command("write")

                if verified != expected_cost or not post_neighbor_full:
                    auto_rb = False
                    if rollback_commands:
                        rb_lines = [c for c in rollback_commands if c.strip() not in skip]
                        conn.send_config_set(rb_lines, exit_config_mode=True)
                        if router.vendor in ("cisco_xr", "huawei"):
                            conn.commit()
                        auto_rb = True
                    reason = (
                        "OSPF adjacency dropped after cost push"
                        if not post_neighbor_full
                        else f"Post-check mismatch: expected {expected_cost}, observed {verified}"
                    )
                    return PushResult(
                        success=False,
                        post_check_output=post_output,
                        verified_cost=verified,
                        neighbor_ok=post_neighbor_full,
                        auto_rolled_back=auto_rb,
                        error_message=f"{reason}{' (auto-rolled back)' if auto_rb else ''}",
                    )

            return PushResult(
                success=True,
                post_check_output=post_output,
                verified_cost=verified,
                neighbor_ok=True,
            )
        except Exception as exc:
            return PushResult(
                success=False,
                post_check_output="",
                verified_cost=None,
                neighbor_ok=False,
                error_message=str(exc),
            )
