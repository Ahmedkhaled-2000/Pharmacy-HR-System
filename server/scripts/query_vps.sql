-- 1. Search for order / transfer / request matching 6492 or BRN
SELECT 'outstock_orders' as source_table, id, order_number, status, branch_id, created_at 
FROM outstock_orders 
WHERE order_number ILIKE '%6492%' OR id::text ILIKE '%6492%';

SELECT 'inventory_transfers' as source_table, id, transfer_number, status, source_location_id, destination_location_id, created_at 
FROM inventory_transfers 
WHERE transfer_number ILIKE '%6492%' OR id::text ILIKE '%6492%';

SELECT 'outstock_medication_requests' as source_table, id, request_type, status, branch_id, medication_name, created_at 
FROM outstock_medication_requests 
WHERE id::text ILIKE '%6492%' OR notes ILIKE '%6492%' OR pharmacist_notes ILIKE '%6492%';

-- 2. Search for helixbrom in medications catalog
SELECT id, trade_name, generic_name, dosage_form, public_price, barcode, is_active
FROM outstock_medications
WHERE trade_name ILIKE '%helix%' OR trade_name ILIKE '%هليكس%' OR generic_name ILIKE '%helix%';

-- 3. Search in outstock_order_items
SELECT id, order_id, medication_name, requested_quantity, status, created_at
FROM outstock_order_items
WHERE medication_name ILIKE '%helix%' OR medication_name ILIKE '%هليكس%';

-- 4. Search in inventory_transfer_items
SELECT id, transfer_id, item_name, quantity, status, created_at
FROM inventory_transfer_items
WHERE item_name ILIKE '%helix%' OR item_name ILIKE '%هليكس%';

-- 5. Search in outstock_medication_requests for helixbrom
SELECT id, branch_id, medication_name, requested_quantity, status, created_at, pharmacist_notes, notes
FROM outstock_medication_requests
WHERE medication_name ILIKE '%helix%' OR medication_name ILIKE '%هليكس%';

