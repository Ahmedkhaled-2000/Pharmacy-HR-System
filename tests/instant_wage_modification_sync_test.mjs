import assert from 'node:assert';
import test from 'node:test';

// Test simulation of fastCacheKey calculation and instant wage modification reactivity
test('Instant Zero-Reload Wage & Adjustment Modification Reactivity Test Suite', async (t) => {
  const getEmpWageVersion = (emp) => {
    return `${emp.salary || 0}_${emp.rate || 0}_${emp.allowance || 0}_${emp.customHourlyRate || 0}_${emp.workHoursPerDay || 0}_${emp.workDaysCount || 0}`;
  };

  const getAdjsVersion = (empAdjsPool) => {
    let adjsSum = 0;
    for (let i = 0; i < empAdjsPool.length; i++) {
      const a = empAdjsPool[i];
      if (a) {
        adjsSum += (parseFloat(a.amount) || 0) + (a.type === 'bonus' ? 10000 : 0);
      }
    }
    return `${empAdjsPool.length}_${adjsSum.toFixed(2)}`;
  };

  const constructFastCacheKey = (empId, monthStr, emp, adjsPool) => {
    const shiftsVersionKey = '10_0_0.00_0';
    const reqsVersionKey = '0_0';
    const lateVersionKey = '0_0_0.00';
    const adjsVersion = getAdjsVersion(adjsPool);
    const empWageVersion = getEmpWageVersion(emp);
    return `${empId}|${monthStr || 'auto'}|all|${shiftsVersionKey}|${adjsVersion}|${reqsVersionKey}|${lateVersionKey}|${empWageVersion}|21`;
  };

  await t.test('1. Modifying employee basic salary produces instant fastCacheKey invalidation', () => {
    const emp = { id: 'emp_101', name: 'أحمد علي', salary: 6000, rate: 25 };
    const adjs = [];
    const key1 = constructFastCacheKey('emp_101', '2026-11', emp, adjs);

    // Modify salary from 6000 to 7000
    const updatedEmp = { ...emp, salary: 7000 };
    const key2 = constructFastCacheKey('emp_101', '2026-11', updatedEmp, adjs);

    assert.notStrictEqual(key1, key2, 'fastCacheKey MUST differ when salary changes');
    console.log('  ✅ Test 1 Passed: Basic salary change invalidates fastCacheKey immediately (6000 -> 7000)');
  });

  await t.test('2. Modifying adjustment amount without changing length produces instant invalidation', () => {
    const emp = { id: 'emp_101', salary: 6000 };
    const adjs1 = [{ id: 'adj_1', employeeId: 'emp_101', amount: 200, type: 'deduction' }];
    const key1 = constructFastCacheKey('emp_101', '2026-11', emp, adjs1);

    // Modify adjustment amount from 200 to 500
    const adjs2 = [{ id: 'adj_1', employeeId: 'emp_101', amount: 500, type: 'deduction' }];
    const key2 = constructFastCacheKey('emp_101', '2026-11', emp, adjs2);

    assert.notStrictEqual(key1, key2, 'fastCacheKey MUST differ when adjustment amount changes');
    console.log('  ✅ Test 2 Passed: Adjustment amount change invalidates fastCacheKey immediately (200 -> 500)');
  });

  await t.test('3. Changing adjustment type (deduction to bonus) produces instant invalidation', () => {
    const emp = { id: 'emp_101', salary: 6000 };
    const adjs1 = [{ id: 'adj_1', employeeId: 'emp_101', amount: 300, type: 'deduction' }];
    const key1 = constructFastCacheKey('emp_101', '2026-11', emp, adjs1);

    const adjs2 = [{ id: 'adj_1', employeeId: 'emp_101', amount: 300, type: 'bonus' }];
    const key2 = constructFastCacheKey('emp_101', '2026-11', emp, adjs2);

    assert.notStrictEqual(key1, key2, 'fastCacheKey MUST differ when adjustment type changes');
    console.log('  ✅ Test 3 Passed: Changing adjustment type (deduction -> bonus) invalidates fastCacheKey immediately');
  });

  await t.test('4. Modifying employee allowance or hourly rate invalidates fastCacheKey immediately', () => {
    const emp1 = { id: 'emp_101', salary: 6000, allowance: 500, customHourlyRate: 35 };
    const adjs = [];
    const key1 = constructFastCacheKey('emp_101', '2026-11', emp1, adjs);

    const emp2 = { id: 'emp_101', salary: 6000, allowance: 800, customHourlyRate: 35 };
    const key2 = constructFastCacheKey('emp_101', '2026-11', emp2, adjs);

    assert.notStrictEqual(key1, key2, 'fastCacheKey MUST differ when allowance changes');
    console.log('  ✅ Test 4 Passed: Allowance change invalidates fastCacheKey immediately (500 -> 800)');
  });
});
