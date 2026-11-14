import { execSync } from 'child_process';

try {
  const res = execSync('git grep -n "computeEmpSummary" src/', { encoding: 'utf8' });
  console.log('--- computeEmpSummary ---');
  console.log(res);
} catch (e) {
  console.error(e.message);
}

try {
  const res2 = execSync('git grep -n "computeGrandPayroll" src/', { encoding: 'utf8' });
  console.log('--- computeGrandPayroll ---');
  console.log(res2);
} catch (e) {
  console.error(e.message);
}
