# OSPF Link Cost Control (Phase 1 of MPLS-TE Controller)

Production-ready multi-vendor OSPF link cost control platform supporting **Cisco IOS, Cisco IOS-XE, Cisco IOS-XR, Huawei VRP, H3C Comware, and ZTE ZXR10** via **SSH (Netmiko)**, with **Zabbix / LibreNMS / SNMP** utilization visibility and **Telegram** notifications.

## Project Structure

```text
├── backend/                     # Python 3.11+ FastAPI + SQLAlchemy 2.0 + Pydantic v2 + Jinja2 + Netmiko
│   ├── app/
│   │   ├── main.py              # FastAPI REST endpoints (Auth/RBAC, Routers, Discovery, Pairs, OSPF)
│   │   ├── auth.py              # Scrypt password hashing, JWT Bearer auth & RBAC (viewer/operator/admin)
│   │   ├── config.py            # Environment settings (DRY_RUN=true by default)
│   │   ├── database.py          # PostgreSQL / SQLite SQLAlchemy engine
│   │   ├── models.py            # users, routers, ospf_interfaces, link_pairs, ospf_cost_changes
│   │   ├── schemas.py           # Pydantic v2 validation (cost 1..65535)
│   │   ├── templates_renderer.py# Jinja2 CLI renderer (6 vendors + save_config toggle)
│   │   ├── netmiko_driver.py    # Netmiko SSH push, reachability test, OSPF discovery & post-check
│   │   ├── telemetry_client.py  # Zabbix / LibreNMS / SNMP utilization polling + Dry-Run simulator
│   │   ├── notifier.py          # Optional Telegram Bot webhook alerts
│   │   ├── phase2_hooks.py      # Phase 2 MPLS-TE / Explicit Path extension contracts
│   │   ├── seed.py              # Sample 6-vendor routers, 14 interfaces & 3 A/B link pairs
│   │   └── templates/           # cisco_ios.j2, cisco_xr.j2, huawei.j2, h3c.j2, zte.j2
│   ├── Dockerfile
│   └── requirements.txt
├── src/                         # React + TypeScript + TailwindCSS frontend
├── server.ts & server/          # Integrated Express + SQLite preview runtime (port 3000)
├── docker-compose.yml           # PostgreSQL 16 + FastAPI backend + Nginx/React frontend
└── .env.example
```

## Quick Start (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

- Web UI: `http://localhost:8080`
- FastAPI Docs: `http://localhost:8000/docs`
- On first visit, create your initial **Admin** account on the First-Run Setup screen.

## Local Python Backend + Integrated Dev Server

```bash
# Python FastAPI backend (SQLite fallback when DATABASE_URL is unset)
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
DRY_RUN=true uvicorn app.main:app --reload --port 8000

# Integrated Node/Vite preview server (port 3000)
npm install
npm run dev
```
