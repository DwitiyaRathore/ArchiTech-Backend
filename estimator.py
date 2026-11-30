# ============================================================
# estimator.py
# Detailed, geometry-based estimate for an RCC-framed house with
# brick walls — the most common way houses are built in India —
# for 1 to 4 storeys (G to G+3), each floor with its own layout.
#
# The older calculator.py multiplies a fixed "recipe" by the
# number of blocks of each type. This module instead reads WHERE
# every block is, measures each floor like a quantity surveyor
# would, and prices each work item with standard Indian thumb
# rules — including a room-by-room finish schedule and a type for
# every door and window.
#
# Input (new):  floors = [{"voxels": [[x, y, z, "wall"], ...],
#                          "rooms": [{"name", "type"?, "x0", "z0", "x1", "z1", "finish"?}]}, ...]
#   Each floor uses local coordinates: y = 0 its floor slab, walls
#   from y = 1, its ceiling/roof slab on top. 1 block = 0.3 m.
# Input (old):  voxels + room names + options.storeys — one typical
#   floor repeated; still accepted.
#
# Everything here is an ESTIMATE for planning. Real quantities
# depend on soil, structural design and site conditions.
# ============================================================

import math
from collections import defaultdict

from regional_prices import STATE_MULTIPLIERS
from geometry import (ROOF_FORMS, ROOF_COVERS, shape_error, shape_cells, shape_perimeter,
                      roof_error, roof_measure)

# ── Geometry and design assumptions ─────────────────────────
BLOCK = 0.3                      # metres per block
FACE = BLOCK * BLOCK             # m² per block face
SQFT_PER_M2 = 10.7639

EXTERNAL_WALL = 0.23             # 9-inch brick wall
INTERNAL_WALL_OPTIONS = (0.115, 0.23)   # 4.5-inch partition or 9-inch
SLAB_THICKNESS = 0.125           # 125 mm RCC slab
FLOOR_PCC_THICKNESS = 0.10       # 100 mm PCC under ground-floor finishes
TILE_BED_THICKNESS = 0.02        # 20 mm mortar bed under floor finishes
WALL_TILE_BED = 0.012            # 12 mm mortar behind wall tiles
SKIRTING_HEIGHT = 0.10
BEAM_SIZE = (0.23, 0.30)
LINTEL_DEPTH = 0.15
LINTEL_BEARING = 0.15
FOUNDATION_DEPTH = 1.5
PLINTH_HEIGHT = 0.45
PARAPET_HEIGHT = 0.9
MAX_COLUMN_SPACING = 12          # blocks (3.6 m)
MAX_STOREYS = 4

FOOTING_BY_STOREYS = {1: (1.2, 0.35), 2: (1.5, 0.40), 3: (1.8, 0.45), 4: (2.1, 0.50)}  # side, avg depth
COLUMN_BY_STOREYS = {1: (0.23, 0.30), 2: (0.23, 0.30), 3: (0.23, 0.45), 4: (0.30, 0.45)}
STAIRCASE_M3_PER_FLOOR = 2.2    # used when stairs are not drawn
ROOF_SHELL_THICKNESS = 0.12      # RCC dome / vault / sloped slab
STAIR_M3_PER_M2 = 0.40           # waist slab + steps of a dog-legged stair, per m² of stair plan
STAIR_FINISH_FACTOR = 1.25       # tread + riser finish area per m² of stair plan
EDGES = {"parapet": ("Brick parapet 115 mm, 0.9 m", None),
         "ms": ("MS railing, 0.9 m", "railing_ms"),
         "ss": ("Stainless steel railing", "railing_ss"),
         "glass": ("Toughened glass railing", "railing_glass")}

INTERNAL_PLASTER = 0.012
EXTERNAL_PLASTER = 0.020
CEILING_PLASTER = 0.006

MORTAR_PER_M3_BRICKWORK = 0.27
BRICKS_PER_M3 = 500

STEEL_KG_PER_M3 = {"footing": 80, "column": 180, "beam": 130, "slab": 85, "lintel": 90, "stair": 110}

MIXES = {
    "M20":       (1, 1.5, 3, 1.54),
    "PCC 1:4:8": (1, 4, 8, 1.54),
    "CM 1:6":    (1, 6, 0, 1.33),
    "CM 1:4":    (1, 4, 0, 1.33),
    "CM 1:3":    (1, 3, 0, 1.33),
}
CEMENT_BAGS_PER_M3 = 1440 / 50

PUTTY_KG_PER_M2 = 0.8
PAINT_INT_L_PER_M2 = 0.27        # primer + 2 coats
PAINT_EXT_L_PER_M2 = 0.30

WASTAGE = {
    "cement": 0.02, "steel": 0.03, "bricks": 0.05, "sand": 0.05, "aggregate": 0.05,
    "tiles": 0.07, "tiles_ceramic": 0.07, "tiles_antiskid": 0.07, "marble": 0.08, "granite": 0.08,
    "kota": 0.07, "wall_tiles": 0.07,
    "putty": 0.03, "paint_int": 0.03, "paint_ext": 0.03, "paint_distemper": 0.03, "paint_premium": 0.03,
}

# ── Default rates (₹, incl. GST, indicative late-2026) ──────
DEFAULT_RATES = {
    # core materials
    "cement":        {"label": "Cement (OPC 53)",              "unit": "bag",   "rate": 380,   "group": "material"},
    "steel":         {"label": "TMT steel Fe500",              "unit": "kg",    "rate": 60,    "group": "material"},
    "bricks":        {"label": "Red clay bricks",              "unit": "nos",   "rate": 8,     "group": "material"},
    "sand":          {"label": "River sand",                   "unit": "m³",    "rate": 2400,  "group": "material"},
    "aggregate":     {"label": "20 mm aggregate",              "unit": "m³",    "rate": 1900,  "group": "material"},
    "waterproofing": {"label": "Roof waterproofing coat",      "unit": "m²",    "rate": 95,    "group": "material"},
    "putty":         {"label": "Wall putty",                   "unit": "kg",    "rate": 18,    "group": "material"},
    "paint_ext":     {"label": "Exterior emulsion + primer",   "unit": "L",     "rate": 380,   "group": "material"},
    # finishes (chosen room by room)
    "tiles":           {"label": "Vitrified floor tiles",      "unit": "m²",    "rate": 650,   "group": "finishes"},
    "tiles_ceramic":   {"label": "Ceramic floor tiles",        "unit": "m²",    "rate": 420,   "group": "finishes"},
    "tiles_antiskid":  {"label": "Anti-skid ceramic tiles",    "unit": "m²",    "rate": 520,   "group": "finishes"},
    "marble":          {"label": "Marble flooring",            "unit": "m²",    "rate": 1400,  "group": "finishes"},
    "granite":         {"label": "Granite flooring",           "unit": "m²",    "rate": 1700,  "group": "finishes"},
    "kota":            {"label": "Kota stone",                 "unit": "m²",    "rate": 700,   "group": "finishes"},
    "ips_flooring":    {"label": "IPS / cement flooring (laid)", "unit": "m²",  "rate": 450,   "group": "finishes"},
    "wall_tiles":      {"label": "Wall (dado) tiles",          "unit": "m²",    "rate": 480,   "group": "finishes"},
    "paint_distemper": {"label": "Acrylic distemper + primer", "unit": "L",     "rate": 130,   "group": "finishes"},
    "paint_int":       {"label": "Interior emulsion + primer", "unit": "L",     "rate": 260,   "group": "finishes"},
    "paint_premium":   {"label": "Premium emulsion + primer",  "unit": "L",     "rate": 420,   "group": "finishes"},
    "ceiling_pop":     {"label": "POP false ceiling (fixed)",  "unit": "m²",    "rate": 800,   "group": "finishes"},
    "ceiling_gypsum":  {"label": "Gypsum false ceiling (fixed)", "unit": "m²",  "rate": 1000,  "group": "finishes"},
    # doors and windows (chosen opening by opening)
    "door":          {"label": "Flush door with frame",        "unit": "m²",    "rate": 6500,  "group": "openings"},
    "door_main":     {"label": "Teak main door with frame",    "unit": "m²",    "rate": 18000, "group": "openings"},
    "door_pvc":      {"label": "PVC door (bathrooms)",         "unit": "m²",    "rate": 3800,  "group": "openings"},
    "door_fittings": {"label": "Door hardware set",            "unit": "set",   "rate": 1800,  "group": "openings"},
    "window":        {"label": "Aluminium sliding window",     "unit": "m²",    "rate": 5500,  "group": "openings"},
    "window_upvc":   {"label": "uPVC window",                  "unit": "m²",    "rate": 7500,  "group": "openings"},
    "window_wood":   {"label": "Wooden window with glass",     "unit": "m²",    "rate": 9000,  "group": "openings"},
    "grill":         {"label": "MS window grill",              "unit": "m²",    "rate": 3200,  "group": "openings"},
    "roof_tiles":    {"label": "Clay roof tiles (Mangalore), laid", "unit": "m²", "rate": 900,  "group": "roofing"},
    "metal_roofing": {"label": "Metal roof sheet on steel frame", "unit": "m²",   "rate": 1300,  "group": "roofing"},
    "railing_ms":    {"label": "MS railing (painted)",         "unit": "rm",    "rate": 2200,  "group": "openings"},
    "railing_ss":    {"label": "Stainless steel railing",      "unit": "rm",    "rate": 4800,  "group": "openings"},
    "railing_glass": {"label": "Glass railing with SS posts",  "unit": "rm",    "rate": 9500,  "group": "openings"},
    # services
    "electrical":    {"label": "Electrical (wiring, points)",  "unit": "m²",    "rate": 1000,  "group": "services"},
    "plumbing":      {"label": "Plumbing (pipes, tank)",       "unit": "m²",    "rate": 650,   "group": "services"},
    "bathroom":      {"label": "Bathroom fixtures set",        "unit": "set",   "rate": 30000, "group": "services"},
    "kitchen":       {"label": "Kitchen platform + sink",      "unit": "set",   "rate": 35000, "group": "services"},
    "excavation":    {"label": "Excavation",                   "unit": "m³",    "rate": 300,   "group": "earthwork"},
    # labour and margins
    "labour":        {"label": "Labour (all trades)",          "unit": "sq ft", "rate": 400,   "group": "labour"},
    "contractor":    {"label": "Contractor overhead & profit", "unit": "%",     "rate": 10,    "group": "margin"},
    "contingency":   {"label": "Contingency",                  "unit": "%",     "rate": 5,     "group": "margin"},
    # cheaper alternatives the optimizer can suggest
    "bricks_flyash": {"label": "Fly ash bricks",               "unit": "nos",   "rate": 6,     "group": "alternative"},
    "cement_ppc":    {"label": "Cement (PPC)",                 "unit": "bag",   "rate": 355,   "group": "alternative"},
    "sand_msand":    {"label": "M-sand",                       "unit": "m³",    "rate": 1800,  "group": "alternative"},
    "paint_ext_std": {"label": "Standard exterior paint",      "unit": "L",     "rate": 280,   "group": "alternative"},
}

# ── Units users can price in ────────────────────────────────
CFT = 0.0283168
SQFT = 1 / SQFT_PER_M2
_VOLUME_SAND = [("m³", 1), ("cft", CFT), ("brass", 100 * CFT), ("tonne", 1 / 1.6)]
_VOLUME_AGG = [("m³", 1), ("cft", CFT), ("brass", 100 * CFT), ("tonne", 1 / 1.5)]
_AREA = [("m²", 1), ("sq ft", SQFT)]
_CEMENT = [("bag", 1), ("kg", 1 / 50), ("tonne", 20)]
_BRICKS = [("nos", 1), ("1000 nos", 1000)]
_PAINT = [("L", 1), ("4 L tin", 4), ("10 L bucket", 10), ("20 L bucket", 20)]
_SET = [("set", 1)]
_RUN = [("rm", 1), ("running ft", 0.3048)]

UNITS = {
    "cement": _CEMENT, "cement_ppc": _CEMENT,
    "steel": [("kg", 1), ("quintal", 100), ("tonne", 1000)],
    "bricks": _BRICKS, "bricks_flyash": _BRICKS,
    "sand": _VOLUME_SAND, "sand_msand": _VOLUME_SAND,
    "aggregate": _VOLUME_AGG,
    "putty": [("kg", 1), ("20 kg bag", 20), ("40 kg bag", 40)],
    "excavation": [("m³", 1), ("cft", CFT), ("brass", 100 * CFT)],
    "labour": [("sq ft", 1), ("m²", SQFT_PER_M2)],
    "door_fittings": _SET, "bathroom": _SET, "kitchen": _SET,
    "railing_ms": _RUN, "railing_ss": _RUN, "railing_glass": _RUN,
    "contractor": [("%", 1)], "contingency": [("%", 1)],
}
for _k in ("roof_tiles", "metal_roofing", "tiles", "tiles_ceramic", "tiles_antiskid", "marble", "granite", "kota", "ips_flooring", "wall_tiles",
           "ceiling_pop", "ceiling_gypsum", "waterproofing", "door", "door_main", "door_pvc", "window",
           "window_upvc", "window_wood", "grill", "electrical", "plumbing"):
    UNITS[_k] = _AREA
for _k in ("paint_int", "paint_ext", "paint_ext_std", "paint_distemper", "paint_premium"):
    UNITS[_k] = _PAINT

# ── Specification presets (rates of finishes) ───────────────
SPEC_PRESETS = {
    "basic": {"label": "Basic", "rates": {
        "tiles": 420, "marble": 1000, "granite": 1300, "wall_tiles": 350, "paint_int": 180, "paint_ext": 280,
        "door": 4500, "door_main": 11000, "window": 4000, "electrical": 750, "plumbing": 500,
        "bathroom": 18000, "kitchen": 22000, "labour": 350}},
    "standard": {"label": "Standard", "rates": {}},
    "premium": {"label": "Premium", "rates": {
        "tiles": 1200, "marble": 2500, "granite": 2600, "wall_tiles": 900, "paint_int": 380, "paint_ext": 520,
        "door": 9500, "door_main": 28000, "window": 8500, "electrical": 1500, "plumbing": 1000,
        "bathroom": 60000, "kitchen": 75000, "labour": 475}},
}

# ── Finish catalogue ────────────────────────────────────────
FLOOR_FINISHES = {   # key: (label, rate key, laid on a mortar bed?)
    "vitrified": ("Vitrified tiles", "tiles", True),
    "ceramic": ("Ceramic tiles", "tiles_ceramic", True),
    "antiskid": ("Anti-skid ceramic", "tiles_antiskid", True),
    "marble": ("Marble", "marble", True),
    "granite": ("Granite", "granite", True),
    "kota": ("Kota stone", "kota", True),
    "ips": ("IPS / cement concrete", "ips_flooring", False),
}
PAINTS = {"distemper": ("Acrylic distemper", "paint_distemper", False),
          "emulsion": ("Emulsion", "paint_int", True),
          "premium": ("Premium emulsion", "paint_premium", True)}   # label, rate key, needs putty
CEILINGS = {"plain": ("Plaster & paint", None), "pop": ("POP false ceiling", "ceiling_pop"),
            "gypsum": ("Gypsum false ceiling", "ceiling_gypsum")}
DADO_HEIGHTS = [0, 0.6, 1.2, 2.1]
DOOR_SPECS = {"flush": ("Flush door, hardwood frame", ["door"]),
              "main": ("Main door, teak", ["door_main"]),
              "pvc": ("PVC door (wet areas)", ["door_pvc"])}
WINDOW_SPECS = {"aluminium": ("Aluminium sliding", ["window"]),
                "aluminium_grill": ("Aluminium sliding + MS grill", ["window", "grill"]),
                "upvc": ("uPVC", ["window_upvc"]),
                "upvc_grill": ("uPVC + MS grill", ["window_upvc", "grill"]),
                "wood": ("Wooden with glass", ["window_wood"])}

# Room types: words that identify them in a room name, and default finishes.
# "dado_cover" is the share of the walls that get wall tiles (kitchens: counter walls only).
ROOM_TYPES = {
    "bathroom":  {"label": "Bathroom / toilet", "words": ("bath", "toilet", "wc", "washroom", "powder"),
                  "finish": {"floor": "antiskid", "skirting": False, "dado": 2.1, "paint": "emulsion", "ceiling": "plain"},
                  "dado_cover": 1.0, "fixture": "bathroom"},
    "kitchen":   {"label": "Kitchen", "words": ("kitchen", "pantry"),
                  "finish": {"floor": "vitrified", "skirting": True, "dado": 0.6, "paint": "emulsion", "ceiling": "plain"},
                  "dado_cover": 0.6, "fixture": "kitchen"},
    "utility":   {"label": "Utility / wash", "words": ("utility", "wash area", "laundry"),
                  "finish": {"floor": "antiskid", "skirting": False, "dado": 1.2, "paint": "emulsion", "ceiling": "plain"},
                  "dado_cover": 1.0},
    "dining":    {"label": "Dining", "words": ("dining",),
                  "finish": {"floor": "vitrified", "skirting": True, "dado": 0, "paint": "emulsion", "ceiling": "plain"}},
    "pooja":     {"label": "Pooja room", "words": ("pooja", "puja", "prayer", "mandir"),
                  "finish": {"floor": "marble", "skirting": True, "dado": 0, "paint": "emulsion", "ceiling": "plain"}},
    "study":     {"label": "Study / office", "words": ("study", "office", "library"),
                  "finish": {"floor": "vitrified", "skirting": True, "dado": 0, "paint": "emulsion", "ceiling": "plain"}},
    "store":     {"label": "Store", "words": ("store", "storage"),
                  "finish": {"floor": "ceramic", "skirting": True, "dado": 0, "paint": "distemper", "ceiling": "plain"}},
    "balcony":   {"label": "Balcony / verandah", "words": ("balcony", "verandah", "veranda", "sit-out", "sitout", "terrace"),
                  "finish": {"floor": "antiskid", "skirting": True, "dado": 0, "paint": "emulsion", "ceiling": "plain"}},
    "staircase": {"label": "Staircase / lobby", "words": ("stair", "lobby", "passage", "corridor"),
                  "finish": {"floor": "granite", "skirting": True, "dado": 0, "paint": "emulsion", "ceiling": "plain"}},
    "parking":   {"label": "Parking", "words": ("parking", "garage", "porch", "car"),
                  "finish": {"floor": "ips", "skirting": False, "dado": 0, "paint": "distemper", "ceiling": "plain"}},
    "bedroom":   {"label": "Bedroom", "words": ("bed", "guest room", "kids"),
                  "finish": {"floor": "vitrified", "skirting": True, "dado": 0, "paint": "emulsion", "ceiling": "plain"}},
    "living":    {"label": "Living / hall", "words": ("living", "hall", "drawing", "lounge", "family"),
                  "finish": {"floor": "vitrified", "skirting": True, "dado": 0, "paint": "emulsion", "ceiling": "plain"}},
    "other":     {"label": "Other", "words": (),
                  "finish": {"floor": "vitrified", "skirting": True, "dado": 0, "paint": "emulsion", "ceiling": "plain"}},
}
OTHER_AREAS_FINISH = ROOM_TYPES["other"]["finish"]


def room_type(name, explicit=None):
    if explicit in ROOM_TYPES:
        return explicit
    n = str(name or "").lower()
    for key, t in ROOM_TYPES.items():
        if any(w in n for w in t["words"]):
            return key
    return "other"


def finish_catalogue():
    """Everything the frontend needs to show finish and opening choices."""
    return {
        "room_types": {k: {"label": v["label"], "finish": v["finish"], "words": list(v["words"])}
                       for k, v in ROOM_TYPES.items()},
        "floors": {k: v[0] for k, v in FLOOR_FINISHES.items()},
        "paints": {k: v[0] for k, v in PAINTS.items()},
        "ceilings": {k: v[0] for k, v in CEILINGS.items()},
        "dado_heights": DADO_HEIGHTS,
        "doors": {k: v[0] for k, v in DOOR_SPECS.items()},
        "windows": {k: v[0] for k, v in WINDOW_SPECS.items()},
        "edges": {k: v[0] for k, v in EDGES.items()},
        "roof_forms": {k: {"label": v[0], "footprints": list(v[1])} for k, v in ROOF_FORMS.items()},
        "roof_covers": ROOF_COVERS,
    }


BENCHMARK_PER_SQFT = {"low": 1700, "high": 2900}

STAGES = [
    "Foundation & plinth",
    "Superstructure (columns, beams, walls)",
    "Slabs & staircase",
    "Plaster & flooring",
    "Doors, windows & services",
    "Painting & finishing",
]
LABOUR_SHARE = [0.15, 0.30, 0.15, 0.20, 0.08, 0.12]

VALID_TYPES = {"wall", "floor", "roof", "window", "door"}
MAX_VOXELS = 250000
FLOOR_NAMES = ["Ground floor", "First floor", "Second floor", "Third floor"]


def unit_factor(key, unit):
    for name, factor in UNITS.get(key, []):
        if name == unit:
            return factor
    return None


# ============================================================
# Validation
# ============================================================

def _voxel_error(voxels):
    if not isinstance(voxels, list) or not voxels:
        return "'voxels' must be a non-empty list of [x, y, z, type]."
    for v in voxels:
        if (not isinstance(v, list) or len(v) != 4
                or not all(isinstance(n, int) and not isinstance(n, bool) for n in v[:3])
                or v[3] not in VALID_TYPES):
            return "Each voxel must be [x, y, z, type] with integer coordinates and a valid type."
    return None


def _room_error(r):
    if not isinstance(r, dict) or not isinstance(r.get("name", ""), str):
        return "Each room must be an object with a name."
    if any(k in r for k in ("x0", "z0", "x1", "z1")):
        if not all(isinstance(r.get(k), int) and not isinstance(r.get(k), bool) for k in ("x0", "z0", "x1", "z1")):
            return "Room corners x0, z0, x1, z1 must be whole numbers."
    if r.get("shape") is not None and shape_error(r["shape"]):
        return f"Room '{r.get('name', '')}': {shape_error(r['shape'])}"
    if r.get("type") is not None and r["type"] not in ROOM_TYPES:
        return f"Unknown room type '{r['type']}'."
    f = r.get("finish") or {}
    if not isinstance(f, dict):
        return "'finish' must be an object."
    checks = {"floor": FLOOR_FINISHES, "paint": PAINTS, "ceiling": CEILINGS}
    for k, allowed in checks.items():
        if k in f and f[k] not in allowed:
            return f"Unknown {k} finish '{f[k]}'. Use one of: {', '.join(allowed)}."
    if "dado" in f and f["dado"] not in DADO_HEIGHTS:
        return f"Wall-tile height must be one of {DADO_HEIGHTS} m."
    if "skirting" in f and not isinstance(f["skirting"], bool):
        return "'skirting' must be true or false."
    return None


def validate_detailed_request(voxels, rates, options=None, floors=None, opening_specs=None):
    if floors is not None:
        if not isinstance(floors, list) or not 1 <= len(floors) <= MAX_STOREYS:
            return f"'floors' must be a list of 1 to {MAX_STOREYS} floors."
        total = 0
        for f in floors:
            if not isinstance(f, dict):
                return "Each floor must be an object with 'voxels' and 'rooms'."
            err = _voxel_error(f.get("voxels"))
            if err:
                return err
            total += len(f["voxels"])
            stairs = f.get("stairs", [])
            if not isinstance(stairs, list) or not all(
                    isinstance(st, dict) and all(isinstance(st.get(k), int) and not isinstance(st.get(k), bool)
                                                 for k in ("x0", "z0", "x1", "z1")) for st in stairs):
                return "Stairs must be rectangles with whole-number corners x0, z0, x1, z1."
            roofs = f.get("roofs", [])
            if not isinstance(roofs, list):
                return "'roofs' must be a list."
            for rf in roofs:
                err = roof_error(rf)
                if err:
                    return err
            rooms = f.get("rooms", [])
            if not isinstance(rooms, list):
                return "'rooms' must be a list."
            for r in rooms:
                err = _room_error(r)
                if err:
                    return err
        if total > MAX_VOXELS:
            return f"Too many blocks (max {MAX_VOXELS})."
    else:
        err = _voxel_error(voxels)
        if err:
            return err
        if len(voxels) > MAX_VOXELS:
            return f"Too many blocks (max {MAX_VOXELS})."
    if rates is not None:
        if not isinstance(rates, dict):
            return "'rates' must be an object like {\"cement\": 400} or {\"sand\": {\"rate\": 9000, \"unit\": \"brass\"}}."
        for k, val in rates.items():
            if k not in DEFAULT_RATES:
                return f"Unknown rate '{k}'."
            if isinstance(val, dict):
                rate, unit = val.get("rate"), val.get("unit", DEFAULT_RATES[k]["unit"])
                if unit_factor(k, unit) is None:
                    allowed = ", ".join(u for u, _ in UNITS[k])
                    return f"Unit '{unit}' is not valid for '{k}'. Use one of: {allowed}."
            else:
                rate = val
            if isinstance(rate, bool) or not isinstance(rate, (int, float)) or rate < 0:
                return f"Rate '{k}' must be a non-negative number."
    if options is not None:
        if not isinstance(options, dict):
            return "'options' must be an object."
        st = options.get("storeys", 1)
        if isinstance(st, bool) or not isinstance(st, int) or not 1 <= st <= MAX_STOREYS:
            return f"'storeys' must be a whole number from 1 to {MAX_STOREYS}."
        if options.get("edge", "parapet") not in EDGES:
            return f"'edge' must be one of: {', '.join(EDGES)}."
        iw = options.get("internal_wall", 0.115)
        if iw not in INTERNAL_WALL_OPTIONS:
            return "'internal_wall' must be 0.115 or 0.23 (metres)."
    if opening_specs is not None:
        if not isinstance(opening_specs, dict):
            return "'opening_specs' must be an object like {\"0|12,24\": \"main\"}."
        for k, v in opening_specs.items():
            if not isinstance(k, str) or v not in DOOR_SPECS and v not in WINDOW_SPECS:
                return f"Unknown door/window type '{v}'."
    return None


def normalise_rates(rates):
    base = {k: v["rate"] for k, v in DEFAULT_RATES.items()}
    units = {}
    for k, val in (rates or {}).items():
        if isinstance(val, dict):
            unit = val.get("unit", DEFAULT_RATES[k]["unit"])
            base[k] = val["rate"] / unit_factor(k, unit)
            units[k] = unit
        else:
            base[k] = val
    return base, units


# ============================================================
# Geometry analysis (one floor)
# ============================================================

def mix(wet_volume, mix_name):
    c, s, a, dry_factor = MIXES[mix_name]
    dry = wet_volume * dry_factor
    parts = c + s + a
    return {"cement": dry * c / parts * CEMENT_BAGS_PER_M3, "sand": dry * s / parts, "aggregate": dry * a / parts}


def add(target, source, factor=1.0):
    for k, v in source.items():
        target[k] = target.get(k, 0) + v * factor


def components(cells):
    remaining = set(cells)
    groups = []
    while remaining:
        start = remaining.pop()
        stack, group = [start], [start]
        while stack:
            x, y, z = stack.pop()
            for d in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)):
                n = (x + d[0], y + d[1], z + d[2])
                if n in remaining:
                    remaining.remove(n)
                    stack.append(n)
                    group.append(n)
        groups.append(group)
    return groups


def count_columns(wall_cells):
    if not wall_cells:
        return 0
    candidates = []
    for (x, z) in wall_cells:
        h = (x - 1, z) in wall_cells or (x + 1, z) in wall_cells
        v = (x, z - 1) in wall_cells or (x, z + 1) in wall_cells
        degree = sum(n in wall_cells for n in ((x - 1, z), (x + 1, z), (x, z - 1), (x, z + 1)))
        if (h and v) or degree <= 1:
            candidates.append((x, z))
    chosen = []
    for c in sorted(candidates):
        if all(max(abs(c[0] - o[0]), abs(c[1] - o[1])) > 2 for o in chosen):
            chosen.append(c)
    intermediates = 0
    for axis in (0, 1):
        lines = defaultdict(list)
        for cell in wall_cells:
            lines[cell[1 - axis]].append(cell[axis])
        for positions in lines.values():
            positions.sort()
            run = 1
            for a, b in zip(positions, positions[1:] + [None]):
                if b is not None and b == a + 1:
                    run += 1
                    continue
                if run > 1:
                    intermediates += max(0, math.ceil((run - 1) / MAX_COLUMN_SPACING) - 1)
                run = 1
    return max(4, len(chosen) + intermediates)


def analyse(voxels):
    by_type = defaultdict(set)
    for x, y, z, t in voxels:
        by_type[t].add((x, y, z))

    wallish = by_type["wall"] | by_type["door"] | by_type["window"]
    plan_walls = {(x, z) for x, _, z in wallish}
    floor_cells = {(x, z) for x, _, z in by_type["floor"]}
    roof_cells = {(x, z) for x, _, z in by_type["roof"]}

    footprint = floor_cells | plan_walls
    all_xz = footprint | roof_cells

    def outside(c):
        return c not in footprint

    def nbrs(x, z):
        return ((x + 1, z), (x - 1, z), (x, z + 1), (x, z - 1))

    # Outer walls are the ones that face outside the building — this works for
    # L-shapes, setbacks and courtyards, not just rectangles.
    ext_cells = {(x, z) for (x, z) in plan_walls if any(outside(n) for n in nbrs(x, z))}
    exterior_faces = ext_blocks = int_blocks = 0
    for x, _, z in by_type["wall"]:
        exterior_faces += sum(outside(n) for n in nbrs(x, z))
        if (x, z) in ext_cells:
            ext_blocks += 1
        else:
            int_blocks += 1
    boundary_edges = sum(outside(n) for (x, z) in footprint for n in nbrs(x, z))

    wall_levels = defaultdict(set)
    for x, y, z in wallish:
        wall_levels[(x, z)].add(y)
    wall_height = max((len(v) for v in wall_levels.values()), default=0) * BLOCK

    openings = []
    for kind in ("door", "window"):
        for group in components(by_type[kind]):
            xs = {c[0] for c in group}; ys = {c[1] for c in group}; zs = {c[2] for c in group}
            start = min((c[0], c[2]) for c in group)
            openings.append({
                "type": kind, "key": f"{start[0]},{start[1]}",
                "cells": {(c[0], c[2]) for c in group},
                "width": max(len(xs), len(zs)) * BLOCK, "height": len(ys) * BLOCK,
                "sill": (min(ys) - 1) * BLOCK, "area": len(group) * FACE,
                "exterior": any((c[0], c[2]) in ext_cells for c in group),
            })

    interior_floor = floor_cells - plan_walls
    return {
        "wall_blocks": len(by_type["wall"]), "ext_wall_blocks": ext_blocks, "int_wall_blocks": int_blocks,
        "floor_cells": floor_cells, "floor_area": len(floor_cells) * FACE, "interior_floor_cells": interior_floor,
        "interior_floor_area": len(interior_floor) * FACE,
        "roof_cells": roof_cells, "roof_area": len(roof_cells) * FACE,
        "footprint": floor_cells | plan_walls, "built_up_area": len(floor_cells | plan_walls) * FACE,
        "wall_length": len(plan_walls) * BLOCK, "ext_wall_length": len(ext_cells) * BLOCK,
        "perimeter": boundary_edges * BLOCK,
        "wall_height": wall_height, "exterior_wall_area": exterior_faces * FACE,
        "columns": count_columns(plan_walls), "ext_columns": count_columns(ext_cells) if ext_cells else 0,
        "openings": openings,
    }


# ============================================================
# Quantities
# ============================================================

def take_off(floors, internal_wall=0.115, opening_specs=None, edge="parapet"):
    """floors: [{"voxels", "rooms"}]. Returns (items, assumptions, rooms_out, openings_out)."""
    items, assumed = [], []
    N = len(floors)
    gs = [analyse(f["voxels"]) for f in floors]
    g0 = gs[0]
    specs = opening_specs or {}

    def work(section, stage, description, qty, unit, materials=None, supply=None, tag=None):
        if qty <= 0:
            return
        items.append({"section": section, "stage": stage, "description": description, "qty": qty, "unit": unit,
                      "materials": materials or {}, "supply": supply or {}, "tag": tag})

    def rcc(volume, kind):
        m = mix(volume, "M20")
        m["steel"] = volume * STEEL_KG_PER_M3[kind]
        return m

    # 115 mm partitions are not structural: they sit on the slab, so columns,
    # footings and beams follow the outer (and any 230 mm inner) walls only.
    structural_partitions = internal_wall >= 0.2
    for g in gs:
        g["frame_columns"] = g["columns"] if structural_partitions else g["ext_columns"]
        g["frame_length"] = g["wall_length"] if structural_partitions else g["ext_wall_length"]
    side, depth = FOOTING_BY_STOREYS[N]
    col_w, col_d = COLUMN_BY_STOREYS[N]
    beam_area = BEAM_SIZE[0] * BEAM_SIZE[1]
    n_col0 = g0["frame_columns"] if g0["wall_length"] > 0 else 0

    # 1–2. Earthwork and foundation (from the ground-floor column grid)
    pit = (side + 0.4) ** 2 * FOUNDATION_DEPTH
    work("Earthwork", 0, "Excavation for column footings", n_col0 * pit, "m³", supply={"excavation": n_col0 * pit})
    pcc = n_col0 * (side + 0.2) ** 2 * 0.10
    work("Foundation", 0, "PCC 1:4:8 bed under footings", pcc, "m³", mix(pcc, "PCC 1:4:8"))
    footing = n_col0 * side * side * depth
    work("Foundation", 0, f"RCC M20 isolated footings {side} × {side} m", footing, "m³", rcc(footing, "footing"))

    # 3. RCC frame — columns rise floor by floor
    col_vol = n_col0 * col_w * col_d * (FOUNDATION_DEPTH + PLINTH_HEIGHT)
    col_vol += sum((g["frame_columns"] if g["wall_length"] else 0) * col_w * col_d * (g["wall_height"] + SLAB_THICKNESS) for g in gs)
    work("RCC frame", 1, f"RCC M20 columns ({int(col_w * 1000)}×{int(col_d * 1000)} mm, {n_col0} at ground)",
         col_vol, "m³", rcc(col_vol, "column"))
    plinth = g0["frame_length"] * beam_area
    work("RCC frame", 0, "Plinth beam 230×300 mm", plinth, "m³", rcc(plinth, "beam"))
    beams = sum(g["frame_length"] for g in gs) * beam_area
    work("RCC frame", 1, "Floor / roof beams 230×300 mm", beams, "m³", rcc(beams, "beam"))
    lintel = sum((o["width"] + 2 * LINTEL_BEARING) * EXTERNAL_WALL * LINTEL_DEPTH for g in gs for o in g["openings"])
    work("RCC frame", 1, "Lintels over doors and windows", lintel, "m³", rcc(lintel, "lintel"))

    # 4. Slabs, staircase, waterproofing on exposed roofs and terraces
    slab = sum(g["roof_area"] for g in gs) * SLAB_THICKNESS
    work("Slabs & staircase", 2, f"RCC M20 slabs, 125 mm ({N} level{'s' if N > 1 else ''})", slab, "m³", rcc(slab, "slab"))
    # Staircases: measured from the stairs drawn on each floor.
    stair_area = sum((abs(st["x1"] - st["x0"]) + 1) * (abs(st["z1"] - st["z0"]) + 1) * FACE
                     for f in floors for st in (f.get("stairs") or []))
    stair_rail = sum(2 * max(abs(st["x1"] - st["x0"]) + 1, abs(st["z1"] - st["z0"]) + 1) * BLOCK
                     for f in floors for st in (f.get("stairs") or []))
    if stair_area:
        stair = stair_area * STAIR_M3_PER_M2
        n_st = sum(len(f.get("stairs") or []) for f in floors)
        work("Slabs & staircase", 2, f"RCC dog-legged staircase ({n_st} drawn, {stair_area:.1f} m² on plan)", stair, "m³",
             rcc(stair, "stair"))
    elif N > 1:
        stair = (N - 1) * STAIRCASE_M3_PER_FLOOR
        work("Slabs & staircase", 2, f"RCC dog-legged staircase ({N - 1} flight{'s' if N > 2 else ''}, not drawn)",
             stair, "m³", rcc(stair, "stair"))
        assumed.append(f"No staircase drawn — assumed {N - 1} standard dog-legged flight{'s' if N > 2 else ''} "
                       "(draw it with the Stairs tool for a measured quantity).")
        stair_rail = (N - 1) * 9.0

    exposed, parapet_len, balcony_len = 0.0, 0.0, 0.0
    for i, g in enumerate(gs):
        covered = gs[i + 1]["footprint"] if i + 1 < N else set()
        open_cells = g["roof_cells"] - covered
        exposed += len(open_cells) * FACE
        if g["roof_cells"] and open_cells:
            parapet_len += g["perimeter"] * (1 if i == N - 1 else len(open_cells) / len(g["roof_cells"]))
        # Balconies: slab that sticks out past the floor below, measured along its open edges.
        if i > 0:
            cantilever = g["floor_cells"] - gs[i - 1]["footprint"]
            for (x, z) in cantilever:
                for n in ((x + 1, z), (x - 1, z), (x, z + 1), (x, z - 1)):
                    if n not in g["footprint"]:
                        balcony_len += BLOCK
    work("Slabs & staircase", 2, "Waterproofing on roof and open terraces", exposed, "m²", {"waterproofing": exposed})

    # Domes, vaults and pitched roofs, measured from their true surface.
    roof_forms = [(i, rf) for i, f in enumerate(floors) for rf in (f.get("roofs") or [])]
    for i, rf in roof_forms:
        surface, plan, ends = roof_measure(rf)
        label = ROOF_FORMS[rf["form"]][0]
        where = f" over the {FLOOR_NAMES[i].lower()}" if N > 1 else ""
        cover = rf.get("cover", "rcc")
        if cover in ("rcc", "tiles"):
            vol = surface * ROOF_SHELL_THICKNESS
            m = mix(vol, "M20"); m["steel"] = vol * STEEL_KG_PER_M3["slab"]
            work("Slabs & staircase", 2, f"{label}{where}: RCC shell {int(ROOF_SHELL_THICKNESS * 1000)} mm, "
                 f"{surface:.1f} m² surface", vol, "m³", m)
            work("Slabs & staircase", 2, f"{label}{where}: waterproofing", surface, "m²", {"waterproofing": surface})
            if cover == "tiles":
                work("Slabs & staircase", 2, f"{label}{where}: clay roof tiles", surface, "m²",
                     supply={"roof_tiles": surface})
            under = mix(surface * CEILING_PLASTER, "CM 1:3")
            under["paint_int"] = surface * PAINT_INT_L_PER_M2
            work("Painting", 5, f"{label}{where}: underside plaster and paint", surface, "m²", under)
        else:
            work("Slabs & staircase", 2, f"{label}{where}: metal roofing on steel frame", surface, "m²",
                 supply={"metal_roofing": surface})
        if ends > 0.05:
            vol = ends * EXTERNAL_WALL
            m = mix(vol * MORTAR_PER_M3_BRICKWORK, "CM 1:6"); m["bricks"] = vol * BRICKS_PER_M3
            add(m, mix(ends * EXTERNAL_PLASTER, "CM 1:4"))
            add(m, mix(ends * INTERNAL_PLASTER, "CM 1:6"))
            m["paint_ext"] = ends * PAINT_EXT_L_PER_M2
            work("Masonry", 1, f"{label}{where}: gable / end walls 230 mm, plastered both sides", ends, "m²", m)
    if roof_forms:
        assumed.append(f"{len(roof_forms)} roof form{'s' if len(roof_forms) > 1 else ''} (domes, vaults, pitched "
                       f"roofs) measured from their curved surface; RCC shells {int(ROOF_SHELL_THICKNESS * 1000)} mm "
                       "thick — domes and vaults over 6 m span need a structural design.")
    edge_len = parapet_len + balcony_len
    if edge != "parapet":
        label, rate_key = EDGES[edge]
        work("Doors & windows", 4, f"{label} on terraces and balconies", edge_len, "rm", supply={rate_key: edge_len})
        parapet_len = 0.0
    else:
        parapet_len = edge_len
    if stair_rail:
        work("Doors & windows", 4, "Staircase handrail (MS)", stair_rail, "rm", supply={"railing_ms": stair_rail})

    # 5–6. Masonry and plaster, floor by floor
    ext_vol = int_vol = ext_area = int_area = 0.0
    for g in gs:
        n_col = g["frame_columns"] if g["wall_length"] else 0
        gross = g["wall_blocks"] * FACE
        strip = g["frame_length"] * BEAM_SIZE[1] + n_col * col_d * g["wall_height"]
        ratio = max(0.0, gross - strip) / gross if gross else 0
        ext_vol += g["ext_wall_blocks"] * FACE * ratio * EXTERNAL_WALL
        int_vol += g["int_wall_blocks"] * FACE * ratio * internal_wall
        ext_area += min(g["exterior_wall_area"], gross)
        int_area += max(0.0, 2 * gross - min(g["exterior_wall_area"], gross))
    m = mix(ext_vol * MORTAR_PER_M3_BRICKWORK, "CM 1:6"); m["bricks"] = ext_vol * BRICKS_PER_M3
    work("Masonry", 1, "Outer walls 230 mm brickwork in CM 1:6", ext_vol, "m³", m)
    int_mix = "CM 1:4" if internal_wall < 0.2 else "CM 1:6"
    m = mix(int_vol * MORTAR_PER_M3_BRICKWORK, int_mix); m["bricks"] = int_vol * BRICKS_PER_M3
    work("Masonry", 1, f"Inner walls {int(internal_wall * 1000)} mm brickwork in {int_mix}", int_vol, "m³", m)
    parapet = parapet_len * PARAPET_HEIGHT * 0.115
    m = mix(parapet * MORTAR_PER_M3_BRICKWORK, "CM 1:4"); m["bricks"] = parapet * BRICKS_PER_M3
    work("Masonry", 1, "Parapets 115 mm, 0.9 m high (roof, terraces, balconies)", parapet, "m³", m)

    ext_area += parapet_len * PARAPET_HEIGHT * 2
    ceiling_total = sum(g["interior_floor_area"] for g in gs if g["roof_area"] > 0)
    work("Plaster", 3, "Internal plaster 12 mm CM 1:6", int_area, "m²", mix(int_area * INTERNAL_PLASTER, "CM 1:6"))
    work("Plaster", 3, "External plaster 20 mm CM 1:4 (incl. parapets)", ext_area, "m²", mix(ext_area * EXTERNAL_PLASTER, "CM 1:4"))
    work("Plaster", 3, "Ceiling plaster 6 mm CM 1:3", ceiling_total, "m²", mix(ceiling_total * CEILING_PLASTER, "CM 1:3"))
    base = g0["floor_area"] * FLOOR_PCC_THICKNESS
    work("Flooring", 3, "PCC 1:4:8 ground floor base, 100 mm", base, "m³", mix(base, "PCC 1:4:8"))

    # 7. Room-by-room finishes ─────────────────────────────────
    floor_by = defaultdict(float)     # finish key → m² (incl. skirting)
    dado_area = 0.0
    paint_by = defaultdict(float)     # paint key → m² (walls above dado + ceilings)
    ceiling_by = defaultdict(float)   # false ceiling key → m²
    rooms_out = []
    fixtures = {"bathroom": 0, "kitchen": 0}
    for fi, (fl, g) in enumerate(zip(floors, gs)):
        rooms = fl.get("rooms") or []
        int_wall_floor = max(0.0, 2 * g["wall_blocks"] * FACE - min(g["exterior_wall_area"], g["wall_blocks"] * FACE))
        used_floor = used_wall = 0.0
        has_rect = [r for r in rooms if all(k in r for k in ("x0", "z0", "x1", "z1"))]
        if not rooms:
            fixtures["bathroom"] += 1; fixtures["kitchen"] += 1
            assumed.append(f"{FLOOR_NAMES[fi]}: no rooms marked — assumed 1 bathroom and 1 kitchen, standard finishes.")
        for r in rooms:
            rtype = room_type(r.get("name"), r.get("type"))
            t = ROOM_TYPES[rtype]
            fin = {**t["finish"], **{k: v for k, v in (r.get("finish") or {}).items() if v is not None}}
            if t.get("fixture"):
                fixtures[t["fixture"]] += 1
            if r not in has_rect:
                continue
            x0, x1 = sorted((r["x0"], r["x1"])); z0, z1 = sorted((r["z0"], r["z1"]))
            if r.get("shape"):          # round, oval, polygonal or bay rooms: their true outline
                cells = shape_cells(r["shape"]) & g["interior_floor_cells"]
                perim = shape_perimeter(r["shape"])
            else:
                cells = {(x, z) for x in range(x0, x1 + 1) for z in range(z0, z1 + 1)} & g["interior_floor_cells"]
                perim = 2 * ((x1 - x0 + 1) + (z1 - z0 + 1)) * BLOCK
            carpet = len(cells) * FACE
            wall = perim * g["wall_height"]
            dado = perim * min(fin["dado"], g["wall_height"]) * t.get("dado_cover", 1.0)
            skirt = perim * SKIRTING_HEIGHT if fin["skirting"] and FLOOR_FINISHES[fin["floor"]][2] and fin["dado"] == 0 else 0
            floor_by[fin["floor"]] += carpet + skirt
            dado_area += dado
            paint_by[fin["paint"]] += max(0.0, wall - dado) + carpet
            if CEILINGS[fin["ceiling"]][1]:
                ceiling_by[fin["ceiling"]] += carpet
            used_floor += carpet
            used_wall += wall
            rooms_out.append({"floor": fi, "name": r.get("name") or "Room", "type": rtype, "type_label": t["label"],
                              "area_m2": round(carpet, 2), "finish": fin, "_dado": dado, "_skirt": skirt,
                              "_paint": max(0.0, wall - dado) + carpet})
        # Corridors and any floor area not inside a marked room.
        rest_floor = max(0.0, g["interior_floor_area"] - used_floor)
        rest_wall = max(0.0, int_wall_floor - used_wall)
        floor_by[OTHER_AREAS_FINISH["floor"]] += rest_floor
        paint_by[OTHER_AREAS_FINISH["paint"]] += rest_wall + (rest_floor if g["roof_area"] > 0 else 0)
    if rooms_out:
        assumed.append("Floor area and walls outside marked rooms are priced as vitrified tiles and emulsion.")

    if stair_area:
        floor_by["granite"] += stair_area * STAIR_FINISH_FACTOR
    for key, area in floor_by.items():
        label, rate_key, bedded = FLOOR_FINISHES[key]
        if area <= 0:
            continue
        if bedded:
            m = mix(area * TILE_BED_THICKNESS, "CM 1:4"); m[rate_key] = area
            work("Flooring", 3, f"{label} flooring on 20 mm bed (incl. skirting)", area, "m²", m, tag=("floor", key))
        else:
            work("Flooring", 3, f"{label} flooring, laid", area, "m²", supply={rate_key: area}, tag=("floor", key))
    if dado_area > 0:
        m = mix(dado_area * WALL_TILE_BED, "CM 1:4"); m["wall_tiles"] = dado_area
        work("Flooring", 3, "Wall (dado) tiles in bathrooms, kitchen and utility", dado_area, "m²", m, tag=("dado", None))
    for key, area in ceiling_by.items():
        label, rate_key = CEILINGS[key]
        work("Painting", 5, f"{label}, supplied and fixed", area, "m²", supply={rate_key: area}, tag=("ceiling", key))
    for key, area in paint_by.items():
        label, rate_key, putty = PAINTS[key]
        mats = {rate_key: area * PAINT_INT_L_PER_M2}
        if putty:
            mats["putty"] = area * PUTTY_KG_PER_M2
        work("Painting", 5, f"Interior {label.lower()} on walls and ceilings{' with putty' if putty else ''}",
             area, "m²", mats, tag=("paint", key))
    work("Painting", 5, "Exterior primer and 2 coats", ext_area, "m²", {"paint_ext": ext_area * PAINT_EXT_L_PER_M2})

    # 8. Doors and windows, each with its own type ─────────────
    openings_out = []
    by_spec = defaultdict(lambda: {"area": 0.0, "count": 0})
    for fi, (fl, g) in enumerate(zip(floors, gs)):
        baths = [r for r in (fl.get("rooms") or []) if room_type(r.get("name"), r.get("type")) == "bathroom"
                 and all(k in r for k in ("x0", "z0", "x1", "z1"))]
        ext_doors = sorted([o for o in g["openings"] if o["type"] == "door" and o["exterior"]],
                           key=lambda o: -o["width"])
        main = ext_doors[0]["key"] if fi == 0 and ext_doors else None
        for o in g["openings"]:
            spec = specs.get(f"{fi}|{o['key']}")
            catalogue = DOOR_SPECS if o["type"] == "door" else WINDOW_SPECS
            if spec not in catalogue:
                if o["type"] == "door":
                    near_bath = any(min(r["x0"], r["x1"]) - 1 <= x <= max(r["x0"], r["x1"]) + 1
                                    and min(r["z0"], r["z1"]) - 1 <= z <= max(r["z0"], r["z1"]) + 1
                                    for r in baths for (x, z) in o["cells"])
                    spec = "main" if o["key"] == main else "pvc" if near_bath else "flush"
                else:
                    spec = "aluminium_grill" if fi == 0 else "aluminium"
            by_spec[(o["type"], spec)]["area"] += o["area"]
            by_spec[(o["type"], spec)]["count"] += 1
            openings_out.append({"floor": fi, "key": o["key"], "type": o["type"], "spec": spec,
                                 "spec_label": catalogue[spec][0], "width_m": round(o["width"], 2),
                                 "height_m": round(o["height"], 2), "sill_m": round(o["sill"], 2),
                                 "area": o["area"], "exterior": o["exterior"]})
    for (kind, spec), v in sorted(by_spec.items()):
        label, rate_keys = (DOOR_SPECS if kind == "door" else WINDOW_SPECS)[spec]
        sup = {k: v["area"] for k in rate_keys}
        if kind == "door":
            sup["door_fittings"] = v["count"]
        work("Doors & windows", 4, f"{'Doors' if kind == 'door' else 'Windows'} — {label} ({v['count']} nos)",
             v["area"], "m²", supply=sup, tag=("opening", (kind, spec)))

    # 9. Services
    bua = sum(g["built_up_area"] for g in gs)
    work("Services", 4, "Electrical wiring, points and DB", bua, "m²", supply={"electrical": bua})
    work("Services", 4, "Plumbing, drainage and water tank", bua, "m²", supply={"plumbing": bua})
    work("Services", 4, f"Bathroom fixtures ({fixtures['bathroom']} sets)", fixtures["bathroom"], "set",
         supply={"bathroom": fixtures["bathroom"]})
    work("Services", 4, f"Kitchen platform and sink ({fixtures['kitchen']})", fixtures["kitchen"], "set",
         supply={"kitchen": fixtures["kitchen"]})

    meta = {"gs": gs, "exposed_roof": exposed, "n_col0": n_col0}
    return items, assumed, rooms_out, openings_out, meta


# ============================================================
# Pricing
# ============================================================

MATERIAL_ORDER = ["cement", "steel", "bricks", "sand", "aggregate",
                  "tiles", "tiles_ceramic", "tiles_antiskid", "marble", "granite", "kota", "wall_tiles",
                  "waterproofing", "putty", "paint_distemper", "paint_int", "paint_premium", "paint_ext"]


def legacy_floors(voxels, rooms, storeys):
    """Old requests: one typical floor (room names only) repeated."""
    room_objs = [{"name": r} if isinstance(r, str) else r for r in (rooms or [])]
    return [{"voxels": voxels, "rooms": room_objs} for _ in range(storeys)]


def estimate_detailed(voxels=None, rooms=None, state=None, rates=None, budget=None, options=None,
                      floors=None, opening_specs=None):
    options = options or {}
    internal_wall = options.get("internal_wall", 0.115)
    if floors is None:
        floors = legacy_floors(voxels, rooms, options.get("storeys", 1))
    storeys = len(floors)
    r, chosen_units = normalise_rates(rates)

    if state and state not in STATE_MULTIPLIERS:
        return {"error": f"State '{state}' not found. Available states: {list(STATE_MULTIPLIERS.keys())}"}
    region = STATE_MULTIPLIERS.get(state, 1.0) if state else 1.0

    edge = options.get("edge", "parapet")
    items, assumed, rooms_out, openings_out, meta = take_off(floors, internal_wall, opening_specs, edge)
    gs = meta["gs"]

    def wasted(k, q):
        return q * (1 + WASTAGE.get(k, 0))

    def material_cost(mats):
        return sum(wasted(k, q) * r[k] * region for k, q in mats.items())

    def supply_cost(sup):
        return sum(q * r[k] * region for k, q in sup.items())

    sections, material_totals = {}, defaultdict(float)
    group_totals = defaultdict(float)
    stage_direct = [0.0] * len(STAGES)
    for it in items:
        amount = material_cost(it["materials"]) + supply_cost(it["supply"])
        add(material_totals, it["materials"])
        group_totals["material"] += material_cost(it["materials"])
        for k, q in it["supply"].items():
            group_totals[DEFAULT_RATES[k]["group"]] += q * r[k] * region
        stage_direct[it["stage"]] += amount
        sec = sections.setdefault(it["section"], {"name": it["section"], "amount": 0.0, "items": []})
        sec["amount"] += amount
        sec["items"].append({"description": it["description"], "qty": round(it["qty"], 2),
                             "unit": it["unit"], "amount": round(amount, 2)})

    sqft = sum(g["built_up_area"] for g in gs) * SQFT_PER_M2
    labour = sqft * r["labour"] * region
    sections["Labour"] = {"name": "Labour", "amount": labour, "items": [{
        "description": "All trades (masonry, RCC, plaster, tiling, painting, fixing)",
        "qty": round(sqft, 1), "unit": "sq ft", "amount": round(labour, 2)}]}

    subtotal = sum(s["amount"] for s in sections.values())
    contractor = subtotal * r["contractor"] / 100
    contingency = subtotal * r["contingency"] / 100
    total = subtotal + contractor + contingency
    margin_factor = 1 + (r["contractor"] + r["contingency"]) / 100

    stages, cumulative = [], 0.0
    for i, name in enumerate(STAGES):
        amount = (stage_direct[i] + labour * LABOUR_SHARE[i]) * margin_factor
        cumulative += amount
        stages.append({"stage": name, "amount": round(amount, 2),
                       "percent": round(amount / total * 100, 1) if total else 0, "cumulative": round(cumulative, 2)})

    materials = []
    for k in MATERIAL_ORDER:
        q = material_totals.get(k, 0)
        if q <= 0:
            continue
        final = wasted(k, q)
        unit = chosen_units.get(k, DEFAULT_RATES[k]["unit"])
        factor = unit_factor(k, unit)
        materials.append({"key": k, "name": DEFAULT_RATES[k]["label"], "unit": unit,
                          "quantity": round(final / factor, 2), "rate": round(r[k] * factor * region, 2),
                          "amount": round(final * r[k] * region, 2)})

    # Room finish schedule — each room's own finish cost (before labour and margins).
    finish_schedule = []
    for ro in rooms_out:
        fin = ro["finish"]
        fl_label, fl_key, bedded = FLOOR_FINISHES[fin["floor"]]
        area_fl = ro["area_m2"] + ro["_skirt"]
        cost = area_fl * r[fl_key] * region * (1 + WASTAGE.get(fl_key, 0))
        cost += ro["_dado"] * r["wall_tiles"] * region * (1 + WASTAGE["wall_tiles"])
        p_label, p_key, putty = PAINTS[fin["paint"]]
        cost += ro["_paint"] * (PAINT_INT_L_PER_M2 * r[p_key] + (PUTTY_KG_PER_M2 * r["putty"] if putty else 0)) * region
        c_label, c_key = CEILINGS[fin["ceiling"]]
        if c_key:
            cost += ro["area_m2"] * r[c_key] * region
        finish_schedule.append({
            "floor": ro["floor"], "floor_name": FLOOR_NAMES[ro["floor"]], "name": ro["name"],
            "type": ro["type"], "type_label": ro["type_label"], "area_m2": ro["area_m2"],
            "area_sqft": round(ro["area_m2"] * SQFT_PER_M2, 0),
            "flooring": fl_label, "skirting": bool(ro["_skirt"]), "dado_m": fin["dado"], "paint": p_label,
            "ceiling": c_label, "finish": fin, "amount": round(cost * margin_factor, 2),
        })

    # Door & window schedule: marks grouped by type, spec and size.
    groups = defaultdict(lambda: {"count": 0, "per_floor": [0] * storeys})
    for o in openings_out:
        gk = (o["type"], o["spec"], o["width_m"], o["height_m"], o["sill_m"])
        groups[gk]["count"] += 1
        groups[gk]["per_floor"][o["floor"]] += 1
    marks, n = {}, {"door": 0, "window": 0}
    schedule = []
    for gk in sorted(groups, key=lambda k: (k[0], k[2], k[3], k[4], k[1])):
        n[gk[0]] += 1
        mark = f"{'D' if gk[0] == 'door' else 'W'}{n[gk[0]]}"
        marks[gk] = mark
        label = (DOOR_SPECS if gk[0] == "door" else WINDOW_SPECS)[gk[1]][0]
        schedule.append({"mark": mark, "type": gk[0], "spec": gk[1], "spec_label": label, "width_m": gk[2],
                         "height_m": gk[3], "sill_m": gk[4], "count": groups[gk]["count"],
                         "per_floor": groups[gk]["per_floor"]})
    openings = [{k: v for k, v in o.items() if k != "area"} | {"mark": marks[(o["type"], o["spec"], o["width_m"], o["height_m"], o["sill_m"])]}
                for o in openings_out]

    for s in sections.values():
        s["amount"] = round(s["amount"], 2)

    per_floor = [{"floor": i, "name": FLOOR_NAMES[i], "built_up_sqft": round(g["built_up_area"] * SQFT_PER_M2, 1),
                  "carpet_m2": round(g["interior_floor_area"], 2)} for i, g in enumerate(gs)]
    result = {
        "sections": list(sections.values()),
        "materials": materials,
        "schedule": schedule,
        "openings": openings,
        "finish_schedule": finish_schedule,
        "floors": per_floor,
        "stages": stages,
        "summary": {
            "materials": round(group_totals["material"] + group_totals["finishes"], 2),
            "openings": round(group_totals["openings"], 2),
            "services": round(group_totals["services"], 2),
            "earthwork": round(group_totals["earthwork"], 2),
            "labour": round(labour, 2),
            "contractor": round(contractor, 2), "contractor_percent": r["contractor"],
            "contingency": round(contingency, 2), "contingency_percent": r["contingency"],
            "total": round(total, 2),
            "storeys": storeys,
            "built_up_m2": round(sqft / SQFT_PER_M2, 2),
            "built_up_sqft": round(sqft, 1),
            "per_floor_sqft": round(gs[0]["built_up_area"] * SQFT_PER_M2, 1),
            "cost_per_sqft": round(total / sqft, 0) if sqft else 0,
            "benchmark_per_sqft": BENCHMARK_PER_SQFT,
            "state": state or None, "regional_multiplier": region,
        },
        "geometry": {
            "columns": meta["n_col0"], "wall_length_m": round(gs[0]["wall_length"], 2),
            "wall_height_m": round(gs[0]["wall_height"], 2), "roof_area_m2": round(gs[-1]["roof_area"], 2),
            "exposed_roof_m2": round(meta["exposed_roof"], 2),
            "carpet_floor_m2": round(sum(g["interior_floor_area"] for g in gs), 2),
        },
        "assumptions": assumed + [
            f"{storeys} storey{'s' if storeys > 1 else ''} ({'G' if storeys == 1 else f'G+{storeys - 1}'}), "
            "each floor measured from its own layout; RCC frame with isolated footings.",
            f"Outer walls 230 mm, inner walls {int(internal_wall * 1000)} mm brickwork. Roof, terrace and balcony "
            f"edges: {EDGES[edge][0].lower()}; open terraces are waterproofed. Stair treads in granite.",
            f"{meta['n_col0']} ground-floor columns at corners, junctions and every ≤3.6 m of the "
            f"{'load-bearing' if internal_wall >= 0.2 else 'outer'} walls (115 mm partitions sit on the slab); footings "
            f"{FOOTING_BY_STOREYS[storeys][0]} × {FOOTING_BY_STOREYS[storeys][0]} m at 1.5 m depth — real sizes "
            "depend on soil and must come from a structural engineer. Upper-floor walls should sit over walls or "
            "beams below.",
            "Finishes are priced room by room from the finish schedule; kitchen wall tiles cover the counter walls "
            "(about 60% of the room perimeter).",
            "Doors next to bathrooms default to PVC, the widest outside ground-floor door to teak, and ground-floor "
            "windows get MS grills — change any of them per opening.",
            "Mortar CM 1:6 for 230 mm walls and internal plaster, CM 1:4 for 115 mm walls, external plaster and "
            "tile beds; concrete M20 (1:1.5:3).",
            f"Labour as an all-trades rate per sq ft of built-up area; {r['contractor']}% contractor overhead and "
            f"profit (set to 0 if you manage the build yourself); {r['contingency']}% contingency.",
            "Rates are indicative and include GST; check them with local suppliers.",
        ],
        "optimization": None,
    }
    if budget is not None:
        result["optimization"] = suggest_savings(result, material_totals, r, region, budget)
    return result


# ============================================================
# Budget optimizer
# ============================================================

SUBSTITUTIONS = [
    ("bricks", "bricks_flyash", "Red clay bricks", "Fly ash bricks",
     "Same size and IS 12894 grade; lighter and more uniform. Check local availability."),
    ("sand", "sand_msand", "River sand", "M-sand",
     "IS 383 compliant manufactured sand; use washed plastering grade for plaster."),
    ("cement", "cement_ppc", "OPC cement", "PPC cement",
     "Fine for most residential work (IS 456); gains strength more slowly, so curing must be thorough."),
    ("tiles", "tiles_ceramic", "Vitrified tiles", "Ceramic tiles",
     "Cheaper but less hard-wearing; fine for bedrooms, keep vitrified in high-traffic areas."),
    ("marble", "tiles", "Marble", "Vitrified tiles",
     "Large-format vitrified tiles look similar and need no polishing."),
    ("paint_premium", "paint_int", "Premium emulsion", "Emulsion",
     "Slightly less washable; repaint a year or two sooner."),
    ("paint_ext", "paint_ext_std", "Premium exterior paint", "Standard exterior paint",
     "Shorter repaint cycle (about 4–5 years instead of 7–8)."),
]


def suggest_savings(result, material_totals, r, region, budget):
    total = result["summary"]["total"]
    cont = 1 + (r["contingency"] + r["contractor"]) / 100
    if total <= budget:
        return {"budget": budget, "original_total": total, "over_budget_by": 0,
                "suggestions": [], "total_after_all_substitutions": total, "within_budget": True}
    suggestions = []
    for base, alt, frm, to, note in SUBSTITUTIONS:
        qty = material_totals.get(base, 0) * (1 + WASTAGE.get(base, 0))
        diff = r[base] - r[alt]
        if qty <= 0 or diff <= 0:
            continue
        suggestions.append({"swap_from": frm, "swap_to": to, "saving": round(qty * diff * region * cont, 2), "note": note})
    suggestions.sort(key=lambda s: s["saving"], reverse=True)
    running = total
    for s in suggestions:
        running -= s["saving"]
        s["new_total"] = round(running, 2)
    return {"budget": budget, "original_total": total, "over_budget_by": round(total - budget, 2),
            "suggestions": suggestions, "total_after_all_substitutions": round(running, 2),
            "within_budget": running <= budget}


if __name__ == "__main__":
    def box(nx, nz, ny=10, door=True):
        vox = []
        for x in range(nx):
            for z in range(nz):
                vox.append([x, 0, z, "floor"]); vox.append([x, ny + 1, z, "roof"])
        for y in range(1, ny + 1):
            for x in range(nx):
                for z in (0, nz - 1):
                    t = "door" if door and z == nz - 1 and 13 <= x <= 15 and y <= 7 else "wall"
                    vox.append([x, y, z, t])
            for z in range(1, nz - 1):
                for x in (0, nx - 1, 14):
                    vox.append([x, y, z, "wall"])
        return vox
    rooms = [{"name": "Living Room", "x0": 1, "z0": 1, "x1": 13, "z1": 23},
             {"name": "Bathroom", "x0": 15, "z0": 1, "x1": 28, "z1": 8},
             {"name": "Bedroom", "x0": 15, "z0": 9, "x1": 28, "z1": 23}]
    one = estimate_detailed(floors=[{"voxels": box(30, 25), "rooms": rooms}])
    two = estimate_detailed(floors=[{"voxels": box(30, 25), "rooms": rooms},
                                    {"voxels": box(30, 15, door=False), "rooms": [{"name": "Bedroom 2", "x0": 1, "z0": 1, "x1": 28, "z1": 13}]}])
    for label, e in (("G", one), ("G+1 smaller top", two)):
        s = e["summary"]
        print(f"{label}: {s['built_up_sqft']} sq ft · ₹{s['total']:,.0f} · ₹{s['cost_per_sqft']}/sq ft · "
              f"terrace {e['geometry']['exposed_roof_m2']} m²")
    for f in one["finish_schedule"]:
        print(f"   {f['name']:<12} {f['type_label']:<18} {f['flooring']:<18} dado {f['dado_m']} · ₹{f['amount']:,.0f}")
    for s in one["schedule"]:
        print(f"   {s['mark']} {s['spec_label']} {s['width_m']}×{s['height_m']} × {s['count']}")
