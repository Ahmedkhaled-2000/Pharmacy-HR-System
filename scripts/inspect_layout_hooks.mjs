import fs from 'fs';

const content = fs.readFileSync('src/components/layout/DesktopLayout.jsx', 'utf8');
const lines = content.split('\n');

lines.forEach((l, idx) => {
  if (l.includes('useMemo(') || l.includes('useCallback(') || l.includes('useEffect(')) {
    console.log(`${idx + 1}: ${l.trim().slice(0, 100)}`);
  }
});

