from pathlib import Path
from jinja2 import Environment, FileSystemLoader, select_autoescape

from .config import get_settings

TEMPLATES_DIR = Path(__file__).resolve().parent / "templates"

_env = Environment(
    loader=FileSystemLoader(str(TEMPLATES_DIR)),
    autoescape=select_autoescape(enabled_extensions=()),
    trim_blocks=True,
    lstrip_blocks=True,
)

VENDOR_TEMPLATE_MAP: dict[str, str] = {
    "cisco_ios": "cisco_ios.j2",
    "cisco_xe": "cisco_ios.j2",
    "cisco_xr": "cisco_xr.j2",
    "huawei": "huawei.j2",
    "h3c": "h3c.j2",
    "zte": "zte.j2",
}


def render_ospf_cost_cli(
    vendor: str,
    if_name: str,
    ospf_process_id: str,
    area_id: str,
    new_cost: int,
    save_config: bool = True,
    commit_confirmed: bool | None = None,
) -> tuple[list[str], str, str, str]:
    template_name = VENDOR_TEMPLATE_MAP.get(vendor)
    if not template_name:
        raise ValueError(f"Unsupported vendor: {vendor}")

    use_commit_confirmed = (
        get_settings().enable_commit_confirmed if commit_confirmed is None else commit_confirmed
    )

    template = _env.get_template(template_name)
    rendered = template.render(
        if_name=if_name,
        ospf_process_id=ospf_process_id,
        area_id=area_id,
        new_cost=new_cost,
        save_config=save_config,
        commit_confirmed=use_commit_confirmed,
    ).strip()

    commands = [line for line in rendered.splitlines() if line.strip()]

    if vendor in ("cisco_ios", "cisco_xe", "zte"):
        post_check = f"show ip ospf interface {if_name}"
        commit_mode = "standard"
    elif vendor == "cisco_xr":
        post_check = f"show ospf {ospf_process_id} interface {if_name}"
        commit_mode = "commit confirmed 60" if (save_config and use_commit_confirmed) else "standard"
    elif vendor == "huawei":
        post_check = f"display ospf interface {if_name}"
        commit_mode = "commit trial 60" if use_commit_confirmed else "standard"
    else:
        post_check = f"display ospf interface {if_name}"
        commit_mode = "standard"

    return commands, rendered, post_check, commit_mode
