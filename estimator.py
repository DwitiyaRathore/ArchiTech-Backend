# ============================================================
# estimator.py
# Detailed, geometry-based estimate for a single-storey,
# RCC-framed house with brick walls — the most common way small
# houses are built in India.
#
# The older calculator.py multiplies a fixed "recipe" by the
# number of blocks of each type. That cannot see how a house is
# actually built (footings, columns, beams, plaster, tiles,
# paint, services, labour). This module reads WHERE every block
# is, measures the building like a quantity surveyor would, and
# prices each work item with standard Indian thumb rules.
#
# Input voxels: [[x, y, z, "wall"], ...]  (1 block = 0.3 m cube)
#   y = 0 is the ground floor slab, walls start at y = 1.
#
# Everything here is an ESTIMATE for planning. Real quantities
# depend on soil, structural design and site conditions.
# ============================================================

import math
from collections import defaultdict

from regional_prices import STATE_MULTIPLIERS

# ── Geometry and design assumptions ─────────────────────────
BLOCK = 0.3                      # metres per block
FACE = BLOCK * BLOCK             # m² per block face
SQFT_PER_M2 = 10.7639

WALL_THICKNESS = 0.23            # 9-inch brick wall
SLAB_THICKNESS = 0.125           # 125 mm RCC roof slab
FLOOR_PCC_THICKNESS = 0.10       # 100 mm PCC under floor tiles
TILE_BED_THICKNESS = 0.02        # 20 mm mortar bed under tiles
COLUMN_SIZE = (0.23, 0.30)       # m
BEAM_SIZE = (0.23, 0.30)         # plinth beam and roof beam
LINTEL_DEPTH = 0.15
LINTEL_BEARING = 0.15            # each side of an opening
FOUNDATION_DEPTH = 1.5           # column below ground level
PLINTH_HEIGHT = 0.45
FOOTING = (1.2, 1.2, 0.35)       # isolated footing L × B × average depth
FOOTING_PCC = (1.4, 1.4, 0.10)
EXCAVATION_PIT = (1.6, 1.6, 1.5)
MAX_COLUMN_SPACING = 12          # blocks (3.6 m)

INTERNAL_PLASTER = 0.012         # 12 mm, CM 1:6
EXTERNAL_PLASTER = 0.020         # 20 mm, CM 1:4
CEILING_PLASTER = 0.006          # 6 mm, CM 1:3

# Mortar per m³ of brickwork (wet) and bricks per m³ (incl. joints).
MORTAR_PER_M3_BRICKWORK = 0.27
BRICKS_PER_M3 = 500

# Steel in RCC, kg per m³ of concrete (typical residential values).
STEEL_KG_PER_M3 = {"footing": 80, "column": 180, "beam": 130, "slab": 85, "lintel": 90}

# Mixes: (cement, sand, aggregate) parts and wet → dry volume factor.
MIXES = {
    "M20":       (1, 1.5, 3, 1.54),   # RCC
    "PCC 1:4:8": (1, 4, 8, 1.54),
    "CM 1:6":    (1, 6, 0, 1.33),
    "CM 1:4":    (1, 4, 0, 1.33),
    "CM 1:3":    (1, 3, 0, 1.33),
}
CEMENT_BAGS_PER_M3 = 1440 / 50   # 1 m³ cement = 1440 kg = 28.8 bags

# Paint and putty consumption per m² of surface.
PUTTY_KG_PER_M2 = 0.8
PAINT_INT_L_PER_M2 = 0.27        # primer + 2 coats emulsion
PAINT_EXT_L_PER_M2 = 0.30        # primer + 2 coats exterior emulsion

WASTAGE = {
    "cement": 0.02, "steel": 0.03, "bricks": 0.05, "sand": 0.05,
    "aggregate": 0.05, "tiles": 0.07, "putty": 0.03, "paint_int": 0.03, "paint_ext": 0.03,
}

# ── Default rates (₹, incl. GST, indicative late-2026) ──────
# Every rate is editable from the app, because local prices vary
# a lot. "group" decides which part of the summary it belongs to.
DEFAULT_RATES = {
    # core materials
    "cement":        {"label": "Cement (OPC 53)",              "unit": "bag",   "rate": 380,   "group": "material"},
    "steel":         {"label": "TMT steel Fe500",              "unit": "kg",    "rate": 60,    "group": "material"},
    "bricks":        {"label": "Red clay bricks",              "unit": "nos",   "rate": 8,     "group": "material"},
    "sand":          {"label": "River sand",                   "unit": "m³",    "rate": 2400,  "group": "material"},
    "aggregate":     {"label": "20 mm aggregate",              "unit": "m³",    "rate": 1900,  "group": "material"},
    "tiles":         {"label": "Vitrified floor tiles",        "unit": "m²",    "rate": 650,   "group": "material"},
    "waterproofing": {"label": "Roof waterproofing coat",      "unit": "m²",    "rate": 95,    "group": "material"},
    "putty":         {"label": "Wall putty",                   "unit": "kg",    "rate": 18,    "group": "material"},
    "paint_int":     {"label": "Interior emulsion + primer",   "unit": "L",     "rate": 260,   "group": "material"},
    "paint_ext":     {"label": "Exterior emulsion + primer",   "unit": "L",     "rate": 380,   "group": "material"},
    # supplied items
    "door":          {"label": "Flush door with frame",        "unit": "m²",    "rate": 6500,  "group": "openings"},
    "door_fittings": {"label": "Door hardware set",            "unit": "set",   "rate": 1800,  "group": "openings"},
    "window":        {"label": "Aluminium sliding window",     "unit": "m²",    "rate": 5500,  "group": "openings"},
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
    "tiles_ceramic": {"label": "Ceramic floor tiles",          "unit": "m²",    "rate": 420,   "group": "alternative"},
    "paint_ext_std": {"label": "Standard exterior paint",      "unit": "L",     "rate": 280,   "group": "alternative"},
}

# Typical all-inclusive cost band for standard-spec houses in India.
BENCHMARK_PER_SQFT = {"low": 1700, "high": 2900}

VALID_TYPES = {"wall", "floor", "roof", "window", "door"}
MAX_VOXELS = 60000


# ============================================================
# Validation
# ============================================================

def validate_detailed_request(voxels, rates):
    if not isinstance(voxels, list) or not voxels:
        return "'voxels' must be a non-empty list of [x, y, z, type]."
    if len(voxels) > MAX_VOXELS:
        return f"Too many blocks (max {MAX_VOXELS})."
    for v in voxels:
        if (not isinstance(v, list) or len(v) != 4
                or not all(isinstance(n, int) and not isinstance(n, bool) for n in v[:3])
                or v[3] not in VALID_TYPES):
            return "Each voxel must be [x, y, z, type] with integer coordinates and a valid type."
    if rates is not None:
        if not isinstance(rates, dict):
            return "'rates' must be an object like {\"cement\": 400}."
        for k, val in rates.items():
            if k not in DEFAULT_RATES:
                return f"Unknown rate '{k}'."
            if isinstance(val, bool) or not isinstance(val, (int, float)) or val < 0:
                return f"Rate '{k}' must be a non-negative number."
    return None


# ============================================================
# Geometry analysis
# ============================================================

def mix(wet_volume, mix_name):
    """Cement bags, sand m³ and aggregate m³ for a wet volume of a mix."""
    c, s, a, dry_factor = MIXES[mix_name]
    dry = wet_volume * dry_factor
    parts = c + s + a
    return {
        "cement": dry * c / parts * CEMENT_BAGS_PER_M3,
        "sand": dry * s / parts,
        "aggregate": dry * a / parts,
    }


def add(target, source, factor=1.0):
    for k, v in source.items():
        target[k] = target.get(k, 0) + v * factor


def components(cells):
    """Groups 6-connected cells (sets of (x, y, z)) into components."""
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
    """Columns at corners, junctions and wall ends, plus intermediate
    columns so no span exceeds MAX_COLUMN_SPACING."""
    if not wall_cells:
        return 0
    candidates = []
    for (x, z) in wall_cells:
        h = (x - 1, z) in wall_cells or (x + 1, z) in wall_cells
        v = (x, z - 1) in wall_cells or (x, z + 1) in wall_cells
        degree = sum(n in wall_cells for n in ((x - 1, z), (x + 1, z), (x, z - 1), (x, z + 1)))
        if (h and v) or degree <= 1:
            candidates.append((x, z))
    # Merge candidates that sit next to each other (thick walls, L-corners).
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
                    spans = math.ceil((run - 1) / MAX_COLUMN_SPACING)
                    intermediates += max(0, spans - 1)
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

    all_xz = plan_walls | floor_cells | roof_cells
    if all_xz:
        min_x = min(x for x, _ in all_xz); max_x = max(x for x, _ in all_xz)
        min_z = min(z for _, z in all_xz); max_z = max(z for _, z in all_xz)
    else:
        min_x = max_x = min_z = max_z = 0

    # Exterior faces: wall blocks on the outer edge of the building.
    exterior_faces = 0
    for x, _, z in by_type["wall"]:
        exterior_faces += (x == min_x) + (x == max_x) + (z == min_z) + (z == max_z)

    wall_levels = defaultdict(set)
    for x, y, z in wallish:
        wall_levels[(x, z)].add(y)
    wall_height = max((len(v) for v in wall_levels.values()), default=0) * BLOCK

    # Openings: each connected group of door / window blocks is one unit.
    schedule = defaultdict(int)
    openings = []
    for kind in ("door", "window"):
        for group in components(by_type[kind]):
            xs = {c[0] for c in group}; ys = {c[1] for c in group}; zs = {c[2] for c in group}
            width = max(len(xs), len(zs)) * BLOCK
            height = len(ys) * BLOCK
            openings.append({"type": kind, "width": width, "height": height, "area": len(group) * FACE})
            schedule[(kind, round(width, 2), round(height, 2))] += 1

    interior_floor = floor_cells - plan_walls
    built_up = floor_cells | plan_walls

    return {
        "wall_blocks": len(by_type["wall"]),
        "door_blocks": len(by_type["door"]),
        "window_blocks": len(by_type["window"]),
        "floor_area": len(floor_cells) * FACE,
        "interior_floor_area": len(interior_floor) * FACE,
        "roof_area": len(roof_cells) * FACE,
        "built_up_area": len(built_up) * FACE,
        "wall_length": len(plan_walls) * BLOCK,
        "wall_height": wall_height,
        "exterior_wall_area": exterior_faces * FACE,
        "columns": count_columns(plan_walls),
        "openings": openings,
        "schedule": [
            {"type": k, "width_m": w, "height_m": h, "count": n}
            for (k, w, h), n in sorted(schedule.items())
        ],
    }


# ============================================================
# Quantities
# ============================================================

def take_off(g, rooms):
    """Returns work items: each has a section, description, measured
    quantity, and either materials it consumes or a supplied rate."""
    items = []

    def work(section, description, qty, unit, materials=None, supply=None):
        if qty <= 0:
            return
        items.append({
            "section": section, "description": description,
            "qty": qty, "unit": unit,
            "materials": materials or {}, "supply": supply or {},
        })

    n_col = g["columns"] if g["wall_length"] > 0 else 0
    col_area = COLUMN_SIZE[0] * COLUMN_SIZE[1]
    beam_area = BEAM_SIZE[0] * BEAM_SIZE[1]

    # 1. Earthwork
    pit = EXCAVATION_PIT[0] * EXCAVATION_PIT[1] * EXCAVATION_PIT[2]
    work("Earthwork", "Excavation for column footings", n_col * pit, "m³", supply={"excavation": n_col * pit})

    # 2. Foundation
    pcc = n_col * FOOTING_PCC[0] * FOOTING_PCC[1] * FOOTING_PCC[2]
    work("Foundation", "PCC 1:4:8 bed under footings", pcc, "m³", mix(pcc, "PCC 1:4:8"))
    footing = n_col * FOOTING[0] * FOOTING[1] * FOOTING[2]
    m = mix(footing, "M20"); m["steel"] = footing * STEEL_KG_PER_M3["footing"]
    work("Foundation", "RCC M20 isolated footings", footing, "m³", m)

    # 3. RCC frame
    col_len = g["wall_height"] + FOUNDATION_DEPTH + PLINTH_HEIGHT
    cols = n_col * col_area * col_len
    m = mix(cols, "M20"); m["steel"] = cols * STEEL_KG_PER_M3["column"]
    work("RCC frame", f"RCC M20 columns ({n_col} nos, 230×300 mm)", cols, "m³", m)
    for name in ("Plinth beam", "Roof beam"):
        vol = g["wall_length"] * beam_area
        m = mix(vol, "M20"); m["steel"] = vol * STEEL_KG_PER_M3["beam"]
        work("RCC frame", f"{name} 230×300 mm", vol, "m³", m)
    lintel = sum((o["width"] + 2 * LINTEL_BEARING) * WALL_THICKNESS * LINTEL_DEPTH for o in g["openings"])
    m = mix(lintel, "M20"); m["steel"] = lintel * STEEL_KG_PER_M3["lintel"]
    work("RCC frame", "Lintels over doors and windows", lintel, "m³", m)

    # 4. Roof slab
    slab = g["roof_area"] * SLAB_THICKNESS
    m = mix(slab, "M20"); m["steel"] = slab * STEEL_KG_PER_M3["slab"]
    work("Roof slab", "RCC M20 roof slab, 125 mm", slab, "m³", m)
    work("Roof slab", "Roof waterproofing", g["roof_area"], "m²", {"waterproofing": g["roof_area"]})

    # 5. Masonry (net of roof beam and columns inside the walls)
    gross_wall_area = g["wall_blocks"] * FACE
    beam_strip = g["wall_length"] * BEAM_SIZE[1]
    col_strip = n_col * COLUMN_SIZE[1] * g["wall_height"]
    masonry_area = max(0.0, gross_wall_area - beam_strip - col_strip)
    brickwork = masonry_area * WALL_THICKNESS
    m = mix(brickwork * MORTAR_PER_M3_BRICKWORK, "CM 1:6"); m["bricks"] = brickwork * BRICKS_PER_M3
    work("Masonry", "Brick masonry 230 mm in CM 1:6", brickwork, "m³", m)

    # 6. Plaster
    ext_area = min(g["exterior_wall_area"], gross_wall_area)
    int_area = max(0.0, 2 * gross_wall_area - ext_area)
    work("Plaster", "Internal plaster 12 mm CM 1:6", int_area, "m²", mix(int_area * INTERNAL_PLASTER, "CM 1:6"))
    work("Plaster", "External plaster 20 mm CM 1:4", ext_area, "m²", mix(ext_area * EXTERNAL_PLASTER, "CM 1:4"))
    ceiling = g["interior_floor_area"] if g["roof_area"] > 0 else 0
    work("Plaster", "Ceiling plaster 6 mm CM 1:3", ceiling, "m²", mix(ceiling * CEILING_PLASTER, "CM 1:3"))

    # 7. Flooring
    floor = g["floor_area"]
    work("Flooring", "PCC 1:4:8 floor base, 100 mm", floor * FLOOR_PCC_THICKNESS, "m³",
         mix(floor * FLOOR_PCC_THICKNESS, "PCC 1:4:8"))
    tiled = g["interior_floor_area"]
    m = mix(tiled * TILE_BED_THICKNESS, "CM 1:4"); m["tiles"] = tiled
    work("Flooring", "Floor tiles on 20 mm mortar bed", tiled, "m²", m)

    # 8. Doors and windows
    door_area = sum(o["area"] for o in g["openings"] if o["type"] == "door")
    doors = sum(1 for o in g["openings"] if o["type"] == "door")
    win_area = sum(o["area"] for o in g["openings"] if o["type"] == "window")
    work("Doors & windows", f"Doors ({doors} nos) with frames and hardware", door_area, "m²",
         supply={"door": door_area, "door_fittings": doors})
    work("Doors & windows", f"Windows ({sum(1 for o in g['openings'] if o['type'] == 'window')} nos)",
         win_area, "m²", supply={"window": win_area})

    # 9. Painting
    int_paint = int_area + ceiling
    work("Painting", "Interior putty, primer and 2 coats emulsion", int_paint, "m²",
         {"putty": int_paint * PUTTY_KG_PER_M2, "paint_int": int_paint * PAINT_INT_L_PER_M2})
    work("Painting", "Exterior primer and 2 coats", ext_area, "m²", {"paint_ext": ext_area * PAINT_EXT_L_PER_M2})

    # 10. Services — room names tell us about bathrooms and kitchens.
    names = [str(r).lower() for r in rooms or []]
    baths = sum(any(w in n for w in ("bath", "toilet", "wc", "washroom")) for n in names)
    kitchens = sum("kitchen" in n for n in names)
    assumed = []
    if not baths:
        baths = 1; assumed.append("No room named Bathroom/Toilet — assumed 1 bathroom.")
    if not kitchens:
        kitchens = 1; assumed.append("No room named Kitchen — assumed 1 kitchen.")
    bua = g["built_up_area"]
    work("Services", "Electrical wiring, points and DB", bua, "m²", supply={"electrical": bua})
    work("Services", "Plumbing, drainage and water tank", bua, "m²", supply={"plumbing": bua})
    work("Services", f"Bathroom fixtures ({baths} sets)", baths, "set", supply={"bathroom": baths})
    work("Services", f"Kitchen platform and sink ({kitchens})", kitchens, "set", supply={"kitchen": kitchens})

    return items, assumed


# ============================================================
# Pricing
# ============================================================

MATERIAL_ORDER = ["cement", "steel", "bricks", "sand", "aggregate", "tiles",
                  "waterproofing", "putty", "paint_int", "paint_ext"]


def estimate_detailed(voxels, rooms=None, state=None, rates=None, budget=None):
    r = {k: v["rate"] for k, v in DEFAULT_RATES.items()}
    r.update(rates or {})

    if state and state not in STATE_MULTIPLIERS:
        return {"error": f"State '{state}' not found. Available states: {list(STATE_MULTIPLIERS.keys())}"}
    region = STATE_MULTIPLIERS.get(state, 1.0) if state else 1.0

    g = analyse(voxels)
    items, assumed = take_off(g, rooms)

    def material_cost(mats):
        return sum(q * (1 + WASTAGE.get(k, 0)) * r[k] * region for k, q in mats.items())

    def supply_cost(sup):
        return sum(q * r[k] * region for k, q in sup.items())

    sections = {}
    material_totals = defaultdict(float)
    group_totals = defaultdict(float)
    for it in items:
        amount = material_cost(it["materials"]) + supply_cost(it["supply"])
        add(material_totals, it["materials"])
        group_totals["material"] += material_cost(it["materials"])
        for k, q in it["supply"].items():
            group_totals[DEFAULT_RATES[k]["group"]] += q * r[k] * region
        sec = sections.setdefault(it["section"], {"name": it["section"], "amount": 0.0, "items": []})
        sec["amount"] += amount
        sec["items"].append({
            "description": it["description"], "qty": round(it["qty"], 2),
            "unit": it["unit"], "amount": round(amount, 2),
        })

    sqft = g["built_up_area"] * SQFT_PER_M2
    labour = sqft * r["labour"] * region
    sections["Labour"] = {"name": "Labour", "amount": labour, "items": [{
        "description": "All trades (masonry, RCC, plaster, tiling, painting, fixing)",
        "qty": round(sqft, 1), "unit": "sq ft", "amount": round(labour, 2),
    }]}

    subtotal = sum(s["amount"] for s in sections.values())
    contractor = subtotal * r["contractor"] / 100
    contingency = subtotal * r["contingency"] / 100
    total = subtotal + contractor + contingency

    materials = []
    for k in MATERIAL_ORDER:
        q = material_totals.get(k, 0)
        if q <= 0:
            continue
        final = q * (1 + WASTAGE.get(k, 0))
        materials.append({
            "key": k, "name": DEFAULT_RATES[k]["label"], "unit": DEFAULT_RATES[k]["unit"],
            "quantity": round(final, 2), "rate": round(r[k] * region, 2),
            "amount": round(final * r[k] * region, 2),
        })

    for s in sections.values():
        s["amount"] = round(s["amount"], 2)

    result = {
        "sections": list(sections.values()),
        "materials": materials,
        "schedule": g["schedule"],
        "summary": {
            "materials": round(group_totals["material"], 2),
            "openings": round(group_totals["openings"], 2),
            "services": round(group_totals["services"], 2),
            "earthwork": round(group_totals["earthwork"], 2),
            "labour": round(labour, 2),
            "contractor": round(contractor, 2),
            "contractor_percent": r["contractor"],
            "contingency": round(contingency, 2),
            "contingency_percent": r["contingency"],
            "total": round(total, 2),
            "built_up_m2": round(g["built_up_area"], 2),
            "built_up_sqft": round(sqft, 1),
            "cost_per_sqft": round(total / sqft, 0) if sqft else 0,
            "benchmark_per_sqft": BENCHMARK_PER_SQFT,
            "state": state or None,
            "regional_multiplier": region,
        },
        "geometry": {
            "columns": g["columns"], "wall_length_m": round(g["wall_length"], 2),
            "wall_height_m": round(g["wall_height"], 2), "roof_area_m2": round(g["roof_area"], 2),
            "carpet_floor_m2": round(g["interior_floor_area"], 2),
        },
        "assumptions": assumed + [
            "Single storey, RCC frame with isolated footings and 230 mm brick walls.",
            f"{g['columns']} columns placed at corners, junctions and every ≤3.6 m.",
            "Footings 1.2 × 1.2 m at 1.5 m depth — the real size depends on soil and must come from a structural engineer.",
            "Mortar CM 1:6 for masonry and internal plaster, CM 1:4 external; concrete M20 (1:1.5:3).",
            "Wastage: cement 2%, steel 3%, bricks and sand 5%, tiles 7%.",
            f"Labour as an all-trades rate per sq ft of built-up area; {r['contractor']}% contractor "
            f"overhead and profit (set to 0 if you manage the build yourself); {r['contingency']}% contingency.",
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
        saving = qty * diff * region * cont
        suggestions.append({"swap_from": frm, "swap_to": to, "saving": round(saving, 2), "note": note})

    suggestions.sort(key=lambda s: s["saving"], reverse=True)
    running = total
    for s in suggestions:
        running -= s["saving"]
        s["new_total"] = round(running, 2)

    return {
        "budget": budget, "original_total": total,
        "over_budget_by": round(total - budget, 2),
        "suggestions": suggestions,
        "total_after_all_substitutions": round(running, 2),
        "within_budget": running <= budget,
    }


if __name__ == "__main__":
    # A 9 m × 7.5 m × 3 m box with a door and two windows.
    nx, nz, ny = 30, 25, 10
    vox = []
    for x in range(nx):
        for z in range(nz):
            vox.append([x, 0, z, "floor"]); vox.append([x, ny + 1, z, "roof"])
    for y in range(1, ny + 1):
        for x in range(nx):
            for z in (0, nz - 1):
                vox.append([x, y, z, "wall"])
        for z in range(1, nz - 1):
            for x in (0, nx - 1):
                vox.append([x, y, z, "wall"])
    res = estimate_detailed(vox, rooms=["Living Room"], budget=1200000)
    s = res["summary"]
    print(f"Built-up {s['built_up_sqft']} sq ft · total ₹{s['total']:,.0f} · ₹{s['cost_per_sqft']}/sq ft")
    for sec in res["sections"]:
        print(f"  {sec['name']:<16} ₹{sec['amount']:>12,.0f}")
    for m in res["materials"]:
        print(f"  {m['name']:<30} {m['quantity']:>10,.1f} {m['unit']}")
