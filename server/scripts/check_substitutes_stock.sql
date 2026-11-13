-- 1. Check inventory balances for helixbrom
SELECT b.id, b.location_id, loc.name_ar as location_name, loc.branch_id, b.medication_id, m.trade_name_ar, m.trade_name_en, b.quantity_on_hand, b.quantity_reserved
FROM inventory_balances b
JOIN inventory_locations loc ON loc.id = b.location_id
JOIN outstock_medications m ON m.id = b.medication_id
WHERE b.medication_id = 'eg-32945' OR m.trade_name_en ILIKE '%helix%' OR m.trade_name_ar ILIKE '%هليكس%';

-- 2. Check outstock_branch_stock for helixbrom
SELECT bs.*, b.name as branch_name 
FROM outstock_branch_stock bs
LEFT JOIN outstock_branches b ON b.id = bs.branch_id
WHERE bs.medication_name ILIKE '%helix%' OR bs.medication_name ILIKE '%هليكس%';

-- 3. Check all substitutes in catalog with ivy leaves or ivy leaf extract
SELECT id, trade_name_en, trade_name_ar, generic_name, dosage_form, public_price
FROM outstock_medications
WHERE generic_name ILIKE '%ivy%' AND dosage_form ILIKE '%شراب%'
ORDER BY public_price ASC
LIMIT 20;

-- 4. Check if any transfer or order receipt exists for helixbrom across the whole system
SELECT * FROM outstock_order_receipt_items WHERE item_name ILIKE '%helix%' OR item_name ILIKE '%هليكس%';
SELECT * FROM outstock_supplier_invoice_items WHERE item_name ILIKE '%helix%' OR item_name ILIKE '%هليكس%';

