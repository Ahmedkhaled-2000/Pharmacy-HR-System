import fs from 'fs';

const code = fs.readFileSync('src/components/outstock/OutstockSystemView.jsx', 'utf8');
const lines = code.split('\n');
lines.forEach((l, i) => {
  if (l.includes('activeTab') || l.includes('tab ===') || l.includes('branch_stock') || l.includes('PharmacyOrdersTab') || l.includes('BranchStockOrdersTab') || l.includes('DeficienciesTab')) {
    console.log(`L${i+1}: ${l.trim()}`);
  }
});

