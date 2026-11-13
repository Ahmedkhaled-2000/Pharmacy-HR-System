import fs from 'fs';

const content = fs.readFileSync('src/components/attendance/AttendanceModule.jsx', 'utf8');
const lines = content.split('\n');

lines.forEach((l, idx) => {
  if (l.includes('AttendancePunchesModal')) {
    console.log(`${idx + 1}: ${l}`);
  }
});
