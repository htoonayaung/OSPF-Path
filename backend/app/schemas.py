from datetime import datetime
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field

VendorLiteral = Literal["cisco_ios", "cisco_xe", "cisco_xr", "huawei", "h3c", "zte"]
RoleLiteral = Literal["viewer", "operator", "admin"]
ChangeStatusLiteral = Literal["applied", "rolled_back", "failed"]
AuthMethodLiteral = Literal["env", "vault"]


class AuthCredentials(BaseModel):
    username: str = Field(..., min_length=3, max_length=32, pattern=r"^[a-zA-Z0-9._-]+$")
    password: str = Field(..., min_length=8, max_length=128)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=8, max_length=128)


class UserCreateRequest(AuthCredentials):
    role: RoleLiteral = "viewer"


class UserUpdateRequest(BaseModel):
    role: RoleLiteral | None = None
    is_active: bool | None = None


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    role: RoleLiteral
    is_active: bool
    created_at: datetime


class RouterCreate(BaseModel):
    hostname: str = Field(..., min_length=2, max_length=128)
    mgmt_ip: str = Field(..., min_length=3, max_length=64)
    ssh_port: int = Field(default=22, ge=1, le=65535)
    vendor: VendorLiteral
    username: str = Field(..., min_length=1, max_length=64)
    auth_method: AuthMethodLiteral = "env"
    secret_env_key: str = Field(default="VAULT_MANAGED", min_length=3, max_length=64, pattern=r"^[A-Z0-9_]+$")
    vault_secret: str | None = Field(default=None, max_length=512)
    vault_ssh_key: str | None = Field(default=None, max_length=8192)
    os_version: str = Field(..., min_length=1, max_length=64)


class RouterUpdate(BaseModel):
    mgmt_ip: str | None = Field(default=None, min_length=3, max_length=64)
    ssh_port: int | None = Field(default=None, ge=1, le=65535)
    vendor: VendorLiteral | None = None
    username: str | None = Field(default=None, min_length=1, max_length=64)
    auth_method: AuthMethodLiteral | None = None
    secret_env_key: str | None = Field(default=None, min_length=3, max_length=64, pattern=r"^[A-Z0-9_]+$")
    vault_secret: str | None = Field(default=None, max_length=512)
    vault_ssh_key: str | None = Field(default=None, max_length=8192)
    os_version: str | None = Field(default=None, min_length=1, max_length=64)
    is_active: bool | None = None


class RouterVaultUpdate(BaseModel):
    vault_secret: str | None = Field(default=None, max_length=512)
    vault_ssh_key: str | None = Field(default=None, max_length=8192)


class RouterOut(BaseModel):
    id: int
    hostname: str
    mgmt_ip: str
    ssh_port: int
    vendor: VendorLiteral
    username: str
    auth_method: AuthMethodLiteral
    secret_env_key: str
    has_vault_secret: bool
    has_ssh_key: bool
    secret_updated_at: datetime | None = None
    os_version: str
    is_active: bool
    created_at: datetime


class LinkPairCreate(BaseModel):
    name: str = Field(..., min_length=3, max_length=128)
    a_interface_id: int = Field(..., gt=0)
    b_interface_id: int = Field(..., gt=0)


class OspfInterfaceCreate(BaseModel):
    router_id: int = Field(..., gt=0)
    if_name: str = Field(..., min_length=2, max_length=64)
    ospf_process_id: str = Field(default="1", min_length=1, max_length=32)
    area_id: str = Field(default="0.0.0.0", min_length=1, max_length=32)
    current_cost: int = Field(default=100, ge=1, le=65535)
    oper_status: Literal["up", "down"] = "up"
    local_p2p_ip: str | None = Field(default=None, max_length=64)
    peer_p2p_ip: str | None = Field(default=None, max_length=64)


class P2pConfigUpdate(BaseModel):
    local_p2p_ip: str | None = Field(default=None, max_length=64)
    peer_p2p_ip: str | None = Field(default=None, max_length=64)


class P2pPingRequest(BaseModel):
    count: int = Field(default=5, ge=3, le=20)
    simulate_degraded: bool = False


class SyncRequest(BaseModel):
    router_id: int | None = Field(default=None, gt=0)


class CostPreviewRequest(BaseModel):
    interface_id: int = Field(..., gt=0)
    new_cost: int = Field(..., ge=1, le=65535)
    save_config: bool = True
    apply_to_pair: bool = False


class CostApplyRequest(BaseModel):
    interface_id: int = Field(..., gt=0)
    new_cost: int = Field(..., ge=1, le=65535)
    reason: str = Field(..., min_length=3, max_length=500)
    save_config: bool = True
    apply_to_pair: bool = False
    acknowledge_drain_risk: bool = False


class RollbackRequest(BaseModel):
    save_config: bool = True
