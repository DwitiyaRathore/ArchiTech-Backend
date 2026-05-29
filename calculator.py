# ============================================================
# calculator.py
# This file takes voxel counts from the 3D canvas and
# calculates exactly how much of each material is needed.
#
# Example input:
# {"wall": 200, "floor": 80, "roof": 60, "window": 10, "door": 5}
#
# Example output:
# {"red_brick": 4400, "opc_cement_kg": 1320, ...}
# ============================================================

from materials_db import MATERIALS

# ============================================================
# VOXEL RECIPES
# Think of this like a recipe book.
# Each voxel type has a "recipe" — how much of each material
# is needed to build ONE voxel of that type.
# All measurements are per single voxel (roughly 0.3m x 0.3m x 0.3m cube)
# ============================================================

VOXEL_RECIPES = {

    "wall": {
        # A wall voxel is made of bricks, cement and sand
        "red_brick": 22,        # 22 bricks per wall voxel
        "opc_cement_kg": 6.6,   # 6.6 kg of cement per wall voxel
        "river_sand_kg": 13.2,  # 13.2 kg of sand per wall voxel
        "tmt_steel_kg": 0.5,    # small amount of steel for reinforcement
    },

    "floor": {
        # A floor voxel is made of concrete and sand
        "concrete_mix_kg": 12,  # 12 kg of concrete mix per floor voxel
        "river_sand_kg": 8,     # 8 kg of sand per floor voxel
        "tmt_steel_kg": 1.2,    # floors need more steel
    },

    "roof": {
        # A roof voxel is like floor but needs waterproofing too
        "concrete_mix_kg": 15,      # slightly more concrete than floor
        "river_sand_kg": 8,
        "tmt_steel_kg": 1.5,        # roofs need most steel
        "waterproofing_kg": 1.2,    # waterproofing compound
    },

    "window": {
        # A window voxel is glass + aluminum frame
        "glass_sqft": 3,            # 3 sqft of glass per window voxel
        "aluminum_frame_sqft": 3,   # 3 sqft of frame per window voxel
    },

    "door": {
        # A door voxel is wood + fittings (fittings are a flat cost)
        "sal_wood_sqft": 5,         # 5 sqft of sal wood per door voxel
        "door_fittings": 1,         # 1 set of fittings per door voxel
    },

}

# ============================================================
# MATERIAL COSTS LOOKUP
# This connects the recipe materials to their prices.
# Keys here must match what we defined in materials_db.py
# ============================================================

MATERIAL_COSTS = {
    "red_brick":            MATERIALS["red_brick"]["cost_per_unit"],        # per piece
    "opc_cement_kg":        MATERIALS["opc_cement"]["cost_per_unit"] / 50,  # per kg (bag is 50kg)
    "river_sand_kg":        MATERIALS["river_sand"]["cost_per_unit"],        # per kg
    "concrete_mix_kg":      MATERIALS["concrete_mix"]["cost_per_unit"],      # per kg
    "tmt_steel_kg":         MATERIALS["tmt_steel"]["cost_per_unit"],         # per kg
    "waterproofing_kg":     MATERIALS["waterproofing"]["cost_per_unit"],     # per kg
    "glass_sqft":           MATERIALS["glass"]["cost_per_unit"],             # per sqft
    "aluminum_frame_sqft":  MATERIALS["aluminum_frame"]["cost_per_unit"],    # per sqft
    "sal_wood_sqft":        MATERIALS["sal_wood"]["cost_per_unit"],          # per sqft
    "door_fittings":        2500,                                            # flat cost per door set
}

# ============================================================
# MAIN CALCULATOR FUNCTION
# This is the function Akansha's Flask API will call.
# Input:  voxel_counts → a dictionary like {"wall": 200, "floor": 80, ...}
# Output: a dictionary with all material quantities and costs
# ============================================================

def calculate_materials(voxel_counts):

    # Step 1: Start with an empty total for each material
    totals = {}

    # Step 2: Go through each voxel type the user has placed
    for voxel_type, voxel_count in voxel_counts.items():

        # Check if we have a recipe for this voxel type
        if voxel_type not in VOXEL_RECIPES:
            print(f"Warning: No recipe found for voxel type '{voxel_type}', skipping.")
            continue

        # Get the recipe for this voxel type
        recipe = VOXEL_RECIPES[voxel_type]

        # Step 3: For each material in the recipe, multiply by voxel count
        for material, amount_per_voxel in recipe.items():
            total_for_this_material = amount_per_voxel * voxel_count

            # If we've seen this material before, add to it
            # If not, start a new entry
            if material in totals:
                totals[material] += total_for_this_material
            else:
                totals[material] = total_for_this_material

    # Step 4: Build the final output with quantities AND costs
    result = {}
    grand_total_cost = 0

    for material, quantity in totals.items():
        # Round to 2 decimal places to keep it clean
        quantity = round(quantity, 2)

        # Look up the cost per unit for this material
        cost_per_unit = MATERIAL_COSTS.get(material, 0)
        total_cost = round(quantity * cost_per_unit, 2)

        result[material] = {
            "quantity": quantity,
            "cost": total_cost
        }

        grand_total_cost += total_cost

    # Step 5: Add the grand total at the end
    result["grand_total_cost"] = round(grand_total_cost, 2)

    return result


# ============================================================
# Quick test — run this file directly to see if it works.
# In terminal type:  python calculator.py
# ============================================================

if __name__ == "__main__":

    # Pretend the 3D canvas sent us this voxel data
    test_voxels = {
        "wall": 200,
        "floor": 80,
        "roof": 60,
        "window": 10,
        "door": 5
    }

    print("=== ArchiTech Material Calculator ===")
    print(f"Input voxels: {test_voxels}")
    print()

    output = calculate_materials(test_voxels)

    print("=== Calculated Materials ===")
    for material, details in output.items():
        if material == "grand_total_cost":
            print()
            print(f"GRAND TOTAL COST: ₹{details}")
        else:
            print(f"  {material}: {details['quantity']} units → ₹{details['cost']}")