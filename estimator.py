# ============================================================
# estimator.py
# Detailed, geometry-based estimate for an RCC-framed house with
# brick walls — the most common way small houses are built in
# India — for 1 to 4 storeys (G to G+3).
#
# The older calculator.py multiplies a fixed "recipe" by the
# number of blocks of each type. That cannot see how a house is
# actually built (footings, columns, beams, plaster, tiles,
# paint, services, labour). This module reads WHERE every block
# is, measures the building like a quantity surveyor would, and
# prices each work item with standard Indian thumb rules.
#
# Input voxels: [[x, y, z, "wall"], ...]  (1 block = 0.3 m cube)
#   They describe ONE typical floor: y = 0 is the floor slab,
#   walls start at y = 1 and the roof/ceiling slab sits on top.
#   With storeys > 1 the same floor is repeated upwards.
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

EXTERNAL_WALL = 0.23             # 9-inch brick wall
INTERNAL_WALL_OPTIONS = (0.115, 0.23)   # 4.5-inch partition or 9-inch
SLAB_THICKNESS = 0.125           # 125 mm RCC slab
FLOOR_PCC_THICKNESS = 0.10       # 100 mm PCC under ground-floor tiles
TILE_BED_THICKNESS = 0.02        # 20 mm mortar bed under tiles
BEAM_SIZE = (0.23, 0.30)         # plinth beam and floor beams
LINTEL_DEPTH = 0.15
LINTEL_BEARING = 0.15            # each side of an opening
FOUNDATION_DEPTH = 1.5           # column below ground level
PLINTH_HEIGHT = 0.45
PARAPET_HEIGHT = 0.9
MAX_COLUMN_SPACING = 12          # blocks (3.6 m)
MAX_STOREYS = 4

# Footings and columns get bigger as the building gets taller.
FOOTING_BY_STOREYS = {1: (1.2, 0.35), 2: (1.5, 0.40), 3: (1.8, 0.45), 4: (2.1, 0.50)}  # side, avg depth
COLUMN_BY_STOREYS = {1: (0.23, 0.30), 2: (0.23, 0.30), 3: (0.23, 0.45), 4: (0.30, 0.45)}
STAIRCASE_M3_PER_FLOOR = 2.2     # dog-legged RCC stair, one floor-to-floor

INTERNAL_PLASTER = 0.012         # 12 mm, CM 1:6
EXTERNAL_PLASTER = 0.020         # 20 mm, CM 1:4
CEILING_PLASTER = 0.006          # 6 mm, CM 1:3

MORTAR_PER_M3_BRICKWORK = 0.27   # wet mortar per m³ of brickwork
BRICKS_PER_M3 = 500              # incl. joints

STEEL_KG_PER_M3 = {"footing": 80, "column": 180, "beam": 130, "slab": 85, "lintel": 90, "stair": 110}

# Mixes: (cement, sand, aggregate) parts and wet → dry volume factor.
MIXES = {
    "M20":       (1, 1.5, 3, 1.54),   # RCC
    "PCC 1:4:8": (1, 4, 8, 1.54),
    "CM 1:6":    (1, 6, 0, 1.33),
    "CM 1:4":    (1, 4, 0, 1.33),
    "CM 1:3":    (1, 3, 0, 1.33),
}
CEMENT_BAGS_PER_M3 = 1440 / 50   # 1 m³ cement = 1440 kg = 28.8 bags

PUTTY_KG_PER_M2 = 0.8
PAINT_INT_L_PER_M2 = 0.27        # primer + 2 coats emulsion
PAINT_EXT_L_PER_M2 = 0.30        # primer + 2 coats exterior emulsion

WASTAGE = {
    "cement": 0.02, "steel": 0.03, "bricks": 0.05, "sand": 0.05,
    "aggregate": 0.05, "tiles": 0.07, "putty": 0.03, "paint_int": 0.03, "paint_ext": 0.03,
}

# ── Default rates (₹, incl. GST, indicative late-2026) ──────
# "unit" is the base unit every calculation uses. Users can enter
# a price in any unit listed in UNITS; it is converted to this one.
DEFAULT_RATES = {
    # core materials
    "cement":        {"label": "Cement (OPC 53)",              "unit": "bag",   "rate": 380,   "group": "material"},
    "steel":         {"label": "TMT steel Fe500",              "unit": "kg",    "rate": 60,    "group": "material"},
    "bricks":        {"label": "Red clay bricks",              "unit": "nos",   "rate": 8,     "group": "material"},
    "sand":          {"label": "River sand",                   "unit": "m³",    "rate": 2400,  "group": "material"},
    "aggregate":     {"label": "20 mm aggregate",              "unit": "m³",    "rate": 1900,  "group": "material"},
    "tiles":         {"label": "Floor tiles",                  "unit": "m²",    "rate": 650,   "group": "material"},
    "waterproofing": {"label": "Roof waterproofing coat",      "unit": "m²",    "rate": 95,    "group": "material"},
    "putty":         {"label": "Wall putty",                   "unit": "kg",    "rate": 18,    "group": "material"},
    "paint_int":     {"label": "Interior emulsion + primer",   "unit": "L",     "rate": 260,   "group": "material"},
    "paint_ext":     {"label": "Exterior emulsion + primer",   "unit": "L",     "rate": 380,   "group": "material"},
    # supplied items
    "door":          {"label": "Doors with frame",             "unit": "m²",    "rate": 6500,  "group": "openings"},
    "door_fittings": {"label": "Door hardware set",            "unit": "set",   "rate": 1800,  "group": "openings"},
    "window":        {"label": "Windows (aluminium sliding)",  "unit": "m²",    "rate": 5500,  "group": "openings"},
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

# ── Units users can price in ────────────────────────────────
# Each entry is (unit name, how many BASE units one of it holds).
# Example: sand base unit is m³; 1 brass = 100 cft = 2.832 m³.
CFT = 0.0283168                  # m³ in one cubic foot
SQFT = 1 / SQFT_PER_M2           # m² in one square foot
_VOLUME_SAND = [("m³", 1), ("cft", CFT), ("brass", 100 * CFT), ("tonne", 1 / 1.6)]    # sand ≈ 1.6 t/m³
_VOLUME_AGG = [("m³", 1), ("cft", CFT), ("brass", 100 * CFT), ("tonne", 1 / 1.5)]     # aggregate ≈ 1.5 t/m³
_AREA = [("m²", 1), ("sq ft", SQFT)]
_CEMENT = [("bag", 1), ("kg", 1 / 50), ("tonne", 20)]
_BRICKS = [("nos", 1), ("1000 nos", 1000)]
_PAINT = [("L", 1), ("4 L tin", 4), ("10 L bucket", 10), ("20 L bucket", 20)]

UNITS = {
    "cement": _CEMENT, "cement_ppc": _CEMENT,
    "steel": [("kg", 1), ("quintal", 100), ("tonne", 1000)],
    "bricks": _BRICKS, "bricks_flyash": _BRICKS,
    "sand": _VOLUME_SAND, "sand_msand": _VOLUME_SAND,
    "aggregate": _VOLUME_AGG,
    "tiles": _AREA, "tiles_ceramic": _AREA, "waterproofing": _AREA,
    "putty": [("kg", 1), ("20 kg bag", 20), ("40 kg bag", 40)],
    "paint_int": _PAINT, "paint_ext": _PAINT, "paint_ext_std": _PAINT,
    "door": _AREA, "window": _AREA, "electrical": _AREA, "plumbing": _AREA,
    "excavation": [("m³", 1), ("cft", CFT), ("brass", 100 * CFT)],
    "labour": [("sq ft", 1), ("m²", SQFT_PER_M2)],
    "door_fittings": [("set", 1)], "bathroom": [("set", 1)], "kitchen": [("set", 1)],
    "contractor": [("%", 1)], "contingency": [("%", 1)],
}

# ── Specification presets (finishes only) ───────────────────
SPEC_PRESETS = {
    "basic": {"label": "Basic", "rates": {
        "tiles": 420, "paint_int": 180, "paint_ext": 280, "door": 4500, "window": 4000,
        "electrical": 750, "plumbing": 500, "bathroom": 18000, "kitchen": 22000, "labour": 350}},
    "standard": {"label": "Standard", "rates": {}},
    "premium": {"label": "Premium", "rates": {
        "tiles": 1200, "paint_int": 380, "paint_ext": 520, "door": 9500, "window": 8500,
        "electrical": 1500, "plumbing": 1000, "bathroom": 60000, "kitchen": 75000, "labour": 475}},
}

# Typical all-inclusive cost band for standard-spec houses in India.
BENCHMARK_PER_SQFT = {"low": 1700, "high": 2900}

STAGES = [
    "Foundation & plinth",
    "Superstructure (columns, beams, walls)",
    "Slabs & staircase",
    "Plaster & flooring",
    "Doors, windows & services",
    "Painting & finishing",
]
# Typical share of labour by stage, used to spread the labour cost.
LABOUR_SHARE = [0.15, 0.30, 0.15, 0.20, 0.08, 0.12]

VALID_TYPES = {"wall", "floor", "roof", "window", "door"}
MAX_VOXELS = 250000


def unit_factor(key, unit):
    for name, factor in UNITS.get(key, []):
        if name == unit:
            return factor
    return None


# ============================================================
# Validation
# ============================================================

def validate_detailed_request(voxels, rates, options=None):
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
        iw = options.get("internal_wall", 0.115)
        if iw not in INTERNAL_WALL_OPTIONS:
            return "'internal_wall' must be 0.115 or 0.23 (metres)."
    return None


def normalise_rates(rates):
    """Returns (base rates, chosen display unit per key)."""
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

    def on_edge(x, z):
        return x in (min_x, max_x) or z in (min_z, max_z)

    # Exterior faces and the split between outer and inner walls.
    exterior_faces = 0
    ext_blocks = int_blocks = 0
    for x, _, z in by_type["wall"]:
        exterior_faces += (x == min_x) + (x == max_x) + (z == min_z) + (z == max_z)
        if on_edge(x, z):
            ext_blocks += 1
        else:
            int_blocks += 1

    wall_levels = defaultdict(set)
    for x, y, z in wallish:
        wall_levels[(x, z)].add(y)
    wall_height = max((len(v) for v in wall_levels.values()), default=0) * BLOCK

    schedule = defaultdict(int)
    openings = []
    for kind in ("door", "window"):
        for group in components(by_type[kind]):
            xs = {c[0] for c in group}; ys = {c[1] for c in group}; zs = {c[2] for c in group}
            width = max(len(xs), len(zs)) * BLOCK
            height = len(ys) * BLOCK
            sill = (min(ys) - 1) * BLOCK
            openings.append({"type": kind, "width": width, "height": height, "area": len(group) * FACE})
            schedule[(kind, round(width, 2), round(height, 2), round(sill, 2))] += 1

    interior_floor = floor_cells - plan_walls
    built_up = floor_cells | plan_walls
    span_x = (max_x - min_x + 1) if all_xz else 0
    span_z = (max_z - min_z + 1) if all_xz else 0

    return {
        "wall_blocks": len(by_type["wall"]),
        "ext_wall_blocks": ext_blocks,
        "int_wall_blocks": int_blocks,
        "floor_area": len(floor_cells) * FACE,
        "interior_floor_area": len(interior_floor) * FACE,
        "roof_area": len(roof_cells) * FACE,
        "built_up_area": len(built_up) * FACE,
        "wall_length": len(plan_walls) * BLOCK,
        "perimeter": 2 * (span_x + span_z) * BLOCK,
        "wall_height": wall_height,
        "exterior_wall_area": exterior_faces * FACE,
        "columns": count_columns(plan_walls),
        "openings": openings,
        "schedule": [
            {"type": k, "width_m": w, "height_m": h, "sill_m": s, "count": n}
            for (k, w, h, s), n in sorted(schedule.items())
        ],
    }


# ============================================================
# Quantities
# ============================================================

def take_off(g, rooms, storeys=1, internal_wall=0.115):
    """Returns work items: each has a section, stage, description,
    measured quantity, and either materials it consumes or a
    supplied rate. Per-floor quantities are multiplied by storeys."""
    items = []
    N = storeys

    def work(section, stage, description, qty, unit, materials=None, supply=None):
        if qty <= 0:
            return
        items.append({
            "section": section, "stage": stage, "description": description,
            "qty": qty, "unit": unit,
            "materials": materials or {}, "supply": supply or {},
        })

    def rcc(volume, steel_kind):
        m = mix(volume, "M20")
        m["steel"] = volume * STEEL_KG_PER_M3[steel_kind]
        return m

    n_col = g["columns"] if g["wall_length"] > 0 else 0
    side, depth = FOOTING_BY_STOREYS[N]
    col_w, col_d = COLUMN_BY_STOREYS[N]
    beam_area = BEAM_SIZE[0] * BEAM_SIZE[1]
    floor_h = g["wall_height"] + SLAB_THICKNESS
    each = " per floor" if N > 1 else ""

    # 1. Earthwork
    pit = (side + 0.4) ** 2 * FOUNDATION_DEPTH
    work("Earthwork", 0, "Excavation for column footings", n_col * pit, "m³", supply={"excavation": n_col * pit})

    # 2. Foundation
    pcc = n_col * (side + 0.2) ** 2 * 0.10
    work("Foundation", 0, "PCC 1:4:8 bed under footings", pcc, "m³", mix(pcc, "PCC 1:4:8"))
    footing = n_col * side * side * depth
    work("Foundation", 0, f"RCC M20 isolated footings {side} × {side} m", footing, "m³", rcc(footing, "footing"))

    # 3. RCC frame
    col_len = N * floor_h + FOUNDATION_DEPTH + PLINTH_HEIGHT
    cols = n_col * col_w * col_d * col_len
    work("RCC frame", 1, f"RCC M20 columns ({n_col} nos, {int(col_w * 1000)}×{int(col_d * 1000)} mm)",
         cols, "m³", rcc(cols, "column"))
    plinth = g["wall_length"] * beam_area
    work("RCC frame", 0, "Plinth beam 230×300 mm", plinth, "m³", rcc(plinth, "beam"))
    beams = N * g["wall_length"] * beam_area
    work("RCC frame", 1, f"Floor / roof beams 230×300 mm ({N} level{'s' if N > 1 else ''})", beams, "m³",
         rcc(beams, "beam"))
    lintel = N * sum((o["width"] + 2 * LINTEL_BEARING) * EXTERNAL_WALL * LINTEL_DEPTH for o in g["openings"])
    work("RCC frame", 1, "Lintels over doors and windows", lintel, "m³", rcc(lintel, "lintel"))

    # 4. Slabs & staircase
    slab = N * g["roof_area"] * SLAB_THICKNESS
    work("Slabs & staircase", 2, f"RCC M20 slabs, 125 mm ({N} nos)", slab, "m³", rcc(slab, "slab"))
    if N > 1:
        stair = (N - 1) * STAIRCASE_M3_PER_FLOOR
        work("Slabs & staircase", 2, f"RCC dog-legged staircase ({N - 1} flight{'s' if N > 2 else ''})",
             stair, "m³", rcc(stair, "stair"))
    work("Slabs & staircase", 2, "Roof waterproofing (top floor)", g["roof_area"], "m²",
         {"waterproofing": g["roof_area"]})

    # 5. Masonry — outer walls 230 mm, inner walls as chosen,
    #    net of the floor beam and columns that sit inside the walls.
    gross = g["wall_blocks"] * FACE
    beam_strip = g["wall_length"] * BEAM_SIZE[1]
    col_strip = n_col * col_d * g["wall_height"]
    net_ratio = max(0.0, gross - beam_strip - col_strip) / gross if gross else 0
    ext_vol = N * g["ext_wall_blocks"] * FACE * net_ratio * EXTERNAL_WALL
    int_vol = N * g["int_wall_blocks"] * FACE * net_ratio * internal_wall

    m = mix(ext_vol * MORTAR_PER_M3_BRICKWORK, "CM 1:6"); m["bricks"] = ext_vol * BRICKS_PER_M3
    work("Masonry", 1, "Outer walls 230 mm brickwork in CM 1:6", ext_vol, "m³", m)
    int_mix = "CM 1:4" if internal_wall < 0.2 else "CM 1:6"
    m = mix(int_vol * MORTAR_PER_M3_BRICKWORK, int_mix); m["bricks"] = int_vol * BRICKS_PER_M3
    work("Masonry", 1, f"Inner walls {int(internal_wall * 1000)} mm brickwork in {int_mix}", int_vol, "m³", m)
    parapet = g["perimeter"] * PARAPET_HEIGHT * 0.115
    m = mix(parapet * MORTAR_PER_M3_BRICKWORK, "CM 1:4"); m["bricks"] = parapet * BRICKS_PER_M3
    work("Masonry", 1, "Roof parapet 115 mm, 0.9 m high", parapet, "m³", m)

    # 6. Plaster
    ext_area = N * min(g["exterior_wall_area"], gross) + g["perimeter"] * PARAPET_HEIGHT * 2
    int_area = N * max(0.0, 2 * gross - min(g["exterior_wall_area"], gross))
    ceiling = N * g["interior_floor_area"] if g["roof_area"] > 0 else 0
    work("Plaster", 3, f"Internal plaster 12 mm CM 1:6{each}", int_area, "m²", mix(int_area * INTERNAL_PLASTER, "CM 1:6"))
    work("Plaster", 3, "External plaster 20 mm CM 1:4 (incl. parapet)", ext_area, "m²",
         mix(ext_area * EXTERNAL_PLASTER, "CM 1:4"))
    work("Plaster", 3, "Ceiling plaster 6 mm CM 1:3", ceiling, "m²", mix(ceiling * CEILING_PLASTER, "CM 1:3"))

    # 7. Flooring
    base = g["floor_area"] * FLOOR_PCC_THICKNESS
    work("Flooring", 3, "PCC 1:4:8 ground floor base, 100 mm", base, "m³", mix(base, "PCC 1:4:8"))
    tiled = N * g["interior_floor_area"]
    m = mix(tiled * TILE_BED_THICKNESS, "CM 1:4"); m["tiles"] = tiled
    work("Flooring", 3, "Floor tiles on 20 mm mortar bed", tiled, "m²", m)

    # 8. Doors and windows
    doors = [o for o in g["openings"] if o["type"] == "door"]
    wins = [o for o in g["openings"] if o["type"] == "window"]
    door_area = N * sum(o["area"] for o in doors)
    win_area = N * sum(o["area"] for o in wins)
    work("Doors & windows", 4, f"Doors ({N * len(doors)} nos) with frames and hardware", door_area, "m²",
         supply={"door": door_area, "door_fittings": N * len(doors)})
    work("Doors & windows", 4, f"Windows ({N * len(wins)} nos)", win_area, "m²", supply={"window": win_area})

    # 9. Painting
    int_paint = int_area + ceiling
    work("Painting", 5, "Interior putty, primer and 2 coats emulsion", int_paint, "m²",
         {"putty": int_paint * PUTTY_KG_PER_M2, "paint_int": int_paint * PAINT_INT_L_PER_M2})
    work("Painting", 5, "Exterior primer and 2 coats", ext_area, "m²", {"paint_ext": ext_area * PAINT_EXT_L_PER_M2})

    # 10. Services — room names tell us about bathrooms and kitchens.
    names = [str(r).lower() for r in rooms or []]
    baths = sum(any(w in n for w in ("bath", "toilet", "wc", "washroom")) for n in names)
    kitchens = sum("kitchen" in n for n in names)
    assumed = []
    if not baths:
        baths = 1; assumed.append("No room named Bathroom/Toilet — assumed 1 bathroom per floor.")
    if not kitchens:
        kitchens = 1; assumed.append("No room named Kitchen — assumed 1 kitchen per floor.")
    bua = N * g["built_up_area"]
    work("Services", 4, "Electrical wiring, points and DB", bua, "m²", supply={"electrical": bua})
    work("Services", 4, "Plumbing, drainage and water tank", bua, "m²", supply={"plumbing": bua})
    work("Services", 4, f"Bathroom fixtures ({N * baths} sets)", N * baths, "set", supply={"bathroom": N * baths})
    work("Services", 4, f"Kitchen platform and sink ({N * kitchens})", N * kitchens, "set",
         supply={"kitchen": N * kitchens})

    return items, assumed


# ============================================================
# Pricing
# ============================================================

MATERIAL_ORDER = ["cement", "steel", "bricks", "sand", "aggregate", "tiles",
                  "waterproofing", "putty", "paint_int", "paint_ext"]


def estimate_detailed(voxels, rooms=None, state=None, rates=None, budget=None, options=None):
    options = options or {}
    storeys = options.get("storeys", 1)
    internal_wall = options.get("internal_wall", 0.115)
    r, chosen_units = normalise_rates(rates)

    if state and state not in STATE_MULTIPLIERS:
        return {"error": f"State '{state}' not found. Available states: {list(STATE_MULTIPLIERS.keys())}"}
    region = STATE_MULTIPLIERS.get(state, 1.0) if state else 1.0

    g = analyse(voxels)
    items, assumed = take_off(g, rooms, storeys, internal_wall)

    def material_cost(mats):
        return sum(q * (1 + WASTAGE.get(k, 0)) * r[k] * region for k, q in mats.items())

    def supply_cost(sup):
        return sum(q * r[k] * region for k, q in sup.items())

    sections = {}
    material_totals = defaultdict(float)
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
        sec["items"].append({
            "description": it["description"], "qty": round(it["qty"], 2),
            "unit": it["unit"], "amount": round(amount, 2),
        })

    sqft = storeys * g["built_up_area"] * SQFT_PER_M2
    labour = sqft * r["labour"] * region
    sections["Labour"] = {"name": "Labour", "amount": labour, "items": [{
        "description": "All trades (masonry, RCC, plaster, tiling, painting, fixing)",
        "qty": round(sqft, 1), "unit": "sq ft", "amount": round(labour, 2),
    }]}

    subtotal = sum(s["amount"] for s in sections.values())
    contractor = subtotal * r["contractor"] / 100
    contingency = subtotal * r["contingency"] / 100
    total = subtotal + contractor + contingency
    margin_factor = 1 + (r["contractor"] + r["contingency"]) / 100

    # Stage-wise cost, as a payment / cash-flow schedule.
    stages, cumulative = [], 0.0
    for i, name in enumerate(STAGES):
        amount = (stage_direct[i] + labour * LABOUR_SHARE[i]) * margin_factor
        cumulative += amount
        stages.append({
            "stage": name, "amount": round(amount, 2),
            "percent": round(amount / total * 100, 1) if total else 0,
            "cumulative": round(cumulative, 2),
        })

    materials = []
    for k in MATERIAL_ORDER:
        q = material_totals.get(k, 0)
        if q <= 0:
            continue
        final = q * (1 + WASTAGE.get(k, 0))
        unit = chosen_units.get(k, DEFAULT_RATES[k]["unit"])
        factor = unit_factor(k, unit)
        materials.append({
            "key": k, "name": DEFAULT_RATES[k]["label"], "unit": unit,
            "quantity": round(final / factor, 2), "rate": round(r[k] * factor * region, 2),
            "amount": round(final * r[k] * region, 2),
        })

    for s in sections.values():
        s["amount"] = round(s["amount"], 2)

    per_floor_sqft = g["built_up_area"] * SQFT_PER_M2
    result = {
        "sections": list(sections.values()),
        "materials": materials,
        "schedule": g["schedule"],
        "stages": stages,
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
            "storeys": storeys,
            "built_up_m2": round(storeys * g["built_up_area"], 2),
            "built_up_sqft": round(sqft, 1),
            "per_floor_sqft": round(per_floor_sqft, 1),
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
            f"{storeys} storey{'s' if storeys > 1 else ''} ({'G' if storeys == 1 else f'G+{storeys - 1}'}), "
            "every floor the same as the drawn typical floor; RCC frame with isolated footings.",
            f"Outer walls 230 mm, inner walls {int(internal_wall * 1000)} mm brickwork; 0.9 m parapet on the roof.",
            f"{g['columns']} columns at corners, junctions and every ≤3.6 m; "
            f"footings {FOOTING_BY_STOREYS[storeys][0]} × {FOOTING_BY_STOREYS[storeys][0]} m at 1.5 m depth — "
            "real sizes depend on soil and must come from a structural engineer.",
            "Mortar CM 1:6 for 230 mm walls and internal plaster, CM 1:4 for 115 mm walls and external "
            "plaster; concrete M20 (1:1.5:3).",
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
    # A 9 m × 7.5 m × 3 m box with one inner wall.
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
            for x in (0, nx - 1, 14):
                vox.append([x, y, z, "wall"])
    for storeys in (1, 2):
        res = estimate_detailed(vox, rooms=["Living Room"], options={"storeys": storeys},
                                rates={"sand": {"rate": 6800, "unit": "brass"}})
        s = res["summary"]
        print(f"G+{storeys - 1}: {s['built_up_sqft']} sq ft · ₹{s['total']:,.0f} · ₹{s['cost_per_sqft']}/sq ft")
        for m in res["materials"][:5]:
            print(f"   {m['name']:<24} {m['quantity']:>10,.2f} {m['unit']:<6} @ ₹{m['rate']:,.0f}")
        print("   stages:", [f"{st['percent']}%" for st in res["stages"]])
