import fs from 'fs';

const outstock = fs.readFileSync('server/outstock-manager.js', 'utf8');
const lines = outstock.split('\n');
const appRoutes = lines
  .filter(l => l.includes('app.get(') || l.includes('app.post(') || l.includes('app.put(') || l.includes('app.delete('))
  .map(l => l.trim());

console.log('Total routes:', appRoutes.length);
appRoutes.forEach((r, idx) => console.log(`${idx + 1}: ${r}`));
