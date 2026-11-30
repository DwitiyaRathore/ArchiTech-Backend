"""API and estimator tests. Run from the repo root:  python -m unittest discover -s tests"""

import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

# Use a throwaway database so tests never touch real projects.
_tmp = tempfile.TemporaryDirectory()
os.environ["ARCHITECH_DB"] = os.path.join(_tmp.name, "test.db")

from app import app  # noqa: E402
from estimator import estimate_detailed  # noqa: E402


def box_model(nx=30, nz=25, ny=10, storeys=1):
    """A simple 9 × 7.5 × 3 m box in the frontend's project format."""
    v = []
    for x in range(nx):
        for z in range(nz):
            v.append([f"{x},0,{z}", "floor"])
            v.append([f"{x},{ny + 1},{z}", "roof"])
    for y in range(1, ny + 1):
        for x in range(nx):
            v.append([f"{x},{y},0", "wall"]); v.append([f"{x},{y},{nz - 1}", "wall"])
        for z in range(1, nz - 1):
            v.append([f"0,{y},{z}", "wall"]); v.append([f"{nx - 1},{y},{z}", "wall"])
    return {"nx": nx, "nz": nz, "ny": ny, "v": v, "rooms": [{"id": "r1", "name": "Living Room"}],
            "storeys": storeys, "internalWall": 0.115, "rates": {}, "state": ""}


def voxels(model):
    return [[*map(int, k.split(",")), t] for k, t in model["v"]]


class EstimatorTests(unittest.TestCase):
    def test_cost_per_sqft_in_typical_band(self):
        s = estimate_detailed(voxels(box_model()))["summary"]
        self.assertGreater(s["cost_per_sqft"], 1300)
        self.assertLess(s["cost_per_sqft"], 2900)

    def test_units_convert(self):
        base = estimate_detailed(voxels(box_model()))
        brass = estimate_detailed(voxels(box_model()), rates={"sand": {"rate": 2400 * 2.83168, "unit": "brass"}})
        self.assertAlmostEqual(base["summary"]["total"], brass["summary"]["total"], delta=1)
        sand = next(m for m in brass["materials"] if m["key"] == "sand")
        self.assertEqual(sand["unit"], "brass")

    def test_more_floors_cost_more_but_less_per_sqft(self):
        g = estimate_detailed(voxels(box_model()))["summary"]
        g1 = estimate_detailed(voxels(box_model()), options={"storeys": 2})["summary"]
        self.assertGreater(g1["total"], g["total"])
        self.assertLess(g1["cost_per_sqft"], g["cost_per_sqft"])

    def test_stages_add_up_to_total(self):
        e = estimate_detailed(voxels(box_model()))
        self.assertAlmostEqual(e["stages"][-1]["cumulative"], e["summary"]["total"], delta=1)


def floor_model(model, rooms):
    return {"voxels": voxels(model), "rooms": rooms}


ROOMS = [{"name": "Living Room", "x0": 1, "z0": 1, "x1": 13, "z1": 23},
         {"name": "Bathroom", "x0": 15, "z0": 1, "x1": 28, "z1": 8}]


class FloorsAndFinishesTests(unittest.TestCase):
    def test_smaller_top_floor_has_waterproofed_terrace(self):
        top = box_model(nx=30, nz=15)
        e = estimate_detailed(floors=[floor_model(box_model(), ROOMS), floor_model(top, [])])
        terrace = 30 * 25 * 0.09 - 30 * 15 * 0.09
        self.assertAlmostEqual(e["geometry"]["exposed_roof_m2"], terrace + 30 * 15 * 0.09, delta=0.1)
        self.assertEqual(e["summary"]["storeys"], 2)
        self.assertEqual([f["name"] for f in e["floors"]], ["Ground floor", "First floor"])

    def test_room_types_get_default_finishes(self):
        e = estimate_detailed(floors=[floor_model(box_model(), ROOMS)])
        bath = next(f for f in e["finish_schedule"] if f["name"] == "Bathroom")
        self.assertEqual(bath["type"], "bathroom")
        self.assertEqual(bath["flooring"], "Anti-skid ceramic")
        self.assertEqual(bath["dado_m"], 2.1)

    def test_marble_costs_more_than_vitrified(self):
        plain = estimate_detailed(floors=[floor_model(box_model(), ROOMS)])["summary"]["total"]
        rooms = [dict(ROOMS[0], finish={"floor": "marble", "ceiling": "gypsum"}), ROOMS[1]]
        fancy = estimate_detailed(floors=[floor_model(box_model(), rooms)])["summary"]["total"]
        self.assertGreater(fancy, plain)

    def test_opening_specs_change_price_and_marks(self):
        m = box_model()
        for y in range(1, 8):
            for x in (14, 15, 16):
                m["v"].remove([f"{x},{y},24", "wall"]); m["v"].append([f"{x},{y},24", "door"])
        auto = estimate_detailed(floors=[floor_model(m, ROOMS)])
        self.assertEqual(auto["openings"][0]["spec"], "main")         # widest outside ground-floor door
        self.assertEqual(auto["openings"][0]["mark"], "D1")
        flush = estimate_detailed(floors=[floor_model(m, ROOMS)], opening_specs={"0|14,24": "flush"})
        self.assertLess(flush["summary"]["total"], auto["summary"]["total"])

    def test_drawn_stairs_and_railings(self):
        top = floor_model(box_model(), [])
        plain = estimate_detailed(floors=[floor_model(box_model(), ROOMS), top])
        self.assertTrue(any("No staircase drawn" in a for a in plain["assumptions"]))
        stairs = [{"x0": 1, "z0": 1, "x1": 8, "z1": 15}]
        drawn = estimate_detailed(floors=[{**floor_model(box_model(), ROOMS), "stairs": stairs}, top])
        items = [i["description"] for sec in drawn["sections"] for i in sec["items"]]
        self.assertTrue(any("staircase (1 drawn" in d for d in items))
        glass = estimate_detailed(floors=[floor_model(box_model(), ROOMS), top], options={"edge": "glass"})
        self.assertGreater(glass["summary"]["total"], plain["summary"]["total"])
        self.assertTrue(any("Toughened glass railing" in i["description"] for sec in glass["sections"] for i in sec["items"]))

    def test_balcony_edges_counted(self):
        g = box_model()
        upper = box_model()
        for x in range(30):          # a 0.9 m balcony slab beyond the front wall
            for z in (25, 26, 27):
                upper["v"].append([f"{x},0,{z}", "floor"])
        e = estimate_detailed(floors=[floor_model(g, []), floor_model(upper, [])], options={"edge": "ms"})
        rail = next(i for sec in e["sections"] for i in sec["items"] if i["description"].startswith("MS railing"))
        self.assertGreater(rail["qty"], 9)     # front edge 9 m plus the two ends

    def test_round_room_and_dome(self):
        from geometry import shape_area
        circle = {"kind": "ellipse", "cx": 15, "cz": 12.5, "rx": 8, "rz": 8}
        rooms = [{"name": "Round hall", "x0": 7, "z0": 4, "x1": 22, "z1": 20, "shape": circle}]
        e = estimate_detailed(floors=[floor_model(box_model(), rooms)])
        hall = e["finish_schedule"][0]
        self.assertAlmostEqual(hall["area_m2"], shape_area(circle), delta=0.6)   # grid cells vs true circle
        dome = {"form": "dome", "rise": 2.4, "cover": "rcc", "shape": circle}
        with_dome = estimate_detailed(floors=[{**floor_model(box_model(), rooms), "roofs": [dome]}])
        self.assertGreater(with_dome["summary"]["total"], e["summary"]["total"])
        items = [i["description"] for sec in with_dome["sections"] for i in sec["items"]]
        self.assertTrue(any(d.startswith("Dome: RCC shell") for d in items))

    def test_gable_roof_has_end_walls_and_tiles(self):
        gable = {"form": "gable", "rise": 1.5, "cover": "tiles", "axis": "x",
                 "shape": {"kind": "rect", "x0": 0, "z0": 0, "x1": 29, "z1": 24}}
        e = estimate_detailed(floors=[{**floor_model(box_model(), ROOMS), "roofs": [gable]}])
        items = {i["description"]: i for sec in e["sections"] for i in sec["items"]}
        ends = next(v for k, v in items.items() if "gable / end walls" in k)
        self.assertAlmostEqual(ends["qty"], 2 * (7.5 * 1.5 / 2), delta=0.1)       # two triangles 7.5 m × 1.5 m
        self.assertTrue(any("clay roof tiles" in k for k in items))

    def test_bad_roof_is_rejected(self):
        c = app.test_client()
        bad = {"form": "gable", "rise": 1, "shape": {"kind": "polygon", "cx": 5, "cz": 5, "r": 4, "sides": 8}}
        r = c.post("/estimate/detailed", json={"floors": [{"voxels": voxels(box_model()), "roofs": [bad]}]})
        self.assertEqual(r.status_code, 400)

    def test_bad_finish_is_rejected(self):
        c = app.test_client()
        bad = [dict(ROOMS[0], finish={"floor": "gold"})]
        r = c.post("/estimate/detailed", json={"floors": [{"voxels": voxels(box_model()), "rooms": bad}]})
        self.assertEqual(r.status_code, 400)
        self.assertIn("gold", r.json["error"])
        r = c.post("/estimate/detailed", json={"floors": [{"voxels": voxels(box_model()), "rooms": ROOMS}],
                                               "opening_specs": {"0|1,1": "castle"}})
        self.assertEqual(r.status_code, 400)


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.c = app.test_client()
        r = self.c.post("/api/projects", json={"name": "Block A", "author": "Asha", "data": box_model(),
                                               "info": {"client": "Mr Rao", "project_code": "BLK-A"}})
        self.assertEqual(r.status_code, 201, r.json)
        self.p = r.json

    def test_create_and_list(self):
        self.assertEqual(self.p["latest_rev"], 1)
        self.assertEqual(self.p["status"], "Draft")
        self.assertEqual(self.p["info"]["client"], "Mr Rao")
        names = [p["name"] for p in self.c.get("/api/projects").json["projects"]]
        self.assertIn("Block A", names)

    def test_revisions_and_conflict(self):
        pid = self.p["id"]
        model = box_model(storeys=2)
        r = self.c.post(f"/api/projects/{pid}/revisions",
                        json={"author": "Ravi", "note": "Add first floor", "data": model, "base_rev": 1})
        self.assertEqual(r.status_code, 201, r.json)
        self.assertEqual(r.json["rev"], 2)
        # A second person still on Rev 1 gets a conflict instead of overwriting.
        r = self.c.post(f"/api/projects/{pid}/revisions",
                        json={"author": "Meera", "note": "Old copy", "data": box_model(), "base_rev": 1})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json["latest_rev"], 2)
        revs = self.c.get(f"/api/projects/{pid}/revisions").json["revisions"]
        self.assertEqual([x["rev"] for x in revs], [2, 1])
        self.assertGreater(revs[0]["summary"]["total"], revs[1]["summary"]["total"])

    def test_compare(self):
        pid = self.p["id"]
        self.c.post(f"/api/projects/{pid}/revisions",
                    json={"author": "Ravi", "note": "G+1", "data": box_model(storeys=2), "base_rev": 1})
        r = self.c.get(f"/api/projects/{pid}/compare?a=1&b=2").json
        self.assertGreater(r["totals"]["diff"], 0)
        self.assertIn("Floors: 1 → 2", r["changes"]["settings"])

    def test_approval_locks_edits(self):
        pid = self.p["id"]
        self.assertEqual(self.c.post(f"/api/projects/{pid}/status", json={"author": "Asha", "status": "Approved"}).status_code, 409)
        self.c.post(f"/api/projects/{pid}/status", json={"author": "Asha", "status": "In review"})
        r = self.c.post(f"/api/projects/{pid}/status", json={"author": "Head", "status": "Approved"})
        self.assertTrue(r.json["locked"])
        r = self.c.post(f"/api/projects/{pid}/revisions",
                        json={"author": "Ravi", "note": "late change", "data": box_model(), "base_rev": 1})
        self.assertEqual(r.status_code, 423)

    def test_team_and_comments(self):
        pid = self.p["id"]
        r = self.c.post(f"/api/projects/{pid}/members", json={"author": "Asha", "name": "Ravi", "role": "Structural engineer"})
        self.assertEqual(len(r.json["members"]), 2)
        self.assertEqual(self.c.post(f"/api/projects/{pid}/members",
                                     json={"author": "Asha", "name": "Ravi", "role": "Client"}).status_code, 409)
        self.assertEqual(self.c.post(f"/api/projects/{pid}/members",
                                     json={"author": "Asha", "name": "X", "role": "Wizard"}).status_code, 400)
        cm = self.c.post(f"/api/projects/{pid}/comments",
                         json={"author": "Ravi", "text": "Column needed here", "x": 5, "z": 6, "assignee": "Asha"}).json
        self.assertEqual(cm["status"], "Open")
        r = self.c.patch(f"/api/projects/{pid}/comments/{cm['id']}", json={"author": "Asha", "status": "Resolved"})
        self.assertEqual(r.json["comments"][0]["resolved_by"], "Asha")
        actions = [a["action"] for a in self.c.get(f"/api/projects/{pid}/activity").json["activity"]]
        self.assertIn("resolved a comment", actions)

    def test_per_floor_project_compare(self):
        pid = self.p["id"]
        g = box_model()
        per_floor = {**g, "floors": [{"v": g["v"], "rooms": [{"id": "r1", "name": "Living Room", "x0": 1, "z0": 1, "x1": 28, "z1": 23}]},
                                     {"v": box_model(nx=30, nz=15)["v"], "rooms": []}]}
        r = self.c.post(f"/api/projects/{pid}/revisions",
                        json={"author": "Ravi", "note": "Smaller first floor", "data": per_floor, "base_rev": 1})
        self.assertEqual(r.status_code, 201, r.json)
        cmp = self.c.get(f"/api/projects/{pid}/compare?a=1&b=2").json
        self.assertIn("Floors: 1 → 2", cmp["changes"]["settings"])

    def test_validation(self):
        self.assertEqual(self.c.post("/api/projects", json={"name": "", "author": "A", "data": box_model()}).status_code, 400)
        self.assertEqual(self.c.post("/api/projects", json={"name": "X", "author": "A", "data": {"v": []}}).status_code, 400)
        self.assertEqual(self.c.get("/api/projects/nope").status_code, 404)


if __name__ == "__main__":
    unittest.main()
