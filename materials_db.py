# ============================================================
# materials_db.py
# This file is the "price list" of all construction materials.
# Everything else in our project will look up data from here.
# ============================================================

MATERIALS = {

    # --- BRICKS ---

    "red_brick": {
        "name": "Red Brick",
        "cost_per_unit": 12,        # INR per brick
        "unit": "piece",
        "cement_kg": 0.3,           # how much cement (kg) is needed per brick
        "sand_kg": 0.6,             # how much sand (kg) is needed per brick
        "strength": "high",
        "category": "brick"
    },

    "fly_ash_brick": {
        "name": "Fly Ash Brick",
        "cost_per_unit": 9,         # cheaper than red brick
        "unit": "piece",
        "cement_kg": 0.25,
        "sand_kg": 0.5,
        "strength": "medium",
        "category": "brick"
    },

    # --- CEMENT ---

    "opc_cement": {
        "name": "OPC Cement (50kg bag)",
        "cost_per_unit": 420,       # INR per 50kg bag
        "unit": "bag",
        "kg_per_unit": 50,
        "strength": "high",
        "category": "cement"
    },

    "ppc_cement": {
        "name": "PPC Cement (50kg bag)",
        "cost_per_unit": 380,       # cheaper than OPC
        "unit": "bag",
        "kg_per_unit": 50,
        "strength": "medium",
        "category": "cement"
    },

    # --- SAND ---

    "river_sand": {
        "name": "River Sand",
        "cost_per_unit": 5,         # INR per kg
        "unit": "kg",
        "category": "sand"
    },

    "m_sand": {
        "name": "M-Sand (Manufactured Sand)",
        "cost_per_unit": 4,         # slightly cheaper than river sand
        "unit": "kg",
        "category": "sand"
    },

    # --- CONCRETE (for floors and roofs) ---

    "concrete_mix": {
        "name": "Concrete Mix (M20 grade)",
        "cost_per_unit": 20,        # INR per kg
        "unit": "kg",
        "category": "concrete"
    },

    # --- WATERPROOFING (for roofs) ---

    "waterproofing": {
        "name": "Waterproofing Compound",
        "cost_per_unit": 150,       # INR per kg
        "unit": "kg",
        "category": "waterproofing"
    },

    # --- WOOD (for doors) ---

    "teak_wood": {
        "name": "Teak Wood",
        "cost_per_unit": 2500,      # INR per sqft
        "unit": "sqft",
        "strength": "very high",
        "category": "wood"
    },

    "sal_wood": {
        "name": "Sal Wood",
        "cost_per_unit": 1500,      # cheaper than teak
        "unit": "sqft",
        "strength": "high",
        "category": "wood"
    },

    # --- GLASS (for windows) ---

    "glass": {
        "name": "Float Glass (5mm)",
        "cost_per_unit": 600,       # INR per sqft
        "unit": "sqft",
        "category": "glass"
    },

    # --- ALUMINUM (for window frames) ---

    "aluminum_frame": {
        "name": "Aluminum Window Frame",
        "cost_per_unit": 800,       # INR per sqft
        "unit": "sqft",
        "category": "frame"
    },

    # --- STEEL (for structure) ---

    "tmt_steel": {
        "name": "TMT Steel Bar",
        "cost_per_unit": 70,        # INR per kg
        "unit": "kg",
        "strength": "very high",
        "category": "steel"
    },

}


# ============================================================
# This is a simple function to look up one material's details.
# We'll use this in the calculator file later.
# ============================================================

def get_material(material_key):
    # material_key is something like "red_brick" or "opc_cement"
    # This function returns all details of that material
    if material_key in MATERIALS:
        return MATERIALS[material_key]
    else:
        print(f"Warning: Material '{material_key}' not found in database.")
        return None


# ============================================================
# Quick test — run this file directly to see if it works.
# In terminal type:  python materials_db.py
# ============================================================

if __name__ == "__main__":
    print("=== Material Database Loaded ===")
    print(f"Total materials in database: {len(MATERIALS)}")
    print()
    print("Sample — Red Brick details:")
    print(get_material("red_brick"))
    print()
    print("Sample — OPC Cement details:")
    print(get_material("opc_cement"))