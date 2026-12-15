import unittest
from app.vendor_parser import (
    parse_ospf_cost_from_output,
    parse_ospf_interfaces_output,
    parse_ospf_neighbors_output,
)


class VendorParserTests(unittest.TestCase):
    def test_cisco_ios_xe_interface_and_cost(self):
        sample = """TenGigabitEthernet0/1/0 is up, line protocol is up
  Internet Address 172.16.1.1/30, Area 0.0.0.0, Attached via Interface Enable
  Process ID 100, Router ID 10.254.0.11, Network Type POINT_TO_POINT, Cost: 250
  Transmit Delay is 1 sec, State POINT_TO_POINT
"""
        parsed = parse_ospf_interfaces_output("cisco_xe", sample)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0].if_name, "TenGigabitEthernet0/1/0")
        self.assertEqual(parsed[0].ospf_process_id, "100")
        self.assertEqual(parsed[0].area_id, "0.0.0.0")
        self.assertEqual(parsed[0].current_cost, 250)
        self.assertEqual(parsed[0].oper_status, "up")
        self.assertEqual(parse_ospf_cost_from_output(sample), 250)

    def test_cisco_xr_interface_and_down_state(self):
        sample = """TenGigE0/0/0/8 is down, line protocol is down
  Area 0.0.0.20, Process ID 100, Network Type POINT_TO_POINT, Cost: 200
"""
        parsed = parse_ospf_interfaces_output("cisco_xr", sample)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0].if_name, "TenGigE0/0/0/8")
        self.assertEqual(parsed[0].area_id, "0.0.0.20")
        self.assertEqual(parsed[0].current_cost, 200)
        self.assertEqual(parsed[0].oper_status, "down")

    def test_huawei_vrp_and_h3c_comware_output(self):
        sample = """         OSPF Process 1 with Router ID 10.254.0.13
 Area: 0.0.0.0
 Interface: 100GE1/0/1 (up)
 Cost: 100       State: P-2-P        Type: P2P        MTU: 1500
"""
        parsed = parse_ospf_interfaces_output("huawei", sample)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0].if_name, "100GE1/0/1")
        self.assertEqual(parsed[0].ospf_process_id, "1")
        self.assertEqual(parsed[0].area_id, "0.0.0.0")
        self.assertEqual(parsed[0].current_cost, 100)

    def test_zte_zxr10_output(self):
        sample = """Interface xgei-0/1/0/1 is up, line protocol is up
  OSPF Process 1, Area 0.0.0.0, Network Type P2P
  Cost: 40, State: Point-to-Point, Hello: 10, Dead: 40
"""
        parsed = parse_ospf_interfaces_output("zte", sample)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0].if_name, "xgei-0/1/0/1")
        self.assertEqual(parsed[0].current_cost, 40)

    def test_neighbor_parsers(self):
        cisco_nbr = """10.254.0.12     0   FULL/  -        00:00:34    172.16.1.2      TenGigabitEthernet0/1/0"""
        huawei_nbr = """0.0.0.0         100GE1/0/1               10.254.0.11     Full"""
        c_rows = parse_ospf_neighbors_output("cisco_xe", cisco_nbr)
        h_rows = parse_ospf_neighbors_output("huawei", huawei_nbr)
        self.assertEqual(c_rows[0]["local_interface"], "TenGigabitEthernet0/1/0")
        self.assertTrue(c_rows[0]["state"].startswith("FULL"))
        self.assertEqual(h_rows[0]["local_interface"], "100GE1/0/1")
        self.assertEqual(h_rows[0]["state"], "FULL")


if __name__ == "__main__":
    unittest.main()
