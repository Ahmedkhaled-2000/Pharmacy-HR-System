\x on
-- 1. Full Order Details
SELECT * FROM outstock_orders WHERE id = 'ord_1793928071671_vhyapf';

-- 2. All items in this order
SELECT * FROM outstock_order_items WHERE order_id = 'ord_1793928071671_vhyapf';

-- 3. Branch Details
SELECT * FROM outstock_branches WHERE id = 'branch_1789142992139';

-- 4. Audit Logs for this order
SELECT * FROM outstock_audit_logs 
WHERE order_id = 'ord_1793928071671_vhyapf' 
   OR details::text ILIKE '%6492%' 
   OR details::text ILIKE '%ord_1793928071671_vhyapf%'
   OR record_id = 'ord_1793928071671_vhyapf'
ORDER BY created_at ASC;

-- 5. Check if there are customer details or customer wallet
SELECT c.* FROM outstock_customers c
JOIN outstock_orders o ON o.customer_id = c.id
WHERE o.id = 'ord_1793928071671_vhyapf';

-- 6. Check outstock_deficiencies for this item or order
SELECT * FROM outstock_deficiencies 
WHERE medication_name ILIKE '%helix%' 
   OR medication_name ILIKE '%هليكس%'
   OR order_id = 'ord_1793928071671_vhyapf';

-- 7. Check outstock_medications for helixbrom / هليكسبروم
\x off
SELECT id, trade_name_en, trade_name_ar, generic_name, dosage_form, public_price, cost_price, barcode
FROM outstock_medications 
WHERE trade_name_en ILIKE '%helix%' OR trade_name_ar ILIKE '%هليكس%';

