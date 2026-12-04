"""Run the fixture checks explicitly with python -B verify.py."""

import json
import unittest
from pathlib import Path

from run import candidates, minute, read_runs, solve


class SingleHubChecks(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(Path(__file__).with_name("small.json").read_text(encoding="utf-8"))

    def test_manual_costs_and_handoff(self):
        for relay, expected in [(False, (2430000, 700000, 0, 1008000)),
                                (True, (2550000, 700000, 80000, 117000))]:
            with self.subTest(relay=relay):
                status, plan, _ = solve(self.data, relay)
                self.assertEqual(status, "OPTIMAL")
                self.assertEqual(set(plan), {"AB", "AP", "AQ", "CS"})
                self.assertEqual(tuple(sum(getattr(option, key) for option in plan.values())
                                       for key in ("driving", "overnight", "transfer", "late")), expected)
                if relay:
                    first, second = plan["AB"].legs
                    self.assertEqual((first.destination, second.origin), ("C", "C"))
                    self.assertEqual((first.nights, second.nights), (1, 1))
                    self.assertEqual(second.start - first.delivered, 20 * 60 + 30)
                    self.assertEqual(first.end, minute("2 10:00"))
                    self.assertGreater(plan["AP"].legs[0].start, first.end)

    def test_no_continuation_at_h(self):
        options = candidates(self.data, read_runs(self.data), True)["AB"]
        self.assertEqual({tuple(r.id for r in option.legs) for option in options},
                         {("direct",), ("in_C", "out_C")})

    def test_outbound_load_before_inbound_unload(self):
        run = next(row for row in self.data["runs"] if row[0] == "out_C")
        run[4][0][1] = "1 20:20"  # Loading begins at 20:05, inbound cargo ready at 20:15.
        status, plan, _ = solve(self.data, True)
        self.assertEqual(status, "OPTIMAL")
        self.assertEqual([r.id for r in plan["AB"].legs], ["direct"])

    def test_expensive_transfer_keeps_direct_schedule(self):
        self.data["policy"]["transfer_vnd"] += 1000000
        status, plan, _ = solve(self.data, True)
        self.assertEqual(status, "OPTIMAL")
        self.assertEqual(sum(opt.total for opt in plan.values()), 4138000)
        self.assertEqual(plan["AB"].legs[0].id, "direct")

    def test_all_orders_required(self):
        self.data["runs"] = [row for row in self.data["runs"] if row[0] not in ("direct", "out_C")]
        self.assertEqual(solve(self.data, True)[:2], ("INFEASIBLE", {}))

    def test_missing_direction_cannot_be_used(self):
        self.data["roads"] = [row for row in self.data["roads"] if row[:2] != ["C", "A"]]
        with self.assertRaisesRegex(KeyError, "C.*A"):
            read_runs(self.data)


if __name__ == "__main__":
    unittest.main(verbosity=2)
