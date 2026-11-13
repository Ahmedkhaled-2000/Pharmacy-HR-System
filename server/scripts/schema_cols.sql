SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' 
  AND table_name IN ('outstock_orders', 'outstock_order_items', 'inventory_transfers', 'inventory_transfer_items', 'outstock_medications', 'outstock_medication_requests')
ORDER BY table_name, ordinal_position;

