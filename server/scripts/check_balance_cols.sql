SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'inventory_balances'
ORDER BY ordinal_position;

SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'outstock_branch_stock'
ORDER BY ordinal_position;

