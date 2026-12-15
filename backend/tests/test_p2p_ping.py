import unittest

from app.p2p_ping import (
    build_vendor_p2p_ping_command,
    evaluate_latency_status,
    parse_vendor_ping_output,
)


class TestP2pPing(unittest.TestCase):
    def test_vendor_ping_commands(self):
        self.assertEqual(
            build_vendor_p2p_ping_command("cisco_xe", "Gi0/0/1", "10.10.0.1/30", "10.10.0.2", 5),
            "ping 10.10.0.2 source 10.10.0.1 repeat 5 timeout 2",
        )
        self.assertEqual(
            build_vendor_p2p_ping_command("cisco_ios", "Gi0/1", None, "10.10.0.6", 10),
            "ping 10.10.0.6 source Gi0/1 repeat 10 timeout 2",
        )
        self.assertEqual(
            build_vendor_p2p_ping_command("cisco_xr", "TenGigE0/0/0/4", "10.10.0.9/30", "10.10.0.10", 5),
            "ping 10.10.0.10 source 10.10.0.9 count 5 timeout 2",
        )
        self.assertEqual(
            build_vendor_p2p_ping_command("huawei", "100GE1/0/1", "10.10.1.1/30", "10.10.1.2", 5),
            "ping -a 10.10.1.1 -c 5 -t 2000 10.10.1.2",
        )
        self.assertEqual(
            build_vendor_p2p_ping_command("h3c", "Ten-GigabitEthernet1/0/1", None, "10.10.2.2", 5),
            "ping -i Ten-GigabitEthernet1/0/1 -c 5 -t 2000 10.10.2.2",
        )
        self.assertEqual(
            build_vendor_p2p_ping_command("zte", "xgei-0/1/0/2", "10.10.3.1/30", "10.10.3.2", 5),
            "ping 10.10.3.2 source 10.10.3.1 count 5",
        )

    def test_invalid_inputs_rejected(self):
        with self.assertRaises(ValueError):
            build_vendor_p2p_ping_command("cisco_xe", "Gi0/0/1", "10.10.0.1", "10.10.0.2; reload", 5)
        with self.assertRaises(ValueError):
            build_vendor_p2p_ping_command("cisco_xe", "Gi0/0/1 && cat /etc/passwd", "10.10.0.1", "10.10.0.2", 5)

    def test_parse_cisco_and_huawei_ping_outputs(self):
        cisco_out = (
            "Sending 5, 100-byte ICMP Echos to 10.10.0.2, timeout is 2 seconds:\n"
            "!!!!!\n"
            "Success rate is 100 percent (5/5), round-trip min/avg/max = 4/6/9 ms\n"
        )
        parsed_cisco = parse_vendor_ping_output(cisco_out)
        self.assertEqual(parsed_cisco.rtt_min_ms, 4.0)
        self.assertEqual(parsed_cisco.rtt_avg_ms, 6.0)
        self.assertEqual(parsed_cisco.rtt_max_ms, 9.0)
        self.assertEqual(parsed_cisco.packet_loss_pct, 0.0)

        huawei_out = (
            "  --- 10.10.1.2 ping statistics ---\n"
            "    5 packet(s) transmitted, 4 packet(s) received, 20.00% packet loss\n"
            "    round-trip min/avg/max = 22.1/36.8/54.2 ms\n"
        )
        parsed_hw = parse_vendor_ping_output(huawei_out)
        self.assertEqual(parsed_hw.rtt_min_ms, 22.1)
        self.assertEqual(parsed_hw.rtt_avg_ms, 36.8)
        self.assertEqual(parsed_hw.rtt_max_ms, 54.2)
        self.assertEqual(parsed_hw.packet_loss_pct, 20.0)

    def test_evaluate_latency_status_thresholds(self):
        self.assertEqual(evaluate_latency_status(8.4, 0.0, "up")[0], "good")
        self.assertEqual(evaluate_latency_status(32.0, 0.0, "up")[0], "degraded")
        self.assertEqual(evaluate_latency_status(12.0, 4.0, "up")[0], "degraded")
        self.assertEqual(evaluate_latency_status(95.0, 0.0, "up")[0], "critical")
        self.assertEqual(evaluate_latency_status(15.0, 15.0, "up")[0], "critical")
        self.assertEqual(evaluate_latency_status(None, 100.0, "down")[0], "down")


if __name__ == "__main__":
    unittest.main()
