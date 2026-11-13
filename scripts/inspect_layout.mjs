import fs from 'fs';

const content = fs.readFileSync('src/components/layout/DesktopLayout.jsx', 'utf8');
const lines = content.split('\n');

lines.forEach((l, idx) => {
  if (l.includes('setActiveTab') || l.includes('handleTabClick') || l.includes('onSelectTab') || l.includes('preloadTabModule') || l.includes('onClick')) {
    console.log(`${idx + 1}: ${l.trim().slice(0, 120)}`);
  }
});

