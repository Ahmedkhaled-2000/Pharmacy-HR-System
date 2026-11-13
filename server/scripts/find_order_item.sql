-- 1. Search for order BRN-BRAN-20261106-6492 or 6492
SELECT id, order_number, branch_id, order_status, order_type, customer_id, total_amount, paid_amount, remaining_amount, responsible_pharmacist, created_at, updated_at, sent_to_procurement_at, procurement_replied_at
FROM outstock_orders
WHERE order_number ILIKE '%6492%' OR id::text ILIKE '%6492%' OR order_number ILIKE '%BRN%';

-- 2. Search for helixbrom in outstock_order_items
SELECT oi.id, oi.order_id, o.order_number, oi.medication_name, oi.quantity, oi.unit_price, oi.item_status, oi.procurement_notes, oi.notes, oi.created_at, o.branch_id
FROM outstock_order_items oi
LEFT JOIN outstock_orders o ON o.id = oi.order_id
WHERE oi.medication_name ILIKE '%helix%' OR oi.medication_name ILIKE '%هليكس%';

-- 3. Search in outstock_medication_requests
SELECT id, branch_id, request_type, medication_name, requested_quantity, status, pharmacist_notes, procurement_reply, replied_by, replied_at, created_at
FROM outstock_medication_requests
WHERE medication_name ILIKE '%helix%' OR medication_name ILIKE '%هليكس%' OR id::text ILIKE '%6492%';

-- 4. Search in inventory_transfers
SELECT id, transfer_number, transfer_type, source_location_id, destination_location_id, status, total_requested_items, created_at
FROM inventory_transfers
WHERE transfer_number ILIKE '%6492%' OR transfer_number ILIKE '%BRN%';

-- 5. Search for helixbrom in inventory_transfer_items
SELECT iti.id, iti.transfer_id, it.transfer_number, iti.medication_id, iti.quantity_requested, iti.quantity_approved, iti.quantity_dispatched, iti.quantity_received, iti.item_status, iti.notes, iti.created_at
FROM inventory_transfer_items iti
JOIN inventory_transfers it ON it.id = iti.transfer_id
LEFT JOIN outstock_medications m ON m.id = iti.medication_id
WHERE (m.trade_name_en ILIKE '%helix%' OR m.trade_name_ar ILIKE '%هليكس%' OR iti.medication_id ILIKE '%helix%');

-- 6. Check outstock_medications for helixbrom details
SELECT id, trade_name_en, trade_name_ar, generic_name, dosage_form, public_price, cost_price, barcode, is_active
FROM outstock_medications
WHERE trade_name_en ILIKE '%helix%' OR trade_name_ar ILIKE '%هليكس%' OR generic_name ILIKE '%helix%';

