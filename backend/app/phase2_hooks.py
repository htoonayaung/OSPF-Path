"""
Phase 2 Extension Interfaces: MPLS-TE & Explicit Path Control

This module defines the typed extension contract so Phase 2 MPLS Traffic Engineering
(RSVP-TE tunnel explicit-path hop control, bandwidth reservation, and IGP metric
overrides) can reuse the Phase 1 router inventory, Jinja2 template pipeline,
Netmiko transport driver, telemetry client, and pre-change/rollback audit trail.
"""

from dataclasses import dataclass
from typing import Protocol


@dataclass
class ExplicitPathHop:
    hop_index: int
    next_hop_ip: str
    strict: bool = True


@dataclass
class MplsTeTunnelIntent:
    router_id: int
    tunnel_name: str
    destination_ip: str
    explicit_path_name: str
    hops: list[ExplicitPathHop]
    bandwidth_kbps: int


class TrafficEngineeringController(Protocol):
    def preview_explicit_path(self, intent: MplsTeTunnelIntent) -> str: ...
    def apply_explicit_path(self, intent: MplsTeTunnelIntent, reason: str) -> dict: ...
    def rollback_explicit_path(self, change_id: int) -> dict: ...
