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

    def test_validation(self):
        self.assertEqual(self.c.post("/api/projects", json={"name": "", "author": "A", "data": box_model()}).status_code, 400)
        self.assertEqual(self.c.post("/api/projects", json={"name": "X", "author": "A", "data": {"v": []}}).status_code, 400)
        self.assertEqual(self.c.get("/api/projects/nope").status_code, 404)


if __name__ == "__main__":
    unittest.main()
