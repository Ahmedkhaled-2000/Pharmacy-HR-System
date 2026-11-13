import fs from 'fs';

const content = fs.readFileSync('src/components/employees/EmployeesHubModule.jsx', 'utf8');
const lines = content.split('\n');

lines.forEach((l, idx) => {
  if (l.includes('useMemo(') || l.includes('useEffect(') || l.includes('computeEmpSummary') || l.includes('calculate')) {
    console.log(`${idx + 1}: ${l.trim().slice(0, 100)}`);
  }
});

