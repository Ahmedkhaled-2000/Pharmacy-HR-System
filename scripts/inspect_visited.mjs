import fs from 'fs';

const content = fs.readFileSync('src/routes/AppRoutes.jsx', 'utf8');
const lines = content.split('\n');

lines.forEach((l, idx) => {
  if (l.includes('visitedTabs')) {
    console.log(`${idx + 1}: ${l}`);
  }
});

