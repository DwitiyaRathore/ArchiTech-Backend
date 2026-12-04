# Vayastu

<img src="static/brand/vayastu-logo.svg" alt="Vayastu" height="56">

*(formerly ArchiTech)*

Web-based 3D construction planning and material cost estimation.

1. Enter the **length, width and height** of the structure (metres) → a 3D voxel model is generated (1 block = 0.3 m cube).
2. **Add / remove / paint** blocks as Wall, Floor, Roof, Window or Door.
3. A **measured estimate** is recalculated live: the model is read like a quantity surveyor would (footings, RCC columns
   and beams, slab, brickwork, plaster, flooring, doors/windows, painting, services, labour, margins), using standard
   Indian thumb rules and **regional prices**. Cost per sq ft is compared with the typical ₹1,700–2,900 band.
4. **Edit any rate in the unit your supplier quotes** — sand per brass/cft/tonne, cement per bag/kg/tonne, steel per
   kg/quintal/tonne, tiles per m²/sq ft, paint per litre/tin/bucket… Quantities to buy switch to the same unit.
   Pick **Basic / Standard / Premium** finishes in one click. Enter a **budget** to get cheaper substitutions.
5. Choose **G to G+3 floors** — **each floor has its own layout**. Pick the floor to edit, use **Copy floor below**
   as a start, **Cut area** for terraces and setbacks, **Add slab** for balconies and extensions. The plan shows the
   floor below in grey so walls and columns line up. Inner walls 115 or 230 mm.
6. Switch to the **2D floor plan** to draw walls, **place doors and windows of any size and type** (teak main door,
   flush, PVC; aluminium, uPVC or wooden windows, with or without MS grills), and **mark and name rooms**.
   Openings get marks (D1, W1…) matching the schedule.
   **Stairs**: drag a staircase onto the plan — it is drawn as a dog-legged stair (treads, landing, UP arrow),
   the slab above is cut for the stairwell, the steps appear in 3D, and concrete, granite treads and handrail are
   priced from its size. **Terrace & balcony edges**: brick parapet, MS, stainless steel or glass railing;
   balcony edges are found automatically.
   **Elevations & section**: switch the 2D view to Elevation (front, back, left, right) or Section A–A (through
   the stairs by default), drawn from the model with floor levels and heights; the section line is marked on plans.
   **Shapes**: circles, ovals, regular polygons (triangle to dodecagon — hexagon, octagon…) and semicircular
   bays, placed by centre with a radius or width/depth and rotation, as a *room with walls*, *walls only*, a *cut*
   (courtyards, curved setbacks) or a *slab* (curved balconies). Walls follow the 0.3 m grid; shaped rooms keep
   their true outline for areas, finishes and drawings. The site grows automatically if a shape goes past its edge.
   **Roof forms**: dome (round, polygonal or elliptical), cone, spire / pyramid, gable, hip, shed and barrel vault,
   with a rise in metres and a covering (RCC + waterproofing, clay tiles on RCC, or metal sheet). They render as
   smooth surfaces in 3D, show ridge/hip lines on plans and true profiles on elevations and sections, and are
   priced from their curved surface area, including gable / end walls (`geometry.py`).
7. **Room finish schedule** — every room gets finishes from its type (bathrooms: anti-skid floor and 2.1 m wall
   tiles; kitchens: counter wall tiles; pooja: marble; parking: IPS…). Change flooring (vitrified, ceramic,
   anti-skid, marble, granite, Kota, IPS), skirting, wall-tile height, paint (distemper, emulsion, premium) and
   ceiling (plain, POP or gypsum false ceiling) room by room; each room is priced separately.
8. See a **stage-wise payment schedule** (foundation → finishing) for loans or contractor payments.
9. **Drawings professionals can use**:
   - **Dimension chains** on every plan: each side is dimensioned between corners, steps and door / window edges,
     with overall lengths outside (toggle *Dimensions* on the plan; always printed).
   - **To-scale drawings PDF**: pick A4, A3, A2 or A1 and 1:50, 1:100 or 1:200 (or fit to sheet). The dialog checks
     that the plan fits and suggests a bigger sheet or smaller scale if not; plans print at true scale with the
     scale in the title block and next to the scale bar. Elevations and the section are not to scale.
   - **DXF for CAD** (Export → CAD drawings): AutoCAD R12 DXF in millimetres at 1:1, readable by AutoCAD, SketchUp,
     Revit, BricsCAD and LibreCAD. Floors side by side; layers A-WALL (wall outlines), A-GLAZ (windows), A-DOOR
     (leaves and swings), A-AREA / A-AREA-IDEN (room outlines, names and areas), A-STRS (stairs), A-ROOF (roof
     forms) and A-ANNO-DIMS (dimension chains); door and window marks match the schedule.
   - **3D model and 3D printing** (Export → 3D model or 3D print): **GLB** (Blender, 3ds Max, Unreal, Unity,
     web viewers) and **OBJ** (SketchUp, Rhino, Revit and most 3D tools) in metres, one object per storey and
     material; **STL** for printing at 1:50–1:500 in millimetres, as one watertight shell (or each floor side by side,
     open on top, so the inside shows). Blocks become merged surfaces, not thousands of cubes. Furniture is left
     out so the base model can be furnished in a professional tool.
10. **Editing and detail tools**:
    - **House shape**: start from a rectangle, L-shape, U-shape, rounded front, circle, oval, hexagon or octagon
      (Structure, or *Start a new house* on the Projects page).
    - **Walls at any angle** (Draw → Wall, W): set the wall's length, height and thickness (0.3 / 0.6 / 0.9 m) in the Inspector, then drag it out; Shift snaps to 45°. Leave Length empty to size it by dragging. A lower height gives a parapet, half wall or compound wall. Select a wall later to change any of these. Diagonal walls are closed.
    - **Push, pull and bend walls** (Select, V): click a wall, then drag it. *Push / pull* moves a straight wall in or
      out: walls meeting it stretch or trim to follow, on an outside wall the floor and roof grow or shrink, doors
      and windows move with it, and the site grows if needed. *Bend* turns it into an arc (outwards adds floor,
      inwards gives area back); set the bend to 0 to straighten it again. **Round rooms**: drag the wall of a round,
      oval or polygonal room to change its radius; doors and windows keep their direction. Exact values can be typed
      in the Inspector, and arrow keys nudge a wall 0.3 m.
    - **Select** (V): drag on the floor around part of a plan, then move it (arrow keys or drag), copy it beside itself, mirror it
      left-right or front-back, rotate it 90° or clear it. Walls, doors, windows, rooms, stairs and furniture move
      together; slabs stay. **Redo** (Ctrl/⌘+Shift+Z) next to Undo.
    - **Stair types**: dog-legged, straight, L-shaped (mirrorable) and spiral, each drawn on plans, in 3D and in the
      DXF, with tread and width checks.
    - **Arched doors and windows**: tick *Arched head* on a selected opening; elevations show a semicircular head.
    - **Furniture and fixtures** (U): beds, wardrobe, desk, sofa, armchair, coffee table, TV unit, dining set,
      kitchen counter, fridge, WC, basin, shower, bathtub and car, placed to 5 cm and rotated in 90° steps; drawn on
      plans and PDFs, as blocks in 3D and on layer A-FURN in the DXF. Not part of the construction estimate.
    - **Site & bye-laws** (Design panel): plot size and position, minimum setbacks, FAR / FSI, ground coverage and
      height limits. Checks report breaches; the **Site** drawing shows the plot, setback line, footprint and
      measured setbacks; the drawings PDF adds a site plan sheet and the DXF adds plot (C-PROP) and setback
      (C-SETB) lines.
11. Export a **Bill of Quantities PDF** (summary, payment schedule, materials, detailed BoQ, room finish schedule,
   door/window schedule, budget review, assumptions, disclaimer, one plan sheet per floor, elevations and section),
   the **drawings PDF** (plans, elevations, section), or a
   **CSV for Excel**.
12. **Projects page**: every design is kept in this browser with a 3D preview, area, floors and cost. Open,
    rename, duplicate, download or delete them, open a project file, or start a new house from one of the shapes.
    Download a file to keep a backup or share it with a contractor.

### Workspace

- The model fills the screen. Tools sit in a **floating toolbar** at the bottom: block tools in 3D; on the plan six
  slots (Select, Draw, Openings, Build, Furniture, Comment), where Draw, Openings and Build open a row of their
  tools above. Every export is under one **Export** menu; camera presets (3D, top, front, side), the look, roof toggle and level cut sit top-right of the 3D view.
- **Three looks for the 3D model**: *Smooth* (default — a plain architectural model, blocks merge into continuous
  surfaces with soft shadows), *Blocks* (every 0.3 m block visible) and *Materials* (brick, concrete, terrace tiles
  and wood). Your choice is remembered in the browser.
- The left **Design** panel holds dimensions, rooms and the door/window schedule. The right panel has three tabs:
  **Inspector** (options for the active tool or the selected room, door, window, stair, shape or roof — it opens by
  itself when there is something to show), **Estimate** and **Checks**. Hide either panel with its arrow or the
  `[` and `]` keys. The total cost always shows in the top bar.
- **Colours (Blush & sand)** — soft blue-grey page, white cards, blue-grey fields and 3D view, a pink cost card with a
  bar per cost head, sand buttons and active tools, pink and sand icon chips. Light and dark via the sun / moon button.
- **Ctrl/⌘+K** opens a command box: type to find any tool, view, drawing, floor, export or finish preset.
  Single keys pick tools: A/R/P in 3D; M room, W wall, D door, N window, E erase, X cut, B slab, S stairs,
  O shapes, F roof, C comment on the plan; 1–5 pick the block type.
- On phones the panels open as drawers from the screen edges.

### For teams

- **Shared projects** — "Share with team" stores the design on the server. Everyone sees the project list.
- **Revisions** — "Save revision" records who changed what and why. If a colleague saved first you are told,
  instead of silently overwriting their work. Load any old revision, or **compare** two (cost by head,
  materials, rooms and settings that changed).
- **Approval workflow** — Draft → In review → Approved → Issued for construction. Approved revisions are locked.
- **Team & comments** — add people with roles, pin review comments on the plan, assign and resolve them;
  an activity log shows every action.
- **Title block** — client, site, project code, drawing number, revision and prepared/checked/approved by appear
  on the drawing PDF and the BoQ, which ends with a sign-off table.
- **Construction schedule** — stage-wise Gantt from a start date and pace, with month-by-month cash flow.

> ⚠️ There is **no login yet**: people choose their name, and anyone who can reach the server can open and change
> team projects. Run it on your office network only until authentication is added. Data is kept in `architech.db`
> (SQLite) next to `app.py`; set `ARCHITECH_DB` to put it elsewhere, and back that file up.

> Estimates are indicative. ArchiTech is not a structural design or a sanctioned plan — see `static/legal.html`.

## Run

```bash
pip install -r requirements.txt
python app.py
```

Open http://localhost:5000. On macOS, if port 5000 is taken by AirPlay Receiver:

```bash
PORT=5050 python app.py
```

While developing, `ARCHITECH_DEBUG=1 python app.py` turns on auto-reload and the debugger (local only — the
debugger can run code, so the app refuses to start it on a network address).

To share it on your office network, run it with a production server instead of `python app.py`:

```bash
pip install waitress
waitress-serve --host 0.0.0.0 --port 5000 app:app
```

The project autosaves in your browser.

## Tests

```bash
python -m unittest discover -s tests -v
```

GitHub Actions runs the same tests on every push and pull request (`.github/workflows/tests.yml`).

## Structure

| File | What it does |
| --- | --- |
| `app.py` | Flask server: serves the frontend and the JSON API |
| `projects_store.py` | Team workspace: projects, revisions, team, comments, workflow, activity (SQLite) |
| `geometry.py` | Shapes (circle, ellipse, polygon, semicircle) and roof forms (dome, cone, spire, gable, hip, shed, vault): containment, areas, perimeters, roof heights and surface areas |
| `estimator.py` | Detailed geometry-based quantities, rates, cost and budget suggestions (used by the editor) |
| `calculator.py` | Original per-block recipes (kept for the older endpoints) |
| `bill_generator.py` | Adds 10% wastage and builds the bill |
| `regional_prices.py` | State price multipliers |
| `budget_optimizer.py` | Cheaper material substitutions |
| `materials_db.py` | Material price list |
| `static/` | Frontend: `index.html`, `app.js` (Three.js editor, 2D plan, wall editing, PDF / DXF export), `export3d.js` (GLB / OBJ / STL), `projects.js` (Projects page, IndexedDB), `hub.js` (team workspace), `ui.js` (themes, panels, command box), `style.css` + `ui.css`, `legal.html` |

## API

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| POST | `/estimate/detailed` | `{voxels: [[x,y,z,type]...], rooms?, state?, budget?, rates?, options?}` | sections, materials, schedule, stages, summary, assumptions, optimization — **used by the editor** |
| GET/POST | `/api/projects` | — / `{name, author, data, info?, members?}` | list / create team project |
| GET/PATCH/DELETE | `/api/projects/<id>` | `?rev=` / `{author, name?, info?}` | project + revision / update details / delete |
| GET/POST | `/api/projects/<id>/revisions` | `{author, note, base_rev, data}` | history / save (409 if someone saved first, 423 if locked) |
| GET | `/api/projects/<id>/compare?a=1&b=2` | — | cost, material and design differences |
| POST | `/api/projects/<id>/status` | `{author, status}` | approval workflow |
| POST/DELETE | `/api/projects/<id>/members[/<mid>]` | `{author, name, role}` | team |
| GET/POST/PATCH | `/api/projects/<id>/comments[/<cid>]` | `{author, text, x?, z?, assignee?}` / `{author, status}` | review comments |
| GET | `/api/projects/<id>/activity` | — | activity log |
| GET | `/rates` | — | default rates, allowed units per rate, finish presets |
| GET | `/states` | — | states and their multipliers |
| GET | `/materials` | — | material price list |
| POST | `/estimate` | `{voxels, state?, budget?}` | `{bill, optimization}` (per-block recipes) |
| POST | `/calculate` | `{voxels}` | bill |
| POST | `/calculate-with-region` | `{voxels, state}` | region-adjusted bill |
| POST | `/optimize` | `{voxels, budget}` | optimization |
| POST | `/optimize-with-region` | `{voxels, state, budget}` | `{adjusted_bill, optimization}` |

`voxels` is a count per type, e.g. `{"wall": 200, "floor": 80, "roof": 60, "window": 10, "door": 5}`.

### Rates and options in `/estimate/detailed`

```json
{
  "rates":   {"cement": 400, "sand": {"rate": 6800, "unit": "brass"}},
  "options": {"storeys": 2, "internal_wall": 0.115}
}
```

A plain number is in the base unit shown by `GET /rates`; an object gives the price in any unit listed there.

Per-floor layouts, room finishes and door/window types:

```json
{
  "floors": [
    {"voxels": [[0, 0, 0, "floor"], ...],
     "rooms": [{"name": "Bathroom", "x0": 15, "z0": 1, "x1": 28, "z1": 8,
                "finish": {"floor": "antiskid", "dado": 2.1, "paint": "emulsion", "ceiling": "plain"}}]},
    {"voxels": [...], "rooms": [...]}
  ],
  "opening_specs": {"0|14,24": "main", "1|3,0": "upvc_grill"}
}
```

`opening_specs` keys are `floor|x,z` of the opening's first block. `GET /rates` lists room types, finishes and
door/window types under `finishes`. The older single-floor form (`voxels` + `options.storeys`) still works.
