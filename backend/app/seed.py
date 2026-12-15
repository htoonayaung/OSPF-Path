from datetime import datetime, timedelta, timezone
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .models import LinkPair, OspfCostChange, OspfInterface, Router


def seed_database(db: Session) -> None:
    existing = db.scalar(select(func.count(Router.id)))
    if existing and existing > 0:
        return

    now = datetime.now(timezone.utc)
    ago = lambda mins: now - timedelta(minutes=mins)

    routers_data = [
        Router(hostname="core-rtr-01.sin", mgmt_ip="10.254.0.11", ssh_port=22, vendor="cisco_xe", username="netops_svc", auth_method="env", secret_env_key="ROUTER_PASS_CORE_01", os_version="IOS-XE 17.9.4a", is_active=True, created_at=ago(1440)),
        Router(hostname="pe-rtr-02.bkk", mgmt_ip="10.254.0.12", ssh_port=22, vendor="cisco_xr", username="netops_svc", auth_method="env", secret_env_key="ROUTER_PASS_PE_02", os_version="IOS-XR 7.9.2", is_active=True, created_at=ago(1440)),
        Router(hostname="agg-rtr-03.ygn", mgmt_ip="10.254.0.13", ssh_port=22, vendor="huawei", username="netops_svc", auth_method="env", secret_env_key="ROUTER_PASS_AGG_03", os_version="VRP 8.220 (NE40E)", is_active=True, created_at=ago(1440)),
        Router(hostname="dc-gw-04.hkg", mgmt_ip="10.254.0.14", ssh_port=22, vendor="cisco_ios", username="netops_svc", auth_method="env", secret_env_key="ROUTER_PASS_DC_04", os_version="IOS 15.9(3)M8", is_active=True, created_at=ago(1440)),
        Router(hostname="edge-rtr-05.kul", mgmt_ip="10.254.0.15", ssh_port=22, vendor="h3c", username="netops_svc", auth_method="env", secret_env_key="ROUTER_PASS_EDGE_05", os_version="Comware 7.1.070", is_active=True, created_at=ago(1440)),
        Router(hostname="metro-rtr-06.mdl", mgmt_ip="10.254.0.16", ssh_port=22, vendor="zte", username="netops_svc", auth_method="env", secret_env_key="ROUTER_PASS_ZTE_06", os_version="ZXR10 ROS 5.02.10", is_active=True, created_at=ago(1440)),
    ]
    db.add_all(routers_data)
    db.flush()

    r_map = {r.hostname: r.id for r in routers_data}

    interfaces_data = [
        OspfInterface(router_id=r_map["core-rtr-01.sin"], if_name="TenGigabitEthernet0/1/0", ospf_process_id="100", area_id="0.0.0.0", current_cost=250, default_cost=100, oper_status="up", util_in_pct=84.2, util_out_pct=79.6, local_p2p_ip="10.10.0.1/30", peer_p2p_ip="10.10.0.2", rtt_min_ms=12.8, rtt_avg_ms=14.6, rtt_max_ms=18.2, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(4), last_synced_at=ago(4)),
        OspfInterface(router_id=r_map["core-rtr-01.sin"], if_name="TenGigabitEthernet0/1/1", ospf_process_id="100", area_id="0.0.0.0", current_cost=100, default_cost=100, oper_status="up", util_in_pct=42.1, util_out_pct=38.4, local_p2p_ip="10.10.0.5/30", peer_p2p_ip="10.10.0.6", rtt_min_ms=5.1, rtt_avg_ms=6.4, rtt_max_ms=8.0, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(4), last_synced_at=ago(4)),
        OspfInterface(router_id=r_map["core-rtr-01.sin"], if_name="GigabitEthernet0/0/2", ospf_process_id="100", area_id="0.0.0.10", current_cost=1000, default_cost=1000, oper_status="up", util_in_pct=21.8, util_out_pct=17.5, local_p2p_ip="10.10.1.1/30", peer_p2p_ip="10.10.1.2", rtt_min_ms=2.0, rtt_avg_ms=2.4, rtt_max_ms=3.1, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(4), last_synced_at=ago(4)),
        OspfInterface(router_id=r_map["pe-rtr-02.bkk"], if_name="HundredGigE0/0/0/0", ospf_process_id="100", area_id="0.0.0.0", current_cost=250, default_cost=100, oper_status="up", util_in_pct=79.8, util_out_pct=83.9, local_p2p_ip="10.10.0.2/30", peer_p2p_ip="10.10.0.1", rtt_min_ms=12.9, rtt_avg_ms=14.7, rtt_max_ms=18.5, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(6), last_synced_at=ago(6)),
        OspfInterface(router_id=r_map["pe-rtr-02.bkk"], if_name="TenGigE0/0/0/4", ospf_process_id="100", area_id="0.0.0.0", current_cost=120, default_cost=100, oper_status="up", util_in_pct=73.5, util_out_pct=71.2, local_p2p_ip="10.10.0.17/30", peer_p2p_ip="10.10.0.18", rtt_min_ms=29.4, rtt_avg_ms=36.8, rtt_max_ms=51.2, packet_loss_pct=2.0, latency_status="degraded", last_ping_at=ago(6), last_synced_at=ago(6)),
        OspfInterface(router_id=r_map["pe-rtr-02.bkk"], if_name="TenGigE0/0/0/8", ospf_process_id="100", area_id="0.0.0.20", current_cost=200, default_cost=200, oper_status="down", util_in_pct=0.0, util_out_pct=0.0, local_p2p_ip="10.10.2.1/30", peer_p2p_ip="10.10.2.2", rtt_min_ms=None, rtt_avg_ms=None, rtt_max_ms=None, packet_loss_pct=100.0, latency_status="down", last_ping_at=ago(6), last_synced_at=ago(6)),
        OspfInterface(router_id=r_map["agg-rtr-03.ygn"], if_name="100GE1/0/1", ospf_process_id="1", area_id="0.0.0.0", current_cost=100, default_cost=100, oper_status="up", util_in_pct=88.4, util_out_pct=82.7, local_p2p_ip="10.10.0.21/30", peer_p2p_ip="10.10.0.22", rtt_min_ms=24.5, rtt_avg_ms=29.4, rtt_max_ms=42.1, packet_loss_pct=0.0, latency_status="degraded", last_ping_at=ago(3), last_synced_at=ago(3)),
        OspfInterface(router_id=r_map["agg-rtr-03.ygn"], if_name="40GE1/0/2", ospf_process_id="1", area_id="0.0.0.10", current_cost=40, default_cost=40, oper_status="up", util_in_pct=34.0, util_out_pct=29.5, local_p2p_ip="10.10.0.9/30", peer_p2p_ip="10.10.0.10", rtt_min_ms=6.8, rtt_avg_ms=8.2, rtt_max_ms=10.4, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(3), last_synced_at=ago(3)),
        OspfInterface(router_id=r_map["agg-rtr-03.ygn"], if_name="GE2/0/15", ospf_process_id="1", area_id="0.0.0.10", current_cost=500, default_cost=500, oper_status="up", util_in_pct=14.2, util_out_pct=11.9, local_p2p_ip="10.10.1.5/30", peer_p2p_ip="10.10.1.6", rtt_min_ms=3.1, rtt_avg_ms=3.9, rtt_max_ms=5.0, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(3), last_synced_at=ago(3)),
        OspfInterface(router_id=r_map["dc-gw-04.hkg"], if_name="GigabitEthernet0/1", ospf_process_id="100", area_id="0.0.0.0", current_cost=150, default_cost=100, oper_status="up", util_in_pct=55.6, util_out_pct=49.1, local_p2p_ip="10.10.0.25/30", peer_p2p_ip="10.10.0.26", rtt_min_ms=16.4, rtt_avg_ms=19.2, rtt_max_ms=23.7, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(8), last_synced_at=ago(8)),
        OspfInterface(router_id=r_map["edge-rtr-05.kul"], if_name="Ten-GigabitEthernet1/0/1", ospf_process_id="1", area_id="0.0.0.0", current_cost=100, default_cost=100, oper_status="up", util_in_pct=47.8, util_out_pct=52.3, local_p2p_ip="10.10.0.6/30", peer_p2p_ip="10.10.0.5", rtt_min_ms=5.2, rtt_avg_ms=6.5, rtt_max_ms=8.1, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(5), last_synced_at=ago(5)),
        OspfInterface(router_id=r_map["edge-rtr-05.kul"], if_name="Ten-GigabitEthernet1/0/2", ospf_process_id="1", area_id="0.0.0.20", current_cost=300, default_cost=300, oper_status="up", util_in_pct=19.4, util_out_pct=22.1, local_p2p_ip="10.10.2.5/30", peer_p2p_ip="10.10.2.6", rtt_min_ms=4.0, rtt_avg_ms=4.8, rtt_max_ms=6.1, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(5), last_synced_at=ago(5)),
        OspfInterface(router_id=r_map["metro-rtr-06.mdl"], if_name="xgei-0/1/0/1", ospf_process_id="1", area_id="0.0.0.0", current_cost=40, default_cost=40, oper_status="up", util_in_pct=31.2, util_out_pct=35.6, local_p2p_ip="10.10.0.10/30", peer_p2p_ip="10.10.0.9", rtt_min_ms=6.9, rtt_avg_ms=8.3, rtt_max_ms=10.5, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(5), last_synced_at=ago(5)),
        OspfInterface(router_id=r_map["metro-rtr-06.mdl"], if_name="gei-0/2/0/3", ospf_process_id="1", area_id="0.0.0.10", current_cost=120, default_cost=120, oper_status="up", util_in_pct=16.5, util_out_pct=14.1, local_p2p_ip="10.10.1.9/30", peer_p2p_ip="10.10.1.10", rtt_min_ms=2.5, rtt_avg_ms=3.2, rtt_max_ms=4.1, packet_loss_pct=0.0, latency_status="good", last_ping_at=ago(5), last_synced_at=ago(5)),
    ]
    db.add_all(interfaces_data)
    db.flush()

    if_map = {(i.router_id, i.if_name): i.id for i in interfaces_data}

    db.add_all(
        [
            LinkPair(
                name="SIN-BKK-CORE-100G-01",
                a_interface_id=if_map[(r_map["core-rtr-01.sin"], "TenGigabitEthernet0/1/0")],
                b_interface_id=if_map[(r_map["pe-rtr-02.bkk"], "HundredGigE0/0/0/0")],
                created_at=ago(1200),
            ),
            LinkPair(
                name="SIN-KUL-BACKBONE-10G",
                a_interface_id=if_map[(r_map["core-rtr-01.sin"], "TenGigabitEthernet0/1/1")],
                b_interface_id=if_map[(r_map["edge-rtr-05.kul"], "Ten-GigabitEthernet1/0/1")],
                created_at=ago(1200),
            ),
            LinkPair(
                name="YGN-MDL-TRUNK-40G",
                a_interface_id=if_map[(r_map["agg-rtr-03.ygn"], "40GE1/0/2")],
                b_interface_id=if_map[(r_map["metro-rtr-06.mdl"], "xgei-0/1/0/1")],
                created_at=ago(1200),
            ),
        ]
    )

    db.add_all(
        [
            OspfCostChange(
                interface_id=if_map[(r_map["core-rtr-01.sin"], "TenGigabitEthernet0/1/0")],
                router_id=r_map["core-rtr-01.sin"],
                if_name="TenGigabitEthernet0/1/0",
                old_cost=100,
                new_cost=250,
                reason="Shift SIN-BKK primary transit traffic to secondary path during subsea maintenance",
                applied_by="aung.kyaw",
                rendered_cli="configure terminal\ninterface TenGigabitEthernet0/1/0\n ip ospf cost 250\nend\nwrite memory",
                post_check_output="core-rtr-01.sin# show ip ospf interface TenGigabitEthernet0/1/0\n  Process ID 100, Cost: 250",
                status="applied",
                pre_util_in_pct=92.4,
                pre_util_out_pct=88.1,
                post_util_in_pct=84.2,
                post_util_out_pct=79.6,
                post_util_captured_at=ago(40),
                pre_check_summary="Neighbor FULL/P2P verified · Alternate active path present",
                created_at=ago(42),
            ),
            OspfCostChange(
                interface_id=if_map[(r_map["pe-rtr-02.bkk"], "TenGigE0/0/0/4")],
                router_id=r_map["pe-rtr-02.bkk"],
                if_name="TenGigE0/0/0/4",
                old_cost=100,
                new_cost=120,
                reason="Balance ECMP egress ratio across BKK metro aggregation rings",
                applied_by="thida.win",
                rendered_cli="configure terminal\nrouter ospf 100\n area 0.0.0.0\n  interface TenGigE0/0/0/4\n   cost 120\ncommit confirmed 60\ncommit\nend",
                post_check_output="RP/0/RP0/CPU0:pe-rtr-02.bkk# show ospf 100 interface TenGigE0/0/0/4\n  Cost: 120",
                status="applied",
                pre_util_in_pct=81.0,
                pre_util_out_pct=78.4,
                post_util_in_pct=73.5,
                post_util_out_pct=71.2,
                post_util_captured_at=ago(113),
                pre_check_summary="Neighbor FULL/P2P verified · Commit Confirmed 60s applied",
                created_at=ago(115),
            ),
            OspfCostChange(
                interface_id=if_map[(r_map["agg-rtr-03.ygn"], "100GE1/0/1")],
                router_id=r_map["agg-rtr-03.ygn"],
                if_name="100GE1/0/1",
                old_cost=100,
                new_cost=300,
                reason="Temporary optical power attenuation test on YGN-SIN trunk",
                applied_by="netops-engineer",
                rendered_cli="system-view\ninterface 100GE1/0/1\n ospf cost 300\n quit\ncommit trial 60\ncommit\nreturn\nsave",
                post_check_output="<agg-rtr-03.ygn> display ospf interface 100GE1/0/1\n Cost: 100",
                status="rolled_back",
                pre_util_in_pct=68.5,
                pre_util_out_pct=62.0,
                post_util_in_pct=88.4,
                post_util_out_pct=82.7,
                post_util_captured_at=ago(209),
                pre_check_summary="Neighbor FULL/P2P verified · Commit Trial 60s applied",
                created_at=ago(260),
                rolled_back_at=ago(210),
            ),
        ]
    )
    db.commit()
