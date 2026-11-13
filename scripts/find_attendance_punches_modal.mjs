import fs from 'fs';
import path from 'path';

function search(dir) {
  const files = fs.readdirSync(dir);
  for (const f of files) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) {
      search(p);
    } else if (f.endsWith('.jsx') || f.endsWith('.js')) {
      const code = fs.readFileSync(p, 'utf8');
      if (code.includes('AttendancePunchesModal') && !p.includes('AttendancePunchesModal.jsx')) {
        console.log(p);
      }
    }
  }
}

search('src');

