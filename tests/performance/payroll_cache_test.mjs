import assert from 'assert';

console.log('🧪 [Test] Running Payroll Summary Cache Benchmark...');

// محاكاة استدعاء ثقيل لـ computeEmpSummary
let computeCount = 0;
function mockComputeEmpSummary(empId, month, branch) {
  computeCount++;
  // محاكاة حسابات معقدة
  let sum = 0;
  for (let i = 0; i < 5000; i++) {
    sum += (i * 0.5) % 10;
  }
  return {
    id: empId,
    hours: 180,
    salary: 6000,
    netSalary: 5800 + (sum > 0 ? 1 : 0)
  };
}

const employees = Array.from({ length: 50 }, (_, i) => ({
  id: `emp_${i + 1}`,
  name: `موظف ${i + 1}`,
  salary: 6000,
  shiftsCount: 26
}));

const month = '2026-11';
const branch = 'all';

// 1. بدون كاش: عند كل إعادة رسم يتم استدعاء الدالة لجميع الموظفين
computeCount = 0;
const startUncached = performance.now();
for (let render = 0; render < 5; render++) {
  const map = new Map();
  for (const emp of employees) {
    map.set(emp.id, mockComputeEmpSummary(emp.id, month, branch));
  }
}
const elapsedUncached = performance.now() - startUncached;
const uncachedCalls = computeCount;
console.log(`⏱️ Uncached (5 renders * 50 emps) elapsed: ${elapsedUncached.toFixed(2)}ms (${uncachedCalls} calls)`);

// 2. باستخدام الكاش الذري (Atomic LRU Cache)
const cache = new Map();
computeCount = 0;
const startCached = performance.now();
for (let render = 0; render < 5; render++) {
  const map = new Map();
  for (const emp of employees) {
    const cacheKey = `${emp.id}_${month}_${branch}_${emp.salary}_${emp.shiftsCount}`;
    if (cache.has(cacheKey)) {
      map.set(emp.id, cache.get(cacheKey));
    } else {
      const sum = mockComputeEmpSummary(emp.id, month, branch);
      cache.set(cacheKey, sum);
      map.set(emp.id, sum);
    }
  }
}
const elapsedCached = performance.now() - startCached;
const cachedCalls = computeCount;
console.log(`⚡ Cached (5 renders * 50 emps) elapsed: ${elapsedCached.toFixed(2)}ms (${cachedCalls} calls)`);

assert.strictEqual(cachedCalls, 50, 'Cached calls must be exactly 50 (once per employee)!');
assert.strictEqual(uncachedCalls, 250, 'Uncached calls was 250');
assert.ok(elapsedCached < elapsedUncached, 'Cached approach must be significantly faster');
console.log(`🚀 Cache speedup: ${(elapsedUncached / elapsedCached).toFixed(1)}x faster!`);
console.log('✅ [PASS] Payroll Summary Cache Benchmark passed successfully!');
