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
                       estimate_detailed, validate_detailed_request)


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
        return jsonify({"error": "Estimate failed.", "detail": str(e)}), 500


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

    error = validate_detailed_request(voxels, rates, options)
    if error:
        return jsonify({"error": error}), 400

    if not isinstance(rooms, list) or not all(isinstance(r, str) for r in rooms):
        return jsonify({"error": "'rooms' must be a list of room names."}), 400

    if state is not None and not isinstance(state, str):
        return jsonify({"error": "State must be a text string like 'Maharashtra'."}), 400

    if budget is not None and (
        isinstance(budget, bool) or not isinstance(budget, (int, float)) or budget <= 0
    ):
        return jsonify({"error": "Budget must be a positive number in INR."}), 400

    try:
        result = estimate_detailed(voxels, rooms=rooms, state=state or None, rates=rates,
                                   budget=budget, options=options)
        if "error" in result:
            return jsonify(result), 400
        return jsonify(result), 200
    except Exception as e:
        return jsonify({"error": "Estimate failed.", "detail": str(e)}), 500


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
    import os
    app.run(debug=True, port=int(os.environ.get("PORT", 5000)))
