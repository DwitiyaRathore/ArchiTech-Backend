# regional_prices.py
# This file adjusts material costs based on which Indian state the user is in.
# Prices of construction materials vary across India due to transport, taxes, etc.


# ─────────────────────────────────────────────
# STEP 1: THE PRICE MULTIPLIER DICTIONARY
# ─────────────────────────────────────────────

# A dictionary is like a lookup table.
# Each "key" is a state name (text), and each "value" is a multiplier (a decimal number).
# Multiplier > 1.0 means prices are HIGHER than base price in that state.
# Multiplier < 1.0 means prices are LOWER than base price in that state.

STATE_MULTIPLIERS = {
    "Maharashtra":    1.20,   # 20% more expensive than base
    "Delhi":          1.15,   # 15% more expensive
    "Karnataka":      1.10,   # 10% more expensive
    "Tamil Nadu":     1.08,   # 8% more expensive
    "Uttar Pradesh":  0.85,   # 15% cheaper
    "Gujarat":        1.05,   # 5% more expensive
    "Rajasthan":      0.90,   # 10% cheaper
    "West Bengal":    0.95,   # 5% cheaper
    "Telangana":      1.05,   # 5% more expensive
    "Madhya Pradesh": 0.88,   # 12% cheaper
}


# ─────────────────────────────────────────────
# STEP 2: THE MAIN FUNCTION
# ─────────────────────────────────────────────

# "def" means we are DEFINING a function — a reusable block of code.
# This function is named "adjust_for_region".
# It takes two inputs:
#   bill       → the full bill dictionary that came from generate_bill()
#   state_name → a text string like "Maharashtra"

def adjust_for_region(bill, state_name):

    # ── VALIDATION: Does this state exist in our dictionary? ──

    # "if state_name not in STATE_MULTIPLIERS" checks if the state
    # the user typed is NOT one of the keys in our dictionary above.
    if state_name not in STATE_MULTIPLIERS:

        # If it's not found, we return a dictionary with an "error" key.
        # This way the Flask app can send a clean error to the frontend
        # instead of crashing the whole server.
        return {"error": f"State '{state_name}' not found. Available states: {list(STATE_MULTIPLIERS.keys())}"}

    # ── GET THE MULTIPLIER FOR THIS STATE ──

    # Now we know the state is valid, so we look up its multiplier.
    # Example: if state_name is "Maharashtra", multiplier will be 1.20
    multiplier = STATE_MULTIPLIERS[state_name]


    # ── MAKE A COPY OF THE BILL SO WE DON'T CHANGE THE ORIGINAL ──

    # We import the "copy" module from Python's built-in library.
    # "copy.deepcopy()" makes a completely independent copy of the bill.
    # Without this, changing adjusted_bill would also change the original bill,
    # which would cause bugs.
    import copy
    adjusted_bill = copy.deepcopy(bill)


    # ── LOOP THROUGH EACH ITEM IN THE BILL ──

    # "bill_items" is the list of materials inside the bill dictionary.
    # "for item in adjusted_bill["bill_items"]:" means:
    #   → Go through each material one by one
    #   → Each time, call that material's data "item"
    for item in adjusted_bill["bill_items"]:

        # For each material, multiply the three cost fields by the state multiplier.
        # "round(..., 2)" rounds the result to 2 decimal places (like money: ₹58,080.00)

        # base_cost = cost before adding wastage
        item["base_cost"] = round(item["base_cost"] * multiplier, 2)

        # wastage_cost = cost of the extra 10% wastage amount
        item["wastage_cost"] = round(item["wastage_cost"] * multiplier, 2)

        # final_cost = base_cost + wastage_cost (the total for this one material)
        item["final_cost"] = round(item["final_cost"] * multiplier, 2)

        # NOTE: We do NOT touch the quantities (how many bricks, kg of cement, etc.)
        # Quantities are physical amounts — they don't change based on location.
        # Only the PRICE changes.


    # ── UPDATE THE GRAND TOTALS AT THE BOTTOM OF THE BILL ──

    # These three fields are the summary numbers at the end of the bill.
    # We multiply each of them by the state multiplier too.

    # total_before_wastage = sum of all base_costs
    adjusted_bill["total_before_wastage"] = round(
        adjusted_bill["total_before_wastage"] * multiplier, 2
    )

    # wastage_amount = the 10% extra cost
    adjusted_bill["wastage_amount"] = round(
        adjusted_bill["wastage_amount"] * multiplier, 2
    )

    # total_after_wastage = the final total the user will pay
    adjusted_bill["total_after_wastage"] = round(
        adjusted_bill["total_after_wastage"] * multiplier, 2
    )


    # ── ADD EXTRA INFO TO THE BILL ──

    # We add two new fields to tell the user which state was applied
    # and what the multiplier was. This is useful for the frontend to display.
    adjusted_bill["state"] = state_name
    adjusted_bill["regional_multiplier"] = multiplier


    # ── RETURN THE FINISHED ADJUSTED BILL ──

    # "return" sends the result back to whoever called this function.
    # In our case, the Flask app (app.py) will call this and send the result to the frontend.
    return adjusted_bill
  # ─────────────────────────────────────────────
# QUICK TEST — DELETE THIS BLOCK BEFORE FINAL SUBMISSION
# ─────────────────────────────────────────────
if __name__ == "__main__":
    # We import generate_bill from Dwiti's file to get a real bill to test with
    from bill_generator import generate_bill

    # Sample voxel counts (same as Dwiti's example)
    test_voxels = {"wall": 200, "floor": 80, "roof": 60, "window": 10, "door": 5}

    # Generate the bill first
    original_bill = generate_bill(test_voxels)

    # Now adjust it for Maharashtra
    adjusted = adjust_for_region(original_bill, "Maharashtra")

    # Print results
    print("Original Total:", original_bill["total_after_wastage"])
    print("Maharashtra Total:", adjusted["total_after_wastage"])
    print("Multiplier used:", adjusted["regional_multiplier"])

    # Test with an invalid state
    bad_result = adjust_for_region(original_bill, "Goa")
    print("Bad state test:", bad_result)
