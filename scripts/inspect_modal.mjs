import fs from 'fs';

const content = fs.readFileSync('src/components/attendance/AttendancePunchesModal.jsx', 'utf8');
const lines = content.split('\n');

lines.forEach((l, idx) => {
  if (l.includes('modal-backdrop') || l.includes('modal-overlay') || l.includes('modal') || l.includes('fixed') || l.includes('dialog')) {
    if (l.includes('return') || l.includes('className') || l.includes('style=')) {
      console.log(`${idx + 1}: ${l.trim().slice(0, 120)}`);
    }
  }
});

