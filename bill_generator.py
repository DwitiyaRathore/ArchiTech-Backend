# ============================================================
# bill_generator.py
# This is the final step of your part.
# It takes the calculator output, adds 10% wastage to every
# material, calculates final costs, and formats a clean bill
# that Akansha's Flask API will send to the frontend.
# ============================================================

from calculator import calculate_materials

# ============================================================
# WASTAGE RATE
# In construction, some material always gets wasted —
# broken bricks, spilled cement, off-cuts of wood etc.
# Standard practice is to add 10% extra to everything.
# ============================================================

WASTAGE_RATE = 0.10  # 10%

# ============================================================
# FRIENDLY DISPLAY NAMES
# The keys in our calculator like "opc_cement_kg" are good
# for code but look ugly on a bill. This dictionary maps
# them to proper readable names for the final output.
# ============================================================

DISPLAY_NAMES = {
    "red_brick":            "Red Brick (pieces)",
    "opc_cement_kg":        "OPC Cement (kg)",
    "river_sand_kg":        "River Sand (kg)",
    "concrete_mix_kg":      "Concrete Mix M20 (kg)",
    "tmt_steel_kg":         "TMT Steel Bar (kg)",
    "waterproofing_kg":     "Waterproofing Compound (kg)",
    "glass_sqft":           "Float Glass 5mm (sqft)",
    "aluminum_frame_sqft":  "Aluminum Window Frame (sqft)",
    "sal_wood_sqft":        "Sal Wood (sqft)",
    "door_fittings":        "Door Fittings (sets)",
}

# ============================================================
# MAIN BILL GENERATOR FUNCTION
# Input:  voxel_counts → same dictionary from the 3D canvas
# Output: a clean, complete bill of quantities dictionary
# ============================================================

def generate_bill(voxel_counts):

    # Step 1: Get raw material quantities from the calculator
    raw = calculate_materials(voxel_counts)

    # Step 2: Build the bill line by line
    bill_items = []
    total_before_wastage = 0
    total_after_wastage = 0

    for material, details in raw.items():

        # Skip the grand total key, we'll recalculate it
        if material == "grand_total_cost":
            continue

        original_quantity = details["quantity"]
        original_cost     = details["cost"]

        # Add 10% wastage
        wastage_quantity = round(original_quantity * WASTAGE_RATE, 2)
        wastage_cost     = round(original_cost * WASTAGE_RATE, 2)

        final_quantity = round(original_quantity + wastage_quantity, 2)
        final_cost     = round(original_cost + wastage_cost, 2)

        # Get the friendly display name, fallback to raw key if not found
        display_name = DISPLAY_NAMES.get(material, material)

        # Add this line to the bill
        bill_items.append({
            "material":          display_name,
            "base_quantity":     original_quantity,
            "wastage_quantity":  wastage_quantity,
            "final_quantity":    final_quantity,
            "base_cost":         original_cost,
            "wastage_cost":      wastage_cost,
            "final_cost":        final_cost,
        })

        total_before_wastage += original_cost
        total_after_wastage  += final_cost

    # Step 3: Package everything into one clean bill dictionary
    bill = {
        "bill_items":             bill_items,
        "total_before_wastage":   round(total_before_wastage, 2),
        "wastage_amount":         round(total_after_wastage - total_before_wastage, 2),
        "total_after_wastage":    round(total_after_wastage, 2),
        "wastage_rate_percent":   int(WASTAGE_RATE * 100),
    }

    return bill


# ============================================================
# PRINT FUNCTION
# This just prints the bill nicely in the terminal.
# Only used for testing — Akansha's API will use the
# dictionary directly, not this printed version.
# ============================================================

def print_bill(bill):
    print("=" * 60)
    print("        ARCHITECH — BILL OF QUANTITIES")
    print("=" * 60)
    print(f"{'Material':<35} {'Qty':>8}  {'Cost (INR)':>12}")
    print("-" * 60)

    for item in bill["bill_items"]:
        print(f"{item['material']:<35} {item['final_quantity']:>8}  ₹{item['final_cost']:>11,.2f}")

    print("-" * 60)
    print(f"{'Subtotal (before wastage)':<35}       ₹{bill['total_before_wastage']:>11,.2f}")
    print(f"{'Wastage @ 10%':<35}       ₹{bill['wastage_amount']:>11,.2f}")
    print("=" * 60)
    print(f"{'TOTAL COST':<35}       ₹{bill['total_after_wastage']:>11,.2f}")
    print("=" * 60)


# ============================================================
# Quick test
# In terminal type:  python bill_generator.py
# ============================================================

if __name__ == "__main__":

    test_voxels = {
        "wall":   200,
        "floor":  80,
        "roof":   60,
        "window": 10,
        "door":   5
    }

    bill = generate_bill(test_voxels)
    print_bill(bill)

    print()
    print("Raw bill dictionary (this is what Akansha's API receives):")
    print(f"Total after wastage: ₹{bill['total_after_wastage']}")
    print(f"Number of line items: {len(bill['bill_items'])}")