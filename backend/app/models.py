from datetime import datetime, timezone
from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .database import Base


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    password_hash: Mapped[str] = mapped_column(String(256), nullable=False)
    role: Mapped[str] = mapped_column(String(24), nullable=False, default="viewer")  # viewer, operator, admin
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)


class Router(Base):
    __tablename__ = "routers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    hostname: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    mgmt_ip: Mapped[str] = mapped_column(String(64), nullable=False)
    ssh_port: Mapped[int] = mapped_column(Integer, default=22, nullable=False)
    vendor: Mapped[str] = mapped_column(String(32), nullable=False)  # cisco_ios, cisco_xe, cisco_xr, huawei, h3c, zte
    username: Mapped[str] = mapped_column(String(64), nullable=False)
    auth_method: Mapped[str] = mapped_column(String(16), default="env", nullable=False)  # env | vault
    secret_env_key: Mapped[str] = mapped_column(String(128), nullable=False, default="VAULT_MANAGED")
    encrypted_secret: Mapped[str | None] = mapped_column(Text, nullable=True)
    encrypted_ssh_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    secret_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    os_version: Mapped[str] = mapped_column(String(64), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    interfaces: Mapped[list["OspfInterface"]] = relationship(back_populates="router", cascade="all, delete-orphan")


class OspfInterface(Base):
    __tablename__ = "ospf_interfaces"
    __table_args__ = (UniqueConstraint("router_id", "if_name", name="uq_router_interface"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    router_id: Mapped[int] = mapped_column(ForeignKey("routers.id", ondelete="CASCADE"), nullable=False, index=True)
    if_name: Mapped[str] = mapped_column(String(128), nullable=False)
    ospf_process_id: Mapped[str] = mapped_column(String(32), nullable=False)
    area_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    current_cost: Mapped[int] = mapped_column(Integer, nullable=False)
    default_cost: Mapped[int] = mapped_column(Integer, nullable=False)
    oper_status: Mapped[str] = mapped_column(String(16), default="up", nullable=False)
    util_in_pct: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    util_out_pct: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    local_p2p_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    peer_p2p_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    rtt_min_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    rtt_avg_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    rtt_max_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    packet_loss_pct: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    latency_status: Mapped[str] = mapped_column(String(16), default="unknown", nullable=False)
    last_ping_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    router: Mapped["Router"] = relationship(back_populates="interfaces")
    changes: Mapped[list["OspfCostChange"]] = relationship(back_populates="interface", cascade="all, delete-orphan")
    ping_samples: Mapped[list["LinkPingSample"]] = relationship(back_populates="interface", cascade="all, delete-orphan")


class LinkPair(Base):
    __tablename__ = "link_pairs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)
    a_interface_id: Mapped[int] = mapped_column(ForeignKey("ospf_interfaces.id", ondelete="CASCADE"), nullable=False)
    b_interface_id: Mapped[int] = mapped_column(ForeignKey("ospf_interfaces.id", ondelete="CASCADE"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    a_interface: Mapped["OspfInterface"] = relationship(foreign_keys=[a_interface_id])
    b_interface: Mapped["OspfInterface"] = relationship(foreign_keys=[b_interface_id])


class OspfCostChange(Base):
    __tablename__ = "ospf_cost_changes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    interface_id: Mapped[int] = mapped_column(ForeignKey("ospf_interfaces.id", ondelete="CASCADE"), nullable=False, index=True)
    router_id: Mapped[int] = mapped_column(ForeignKey("routers.id", ondelete="CASCADE"), nullable=False, index=True)
    if_name: Mapped[str] = mapped_column(String(128), nullable=False)
    old_cost: Mapped[int] = mapped_column(Integer, nullable=False)
    new_cost: Mapped[int] = mapped_column(Integer, nullable=False)
    reason: Mapped[str] = mapped_column(String(500), nullable=False)
    applied_by: Mapped[str] = mapped_column(String(64), nullable=False)
    rendered_cli: Mapped[str] = mapped_column(Text, nullable=False)
    post_check_output: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False)  # applied, rolled_back, failed
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    pre_util_in_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    pre_util_out_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    post_util_in_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    post_util_out_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    post_util_captured_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    pre_check_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    guardrail_warnings: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    rolled_back_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    interface: Mapped["OspfInterface"] = relationship(back_populates="changes")
    router: Mapped["Router"] = relationship()


class SyncJob(Base):
    __tablename__ = "sync_jobs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    job_type: Mapped[str] = mapped_column(String(32), nullable=False, default="manual_sync")  # manual_sync | auto_poll
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="queued")  # queued | running | completed | failed
    total_routers: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    completed_routers: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    current_router: Mapped[str | None] = mapped_column(String(128), nullable=True)
    error_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    summary_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    triggered_by: Mapped[str] = mapped_column(String(64), nullable=False, default="operator")
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class LinkPingSample(Base):
    __tablename__ = "link_ping_samples"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    interface_id: Mapped[int] = mapped_column(ForeignKey("ospf_interfaces.id", ondelete="CASCADE"), nullable=False, index=True)
    local_p2p_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    peer_p2p_ip: Mapped[str] = mapped_column(String(64), nullable=False)
    rtt_min_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    rtt_avg_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    rtt_max_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    packet_loss_pct: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    latency_status: Mapped[str] = mapped_column(String(16), default="unknown", nullable=False)
    ping_command: Mapped[str] = mapped_column(String(256), nullable=False)
    raw_output: Mapped[str] = mapped_column(Text, nullable=False)
    probed_by: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=False)

    interface: Mapped["OspfInterface"] = relationship(back_populates="ping_samples")

