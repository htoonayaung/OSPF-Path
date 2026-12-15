import asyncio
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import threading
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from .auth import (
    check_login_rate_limit,
    clear_login_attempts,
    create_access_token,
    hash_password,
    record_failed_login,
    require_role,
    verify_password,
)
from .config import get_settings
from .database import Base, SessionLocal, engine, get_db
from .models import LinkPair, LinkPingSample, OspfCostChange, OspfInterface, Router, SyncJob, User
from .netmiko_driver import NetmikoOspfDriver
from .notifier import send_telegram_notification
from .p2p_ping import (
    build_vendor_p2p_ping_command,
    evaluate_latency_status,
    get_ping_thresholds,
    is_valid_ipv4,
    is_valid_ipv4_or_cidr,
    simulate_vendor_p2p_ping,
)
from .pdf_export import (
    build_changes_csv,
    build_changes_pdf,
    build_full_operations_report_pdf,
    build_interfaces_csv,
    build_interfaces_pdf,
)
from .schemas import (
    AuthCredentials,
    ChangePasswordRequest,
    CostApplyRequest,
    CostPreviewRequest,
    LinkPairCreate,
    OspfInterfaceCreate,
    P2pConfigUpdate,
    P2pPingRequest,
    RollbackRequest,
    RouterCreate,
    RouterUpdate,
    RouterVaultUpdate,
    SyncRequest,
    UserCreateRequest,
    UserOut,
    UserUpdateRequest,
)
from .seed import seed_database
from .telemetry_client import TelemetryClient
from .templates_renderer import render_ospf_cost_cli
from .vault import encrypt_vault_secret, is_persistent_vault_configured

settings = get_settings()
_AUTO_POLL_STOP = threading.Event()


def _serialize_router(r: Router) -> dict:
    return {
        "id": r.id,
        "hostname": r.hostname,
        "mgmt_ip": r.mgmt_ip,
        "ssh_port": r.ssh_port,
        "vendor": r.vendor,
        "username": r.username,
        "auth_method": r.auth_method or "env",
        "secret_env_key": r.secret_env_key,
        "has_vault_secret": bool(r.encrypted_secret),
        "has_ssh_key": bool(r.encrypted_ssh_key),
        "secret_updated_at": r.secret_updated_at,
        "os_version": r.os_version,
        "is_active": r.is_active,
        "created_at": r.created_at,
    }


def _serialize_sync_job(job: SyncJob) -> dict:
    return {
        "id": job.id,
        "job_type": job.job_type,
        "status": job.status,
        "total_routers": job.total_routers,
        "completed_routers": job.completed_routers,
        "current_router": job.current_router,
        "error_count": job.error_count,
        "summary": json.loads(job.summary_json) if job.summary_json else None,
        "triggered_by": job.triggered_by,
        "started_at": job.started_at,
        "finished_at": job.finished_at,
    }


def _sync_single_router_sync(router_id: int) -> int:
    telemetry = TelemetryClient()
    with SessionLocal() as db:
        router = db.get(Router, router_id)
        if not router or not router.is_active:
            return 0
        ifaces = db.scalars(select(OspfInterface).where(OspfInterface.router_id == router_id)).all()
        now = datetime.now(timezone.utc)
        for iface in ifaces:
            util = telemetry.fetch_interface_utilization(router, iface)
            iface.util_in_pct = util.util_in_pct
            iface.util_out_pct = util.util_out_pct
            iface.last_synced_at = now
            if iface.peer_p2p_ip and is_valid_ipv4(iface.peer_p2p_ip):
                _, _, parsed_ping = simulate_vendor_p2p_ping(
                    router.vendor,
                    router.hostname,
                    iface.if_name,
                    iface.local_p2p_ip,
                    iface.peer_p2p_ip,
                    5,
                    iface.oper_status,
                    iface.rtt_avg_ms,
                    False,
                )
                l_status, _ = evaluate_latency_status(
                    parsed_ping.rtt_avg_ms, parsed_ping.packet_loss_pct, iface.oper_status
                )
                iface.rtt_min_ms = parsed_ping.rtt_min_ms
                iface.rtt_avg_ms = parsed_ping.rtt_avg_ms
                iface.rtt_max_ms = parsed_ping.rtt_max_ms
                iface.packet_loss_pct = parsed_ping.packet_loss_pct
                iface.latency_status = l_status
                iface.last_ping_at = now
        db.commit()
        return len(ifaces)


def _run_sync_job_worker(job_id: int, router_ids: list[int]) -> None:
    completed = 0
    errors = 0
    synced_interfaces = 0

    with SessionLocal() as db:
        job = db.get(SyncJob, job_id)
        if not job:
            return
        job.status = "running"
        db.commit()

    max_workers = max(1, min(settings.max_sync_workers, len(router_ids)))
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        future_map = {}
        with SessionLocal() as db:
            for rid in router_ids:
                r = db.get(Router, rid)
                future_map[pool.submit(_sync_single_router_sync, rid)] = (rid, r.hostname if r else f"router-{rid}")

        for fut in as_completed(future_map):
            _, hostname = future_map[fut]
            try:
                synced_interfaces += fut.result()
            except Exception:
                errors += 1
            completed += 1
            with SessionLocal() as db:
                job = db.get(SyncJob, job_id)
                if job:
                    job.completed_routers = completed
                    job.error_count = errors
                    job.current_router = hostname
                    db.commit()

    with SessionLocal() as db:
        job = db.get(SyncJob, job_id)
        if job:
            job.status = "failed" if (errors > 0 and errors == completed) else "completed"
            job.current_router = None
            job.finished_at = datetime.now(timezone.utc)
            job.summary_json = json.dumps(
                {
                    "synced_interfaces": synced_interfaces,
                    "telemetry_provider": settings.telemetry_provider,
                    "dry_run": settings.dry_run,
                }
            )
            db.commit()


def _auto_poll_loop() -> None:
    interval = max(30, settings.telemetry_poll_interval_seconds)
    while not _AUTO_POLL_STOP.wait(interval):
        try:
            with SessionLocal() as db:
                running = db.scalar(
                    select(SyncJob.id).where(SyncJob.status.in_(["queued", "running"])).limit(1)
                )
                if running:
                    continue
                router_ids = list(db.scalars(select(Router.id).where(Router.is_active.is_(True))).all())
                if not router_ids:
                    continue
                job = SyncJob(
                    job_type="auto_poll",
                    status="queued",
                    total_routers=len(router_ids),
                    completed_routers=0,
                    error_count=0,
                    triggered_by="scheduler",
                )
                db.add(job)
                db.commit()
                db.refresh(job)
                job_id = job.id
            _run_sync_job_worker(job_id, router_ids)
        except Exception:
            pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_database(db)
    _AUTO_POLL_STOP.clear()
    poller_thread = threading.Thread(target=_auto_poll_loop, daemon=True)
    poller_thread.start()
    yield
    _AUTO_POLL_STOP.set()


app = FastAPI(title=settings.app_name, version="2.0.0", lifespan=lifespan)

origins = [origin.strip() for origin in settings.cors_origins.split(",") if origin.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["*"],
)


def _serialize_interface(iface: OspfInterface, pair_map: dict[int, dict]) -> dict:
    return {
        "id": iface.id,
        "router_id": iface.router_id,
        "hostname": iface.router.hostname,
        "mgmt_ip": iface.router.mgmt_ip,
        "ssh_port": iface.router.ssh_port,
        "vendor": iface.router.vendor,
        "os_version": iface.router.os_version,
        "if_name": iface.if_name,
        "ospf_process_id": iface.ospf_process_id,
        "area_id": iface.area_id,
        "current_cost": iface.current_cost,
        "default_cost": iface.default_cost,
        "oper_status": iface.oper_status,
        "util_in_pct": iface.util_in_pct,
        "util_out_pct": iface.util_out_pct,
        "local_p2p_ip": iface.local_p2p_ip,
        "peer_p2p_ip": iface.peer_p2p_ip,
        "rtt_min_ms": iface.rtt_min_ms,
        "rtt_avg_ms": iface.rtt_avg_ms,
        "rtt_max_ms": iface.rtt_max_ms,
        "packet_loss_pct": iface.packet_loss_pct,
        "latency_status": iface.latency_status,
        "last_ping_at": iface.last_ping_at,
        "last_synced_at": iface.last_synced_at,
        "pair": pair_map.get(iface.id),
    }


def _serialize_change(chg: OspfCostChange) -> dict:
    return {
        "id": chg.id,
        "interface_id": chg.interface_id,
        "router_id": chg.router_id,
        "hostname": chg.router.hostname,
        "mgmt_ip": chg.router.mgmt_ip,
        "vendor": chg.router.vendor,
        "if_name": chg.if_name,
        "ospf_process_id": chg.interface.ospf_process_id,
        "area_id": chg.interface.area_id,
        "old_cost": chg.old_cost,
        "new_cost": chg.new_cost,
        "reason": chg.reason,
        "applied_by": chg.applied_by,
        "rendered_cli": chg.rendered_cli,
        "post_check_output": chg.post_check_output,
        "status": chg.status,
        "error_message": chg.error_message,
        "pre_util_in_pct": chg.pre_util_in_pct,
        "pre_util_out_pct": chg.pre_util_out_pct,
        "post_util_in_pct": chg.post_util_in_pct,
        "post_util_out_pct": chg.post_util_out_pct,
        "post_util_captured_at": chg.post_util_captured_at,
        "pre_check_summary": chg.pre_check_summary,
        "guardrail_warnings": chg.guardrail_warnings,
        "created_at": chg.created_at,
        "rolled_back_at": chg.rolled_back_at,
    }


@app.get("/api/health")
def health_check():
    return {
        "status": "ok",
        "dry_run": settings.dry_run,
        "telemetry_provider": settings.telemetry_provider,
        "poll_interval_seconds": settings.telemetry_poll_interval_seconds,
        "vault_persistent_key": is_persistent_vault_configured(),
        "commit_confirmed_enabled": settings.enable_commit_confirmed,
        "telegram_enabled": bool(settings.telegram_bot_token and settings.telegram_chat_id),
        "phase": 2,
    }


# ---------------- Auth & Users ----------------

@app.get("/api/auth/status")
def auth_status(db: Session = Depends(get_db)):
    user_count = db.scalar(select(func.count(User.id))) or 0
    return {"needs_bootstrap": user_count == 0, "dry_run": settings.dry_run}


@app.post("/api/auth/bootstrap", status_code=201)
def bootstrap_admin(payload: AuthCredentials, db: Session = Depends(get_db)):
    user_count = db.scalar(select(func.count(User.id))) or 0
    if user_count > 0:
        raise HTTPException(status_code=409, detail="Initial admin account already exists")

    admin_user = User(
        username=payload.username,
        password_hash=hash_password(payload.password),
        role="admin",
        is_active=True,
    )
    db.add(admin_user)
    db.commit()
    db.refresh(admin_user)
    return {
        "access_token": create_access_token(admin_user),
        "token_type": "bearer",
        "user": UserOut.model_validate(admin_user),
    }


@app.post("/api/auth/login")
def login(payload: AuthCredentials, request: Request, response: Response, db: Session = Depends(get_db)):
    client_ip = request.client.host if request.client else "unknown"
    rl_key = f"{client_ip}:{payload.username.lower()}"
    allowed, retry_after = check_login_rate_limit(rl_key)
    if not allowed:
        response.headers["Retry-After"] = str(retry_after)
        raise HTTPException(
            status_code=429,
            detail=f"Too many failed login attempts. Try again in {retry_after} seconds.",
        )

    user = db.scalar(select(User).where(func.lower(User.username) == payload.username.lower()))
    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        record_failed_login(rl_key)
        raise HTTPException(status_code=401, detail="Invalid username or password")

    clear_login_attempts(rl_key)
    return {
        "access_token": create_access_token(user),
        "token_type": "bearer",
        "user": UserOut.model_validate(user),
    }


@app.post("/api/auth/change-password")
def change_password(
    payload: ChangePasswordRequest,
    db: Session = Depends(get_db),
    user: User = Depends(require_role("viewer")),
):
    if payload.current_password == payload.new_password:
        raise HTTPException(status_code=422, detail="New password must be different from current password")
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(status_code=401, detail="Current password is incorrect")
    user.password_hash = hash_password(payload.new_password)
    db.commit()
    return {"updated": True, "message": "Password updated successfully."}


@app.get("/api/auth/me", response_model=UserOut)
def get_me(user: User = Depends(require_role("viewer"))):
    return user


@app.get("/api/users")
def list_users(db: Session = Depends(get_db), _admin: User = Depends(require_role("admin"))):
    users = db.scalars(select(User).order_by(User.id.asc())).all()
    return {"users": [UserOut.model_validate(u) for u in users]}


@app.post("/api/users", status_code=201, response_model=UserOut)
def create_user(
    payload: UserCreateRequest,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    exists = db.scalar(select(User).where(func.lower(User.username) == payload.username.lower()))
    if exists:
        raise HTTPException(status_code=409, detail="Username already exists")
    user = User(
        username=payload.username,
        password_hash=hash_password(payload.password),
        role=payload.role,
        is_active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


@app.patch("/api/users/{user_id}", response_model=UserOut)
def update_user(
    user_id: int,
    payload: UserUpdateRequest,
    db: Session = Depends(get_db),
    admin: User = Depends(require_role("admin")),
):
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    if payload.role is not None:
        target.role = payload.role
    if payload.is_active is not None:
        if target.id == admin.id and not payload.is_active:
            raise HTTPException(status_code=400, detail="Cannot disable your own active account")
        target.is_active = payload.is_active
    db.commit()
    db.refresh(target)
    return target


# ---------------- Routers CRUD, Vault, SSH Test, Discovery & Import ----------------

@app.get("/api/routers")
def get_routers(db: Session = Depends(get_db), _user: User = Depends(require_role("viewer"))):
    routers = db.scalars(select(Router).order_by(Router.hostname.asc())).all()
    return {"routers": [_serialize_router(r) for r in routers], "dry_run": settings.dry_run}


@app.post("/api/routers", status_code=201)
def create_router(
    payload: RouterCreate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    if db.scalar(select(Router).where(Router.hostname == payload.hostname)):
        raise HTTPException(status_code=409, detail="Hostname already exists")

    now = datetime.now(timezone.utc)
    enc_secret = None
    enc_key = None
    updated_at = None
    if payload.auth_method == "vault":
        if not payload.vault_secret and not payload.vault_ssh_key:
            raise HTTPException(status_code=422, detail="Provide a Vault SSH password or private key")
        if payload.vault_secret:
            enc_secret = encrypt_vault_secret(payload.vault_secret)
        if payload.vault_ssh_key and payload.vault_ssh_key.strip():
            enc_key = encrypt_vault_secret(payload.vault_ssh_key.strip())
        updated_at = now

    router = Router(
        hostname=payload.hostname,
        mgmt_ip=payload.mgmt_ip,
        ssh_port=payload.ssh_port,
        vendor=payload.vendor,
        username=payload.username,
        auth_method=payload.auth_method,
        secret_env_key=payload.secret_env_key or "VAULT_MANAGED",
        encrypted_secret=enc_secret,
        encrypted_ssh_key=enc_key,
        secret_updated_at=updated_at,
        os_version=payload.os_version,
        is_active=True,
    )
    db.add(router)
    db.commit()
    db.refresh(router)
    return _serialize_router(router)


@app.put("/api/routers/{router_id}")
def update_router(
    router_id: int,
    payload: RouterUpdate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    router = db.get(Router, router_id)
    if not router:
        raise HTTPException(status_code=404, detail="Router not found")
    data = payload.model_dump(exclude_unset=True)
    vault_secret = data.pop("vault_secret", None)
    vault_ssh_key = data.pop("vault_ssh_key", None)
    for field, val in data.items():
        setattr(router, field, val)
    now = datetime.now(timezone.utc)
    if vault_secret:
        router.encrypted_secret = encrypt_vault_secret(vault_secret)
        router.secret_updated_at = now
    if vault_ssh_key and vault_ssh_key.strip():
        router.encrypted_ssh_key = encrypt_vault_secret(vault_ssh_key.strip())
        router.secret_updated_at = now
    db.commit()
    db.refresh(router)
    return _serialize_router(router)


@app.post("/api/routers/{router_id}/vault")
def update_router_vault(
    router_id: int,
    payload: RouterVaultUpdate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    router = db.get(Router, router_id)
    if not router:
        raise HTTPException(status_code=404, detail="Router not found")
    if not payload.vault_secret and not (payload.vault_ssh_key and payload.vault_ssh_key.strip()):
        raise HTTPException(status_code=422, detail="Provide a password or SSH private key for Vault storage")
    now = datetime.now(timezone.utc)
    if payload.vault_secret:
        router.encrypted_secret = encrypt_vault_secret(payload.vault_secret)
    if payload.vault_ssh_key and payload.vault_ssh_key.strip():
        router.encrypted_ssh_key = encrypt_vault_secret(payload.vault_ssh_key.strip())
    router.auth_method = "vault"
    router.secret_updated_at = now
    db.commit()
    db.refresh(router)
    return _serialize_router(router)


@app.delete("/api/routers/{router_id}")
def delete_router(
    router_id: int,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    router = db.get(Router, router_id)
    if not router:
        raise HTTPException(status_code=404, detail="Router not found")
    db.delete(router)
    db.commit()
    return {"deleted": True, "id": router_id}


@app.post("/api/routers/{router_id}/test-ssh")
def test_router_ssh(
    router_id: int,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    router = db.get(Router, router_id)
    if not router:
        raise HTTPException(status_code=404, detail="Router not found")
    driver = NetmikoOspfDriver(dry_run=settings.dry_run)
    try:
        return driver.test_ssh_reachability(router)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.post("/api/routers/{router_id}/discover")
def discover_router_ospf(
    router_id: int,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    router = db.get(Router, router_id)
    if not router:
        raise HTTPException(status_code=404, detail="Router not found")

    driver = NetmikoOspfDriver(dry_run=settings.dry_run)
    discovered = driver.discover_ospf_interfaces(router)
    now = datetime.now(timezone.utc)
    added = 0

    for item in discovered:
        exists = db.scalar(
            select(OspfInterface).where(
                OspfInterface.router_id == router.id,
                OspfInterface.if_name == item.if_name,
            )
        )
        if not exists:
            db.add(
                OspfInterface(
                    router_id=router.id,
                    if_name=item.if_name,
                    ospf_process_id=item.ospf_process_id,
                    area_id=item.area_id,
                    current_cost=item.current_cost,
                    default_cost=item.current_cost,
                    oper_status=item.oper_status,
                    last_synced_at=now,
                )
            )
            added += 1
        else:
            exists.current_cost = item.current_cost
            exists.oper_status = item.oper_status
            exists.last_synced_at = now

    db.commit()
    return {"router_id": router.id, "hostname": router.hostname, "discovered_new": added, "dry_run": settings.dry_run}


@app.get("/api/routers/{router_id}/neighbors")
def get_router_neighbors(
    router_id: int,
    db: Session = Depends(get_db),
    _user: User = Depends(require_role("viewer")),
):
    router = db.get(Router, router_id)
    if not router:
        raise HTTPException(status_code=404, detail="Router not found")
    ifaces = db.scalars(select(OspfInterface).where(OspfInterface.router_id == router.id)).all()
    driver = NetmikoOspfDriver(dry_run=settings.dry_run)
    cmd, neighbors = driver.get_ospf_neighbors(router, ifaces)
    return {"router_id": router.id, "hostname": router.hostname, "command": cmd, "dry_run": settings.dry_run, "neighbors": neighbors}


@app.post("/api/routers/import", status_code=201)
def import_routers(
    payload: dict,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    items = payload.get("routers")
    if not isinstance(items, list) or not items:
        raise HTTPException(status_code=422, detail="Provide a non-empty routers list")

    now = datetime.now(timezone.utc)
    imported_routers = 0
    imported_interfaces = 0

    for item in items:
        hostname = str(item.get("hostname", "")).strip()
        if not hostname:
            continue
        router = db.scalar(select(Router).where(Router.hostname == hostname))
        if not router:
            auth_method = "vault" if item.get("vault_secret") else str(item.get("auth_method", "env"))
            enc_secret = encrypt_vault_secret(str(item["vault_secret"])) if item.get("vault_secret") else None
            router = Router(
                hostname=hostname,
                mgmt_ip=str(item.get("mgmt_ip", "")).strip(),
                ssh_port=int(item.get("ssh_port", 22)),
                vendor=str(item.get("vendor", "cisco_xe")),
                username=str(item.get("username", "netops_svc")),
                auth_method=auth_method,
                secret_env_key=str(item.get("secret_env_key", "ROUTER_PASS_IMPORTED")),
                encrypted_secret=enc_secret,
                secret_updated_at=now if enc_secret else None,
                os_version=str(item.get("os_version", "Unknown")),
                is_active=True,
                created_at=now,
            )
            db.add(router)
            db.flush()
            imported_routers += 1

        for iface in item.get("interfaces", []):
            if_name = str(iface.get("if_name", "")).strip()
            if not if_name:
                continue
            exists_if = db.scalar(
                select(OspfInterface).where(
                    OspfInterface.router_id == router.id,
                    OspfInterface.if_name == if_name,
                )
            )
            if not exists_if:
                cost = max(1, min(65535, int(iface.get("current_cost", 100))))
                db.add(
                    OspfInterface(
                        router_id=router.id,
                        if_name=if_name,
                        ospf_process_id=str(iface.get("ospf_process_id", "1")),
                        area_id=str(iface.get("area_id", "0.0.0.0")),
                        current_cost=cost,
                        default_cost=cost,
                        oper_status="up",
                        last_synced_at=now,
                    )
                )
                imported_interfaces += 1

    db.commit()
    return {"imported_routers": imported_routers, "imported_interfaces": imported_interfaces}


# ---------------- Link Pairs ----------------

@app.get("/api/link-pairs")
def get_link_pairs(db: Session = Depends(get_db), _user: User = Depends(require_role("viewer"))):
    pairs = db.scalars(
        select(LinkPair)
        .options(
            joinedload(LinkPair.a_interface).joinedload(OspfInterface.router),
            joinedload(LinkPair.b_interface).joinedload(OspfInterface.router),
        )
        .order_by(LinkPair.name.asc())
    ).all()
    return {
        "pairs": [
            {
                "id": p.id,
                "name": p.name,
                "a_interface_id": p.a_interface_id,
                "b_interface_id": p.b_interface_id,
                "a_hostname": p.a_interface.router.hostname,
                "a_if_name": p.a_interface.if_name,
                "a_vendor": p.a_interface.router.vendor,
                "a_current_cost": p.a_interface.current_cost,
                "b_hostname": p.b_interface.router.hostname,
                "b_if_name": p.b_interface.if_name,
                "b_vendor": p.b_interface.router.vendor,
                "b_current_cost": p.b_interface.current_cost,
                "created_at": p.created_at,
            }
            for p in pairs
        ]
    }


@app.post("/api/link-pairs", status_code=201)
def create_link_pair(
    payload: LinkPairCreate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    if payload.a_interface_id == payload.b_interface_id:
        raise HTTPException(status_code=422, detail="A-End and B-End must be distinct interfaces")
    if not db.get(OspfInterface, payload.a_interface_id) or not db.get(OspfInterface, payload.b_interface_id):
        raise HTTPException(status_code=404, detail="One or both interfaces do not exist")
    if db.scalar(select(LinkPair).where(LinkPair.name == payload.name)):
        raise HTTPException(status_code=409, detail="Pair name already exists")
    pair = LinkPair(**payload.model_dump())
    db.add(pair)
    db.commit()
    db.refresh(pair)
    return {"id": pair.id, "name": pair.name, "a_interface_id": pair.a_interface_id, "b_interface_id": pair.b_interface_id}


@app.delete("/api/link-pairs/{pair_id}")
def delete_link_pair(
    pair_id: int,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    pair = db.get(LinkPair, pair_id)
    if not pair:
        raise HTTPException(status_code=404, detail="Link pair not found")
    db.delete(pair)
    db.commit()
    return {"deleted": True, "id": pair_id}


# ---------------- OSPF Interfaces, Async Sync Jobs, Preview, Apply & Rollback ----------------

@app.get("/api/ospf/interfaces")
def list_ospf_interfaces(
    search: str | None = Query(default=None),
    router_id: int | None = Query(default=None, gt=0),
    area_id: str | None = Query(default=None),
    vendor: str | None = Query(default=None),
    db: Session = Depends(get_db),
    _user: User = Depends(require_role("viewer")),
):
    stmt = select(OspfInterface).options(joinedload(OspfInterface.router)).join(Router)
    if router_id:
        stmt = stmt.where(OspfInterface.router_id == router_id)
    if area_id:
        stmt = stmt.where(OspfInterface.area_id == area_id)
    if vendor:
        stmt = stmt.where(Router.vendor == vendor)

    rows = db.scalars(stmt.order_by(Router.hostname.asc(), OspfInterface.if_name.asc())).all()
    if search:
        q = search.lower().strip()
        rows = [
            r for r in rows
            if q in r.router.hostname.lower() or q in r.if_name.lower() or q in r.area_id.lower() or q in r.router.mgmt_ip.lower()
        ]

    pairs = db.scalars(
        select(LinkPair).options(
            joinedload(LinkPair.a_interface).joinedload(OspfInterface.router),
            joinedload(LinkPair.b_interface).joinedload(OspfInterface.router),
        )
    ).all()
    pair_map: dict[int, dict] = {}
    for p in pairs:
        pair_map[p.a_interface_id] = {
            "pair_id": p.id,
            "pair_name": p.name,
            "peer_interface_id": p.b_interface_id,
            "peer_label": f"{p.b_interface.router.hostname} · {p.b_interface.if_name}",
        }
        pair_map[p.b_interface_id] = {
            "pair_id": p.id,
            "pair_name": p.name,
            "peer_interface_id": p.a_interface_id,
            "peer_label": f"{p.a_interface.router.hostname} · {p.a_interface.if_name}",
        }

    serialized = [_serialize_interface(r, pair_map) for r in rows]
    return {
        "interfaces": serialized,
        "total": len(serialized),
        "dry_run": settings.dry_run,
        "ping_thresholds": get_ping_thresholds(),
    }


@app.post("/api/ospf/interfaces", status_code=201)
def create_ospf_interface(
    payload: OspfInterfaceCreate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    router = db.get(Router, payload.router_id)
    if not router:
        raise HTTPException(status_code=404, detail="Target router not found")
    if payload.local_p2p_ip and not is_valid_ipv4_or_cidr(payload.local_p2p_ip):
        raise HTTPException(status_code=422, detail="local_p2p_ip must be valid IPv4 or CIDR")
    if payload.peer_p2p_ip and not is_valid_ipv4(payload.peer_p2p_ip):
        raise HTTPException(status_code=422, detail="peer_p2p_ip must be valid IPv4")

    existing = db.scalar(
        select(OspfInterface).where(
            OspfInterface.router_id == payload.router_id,
            OspfInterface.if_name == payload.if_name.strip(),
        )
    )
    if existing:
        raise HTTPException(status_code=409, detail="Interface already exists on this router")

    iface = OspfInterface(
        router_id=payload.router_id,
        if_name=payload.if_name.strip(),
        ospf_process_id=payload.ospf_process_id.strip() or "1",
        area_id=payload.area_id.strip() or "0.0.0.0",
        current_cost=payload.current_cost,
        default_cost=payload.current_cost,
        oper_status=payload.oper_status,
        util_in_pct=0.0,
        util_out_pct=0.0,
        local_p2p_ip=payload.local_p2p_ip.strip() if payload.local_p2p_ip else None,
        peer_p2p_ip=payload.peer_p2p_ip.strip() if payload.peer_p2p_ip else None,
        latency_status="unknown",
        last_synced_at=datetime.now(timezone.utc),
    )
    db.add(iface)
    db.commit()
    db.refresh(iface)
    iface = db.scalar(
        select(OspfInterface).options(joinedload(OspfInterface.router)).where(OspfInterface.id == iface.id)
    )
    return _serialize_interface(iface, {})


@app.patch("/api/ospf/interfaces/{interface_id}/p2p")
def update_interface_p2p(
    interface_id: int,
    payload: P2pConfigUpdate,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    iface = db.scalar(
        select(OspfInterface).options(joinedload(OspfInterface.router)).where(OspfInterface.id == interface_id)
    )
    if not iface:
        raise HTTPException(status_code=404, detail="OSPF interface not found")
    local_ip = payload.local_p2p_ip.strip() if payload.local_p2p_ip and payload.local_p2p_ip.strip() else None
    peer_ip = payload.peer_p2p_ip.strip() if payload.peer_p2p_ip and payload.peer_p2p_ip.strip() else None
    if local_ip and not is_valid_ipv4_or_cidr(local_ip):
        raise HTTPException(status_code=422, detail="local_p2p_ip must be a valid IPv4/CIDR address")
    if peer_ip and not is_valid_ipv4(peer_ip):
        raise HTTPException(status_code=422, detail="peer_p2p_ip must be a valid IPv4 address")
    iface.local_p2p_ip = local_ip
    iface.peer_p2p_ip = peer_ip
    db.commit()
    db.refresh(iface)
    return {"interface": _serialize_interface(iface, {})}


def _execute_interface_ping(
    db: Session,
    iface: OspfInterface,
    probed_by: str,
    count: int = 5,
    force_degraded: bool = False,
) -> dict:
    if not iface.peer_p2p_ip or not is_valid_ipv4(iface.peer_p2p_ip):
        raise HTTPException(status_code=422, detail="Configure a valid /30 peer IP before running P2P ping.")

    cmd, raw_output, parsed = simulate_vendor_p2p_ping(
        iface.router.vendor,
        iface.router.hostname,
        iface.if_name,
        iface.local_p2p_ip,
        iface.peer_p2p_ip,
        count,
        iface.oper_status,
        iface.rtt_avg_ms,
        settings.dry_run and force_degraded,
    )
    l_status, alert_msg = evaluate_latency_status(parsed.rtt_avg_ms, parsed.packet_loss_pct, iface.oper_status)
    now = datetime.now(timezone.utc)

    iface.rtt_min_ms = parsed.rtt_min_ms
    iface.rtt_avg_ms = parsed.rtt_avg_ms
    iface.rtt_max_ms = parsed.rtt_max_ms
    iface.packet_loss_pct = parsed.packet_loss_pct
    iface.latency_status = l_status
    iface.last_ping_at = now

    sample = LinkPingSample(
        interface_id=iface.id,
        local_p2p_ip=iface.local_p2p_ip,
        peer_p2p_ip=iface.peer_p2p_ip,
        rtt_min_ms=parsed.rtt_min_ms,
        rtt_avg_ms=parsed.rtt_avg_ms,
        rtt_max_ms=parsed.rtt_max_ms,
        packet_loss_pct=parsed.packet_loss_pct,
        latency_status=l_status,
        ping_command=cmd,
        raw_output=raw_output,
        probed_by=probed_by,
        created_at=now,
    )
    db.add(sample)
    db.commit()
    db.refresh(sample)

    if alert_msg:
        send_telegram_notification(
            f"[OSPF P2P /30 ALERT] {iface.router.hostname} {iface.if_name} ({iface.peer_p2p_ip}): {alert_msg}"
        )

    return {
        "id": sample.id,
        "command": cmd,
        "raw_output": raw_output,
        "rtt_min_ms": parsed.rtt_min_ms,
        "rtt_avg_ms": parsed.rtt_avg_ms,
        "rtt_max_ms": parsed.rtt_max_ms,
        "packet_loss_pct": parsed.packet_loss_pct,
        "latency_status": l_status,
        "alert_message": alert_msg,
        "created_at": now,
    }


@app.post("/api/ospf/interfaces/{interface_id}/ping")
def ping_ospf_interface_p2p(
    interface_id: int,
    payload: P2pPingRequest | None = None,
    db: Session = Depends(get_db),
    op: User = Depends(require_role("operator")),
):
    iface = db.scalar(
        select(OspfInterface).options(joinedload(OspfInterface.router)).where(OspfInterface.id == interface_id)
    )
    if not iface:
        raise HTTPException(status_code=404, detail="OSPF interface not found")

    cnt = payload.count if payload else 5
    force_deg = payload.simulate_degraded if payload else False
    probe = _execute_interface_ping(db, iface, op.username, cnt, force_deg)
    return {
        "interface": _serialize_interface(iface, {}),
        "probe": probe,
        "thresholds": get_ping_thresholds(),
        "dry_run": settings.dry_run,
    }


@app.get("/api/ospf/interfaces/{interface_id}/ping-history")
def get_interface_ping_history(
    interface_id: int,
    db: Session = Depends(get_db),
    _user: User = Depends(require_role("viewer")),
):
    iface = db.scalar(
        select(OspfInterface).options(joinedload(OspfInterface.router)).where(OspfInterface.id == interface_id)
    )
    if not iface:
        raise HTTPException(status_code=404, detail="OSPF interface not found")
    samples = db.scalars(
        select(LinkPingSample)
        .where(LinkPingSample.interface_id == interface_id)
        .order_by(LinkPingSample.id.desc())
        .limit(20)
    ).all()
    rec_cmd = (
        build_vendor_p2p_ping_command(
            iface.router.vendor, iface.if_name, iface.local_p2p_ip, iface.peer_p2p_ip, 5
        )
        if iface.peer_p2p_ip
        else None
    )
    return {
        "interface_id": interface_id,
        "local_p2p_ip": iface.local_p2p_ip,
        "peer_p2p_ip": iface.peer_p2p_ip,
        "recommended_command": rec_cmd,
        "thresholds": get_ping_thresholds(),
        "samples": [
            {
                "id": s.id,
                "interface_id": s.interface_id,
                "local_p2p_ip": s.local_p2p_ip,
                "peer_p2p_ip": s.peer_p2p_ip,
                "rtt_min_ms": s.rtt_min_ms,
                "rtt_avg_ms": s.rtt_avg_ms,
                "rtt_max_ms": s.rtt_max_ms,
                "packet_loss_pct": s.packet_loss_pct,
                "latency_status": s.latency_status,
                "ping_command": s.ping_command,
                "raw_output": s.raw_output,
                "probed_by": s.probed_by,
                "created_at": s.created_at,
            }
            for s in samples
        ],
    }


@app.post("/api/ospf/ping/sweep")
def ping_sweep_p2p(
    payload: SyncRequest | None = None,
    db: Session = Depends(get_db),
    op: User = Depends(require_role("operator")),
):
    stmt = select(OspfInterface).options(joinedload(OspfInterface.router))
    if payload and payload.router_id:
        stmt = stmt.where(OspfInterface.router_id == payload.router_id)
    targets = [i for i in db.scalars(stmt).all() if i.peer_p2p_ip and is_valid_ipv4(i.peer_p2p_ip)]
    if not targets:
        raise HTTPException(status_code=404, detail="No interfaces with configured /30 peer IPs found")

    degraded_count = 0
    critical_count = 0
    alerts = []
    for iface in targets:
        probe = _execute_interface_ping(db, iface, op.username, 5, False)
        if probe["latency_status"] == "degraded":
            degraded_count += 1
        if probe["latency_status"] in ("critical", "down"):
            critical_count += 1
        if probe["alert_message"]:
            alerts.append(
                {
                    "interface_id": iface.id,
                    "hostname": iface.router.hostname,
                    "if_name": iface.if_name,
                    "status": probe["latency_status"],
                    "message": probe["alert_message"],
                }
            )
    return {
        "probed_count": len(targets),
        "degraded_count": degraded_count,
        "critical_count": critical_count,
        "alerts": alerts,
        "dry_run": settings.dry_run,
    }


@app.get("/api/ospf/interfaces/export")
def export_ospf_interfaces(
    format: str = Query(default="csv"),
    search: str | None = Query(default=None),
    router_id: int | None = Query(default=None, gt=0),
    area_id: str | None = Query(default=None),
    vendor: str | None = Query(default=None),
    high_util: bool = Query(default=False),
    modified_only: bool = Query(default=False),
    latency_alert: bool = Query(default=False),
    db: Session = Depends(get_db),
    _user: User = Depends(require_role("viewer")),
):
    stmt = select(OspfInterface).options(joinedload(OspfInterface.router)).join(Router)
    if router_id:
        stmt = stmt.where(OspfInterface.router_id == router_id)
    if area_id:
        stmt = stmt.where(OspfInterface.area_id == area_id)
    if vendor:
        stmt = stmt.where(Router.vendor == vendor)
    rows = db.scalars(stmt.order_by(Router.hostname.asc(), OspfInterface.if_name.asc())).all()
    if search:
        q = search.lower().strip()
        rows = [
            r
            for r in rows
            if q in r.router.hostname.lower()
            or q in r.if_name.lower()
            or q in r.area_id.lower()
            or q in r.router.mgmt_ip.lower()
        ]
    if high_util:
        rows = [r for r in rows if max(r.util_in_pct, r.util_out_pct) >= 75.0]
    if modified_only:
        rows = [r for r in rows if r.current_cost != r.default_cost]
    if latency_alert:
        rows = [r for r in rows if (r.latency_status or "unknown") in ("degraded", "critical", "down")]

    pair_name_by_if_id: dict[int, str] = {}
    for p in db.scalars(select(LinkPair)).all():
        pair_name_by_if_id[p.a_interface_id] = p.name
        pair_name_by_if_id[p.b_interface_id] = p.name

    if format.lower() == "pdf":
        pdf_bytes = build_interfaces_pdf(rows, pair_name_by_if_id)
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": 'attachment; filename="ospf-interface-metrics.pdf"'},
        )

    csv_text = build_interfaces_csv(rows, pair_name_by_if_id)
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="ospf-interface-metrics.csv"'},
    )


@app.delete("/api/ospf/interfaces/{interface_id}")
def delete_ospf_interface(
    interface_id: int,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_role("admin")),
):
    iface = db.get(OspfInterface, interface_id)
    if not iface:
        raise HTTPException(status_code=404, detail="OSPF interface not found")
    db.delete(iface)
    db.commit()
    return {"deleted": True, "id": interface_id}


@app.post("/api/ospf/sync/jobs", status_code=202)
def create_sync_job(
    payload: SyncRequest | None = None,
    db: Session = Depends(get_db),
    op: User = Depends(require_role("operator")),
):
    router_id = payload.router_id if payload else None
    stmt = select(Router.id).where(Router.is_active.is_(True))
    if router_id:
        stmt = stmt.where(Router.id == router_id)
    router_ids = list(db.scalars(stmt).all())
    if not router_ids:
        raise HTTPException(status_code=404, detail="No active routers found to sync")

    job = SyncJob(
        job_type="manual_sync",
        status="queued",
        total_routers=len(router_ids),
        completed_routers=0,
        error_count=0,
        triggered_by=op.username,
    )
    db.add(job)
    db.commit()
    db.refresh(job)
    threading.Thread(target=_run_sync_job_worker, args=(job.id, router_ids), daemon=True).start()
    return _serialize_sync_job(job)


@app.get("/api/ospf/sync/jobs/latest")
def get_latest_sync_job(db: Session = Depends(get_db), _user: User = Depends(require_role("viewer"))):
    job = db.scalar(select(SyncJob).order_by(SyncJob.id.desc()).limit(1))
    return {"job": _serialize_sync_job(job) if job else None}


@app.get("/api/ospf/sync/jobs/{job_id}")
def get_sync_job(job_id: int, db: Session = Depends(get_db), _user: User = Depends(require_role("viewer"))):
    job = db.get(SyncJob, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Sync job not found")
    return _serialize_sync_job(job)


@app.post("/api/ospf/sync")
def sync_ospf(
    payload: SyncRequest | None = None,
    db: Session = Depends(get_db),
    _op: User = Depends(require_role("operator")),
):
    router_id = payload.router_id if payload else None
    stmt = select(OspfInterface).options(joinedload(OspfInterface.router)).join(Router).where(Router.is_active.is_(True))
    if router_id:
        stmt = stmt.where(OspfInterface.router_id == router_id)
    rows = db.scalars(stmt).all()
    if not rows:
        raise HTTPException(status_code=404, detail="No active OSPF interfaces found to sync")

    telemetry = TelemetryClient()
    now = datetime.now(timezone.utc)
    for iface in rows:
        util = telemetry.fetch_interface_utilization(iface.router, iface)
        iface.util_in_pct = util.util_in_pct
        iface.util_out_pct = util.util_out_pct
        iface.last_synced_at = now
    db.commit()
    return {"synced_count": len(rows), "synced_at": now, "telemetry_provider": settings.telemetry_provider, "dry_run": settings.dry_run}


def _find_peer_interface(db: Session, interface_id: int) -> tuple[LinkPair | None, OspfInterface | None]:
    pair = db.scalar(
        select(LinkPair).where(
            or_(LinkPair.a_interface_id == interface_id, LinkPair.b_interface_id == interface_id)
        )
    )
    if not pair:
        return None, None
    peer_id = pair.b_interface_id if pair.a_interface_id == interface_id else pair.a_interface_id
    peer = db.scalar(
        select(OspfInterface).options(joinedload(OspfInterface.router)).where(OspfInterface.id == peer_id)
    )
    return pair, peer


def _evaluate_pre_checks(db: Session, iface: OspfInterface, new_cost: int, commit_mode: str) -> dict:
    driver = NetmikoOspfDriver(dry_run=settings.dry_run)
    neighbor_ok, neighbor_state = driver.verify_neighbor_full(iface.router, iface)

    alt_count = db.scalar(
        select(func.count(OspfInterface.id)).where(
            OspfInterface.router_id == iface.router_id,
            OspfInterface.id != iface.id,
            OspfInterface.oper_status == "up",
        )
    ) or 0
    has_backup = alt_count > 0
    is_drain = new_cost == 65535
    drain_warning = None
    if is_drain:
        drain_warning = (
            f"Link drain (cost 65535) will shift traffic onto {alt_count} alternate active OSPF interface(s) on {iface.router.hostname}."
            if has_backup
            else f"CRITICAL: Cost 65535 drain requested, and NO alternate active OSPF interface exists on {iface.router.hostname}. Acknowledge drain risk to proceed."
        )

    return {
        "neighbor_state": neighbor_state,
        "neighbor_ok": neighbor_ok,
        "alternate_paths_count": alt_count,
        "has_backup_path": has_backup,
        "is_drain_cost": is_drain,
        "drain_warning": drain_warning,
        "commit_confirmed_mode": commit_mode,
    }


@app.post("/api/ospf/cost/preview")
def preview_ospf_cost(
    payload: CostPreviewRequest,
    db: Session = Depends(get_db),
    _op: User = Depends(require_role("operator")),
):
    iface = db.scalar(
        select(OspfInterface).options(joinedload(OspfInterface.router)).where(OspfInterface.id == payload.interface_id)
    )
    if not iface:
        raise HTTPException(status_code=404, detail="OSPF interface not found")

    commands, rendered_cli, post_check, commit_mode = render_ospf_cost_cli(
        vendor=iface.router.vendor,
        if_name=iface.if_name,
        ospf_process_id=iface.ospf_process_id,
        area_id=iface.area_id,
        new_cost=payload.new_cost,
        save_config=payload.save_config,
    )
    pre_checks = _evaluate_pre_checks(db, iface, payload.new_cost, commit_mode)

    peer_preview = None
    if payload.apply_to_pair:
        pair, peer = _find_peer_interface(db, iface.id)
        if pair and peer:
            _, peer_cli, peer_post, peer_commit_mode = render_ospf_cost_cli(
                vendor=peer.router.vendor,
                if_name=peer.if_name,
                ospf_process_id=peer.ospf_process_id,
                area_id=peer.area_id,
                new_cost=payload.new_cost,
                save_config=payload.save_config,
            )
            peer_preview = {
                "pair_name": pair.name,
                "interface_id": peer.id,
                "hostname": peer.router.hostname,
                "vendor": peer.router.vendor,
                "if_name": peer.if_name,
                "old_cost": peer.current_cost,
                "new_cost": payload.new_cost,
                "rendered_cli": peer_cli,
                "post_check_command": peer_post,
                "pre_checks": _evaluate_pre_checks(db, peer, payload.new_cost, peer_commit_mode),
            }

    return {
        "interface_id": iface.id,
        "router_id": iface.router_id,
        "hostname": iface.router.hostname,
        "mgmt_ip": iface.router.mgmt_ip,
        "vendor": iface.router.vendor,
        "if_name": iface.if_name,
        "ospf_process_id": iface.ospf_process_id,
        "area_id": iface.area_id,
        "old_cost": iface.current_cost,
        "new_cost": payload.new_cost,
        "save_config": payload.save_config,
        "cli_commands": commands,
        "rendered_cli": rendered_cli,
        "post_check_command": post_check,
        "pre_checks": pre_checks,
        "peer_preview": peer_preview,
        "dry_run": settings.dry_run,
    }


def _apply_one_side(
    db: Session,
    driver: NetmikoOspfDriver,
    iface: OspfInterface,
    new_cost: int,
    reason: str,
    operator_name: str,
    save_config: bool,
    pre_check_summary: str,
    guardrail_warnings: str | None,
) -> tuple[OspfCostChange, str, str]:
    old_cost = iface.current_cost
    commands, rendered_cli, post_check_cmd, _ = render_ospf_cost_cli(
        vendor=iface.router.vendor,
        if_name=iface.if_name,
        ospf_process_id=iface.ospf_process_id,
        area_id=iface.area_id,
        new_cost=new_cost,
        save_config=save_config,
    )
    rb_cmds, _, _, _ = render_ospf_cost_cli(
        vendor=iface.router.vendor,
        if_name=iface.if_name,
        ospf_process_id=iface.ospf_process_id,
        area_id=iface.area_id,
        new_cost=old_cost,
        save_config=save_config,
    )

    pre_in = iface.util_in_pct
    pre_out = iface.util_out_pct

    change = OspfCostChange(
        interface_id=iface.id,
        router_id=iface.router_id,
        if_name=iface.if_name,
        old_cost=old_cost,
        new_cost=new_cost,
        reason=reason,
        applied_by=operator_name,
        rendered_cli=rendered_cli,
        status="failed",
        pre_util_in_pct=pre_in,
        pre_util_out_pct=pre_out,
        pre_check_summary=pre_check_summary,
        guardrail_warnings=guardrail_warnings,
    )
    db.add(change)
    db.flush()

    res = driver.push_ospf_cost_and_verify(
        router=iface.router,
        iface=iface,
        commands=commands,
        post_check_command=post_check_cmd,
        expected_cost=new_cost,
        save_config=save_config,
        rollback_commands=rb_cmds,
    )
    if not res.success:
        change.status = "rolled_back" if res.auto_rolled_back else "failed"
        change.post_check_output = res.post_check_output or None
        change.error_message = res.error_message
        if res.auto_rolled_back:
            change.rolled_back_at = datetime.now(timezone.utc)
        db.commit()
        raise HTTPException(status_code=502, detail=res.error_message or "Cost push failed")

    now = datetime.now(timezone.utc)
    if settings.dry_run:
        ratio = old_cost / new_cost
        post_in = 0.0 if iface.oper_status == "down" else min(96.0, max(4.0, round(pre_in * (ratio ** 0.35), 1)))
        post_out = 0.0 if iface.oper_status == "down" else min(96.0, max(4.0, round(pre_out * (ratio ** 0.35), 1)))
    else:
        util = TelemetryClient().fetch_interface_utilization(iface.router, iface)
        post_in = util.util_in_pct
        post_out = util.util_out_pct

    iface.current_cost = new_cost
    iface.util_in_pct = post_in
    iface.util_out_pct = post_out
    iface.last_synced_at = now

    change.status = "applied"
    change.post_check_output = res.post_check_output
    change.post_util_in_pct = post_in
    change.post_util_out_pct = post_out
    change.post_util_captured_at = now
    db.commit()
    db.refresh(change)
    return change, post_check_cmd, res.post_check_output


@app.post("/api/ospf/cost/apply")
def apply_ospf_cost(
    payload: CostApplyRequest,
    db: Session = Depends(get_db),
    op: User = Depends(require_role("operator")),
):
    iface = db.scalar(
        select(OspfInterface).options(joinedload(OspfInterface.router)).where(OspfInterface.id == payload.interface_id)
    )
    if not iface:
        raise HTTPException(status_code=404, detail="OSPF interface not found")
    if iface.current_cost == payload.new_cost and not payload.apply_to_pair:
        raise HTTPException(status_code=409, detail=f"Interface {iface.if_name} already has cost {payload.new_cost}")

    _, _, _, commit_mode = render_ospf_cost_cli(
        vendor=iface.router.vendor,
        if_name=iface.if_name,
        ospf_process_id=iface.ospf_process_id,
        area_id=iface.area_id,
        new_cost=payload.new_cost,
        save_config=payload.save_config,
    )
    pre_checks = _evaluate_pre_checks(db, iface, payload.new_cost, commit_mode)
    if not pre_checks["neighbor_ok"]:
        raise HTTPException(
            status_code=422,
            detail=f"Pre-check failed: OSPF neighbor on {iface.router.hostname} {iface.if_name} is {pre_checks['neighbor_state']}. FULL adjacency is required.",
        )
    if pre_checks["is_drain_cost"] and not pre_checks["has_backup_path"] and not payload.acknowledge_drain_risk:
        raise HTTPException(
            status_code=422,
            detail=pre_checks["drain_warning"] or "Drain guardrail triggered: acknowledge drain risk to proceed.",
        )

    summary_parts = [
        f"Neighbor {pre_checks['neighbor_state']} verified",
        f"{pre_checks['alternate_paths_count']} alternate active interface(s)" if pre_checks["has_backup_path"] else "Single-path link",
        commit_mode if commit_mode != "standard" else None,
    ]
    pre_summary = " · ".join(p for p in summary_parts if p)

    driver = NetmikoOspfDriver(dry_run=settings.dry_run)
    primary_change, post_cmd, post_out = _apply_one_side(
        db,
        driver,
        iface,
        payload.new_cost,
        payload.reason.strip(),
        op.username,
        payload.save_config,
        pre_summary,
        pre_checks["drain_warning"],
    )

    peer_change = None
    if payload.apply_to_pair:
        pair, peer = _find_peer_interface(db, iface.id)
        if pair and peer and peer.current_cost != payload.new_cost:
            try:
                peer_checks = _evaluate_pre_checks(db, peer, payload.new_cost, commit_mode)
                if not peer_checks["neighbor_ok"]:
                    raise HTTPException(
                        status_code=422,
                        detail=f"Paired B-End {peer.router.hostname} {peer.if_name} neighbor is {peer_checks['neighbor_state']}",
                    )
                peer_change, _, _ = _apply_one_side(
                    db,
                    driver,
                    peer,
                    payload.new_cost,
                    f"{payload.reason.strip()} [Paired: {pair.name}]",
                    op.username,
                    payload.save_config,
                    f"Neighbor {peer_checks['neighbor_state']} verified · Paired B-End",
                    peer_checks["drain_warning"],
                )
            except HTTPException as exc:
                rb_cmds, _, rb_post, _ = render_ospf_cost_cli(
                    vendor=iface.router.vendor,
                    if_name=iface.if_name,
                    ospf_process_id=iface.ospf_process_id,
                    area_id=iface.area_id,
                    new_cost=primary_change.old_cost,
                    save_config=payload.save_config,
                )
                driver.push_ospf_cost_and_verify(
                    iface.router, iface, rb_cmds, rb_post, primary_change.old_cost, payload.save_config
                )
                iface.current_cost = primary_change.old_cost
                primary_change.status = "rolled_back"
                primary_change.rolled_back_at = datetime.now(timezone.utc)
                db.commit()
                raise HTTPException(
                    status_code=502,
                    detail=f"Paired B-End failed ({exc.detail}); A-End was automatically rolled back to {primary_change.old_cost}.",
                )

    send_telegram_notification(
        f"[OSPF Cost Applied] {iface.router.hostname} {iface.if_name}: {primary_change.old_cost} -> {payload.new_cost} by {op.username} ({payload.reason.strip()})"
    )

    return {
        "status": "applied",
        "dry_run": settings.dry_run,
        "post_check_command": post_cmd,
        "post_check_output": post_out,
        "pre_checks": pre_checks,
        "change": _serialize_change(primary_change),
        "peer_change": _serialize_change(peer_change) if peer_change else None,
        "interface": _serialize_interface(iface, {}),
    }


@app.post("/api/ospf/cost/{change_id}/rollback")
def rollback_ospf_cost(
    change_id: int,
    payload: RollbackRequest | None = None,
    db: Session = Depends(get_db),
    op: User = Depends(require_role("operator")),
):
    change = db.get(OspfCostChange, change_id)
    if not change:
        raise HTTPException(status_code=404, detail="Cost change not found")
    if change.status != "applied":
        raise HTTPException(status_code=409, detail="Only 'applied' changes can be rolled back")

    iface = db.scalar(
        select(OspfInterface).options(joinedload(OspfInterface.router)).where(OspfInterface.id == change.interface_id)
    )
    if not iface:
        raise HTTPException(status_code=404, detail="Associated OSPF interface not found")

    save_cfg = payload.save_config if payload else True
    driver = NetmikoOspfDriver(dry_run=settings.dry_run)
    cmds, rollback_cli, post_cmd, _ = render_ospf_cost_cli(
        vendor=iface.router.vendor,
        if_name=iface.if_name,
        ospf_process_id=iface.ospf_process_id,
        area_id=iface.area_id,
        new_cost=change.old_cost,
        save_config=save_cfg,
    )

    res = driver.push_ospf_cost_and_verify(iface.router, iface, cmds, post_cmd, change.old_cost, save_cfg)
    if not res.success:
        raise HTTPException(status_code=502, detail=res.error_message or "Rollback failed")

    now = datetime.now(timezone.utc)
    iface.current_cost = change.old_cost
    if change.pre_util_in_pct is not None:
        iface.util_in_pct = change.pre_util_in_pct
    if change.pre_util_out_pct is not None:
        iface.util_out_pct = change.pre_util_out_pct
    iface.last_synced_at = now
    change.status = "rolled_back"
    change.rolled_back_at = now
    change.post_check_output = res.post_check_output
    db.commit()

    send_telegram_notification(
        f"[OSPF Cost Rolled Back] {iface.router.hostname} {iface.if_name}: {change.new_cost} -> {change.old_cost} by {op.username}"
    )

    return {
        "status": "rolled_back",
        "dry_run": settings.dry_run,
        "rollback_cli": rollback_cli,
        "post_check_command": post_cmd,
        "post_check_output": res.post_check_output,
        "change": _serialize_change(change),
        "interface": _serialize_interface(iface, {}),
    }


@app.get("/api/ospf/changes")
def get_ospf_changes(db: Session = Depends(get_db), _user: User = Depends(require_role("viewer"))):
    rows = db.scalars(
        select(OspfCostChange)
        .options(joinedload(OspfCostChange.interface), joinedload(OspfCostChange.router))
        .order_by(OspfCostChange.id.desc())
    ).all()
    return {"changes": [_serialize_change(c) for c in rows], "total": len(rows), "dry_run": settings.dry_run}


@app.get("/api/ospf/changes/export")
def export_ospf_changes(
    format: str = Query(default="csv"),
    status: str = Query(default="all"),
    db: Session = Depends(get_db),
    _user: User = Depends(require_role("viewer")),
):
    stmt = select(OspfCostChange).options(joinedload(OspfCostChange.interface), joinedload(OspfCostChange.router))
    if status in ("applied", "rolled_back", "failed"):
        stmt = stmt.where(OspfCostChange.status == status)
    rows = db.scalars(stmt.order_by(OspfCostChange.id.desc())).all()

    if format.lower() == "pdf":
        pdf_bytes = build_changes_pdf(rows)
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": 'attachment; filename="ospf-cost-audit.pdf"'},
        )

    csv_text = build_changes_csv(rows)
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="ospf-cost-audit.csv"'},
    )


@app.get("/api/ospf/report/export")
def export_full_operations_report(
    status: str = Query(default="all"),
    db: Session = Depends(get_db),
    _user: User = Depends(require_role("viewer")),
):
    interfaces = db.scalars(
        select(OspfInterface)
        .options(joinedload(OspfInterface.router))
        .join(Router)
        .order_by(Router.hostname.asc(), OspfInterface.if_name.asc())
    ).all()
    chg_stmt = select(OspfCostChange).options(
        joinedload(OspfCostChange.interface), joinedload(OspfCostChange.router)
    )
    if status in ("applied", "rolled_back", "failed"):
        chg_stmt = chg_stmt.where(OspfCostChange.status == status)
    changes = db.scalars(chg_stmt.order_by(OspfCostChange.id.desc())).all()

    pair_name_by_if_id: dict[int, str] = {}
    for p in db.scalars(select(LinkPair)).all():
        pair_name_by_if_id[p.a_interface_id] = p.name
        pair_name_by_if_id[p.b_interface_id] = p.name

    pdf_bytes = build_full_operations_report_pdf(interfaces, changes, pair_name_by_if_id)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="ospf-full-operations-report.pdf"'},
    )


@app.get("/api/topology")
def get_topology(db: Session = Depends(get_db), _user: User = Depends(require_role("viewer"))):
    routers = db.scalars(select(Router).where(Router.is_active.is_(True)).order_by(Router.hostname.asc())).all()
    interfaces = db.scalars(select(OspfInterface).options(joinedload(OspfInterface.router))).all()
    pairs = db.scalars(
        select(LinkPair).options(
            joinedload(LinkPair.a_interface).joinedload(OspfInterface.router),
            joinedload(LinkPair.b_interface).joinedload(OspfInterface.router),
        )
    ).all()

    if_by_id = {i.id: i for i in interfaces}
    paired_ids: set[int] = set()
    area_set: set[str] = set()
    edges: list[dict] = []

    for p in pairs:
        a_if = if_by_id.get(p.a_interface_id)
        b_if = if_by_id.get(p.b_interface_id)
        if not a_if or not b_if:
            continue
        paired_ids.add(a_if.id)
        paired_ids.add(b_if.id)
        area_set.add(a_if.area_id)
        util_in = max(a_if.util_in_pct, b_if.util_in_pct)
        util_out = max(a_if.util_out_pct, b_if.util_out_pct)
        worst_rtt = (
            max(a_if.rtt_avg_ms or 0.0, b_if.rtt_avg_ms or 0.0)
            if (a_if.rtt_avg_ms is not None or b_if.rtt_avg_ms is not None)
            else None
        )
        worst_loss = max(a_if.packet_loss_pct, b_if.packet_loss_pct)
        edge_lat_status = (
            "down"
            if (a_if.oper_status != "up" or b_if.oper_status != "up")
            else "critical"
            if ("critical" in (a_if.latency_status, b_if.latency_status))
            else "degraded"
            if ("degraded" in (a_if.latency_status, b_if.latency_status))
            else a_if.latency_status
        )
        edges.append(
            {
                "id": f"pair-{p.id}",
                "source": f"r-{a_if.router_id}",
                "target": f"r-{b_if.router_id}",
                "is_paired": True,
                "pair_id": p.id,
                "label": p.name,
                "area_id": a_if.area_id,
                "a_interface_id": a_if.id,
                "b_interface_id": b_if.id,
                "a_hostname": a_if.router.hostname,
                "a_if_name": a_if.if_name,
                "a_cost": a_if.current_cost,
                "b_hostname": b_if.router.hostname,
                "b_if_name": b_if.if_name,
                "b_cost": b_if.current_cost,
                "util_in_pct": util_in,
                "util_out_pct": util_out,
                "max_util_pct": max(util_in, util_out),
                "oper_status": "up" if (a_if.oper_status == "up" and b_if.oper_status == "up") else "down",
                "local_p2p_ip": a_if.local_p2p_ip,
                "peer_p2p_ip": a_if.peer_p2p_ip,
                "rtt_avg_ms": worst_rtt,
                "packet_loss_pct": worst_loss,
                "latency_status": edge_lat_status,
            }
        )

    segment_areas: set[str] = set()
    for iface in interfaces:
        area_set.add(iface.area_id)
        if iface.id in paired_ids:
            continue
        segment_areas.add(iface.area_id)
        edges.append(
            {
                "id": f"if-{iface.id}",
                "source": f"r-{iface.router_id}",
                "target": f"seg-{iface.area_id}",
                "is_paired": False,
                "pair_id": None,
                "label": iface.if_name,
                "area_id": iface.area_id,
                "a_interface_id": iface.id,
                "b_interface_id": None,
                "a_hostname": iface.router.hostname,
                "a_if_name": iface.if_name,
                "a_cost": iface.current_cost,
                "b_hostname": f"Area {iface.area_id} Segment",
                "b_if_name": None,
                "b_cost": iface.current_cost,
                "util_in_pct": iface.util_in_pct,
                "util_out_pct": iface.util_out_pct,
                "max_util_pct": max(iface.util_in_pct, iface.util_out_pct),
                "oper_status": iface.oper_status,
                "local_p2p_ip": iface.local_p2p_ip,
                "peer_p2p_ip": iface.peer_p2p_ip,
                "rtt_avg_ms": iface.rtt_avg_ms,
                "packet_loss_pct": iface.packet_loss_pct,
                "latency_status": iface.latency_status,
            }
        )

    router_nodes = []
    for r in routers:
        r_ifs = [i for i in interfaces if i.router_id == r.id]
        areas = sorted({i.area_id for i in r_ifs})
        avg_util = round(sum(max(i.util_in_pct, i.util_out_pct) for i in r_ifs) / len(r_ifs), 1) if r_ifs else 0.0
        router_nodes.append(
            {
                "id": f"r-{r.id}",
                "kind": "router",
                "router_id": r.id,
                "label": r.hostname,
                "mgmt_ip": r.mgmt_ip,
                "vendor": r.vendor,
                "areas": areas,
                "interface_count": len(r_ifs),
                "avg_util_pct": avg_util,
            }
        )

    segment_nodes = [
        {
            "id": f"seg-{area_id}",
            "kind": "area_segment",
            "router_id": None,
            "label": f"Area {area_id} Transit",
            "mgmt_ip": None,
            "vendor": None,
            "areas": [area_id],
            "interface_count": sum(1 for i in interfaces if i.id not in paired_ids and i.area_id == area_id),
            "avg_util_pct": 0.0,
        }
        for area_id in sorted(segment_areas)
    ]

    return {
        "nodes": router_nodes + segment_nodes,
        "edges": edges,
        "areas": sorted(area_set),
        "dry_run": settings.dry_run,
    }
