# ============================================================
# budget_optimizer.py
# This file checks if the user's total construction cost
# fits within their budget. If not, it suggests swapping
# expensive materials for cheaper alternatives.
# ============================================================


# ============================================================
# STEP 1: DEFINE THE SWAP OPTIONS
# ============================================================

# This is a list of dictionaries. Each dictionary represents
# one possible material swap — from an expensive material
# to a cheaper one.
#
# "search_name" → the exact text we will look for inside the
#                 bill's "material" field (from Dwiti's
#                 DISPLAY_NAMES in bill_generator.py)
#
# "swap_from"   → friendly label to show the user (what they
#                 are currently using)
#
# "swap_to"     → friendly label to show the user (the cheaper
#                 alternative we are recommending)
#
# "saving_rate" → how much cheaper the new material is,
#                 as a decimal. 0.20 means 20% cheaper.

SWAP_OPTIONS = [
    {
        "search_name": "Red Brick (pieces)",
        "swap_from":   "Red Brick",
        "swap_to":     "Fly Ash Brick",
        "saving_rate": 0.20,   # Fly Ash Brick is 20% cheaper than Red Brick
    },
    {
        "search_name": "OPC Cement (kg)",
        "swap_from":   "OPC Cement",
        "swap_to":     "PPC Cement",
        "saving_rate": 0.15,   # PPC Cement is 15% cheaper than OPC Cement
    },
    {
        "search_name": "River Sand (kg)",
        "swap_from":   "River Sand",
        "swap_to":     "M-Sand",
        "saving_rate": 0.10,   # M-Sand is 10% cheaper than River Sand
    },
]


# ============================================================
# STEP 2: THE MAIN FUNCTION
# ============================================================

# This function takes:
#   bill   → the full bill dictionary from generate_bill()
#   budget → a number in INR that the user typed in
#
# It returns a dictionary with the full optimization report.

def optimize_budget(bill, budget):

    # ── VALIDATION: budget must be a positive number ──────────

    # "isinstance(budget, (int, float))" checks if budget is
    # either a whole number (int) or a decimal number (float).
    # We also make sure it is greater than zero.
    if not isinstance(budget, (int, float)) or budget <= 0:

        # If the budget is invalid, return an error dictionary
        # instead of crashing. The Flask app will send this
        # error message back to the frontend.
        return {"error": "Budget must be a positive number in INR."}


    # ── GET THE CURRENT TOTAL COST FROM THE BILL ──────────────

    # "total_after_wastage" is the final grand total that
    # Dwiti's generate_bill() puts in the bill dictionary.
    # This is what the user currently needs to spend.
    original_total = bill["total_after_wastage"]


    # ── CHECK IF ALREADY WITHIN BUDGET ────────────────────────

    # If the cost is already less than or equal to the budget,
    # there is nothing to optimize. We return good news!
    if original_total <= budget:

        # We return a dictionary explaining the situation.
        # "within_budget": True tells the frontend to show
        # a green "You're within budget!" message.
        return {
            "original_total":               original_total,
            "budget":                       budget,
            "over_budget_by":               0,
            "suggestions":                  [],    # empty list = no swaps needed
            "total_after_all_substitutions": original_total,
            "within_budget":                True,
            "message": "Your project is already within budget! No substitutions needed."
        }


    # ── CALCULATE HOW MUCH OVER BUDGET THE USER IS ────────────

    # Subtract budget from total to find the gap.
    # Example: total = 266978, budget = 200000
    #          over_budget_by = 66978
    over_budget_by = round(original_total - budget, 2)


    # ── LOOP THROUGH SWAP OPTIONS AND CALCULATE SAVINGS ───────

    # We will build a list of suggestions.
    # Start with an empty list and add to it inside the loop.
    suggestions = []

    # "running_total" keeps track of what the total would be
    # after applying ALL swaps one by one.
    # We start it equal to the original total.
    running_total = original_total

    # Now loop through each possible swap defined in SWAP_OPTIONS above.
    # Each time through the loop, "swap" is one of those dictionaries.
    for swap in SWAP_OPTIONS:

        # We need to find the matching line in the bill.
        # "matched_item" will hold the bill line if we find it,
        # or None if we don't.
        matched_item = None

        # Loop through every line item in the bill.
        # "bill["bill_items"]" is the list of materials.
        for item in bill["bill_items"]:

            # Check if this bill line's material name matches
            # the "search_name" we defined in SWAP_OPTIONS.
            # Example: does item["material"] == "Red Brick (pieces)"?
            if item["material"] == swap["search_name"]:

                # Found a match! Save it and stop the inner loop.
                matched_item = item
                break   # "break" exits the inner for-loop immediately


        # If we didn't find this material in the bill, skip this swap.
        # (Some buildings might not have windows, so glass wouldn't
        # be in the bill — we just skip it.)
        if matched_item is None:
            continue    # "continue" skips to the next swap in the outer loop


        # ── CALCULATE HOW MUCH THIS ONE SWAP SAVES ────────────

        # The saving is: this material's final cost × the saving rate.
        # Example: Red Brick final_cost = 58080
        #          saving_rate = 0.20
        #          saving = 58080 × 0.20 = 11616
        saving = round(matched_item["final_cost"] * swap["saving_rate"], 2)

        # The new total after applying just THIS swap:
        # (We subtract from running_total, not original_total,
        #  so each swap builds on the previous one.)
        new_total = round(running_total - saving, 2)

        # Add this swap's suggestion to our suggestions list.
        # Each suggestion is its own dictionary with all the details.
        suggestions.append({
            "swap_from":  swap["swap_from"],   # e.g. "Red Brick"
            "swap_to":    swap["swap_to"],     # e.g. "Fly Ash Brick"
            "saving":     saving,              # e.g. 11616.0
            "new_total":  new_total,           # e.g. 255362.8
        })

        # Update running_total so the NEXT swap's new_total
        # reflects all previous swaps combined.
        running_total = new_total


    # ── SORT SUGGESTIONS: BIGGEST SAVING FIRST ────────────────

    # "sorted()" returns a new sorted list.
    # "key=lambda s: s["saving"]" tells Python to sort by the
    # "saving" value inside each suggestion dictionary.
    # "reverse=True" means biggest number comes first.
    #
    # Example: saving 11616 comes before saving 3000.
    suggestions = sorted(suggestions, key=lambda s: s["saving"], reverse=True)


    # ── FINAL TOTAL AFTER ALL SWAPS APPLIED ───────────────────

    # "running_total" now holds the total after ALL swaps.
    # This is what the user would pay if they accepted
    # every single suggestion.
    total_after_all_substitutions = running_total

    # Check if applying all swaps brings the total within budget.
    within_budget = total_after_all_substitutions <= budget


    # ── BUILD AND RETURN THE FINAL RESULT DICTIONARY ──────────

    return {
        # The original total before any swaps
        "original_total": original_total,

        # The budget the user entered
        "budget": budget,

        # How much over budget they are (before any swaps)
        "over_budget_by": over_budget_by,

        # The list of suggestions, sorted biggest saving first
        "suggestions": suggestions,

        # The total after ALL suggestions are applied
        "total_after_all_substitutions": round(total_after_all_substitutions, 2),

        # True if all swaps together bring the cost under budget
        "within_budget": within_budget,
    }
  # ============================================================
# QUICK TEST — delete this block before final submission
# ============================================================

if __name__ == "__main__":

    # Import Dwiti's function to get a real bill
    from bill_generator import generate_bill

    test_voxels = {"wall": 200, "floor": 80, "roof": 60, "window": 10, "door": 5}
    bill = generate_bill(test_voxels)

    print("Original total: ₹", bill["total_after_wastage"])
    print()

    # Test 1: Budget that is too low (should give suggestions)
    result = optimize_budget(bill, 200000)
    print("=== TEST 1: Budget ₹2,00,000 ===")
    print("Over budget by: ₹", result["over_budget_by"])
    print("Suggestions:")
    for s in result["suggestions"]:
        print(f"  Swap {s['swap_from']} → {s['swap_to']}: Save ₹{s['saving']}, New total ₹{s['new_total']}")
    print("Total after all swaps: ₹", result["total_after_all_substitutions"])
    print("Within budget?", result["within_budget"])
    print()

    # Test 2: Budget that is already enough (should say no swaps needed)
    result2 = optimize_budget(bill, 999999)
    print("=== TEST 2: Budget ₹9,99,999 ===")
    print(result2["message"])
    print()

    # Test 3: Invalid budget
    result3 = optimize_budget(bill, -5000)
    print("=== TEST 3: Invalid budget -5000 ===")
    print(result3)
