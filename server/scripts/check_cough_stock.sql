-- Check stock for ivy syrups and popular cough syrups in inventory_balances
SELECT b.location_id, loc.name_ar as location_name, m.trade_name_ar, m.trade_name_en, m.public_price, b.quantity_on_hand
FROM inventory_balances b
JOIN inventory_locations loc ON loc.id = b.location_id
JOIN outstock_medications m ON m.id = b.medication_id
WHERE (m.generic_name ILIKE '%ivy%' OR m.trade_name_en ILIKE '%prospan%' OR m.trade_name_en ILIKE '%bronchicum%' OR m.trade_name_en ILIKE '%ivypront%')
  AND b.quantity_on_hand > 0;

