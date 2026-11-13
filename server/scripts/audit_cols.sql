SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'outstock_audit_logs'
ORDER BY ordinal_position;

SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'outstock_deficiencies'
ORDER BY ordinal_position;

