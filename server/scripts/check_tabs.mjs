import fs from 'fs';

function checkFile(path, name) {
  if (!fs.existsSync(path)) return;
  const content = fs.readFileSync(path, 'utf8');
  console.log(`=== ${name} ===`);
  const lines = content.split('\n');
  lines.forEach((l, i) => {
    if (l.includes('outstockGetOrders') || l.includes('/api/outstock/orders') || l.includes('orderType') || l.includes('order_type') || l.includes('statusFilter') || l.includes('all_unavailable') || l.includes('branch_request')) {
      console.log(`L${i+1}: ${l.trim()}`);
    }
  });
}

checkFile('src/components/outstock/pharmacy/PharmacyOrdersTab.jsx', 'PharmacyOrdersTab');
checkFile('src/components/outstock/pharmacy/BranchStockOrdersTab.jsx', 'BranchStockOrdersTab');
checkFile('src/components/outstock/pharmacy/PharmacyProcurementTrackingTab.jsx', 'PharmacyProcurementTrackingTab');
checkFile('src/components/outstock/pharmacy/PharmacyDeficienciesTab.jsx', 'PharmacyDeficienciesTab');

