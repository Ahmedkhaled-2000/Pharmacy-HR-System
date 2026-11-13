SELECT id, trade_name_en, trade_name_ar, generic_name, public_price
FROM outstock_medications
WHERE generic_name ILIKE '%thyme%' AND generic_name ILIKE '%ivy%'
LIMIT 20;

