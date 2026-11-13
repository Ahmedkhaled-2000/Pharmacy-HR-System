\x on
-- 1. Check outstock_deficiencies
SELECT * FROM outstock_deficiencies 
WHERE original_order_id = 'ord_1793928071671_vhyapf'
   OR original_item_id = 'item_1793928071693_990rdy'
   OR medication_name ILIKE '%helix%'
   OR medication_name ILIKE '%هليكس%';

-- 2. Check outstock_audit_logs
SELECT * FROM outstock_audit_logs 
WHERE target_id = 'ord_1793928071671_vhyapf'
   OR entity_id = 'ord_1793928071671_vhyapf'
   OR target_id = 'item_1793928071693_990rdy'
   OR entity_id = 'item_1793928071693_990rdy'
   OR details::text ILIKE '%6492%'
   OR details_json::text ILIKE '%6492%'
ORDER BY created_at ASC;

-- 3. Check inventory_balances or batches for helixbrom in any branch or central store
\x off
SELECT b.id, b.location_id, loc.name_ar as location_name, b.medication_id, b.batch_number, b.expiry_date, b.quantity_on_hand, b.public_price, b.cost_price
FROM inventory_balances b
JOIN inventory_locations loc ON loc.id = b.location_id
JOIN outstock_medications m ON m.id = b.medication_id
WHERE m.trade_name_en ILIKE '%helixbrom%' OR m.trade_name_ar ILIKE '%هليكسبروم%';

