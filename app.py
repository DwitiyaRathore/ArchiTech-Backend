# ============================================================
# app.py
# This is the Flask web server — the "bridge" between the
# frontend (browser) and all our Python calculation modules.
# The frontend sends requests here, we process them, and
# send back JSON responses.
# ============================================================


# ── IMPORTS ─────────────────────────────────────────────────

# "Flask" is the web framework — it lets Python listen for
# requests from the browser.
# "request" lets us READ the data the frontend sends us.
# "jsonify" converts Python dictionaries into JSON responses.
from flask import Flask, request, jsonify, send_from_directory

# Import Dwiti's functions — exact names, no changes.
from bill_generator import generate_bill
from materials_db import MATERIALS

# Import your own functions from Module 1 and 2.
from regional_prices import adjust_for_region, STATE_MULTIPLIERS
from budget_optimizer import optimize_budget

# Detailed, geometry-based estimate used by the editor.
from estimator import (DEFAULT_RATES, UNITS, SPEC_PRESETS, MAX_STOREYS,
                       estimate_detailed, validate_detailed_request, finish_catalogue)


# ── CREATE THE FLASK APP ─────────────────────────────────────

# This creates the Flask application object.
# "__name__" is a built-in Python variable that just means
# "this current file". Flask needs it to set itself up.
#
# "static_folder" tells Flask where the frontend files live
# (index.html, app.js, style.css). Flask serves them for us,
# so the whole app runs from one command: python app.py
app = Flask(__name__, static_folder="static", static_url_path="/static")

# Keep dictionaries in the order we wrote them (e.g. rates grouped by type).
app.json.sort_keys = False

# Reject request bodies over 8 MB (a large project model is ~1–2 MB).
app.config["MAX_CONTENT_LENGTH"] = 8 * 1024 * 1024


# ============================================================
# ROUTE 0 — GET /   (the frontend)
# ============================================================

# When the user opens http://localhost:5000 in the browser,
# send them the 3D editor page.
@app.route("/", methods=["GET"])
def index():
    return send_from_directory(app.static_folder, "index.html")


# ============================================================
# HELPER FUNCTION — validate_voxels()
# ============================================================

# This is a small reusable function we will call inside every
# route to check if the voxel data sent by the frontend is valid.
# Instead of copy-pasting the same checks 4 times, we write it
# once here and call it wherever needed.

def validate_voxels(voxels):

    # Check 1: Did the frontend actually send voxels at all?
    # "if not voxels" is True when voxels is None or empty.
    if not voxels:
        return "Missing 'voxels' in request."

    # Check 2: Is it a dictionary? (not a number or text string)
    # "isinstance(voxels, dict)" returns True only if voxels is a dict.
    if not isinstance(voxels, dict):
        return "Voxels must be a JSON object like {wall: 200, floor: 80}."

    # Check 3: Must have at least one of these five valid voxel types.
    # "valid_keys" is a set (like a list but faster for checking membership).
    valid_keys = {"wall", "floor", "roof", "window", "door"}

    # "voxels.keys()" gets all the keys the frontend sent.
    # "set(...)" converts them to a set so we can compare.
    # If none of the sent keys are in valid_keys, it's wrong data.
    if not set(voxels.keys()).intersection(valid_keys):
        return "Voxels must contain at least one of: wall, floor, roof, window, door."

    # Check 4: Every value must be a non-negative number.
    # We loop through each key-value pair in the voxels dictionary.
    for key, value in voxels.items():

        # "isinstance(value, (int, float))" → must be a number
        # "value < 0" → must not be negative
        if not isinstance(value, (int, float)) or value < 0:
            return f"Voxel '{key}' must be a non-negative number. Got: {value}"

    # If all checks passed, return None (meaning "no error").
    return None


# ============================================================
# ROUTE 1 — POST /calculate
# ============================================================

# "@app.route(...)" is called a "decorator". It tells Flask:
# "When the frontend sends a POST request to /calculate,
#  run the function directly below this line."
@app.route("/calculate", methods=["POST"])
def calculate():
    # "def calculate():" defines the function for this route.
    # Flask automatically calls this when a request arrives.

    # ── READ THE JSON DATA FROM THE REQUEST ─────────────────

    # "request.get_json()" reads the JSON body the frontend sent.
    # "silent=True" means: if the body isn't valid JSON, don't
    # crash — just return None instead.
    data = request.get_json(silent=True)

    # If data is None (frontend sent nothing or invalid JSON):
    if data is None:
        # "jsonify({...})" converts a Python dict to a JSON response.
        # "400" is an HTTP status code meaning "Bad Request".
        return jsonify({"error": "Request body must be valid JSON."}), 400

    # ── EXTRACT VOXELS FROM THE DATA ────────────────────────

    # ".get("voxels")" safely reads the "voxels" key from data.
    # If "voxels" key doesn't exist, it returns None (no crash).
    voxels = data.get("voxels")

    # ── VALIDATE VOXELS ─────────────────────────────────────

    # Call our helper function. If it returns a string, there's an error.
    error = validate_voxels(voxels)

    # "if error" is True when error is a non-empty string.
    if error:
        return jsonify({"error": error}), 400

    # ── CALL DWITI'S FUNCTION AND RETURN THE RESULT ─────────

    # "try/except" means: try running this code, and if anything
    # goes wrong (unexpected crash), catch the error gracefully.
    try:
        bill = generate_bill(voxels)
        # "200" is HTTP status code meaning "OK / Success".
        return jsonify(bill), 200

    except Exception as e:
        # "str(e)" converts the Python error message to text.
        return jsonify({"error": "Calculation failed.", "detail": str(e)}), 500


# ============================================================
# ROUTE 2 — POST /calculate-with-region
# ============================================================

@app.route("/calculate-with-region", methods=["POST"])
def calculate_with_region():

    data = request.get_json(silent=True)

    if data is None:
        return jsonify({"error": "Request body must be valid JSON."}), 400

    # Extract both fields from the request
    voxels = data.get("voxels")
    state  = data.get("state")

    # Validate voxels using our helper
    error = validate_voxels(voxels)
    if error:
        return jsonify({"error": error}), 400

    # Validate state separately
    # "if not state" catches None (missing) and "" (empty string)
    if not state:
        return jsonify({"error": "Missing 'state' in request."}), 400

    # "isinstance(state, str)" makes sure state is text, not a number
    if not isinstance(state, str):
        return jsonify({"error": "State must be a text string like 'Maharashtra'."}), 400

    try:
        # Step 1: Generate the base bill
        bill = generate_bill(voxels)

        # Step 2: Adjust costs for the chosen state
        adjusted_bill = adjust_for_region(bill, state)

        # Step 3: Check if adjust_for_region returned an error dict
        # (This happens when the state name is not in our dictionary)
        if "error" in adjusted_bill:
            return jsonify(adjusted_bill), 400

        return jsonify(adjusted_bill), 200

    except Exception as e:
        return jsonify({"error": "Calculation failed.", "detail": str(e)}), 500


# ============================================================
# ROUTE 3 — POST /optimize
# ============================================================

@app.route("/optimize", methods=["POST"])
def optimize():

    data = request.get_json(silent=True)

    if data is None:
        return jsonify({"error": "Request body must be valid JSON."}), 400

    voxels = data.get("voxels")
    budget = data.get("budget")

    # Validate voxels
    error = validate_voxels(voxels)
    if error:
        return jsonify({"error": error}), 400

    # Validate budget
    if budget is None:
        return jsonify({"error": "Missing 'budget' in request."}), 400

    if not isinstance(budget, (int, float)) or budget <= 0:
        return jsonify({"error": "Budget must be a positive number in INR."}), 400

    try:
        bill         = generate_bill(voxels)
        optimization = optimize_budget(bill, budget)

        # Check if optimize_budget returned an error dict
        if "error" in optimization:
            return jsonify(optimization), 400

        return jsonify(optimization), 200

    except Exception as e:
        return jsonify({"error": "Optimization failed.", "detail": str(e)}), 500


# ============================================================
# ROUTE 4 — POST /optimize-with-region
# ============================================================

@app.route("/optimize-with-region", methods=["POST"])
def optimize_with_region():

    data = request.get_json(silent=True)

    if data is None:
        return jsonify({"error": "Request body must be valid JSON."}), 400

    voxels = data.get("voxels")
    budget = data.get("budget")
    state  = data.get("state")

    # Validate all three inputs
    error = validate_voxels(voxels)
    if error:
        return jsonify({"error": error}), 400

    if not state or not isinstance(state, str):
        return jsonify({"error": "Missing or invalid 'state'. Must be text like 'Maharashtra'."}), 400

    if budget is None or not isinstance(budget, (int, float)) or budget <= 0:
        return jsonify({"error": "Missing or invalid 'budget'. Must be a positive number."}), 400

    try:
        # Step 1: Base bill
        bill = generate_bill(voxels)

        # Step 2: Adjust for region
        adjusted_bill = adjust_for_region(bill, state)

        if "error" in adjusted_bill:
            return jsonify(adjusted_bill), 400

        # Step 3: Optimize the REGION-ADJUSTED bill against the budget
        optimization = optimize_budget(adjusted_bill, budget)

        if "error" in optimization:
            return jsonify(optimization), 400

        # Step 4: Return BOTH results combined in one response
        # The frontend needs both: the full bill AND the suggestions
        return jsonify({
            "adjusted_bill": adjusted_bill,
            "optimization":  optimization
        }), 200

    except Exception as e:
        return jsonify({"error": "Optimization failed.", "detail": str(e)}), 500


# ============================================================
# ROUTE 5 — GET /materials
# ============================================================

# "methods=["GET"]" means this route only accepts GET requests.
# GET requests have no body — the frontend just visits the URL.
@app.route("/materials", methods=["GET"])
def materials():

    try:
        # MATERIALS is the dictionary we imported from materials_db.py
        # We wrap it in a dict with key "materials" for clean JSON output
        return jsonify({"materials": MATERIALS}), 200

    except Exception as e:
        return jsonify({"error": "Could not load materials.", "detail": str(e)}), 500


# ============================================================
# ROUTE 6 — GET /states
# ============================================================

# The frontend uses this to fill the "State" dropdown, so the
# list of states only lives in one place (regional_prices.py).
@app.route("/states", methods=["GET"])
def states():
    return jsonify({
        "states": [
            {"name": name, "multiplier": multiplier}
            for name, multiplier in STATE_MULTIPLIERS.items()
        ]
    }), 200


# ============================================================
# ROUTE 7 — POST /estimate
# ============================================================

# One call that does everything the editor needs on each change:
#   1. base bill from the voxel counts
#   2. regional adjustment  (only if "state" is sent)
#   3. budget optimization  (only if "budget" is sent)
#
# Request:  {"voxels": {...}, "state": "Delhi", "budget": 250000}
# Response: {"bill": {...}, "optimization": {...} or null}
@app.route("/estimate", methods=["POST"])
def estimate():

    data = request.get_json(silent=True)

    if data is None:
        return jsonify({"error": "Request body must be valid JSON."}), 400

    voxels = data.get("voxels")
    state  = data.get("state")
    budget = data.get("budget")

    error = validate_voxels(voxels)
    if error:
        return jsonify({"error": error}), 400

    # "state" and "budget" are optional here, but if they are
    # sent they must be valid.
    if state is not None and not isinstance(state, str):
        return jsonify({"error": "State must be a text string like 'Maharashtra'."}), 400

    # "bool" is a subclass of int in Python, so we rule it out explicitly.
    if budget is not None and (
        isinstance(budget, bool)
        or not isinstance(budget, (int, float))
        or budget <= 0
    ):
        return jsonify({"error": "Budget must be a positive number in INR."}), 400

    try:
        bill = generate_bill(voxels)

        if state:
            bill = adjust_for_region(bill, state)
            if "error" in bill:
                return jsonify(bill), 400

        optimization = None
        if budget is not None:
            optimization = optimize_budget(bill, budget)
            if "error" in optimization:
                return jsonify(optimization), 400

        return jsonify({"bill": bill, "optimization": optimization}), 200

    except Exception as e:
        app.logger.exception("Estimate failed")
        return jsonify({"error": "Estimate failed. Please check the design and try again."}), 500


# ============================================================
# ROUTE 8 — GET /rates
# ============================================================

# Default unit rates, so the frontend can show and edit them.
@app.route("/rates", methods=["GET"])
def rates():
    return jsonify({
        "rates": DEFAULT_RATES,
        # units each rate can be entered in: [{"unit": "brass", "factor": 2.83}, ...]
        "units": {k: [{"unit": u, "factor": f} for u, f in v] for k, v in UNITS.items()},
        "presets": SPEC_PRESETS,
        "max_storeys": MAX_STOREYS,
        # room types with default finishes, and the door/window types
        "finishes": finish_catalogue(),
    }), 200


# ============================================================
# ROUTE 9 — POST /estimate/detailed
# ============================================================

# The full, geometry-based estimate (see estimator.py).
#
# Request:
#   {"voxels": [[x, y, z, "wall"], ...],
#    "rooms":  ["Kitchen", "Bedroom"],        optional
#    "state":  "Delhi",                       optional
#    "budget": 1500000,                       optional
#    "rates":  {"cement": 400,                optional overrides, in the
#               "sand": {"rate": 6800, "unit": "brass"}},   base unit or any listed unit
#    "options": {"storeys": 2, "internal_wall": 0.115}}     optional
@app.route("/estimate/detailed", methods=["POST"])
def estimate_detailed_route():

    data = request.get_json(silent=True)
    if data is None:
        return jsonify({"error": "Request body must be valid JSON."}), 400

    voxels = data.get("voxels")
    rooms  = data.get("rooms") or []
    state  = data.get("state")
    budget = data.get("budget")
    rates  = data.get("rates")
    options = data.get("options")
    floors = data.get("floors")                 # per-floor layouts (new)
    opening_specs = data.get("opening_specs")   # door/window types (new)

    error = validate_detailed_request(voxels, rates, options, floors, opening_specs)
    if error:
        return jsonify({"error": error}), 400

    if floors is None and (not isinstance(rooms, list) or not all(isinstance(r, str) for r in rooms)):
        return jsonify({"error": "'rooms' must be a list of room names."}), 400

    if state is not None and not isinstance(state, str):
        return jsonify({"error": "State must be a text string like 'Maharashtra'."}), 400

    if budget is not None and (
        isinstance(budget, bool) or not isinstance(budget, (int, float)) or budget <= 0
    ):
        return jsonify({"error": "Budget must be a positive number in INR."}), 400

    try:
        result = estimate_detailed(voxels, rooms=rooms, state=state or None, rates=rates,
                                   budget=budget, options=options, floors=floors,
                                   opening_specs=opening_specs)
        if "error" in result:
            return jsonify(result), 400
        return jsonify(result), 200
    except Exception as e:
        app.logger.exception("Estimate failed")
        return jsonify({"error": "Estimate failed. Please check the design and try again."}), 500


# ============================================================
# TEAM WORKSPACE API  (/api/projects/...)
# Shared projects with revisions, team, comments and approval.
# No login yet: "author" is the name the person picked. Do not
# expose this server publicly until authentication is added.
# ============================================================

import projects_store as store
from estimator import MAX_VOXELS

store.init_db()


def _parse_blocks(v):
    if not isinstance(v, list):
        raise store.StoreError("Project data has no blocks.")
    out = []
    for entry in v:
        if not (isinstance(entry, list) and len(entry) == 2 and isinstance(entry[0], str)):
            raise store.StoreError("Project blocks must be [\"x,y,z\", type] pairs.")
        try:
            x, y, z = (int(n) for n in entry[0].split(","))
        except ValueError:
            raise store.StoreError("Project blocks must be [\"x,y,z\", type] pairs.")
        out.append([x, y, z, entry[1]])
    return out


ROOM_KEYS = ("name", "type", "x0", "z0", "x1", "z1", "finish", "shape")


def model_floors(data):
    """[(blocks, rooms)] for a saved project, old (one typical floor) or new (per floor) format."""
    if isinstance(data.get("floors"), list):
        return [(f.get("v", []), f.get("rooms", []), f.get("stairs", []), f.get("roofs", []))
                for f in data["floors"] if isinstance(f, dict)]
    storeys = data.get("storeys", 1) if isinstance(data.get("storeys"), int) else 1
    return [(data.get("v", []), data.get("rooms", []), [], [])] * max(1, min(storeys, 4))


def project_estimate(data):
    """Runs the detailed estimate for a saved project model."""
    floors = []
    total = 0
    for v, rooms, stairs, roofs in model_floors(data):
        blocks = _parse_blocks(v)
        total += len(blocks)
        floors.append({"voxels": blocks,
                       "rooms": [{k: r[k] for k in ROOM_KEYS if k in r} for r in rooms if isinstance(r, dict)],
                       "stairs": [{k: st.get(k) for k in ("x0", "z0", "x1", "z1")} for st in stairs if isinstance(st, dict)],
                       "roofs": [{k: rf.get(k) for k in ("form", "shape", "rise", "cover", "axis") if k in rf}
                                 for rf in roofs if isinstance(rf, dict)]})
    if total > MAX_VOXELS:
        raise store.StoreError(f"Too many blocks (max {MAX_VOXELS}).")
    if not floors or not all(f["voxels"] for f in floors):
        raise store.StoreError("The model is empty.")
    options = {"internal_wall": data.get("internalWall", 0.115), "edge": data.get("edge", "parapet")}
    rates = data.get("rates") or None
    specs = data.get("openingSpecs") or None
    error = validate_detailed_request(None, rates, options, floors, specs)
    if error:
        raise store.StoreError(error)
    result = estimate_detailed(state=data.get("state") or None, rates=rates, options=options,
                               floors=floors, opening_specs=specs)
    if "error" in result:
        raise store.StoreError(result["error"])
    return result


def summary_of(data):
    try:
        s = project_estimate(data)["summary"]
        return {k: s[k] for k in ("total", "built_up_sqft", "cost_per_sqft", "storeys")}
    except store.StoreError:
        return {}


@app.errorhandler(store.StoreError)
def store_error(e):
    return jsonify({"error": str(e), **e.extra}), e.status


def body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise store.StoreError("Request body must be a JSON object.")
    return data


@app.route("/api/meta", methods=["GET"])
def api_meta():
    return jsonify({"statuses": store.STATUSES, "locked_statuses": sorted(store.LOCKED_STATUSES),
                    "moves": {k: sorted(v) for k, v in store.ALLOWED_MOVES.items()},
                    "roles": store.ROLES, "info_fields": store.INFO_FIELDS})


@app.route("/api/projects", methods=["GET"])
def api_list_projects():
    return jsonify({"projects": store.list_projects()})


@app.route("/api/projects", methods=["POST"])
def api_create_project():
    d = body()
    data = d.get("data")
    if not isinstance(data, dict):
        raise store.StoreError("'data' must be the project model.")
    project_estimate(data)          # refuse models the estimator cannot read
    p = store.create_project(d.get("name"), d.get("author"), data, summary_of(data),
                             d.get("info"), d.get("members"))
    return jsonify(p), 201


@app.route("/api/projects/<pid>", methods=["GET"])
def api_get_project(pid):
    rev = request.args.get("rev", type=int)
    return jsonify(store.get_project(pid, rev))


@app.route("/api/projects/<pid>", methods=["PATCH"])
def api_update_project(pid):
    d = body()
    return jsonify(store.update_project(pid, d.get("author"), d.get("name"), d.get("info")))


@app.route("/api/projects/<pid>", methods=["DELETE"])
def api_delete_project(pid):
    store.delete_project(pid, request.args.get("author"))
    return jsonify({"deleted": pid})


@app.route("/api/projects/<pid>/revisions", methods=["GET"])
def api_list_revisions(pid):
    return jsonify({"revisions": store.list_revisions(pid)})


@app.route("/api/projects/<pid>/revisions", methods=["POST"])
def api_save_revision(pid):
    d = body()
    data = d.get("data")
    if not isinstance(data, dict):
        raise store.StoreError("'data' must be the project model.")
    project_estimate(data)
    return jsonify(store.save_revision(pid, d.get("author"), d.get("note"), data, d.get("base_rev"),
                                       summary_of(data))), 201


@app.route("/api/projects/<pid>/compare", methods=["GET"])
def api_compare(pid):
    a, b = request.args.get("a", type=int), request.args.get("b", type=int)
    if not a or not b:
        raise store.StoreError("Give two revision numbers, e.g. ?a=1&b=3.")
    da, db = store.get_revision_data(pid, a), store.get_revision_data(pid, b)
    ea, eb = project_estimate(da), project_estimate(db)

    def by_name(rows, key, val):
        return {r[key]: r[val] for r in rows}

    sa, sb = by_name(ea["sections"], "name", "amount"), by_name(eb["sections"], "name", "amount")
    sections = [{"name": n, "a": sa.get(n, 0), "b": sb.get(n, 0), "diff": round(sb.get(n, 0) - sa.get(n, 0), 2)}
                for n in list(dict.fromkeys([*sa, *sb]))]
    ma = {m["key"]: m for m in ea["materials"]}
    mb = {m["key"]: m for m in eb["materials"]}
    materials = []
    for k in dict.fromkeys([*ma, *mb]):
        x, y = ma.get(k), mb.get(k)
        ref = y or x
        materials.append({"name": ref["name"], "unit": ref["unit"],
                          "a": x["quantity"] if x else 0, "b": y["quantity"] if y else 0,
                          "diff": round((y["quantity"] if y else 0) - (x["quantity"] if x else 0), 2)})

    def blocks_of(d):
        return {f"{i}|{k}": t for i, (v, *_) in enumerate(model_floors(d)) for k, t in map(tuple, v)}

    def rooms_of(d):
        return {r.get("id"): r for _, rooms, *_ in model_floors(d) for r in rooms if isinstance(r, dict)}

    va, vb = blocks_of(da), blocks_of(db)
    blocks = {"added": sum(1 for k in vb if k not in va), "removed": sum(1 for k in va if k not in vb),
              "changed": sum(1 for k in vb if k in va and va[k] != vb[k])}
    ra_full, rb_full = rooms_of(da), rooms_of(db)
    ra = {i: r.get("name") for i, r in ra_full.items()}
    rb = {i: r.get("name") for i, r in rb_full.items()}
    rooms = {"added": [rb[i] for i in rb if i not in ra], "removed": [ra[i] for i in ra if i not in rb],
             "renamed": [f"{ra[i]} → {rb[i]}" for i in rb if i in ra and ra[i] != rb[i]]}
    na, nb = len(model_floors(da)), len(model_floors(db))
    settings = [f"Floors: {na} → {nb}"] if na != nb else []
    settings += [f"{label}: {da.get(k)} → {db.get(k)}" for k, label in
                 (("internalWall", "Inner walls"), ("state", "Region"), ("edge", "Terrace edges"))
                 if da.get(k) != db.get(k)]
    sa_n = sum(len(st) for _, _, st, _ in model_floors(da)); sb_n = sum(len(st) for _, _, st, _ in model_floors(db))
    ra_n = sum(len(rf) for *_, rf in model_floors(da)); rb_n = sum(len(rf) for *_, rf in model_floors(db))
    if ra_n != rb_n:
        settings.append(f"Domes / roof forms: {ra_n} → {rb_n}")
    if sa_n != sb_n:
        settings.append(f"Staircases: {sa_n} → {sb_n}")
    refinished = [rb[i] for i in rb if i in ra_full and (ra_full[i].get("finish") != rb_full[i].get("finish")
                                                           or ra_full[i].get("type") != rb_full[i].get("type"))]
    if refinished:
        settings.append("Finishes changed: " + ", ".join(refinished))
    if da.get("openingSpecs") != db.get("openingSpecs"):
        settings.append("Door/window types changed")
    if da.get("rates") != db.get("rates"):
        settings.append("Rates changed")

    sum_a, sum_b = ea["summary"], eb["summary"]
    return jsonify({
        "a": a, "b": b,
        "totals": {"a": sum_a["total"], "b": sum_b["total"], "diff": round(sum_b["total"] - sum_a["total"], 2)},
        "built_up_sqft": {"a": sum_a["built_up_sqft"], "b": sum_b["built_up_sqft"]},
        "sections": sections, "materials": materials,
        "changes": {"blocks": blocks, "rooms": rooms, "settings": settings},
    })


@app.route("/api/projects/<pid>/status", methods=["POST"])
def api_set_status(pid):
    d = body()
    return jsonify(store.set_status(pid, d.get("author"), d.get("status"), d.get("note", "")))


@app.route("/api/projects/<pid>/members", methods=["POST"])
def api_add_member(pid):
    d = body()
    return jsonify({"members": store.add_member(pid, d.get("author"), d.get("name"), d.get("role"))}), 201


@app.route("/api/projects/<pid>/members/<int:mid>", methods=["DELETE"])
def api_remove_member(pid, mid):
    return jsonify({"members": store.remove_member(pid, request.args.get("author"), mid)})


@app.route("/api/projects/<pid>/comments", methods=["GET"])
def api_list_comments(pid):
    return jsonify({"comments": store.list_comments(pid)})


@app.route("/api/projects/<pid>/comments", methods=["POST"])
def api_add_comment(pid):
    d = body()
    return jsonify(store.add_comment(pid, d.get("author"), d.get("text"), d.get("rev"),
                                     d.get("x"), d.get("z"), d.get("assignee", ""), d.get("floor", 0))), 201


@app.route("/api/projects/<pid>/comments/<int:cid>", methods=["PATCH"])
def api_comment_status(pid, cid):
    d = body()
    return jsonify({"comments": store.set_comment_status(pid, cid, d.get("author"), d.get("status"))})


@app.route("/api/projects/<pid>/activity", methods=["GET"])
def api_activity(pid):
    return jsonify({"activity": store.list_activity(pid)})


# ============================================================
# START THE SERVER
# ============================================================

# "if __name__ == '__main__':" means:
# Only run this block if YOU run this file directly.
# If another file imports app.py, this block is skipped.
if __name__ == "__main__":

    # "app.run()" starts the Flask web server.
    # "debug=True" means: if code changes, restart automatically.
    #              Also shows detailed errors in the browser.
    # The server runs at http://localhost:5000 by default.
    # On macOS, port 5000 is often taken by AirPlay Receiver —
    # run "PORT=5050 python app.py" to use another port.
    #
    # Debug mode (auto-reload + in-browser debugger) is for your own machine
    # only: the debugger can run code, so never turn it on for a shared server.
    #   ARCHITECH_DEBUG=1 python app.py          → local development
    #   HOST=0.0.0.0 python app.py               → reachable by your office network
    import os
    debug = os.environ.get("ARCHITECH_DEBUG") == "1"
    host = os.environ.get("HOST", "127.0.0.1")
    if debug and host not in ("127.0.0.1", "localhost"):
        raise SystemExit("Refusing to start: debug mode must not be reachable from other computers.")
    app.run(debug=debug, host=host, port=int(os.environ.get("PORT", 5000)))
