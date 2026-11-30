# ============================================================
# geometry.py
# Shapes and roof forms beyond boxes: circles, ellipses, regular
# polygons (hexagon, octagon…), semicircles, and the roof forms
# that sit on them — domes, cones, spires, gables, hips, sheds
# and barrel vaults.
#
# static/app.js has the same formulas so the 3D view, drawings and
# the estimate agree. Coordinates are in blocks (1 block = 0.3 m);
# a cell (x, z) covers x..x+1, z..z+1, so its centre is x+0.5.
# ============================================================

import math

BLOCK = 0.3

SHAPE_KINDS = ("rect", "ellipse", "polygon", "semicircle")
ROOF_FORMS = {
    # form: (label, footprints it can sit on)
    "dome":   ("Dome", ("ellipse", "polygon", "rect")),
    "cone":   ("Cone", ("ellipse",)),
    "spire":  ("Spire / pyramid", ("polygon", "rect")),
    "gable":  ("Gable (pitched)", ("rect",)),
    "hip":    ("Hip", ("rect",)),
    "shed":   ("Shed (mono-pitch)", ("rect",)),
    "vault":  ("Barrel vault", ("rect",)),
}
ROOF_COVERS = {
    "rcc": "RCC with waterproofing",
    "tiles": "Clay roof tiles on RCC",
    "metal": "Metal roofing sheet on steel frame",
}


# ── Shapes ──────────────────────────────────────────────────

def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def shape_error(sh):
    """None if the shape is valid, else a message."""
    if not isinstance(sh, dict) or sh.get("kind") not in SHAPE_KINDS:
        return f"Shape kind must be one of: {', '.join(SHAPE_KINDS)}."
    k = sh["kind"]
    if k == "rect":
        if not all(isinstance(sh.get(c), int) and not isinstance(sh.get(c), bool) for c in ("x0", "z0", "x1", "z1")):
            return "Rectangles need whole-number corners x0, z0, x1, z1."
        return None
    if not (_num(sh.get("cx")) and _num(sh.get("cz"))):
        return "Shapes need a centre cx, cz."
    if k == "ellipse":
        if not (_num(sh.get("rx")) and _num(sh.get("rz")) and 1 <= sh["rx"] <= 200 and 1 <= sh["rz"] <= 200):
            return "Ellipse radii rx, rz must be 1 to 200 blocks."
    else:
        if not (_num(sh.get("r")) and 1 <= sh["r"] <= 200):
            return "Radius r must be 1 to 200 blocks."
        if k == "polygon" and not (isinstance(sh.get("sides"), int) and 3 <= sh["sides"] <= 12):
            return "Polygons need 3 to 12 sides."
        if not _num(sh.get("rot", 0)):
            return "Rotation must be a number of degrees."
    return None


def shape_t(sh, px, pz):
    """Normalised distance from the centre: 0 at the centre, 1 on the edge,
    more than 1 outside."""
    k = sh["kind"]
    if k == "rect":
        x0, x1 = sorted((sh["x0"], sh["x1"])); z0, z1 = sorted((sh["z0"], sh["z1"]))
        a, b = (x1 - x0 + 1) / 2, (z1 - z0 + 1) / 2
        cx, cz = x0 + a, z0 + b
        return max(abs(px - cx) / a, abs(pz - cz) / b)
    dx, dz = px - sh["cx"], pz - sh["cz"]
    if k == "ellipse":
        return math.hypot(dx / sh["rx"], dz / sh["rz"])
    rot = math.radians(sh.get("rot", 0))
    if k == "semicircle":
        # the flat side faces away from the direction `rot` points to
        if dx * math.cos(rot) + dz * math.sin(rot) < 0:
            return math.inf
        return math.hypot(dx, dz) / sh["r"]
    n, r = sh["sides"], sh["r"]
    apothem = r * math.cos(math.pi / n)
    best = -math.inf
    for i in range(n):
        th = rot + (2 * i + 1) * math.pi / n
        best = max(best, dx * math.cos(th) + dz * math.sin(th))
    return best / apothem


def shape_contains(sh, px, pz):
    return shape_t(sh, px, pz) <= 1.0


def shape_cells(sh):
    """Grid cells whose centres fall inside the shape."""
    x0, z0, x1, z1 = shape_bounds(sh)
    return {(x, z) for x in range(x0, x1 + 1) for z in range(z0, z1 + 1) if shape_contains(sh, x + 0.5, z + 0.5)}


def shape_bounds(sh):
    """Whole-cell bounding box (x0, z0, x1, z1)."""
    if sh["kind"] == "rect":
        x0, x1 = sorted((sh["x0"], sh["x1"])); z0, z1 = sorted((sh["z0"], sh["z1"]))
        return x0, z0, x1, z1
    rx = sh.get("rx", sh.get("r")); rz = sh.get("rz", sh.get("r"))
    return (math.floor(sh["cx"] - rx), math.floor(sh["cz"] - rz),
            math.ceil(sh["cx"] + rx) - 1, math.ceil(sh["cz"] + rz) - 1)


def shape_area(sh):
    """True area in m²."""
    k = sh["kind"]
    if k == "rect":
        x0, z0, x1, z1 = shape_bounds(sh)
        return (x1 - x0 + 1) * (z1 - z0 + 1) * BLOCK * BLOCK
    if k == "ellipse":
        return math.pi * sh["rx"] * sh["rz"] * BLOCK * BLOCK
    if k == "semicircle":
        return math.pi * sh["r"] ** 2 / 2 * BLOCK * BLOCK
    n, r = sh["sides"], sh["r"]
    return 0.5 * n * r * r * math.sin(2 * math.pi / n) * BLOCK * BLOCK


def shape_perimeter(sh):
    """True perimeter in m."""
    k = sh["kind"]
    if k == "rect":
        x0, z0, x1, z1 = shape_bounds(sh)
        return 2 * ((x1 - x0 + 1) + (z1 - z0 + 1)) * BLOCK
    if k == "ellipse":
        a, b = sh["rx"], sh["rz"]
        return math.pi * (3 * (a + b) - math.sqrt((3 * a + b) * (a + 3 * b))) * BLOCK   # Ramanujan
    if k == "semicircle":
        return (math.pi * sh["r"] + 2 * sh["r"]) * BLOCK
    n, r = sh["sides"], sh["r"]
    return n * 2 * r * math.sin(math.pi / n) * BLOCK


# ── Roof forms ──────────────────────────────────────────────

def roof_error(rf):
    if not isinstance(rf, dict) or rf.get("form") not in ROOF_FORMS:
        return f"Roof form must be one of: {', '.join(ROOF_FORMS)}."
    err = shape_error(rf.get("shape"))
    if err:
        return err
    if rf["shape"]["kind"] not in ROOF_FORMS[rf["form"]][1]:
        return f"A {ROOF_FORMS[rf['form']][0].lower()} cannot sit on a {rf['shape']['kind']} footprint."
    if not (_num(rf.get("rise")) and 0.3 <= rf["rise"] <= 15):
        return "Roof rise must be 0.3 to 15 m."
    if rf.get("cover", "rcc") not in ROOF_COVERS:
        return f"Roof covering must be one of: {', '.join(ROOF_COVERS)}."
    if rf.get("axis", "x") not in ("x", "z"):
        return "Ridge axis must be 'x' or 'z'."
    return None


def _rect_parts(sh, px, pz, axis):
    x0, z0, x1, z1 = shape_bounds(sh)
    a, b = (x1 - x0 + 1) / 2, (z1 - z0 + 1) / 2
    dx, dz = px - (x0 + a), pz - (z0 + b)
    # "along" runs with the ridge, "across" is the span
    return (dx, a, dz, b) if axis == "x" else (dz, b, dx, a)


def roof_height(rf, px, pz):
    """Height in metres of the roof surface above its base, or None outside."""
    sh, form, rise = rf["shape"], rf["form"], rf["rise"]
    t = shape_t(sh, px, pz)
    if t > 1.0:
        return None
    if form == "dome":
        if sh["kind"] == "rect":
            x0, z0, x1, z1 = shape_bounds(sh)
            a, b = (x1 - x0 + 1) / 2, (z1 - z0 + 1) / 2
            t = math.hypot((px - x0 - a) / a, (pz - z0 - b) / b)
            if t > 1:
                return None
        base_r = (sh.get("r") or sh.get("rx") or 1) * BLOCK
        if rise >= base_r * 0.999:                        # hemisphere (or taller): elliptical profile
            return rise * math.sqrt(max(0.0, 1 - t * t))
        rs = (base_r ** 2 + rise ** 2) / (2 * rise)       # segmental dome: a spherical cap
        return max(0.0, math.sqrt(max(0.0, rs * rs - (t * base_r) ** 2)) - (rs - rise))
    if form in ("cone", "spire"):
        return rise * (1 - t)
    along, a, across, b = _rect_parts(sh, px, pz, rf.get("axis", "x"))
    if form == "gable":
        return rise * (1 - abs(across) / b)
    if form == "hip":
        return rise * max(0.0, min((b - abs(across)) / b, (a - abs(along)) / b))
    if form == "shed":
        return rise * (across + b) / (2 * b)
    if form == "vault":
        return rise * math.sqrt(max(0.0, 1 - (across / b) ** 2))
    return None


def roof_measure(rf, step=0.25):
    surface, plan, ends = _roof_measure(rf, step)
    if rf["form"] == "dome":
        # Sampling misses the near-vertical rim of a dome; correct it with the exact
        # spherical-cap area of a round dome of the same base radius and rise.
        sh = rf["shape"]
        base = sh.get("r") or sh.get("rx") or ((shape_bounds(sh)[2] - shape_bounds(sh)[0] + 1) / 2)
        circle = {"form": "dome", "rise": rf["rise"], "shape": {"kind": "ellipse", "cx": 0, "cz": 0, "rx": base, "rz": base}}
        sampled, _, _ = _roof_measure(circle, step)
        R, h = base * BLOCK, rf["rise"]
        exact = 2 * math.pi * R * R if h >= R else 2 * math.pi * ((R * R + h * h) / (2 * h)) * h
        if sampled > 0:
            surface *= exact / sampled
    return surface, plan, ends


def _roof_measure(rf, step=0.25):
    """Sloped surface area (m²), plan area (m²) and vertical end-wall area (m²)
    — the gable ends, the high side of a shed, the ends of a vault."""
    x0, z0, x1, z1 = shape_bounds(rf["shape"])
    g = step * BLOCK
    surface = plan = 0.0
    n_x = int(round((x1 - x0 + 1) / step)); n_z = int(round((z1 - z0 + 1) / step))
    for i in range(n_x):
        px = x0 + (i + 0.5) * step
        for j in range(n_z):
            pz = z0 + (j + 0.5) * step
            h = roof_height(rf, px, pz)
            if h is None:
                continue
            def hh(qx, qz):
                v = roof_height(rf, qx, qz)
                return h if v is None else v
            hx = (hh(px + step / 2, pz) - hh(px - step / 2, pz)) / g
            hz = (hh(px, pz + step / 2) - hh(px, pz - step / 2)) / g
            surface += math.sqrt(1 + hx * hx + hz * hz) * g * g
            plan += g * g
    # end walls: along the footprint edge, wherever the roof starts above zero height
    ends = 0.0
    if rf["shape"]["kind"] == "rect":
        eps = 1e-3
        for i in range(n_x):
            px = x0 + (i + 0.5) * step
            for pz in (z0 + eps, z1 + 1 - eps):
                ends += (roof_height(rf, px, pz) or 0) * g
        for j in range(n_z):
            pz = z0 + (j + 0.5) * step
            for px in (x0 + eps, x1 + 1 - eps):
                ends += (roof_height(rf, px, pz) or 0) * g
    return surface, plan, ends
