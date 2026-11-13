SELECT 
  COUNT(*) as total,
  COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM outstock_order_items i WHERE i.order_id = o.id AND i.item_status = 'pending')) as pending,
  COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM outstock_order_items i WHERE i.order_id = o.id AND i.item_status IN ('available', 'available_by_procurement', 'delivered'))) as available,
  COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM outstock_order_items i WHERE i.order_id = o.id AND (i.item_status IN ('unavailable', 'unavailable_in_market') OR i.pruned_from_bill = true))) as unavailable
FROM outstock_orders o
WHERE o.branch_id = 'branch_1789142992139' AND o.order_type = 'branch';

