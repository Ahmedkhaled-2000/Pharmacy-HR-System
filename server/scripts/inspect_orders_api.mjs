import fs from 'fs';

const code = fs.readFileSync('server/outstock-manager.js', 'utf8');
const lines = code.split('\n');
const startIdx = lines.findIndex(l => l.includes("app.get('/api/outstock/orders'"));
if (startIdx !== -1) {
  console.log(lines.slice(startIdx + 115, startIdx + 200).join('\n'));
}
