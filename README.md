# ArchiTech

Web-based 3D construction planning and material cost estimation.

1. Enter the **length, width and height** of the structure (metres) → a 3D voxel model is generated (1 block = 0.3 m cube).
2. **Add / remove / paint** blocks as Wall, Floor, Roof, Window or Door.
3. A **measured estimate** is recalculated live: the model is read like a quantity surveyor would (footings, RCC columns
   and beams, slab, brickwork, plaster, flooring, doors/windows, painting, services, labour, margins), using standard
   Indian thumb rules and **regional prices**. Cost per sq ft is compared with the typical ₹1,700–2,900 band.
4. **Edit any rate** to match local quotes. Enter a **budget** to get cheaper substitutions with their trade-offs.
5. Switch to the **2D floor plan** to draw walls, doors and windows from above and **mark and name rooms**.
6. Export a **Bill of Quantities PDF** (summary, materials to procure, detailed BoQ, door/window schedule, budget
   review, assumptions, disclaimer, floor plan) or the **2D plan PDF** on its own.
7. **Save / Open** the project as a file to share it with a contractor or keep a backup.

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

The project autosaves in your browser.

## Structure

| File | What it does |
| --- | --- |
| `app.py` | Flask server: serves the frontend and the JSON API |
| `estimator.py` | Detailed geometry-based quantities, rates, cost and budget suggestions (used by the editor) |
| `calculator.py` | Original per-block recipes (kept for the older endpoints) |
| `bill_generator.py` | Adds 10% wastage and builds the bill |
| `regional_prices.py` | State price multipliers |
| `budget_optimizer.py` | Cheaper material substitutions |
| `materials_db.py` | Material price list |
| `static/` | Frontend: `index.html`, `app.js` (Three.js editor, 2D plan, PDF export), `style.css`, `legal.html` |

## API

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| POST | `/estimate/detailed` | `{voxels: [[x,y,z,type]...], rooms?, state?, budget?, rates?}` | sections, materials, schedule, summary, assumptions, optimization — **used by the editor** |
| GET | `/rates` | — | default unit rates |
| GET | `/states` | — | states and their multipliers |
| GET | `/materials` | — | material price list |
| POST | `/estimate` | `{voxels, state?, budget?}` | `{bill, optimization}` (per-block recipes) |
| POST | `/calculate` | `{voxels}` | bill |
| POST | `/calculate-with-region` | `{voxels, state}` | region-adjusted bill |
| POST | `/optimize` | `{voxels, budget}` | optimization |
| POST | `/optimize-with-region` | `{voxels, state, budget}` | `{adjusted_bill, optimization}` |

`voxels` is a count per type, e.g. `{"wall": 200, "floor": 80, "roof": 60, "window": 10, "door": 5}`.
