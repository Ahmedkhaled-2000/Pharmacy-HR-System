SELECT 'inventory_balances' as tbl, count(*) FROM inventory_balances
UNION ALL
SELECT 'inventory_batches', count(*) FROM inventory_batches
UNION ALL
SELECT 'inventory_locations', count(*) FROM inventory_locations
UNION ALL
SELECT 'outstock_orders', count(*) FROM outstock_orders
UNION ALL
SELECT 'outstock_order_items', count(*) FROM outstock_order_items
UNION ALL
SELECT 'outstock_deficiencies', count(*) FROM outstock_deficiencies;

