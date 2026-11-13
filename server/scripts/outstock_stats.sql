SELECT id, name, code, phone, whatsapp_phone FROM outstock_branches;

SELECT order_status, count(*) 
FROM outstock_orders 
GROUP BY order_status;

SELECT item_status, count(*) 
FROM outstock_order_items 
GROUP BY item_status;

SELECT order_type, count(*) 
FROM outstock_orders 
GROUP BY order_type;

