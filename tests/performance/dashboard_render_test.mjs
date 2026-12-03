import assert from 'assert';

console.log('🧪 [Test] Running Dashboard Render Loop Benchmark & Pre-Indexing Verification...');

// محاكاة بيانات حقيقية: 15 فرعاً، 150 موظفاً، 10,000 بصمة
const branches = Array.from({ length: 15 }, (_, i) => ({ id: `branch_${i + 1}`, name: `فرع ${i + 1}` }));
const employees = Array.from({ length: 150 }, (_, i) => ({
  id: `emp_${i + 1}`,
  code: String(1000 + i),
  name: `موظف ${i + 1}`,
  branchId: `branch_${(i % 15) + 1}`,
  status: 'active'
}));

const punches = Array.from({ length: 10000 }, (_, i) => ({
  id: `punch_${i + 1}`,
  employeeId: `emp_${(i % 150) + 1}`,
  branchId: `branch_${(i % 15) + 1}`,
  date: '2026-11-19',
  timeIn: '09:00',
  timeOut: '17:00',
  hours: 8
}));

const targetDate = '2026-11-19';

// 1. محاكاة إعادة الرسم القديمة: الـ IIFE ينفذ الحساب الكامل مع كل إعادة رسم (10 مرات)
const startOld = performance.now();
let totalOldCount = 0;
for (let render = 0; render < 10; render++) {
  let count = 0;
  for (const b of branches) {
    const branchEmps = employees.filter(e => e.branchId === b.id);
    const branchTargetPunches = punches.filter(p => p.date === targetDate && p.branchId === b.id);
    count += branchTargetPunches.length;
  }
  totalOldCount += count;
}
const elapsedOld = performance.now() - startOld;
console.log(`⏱️ Old unmemoized (10 renders) elapsed: ${elapsedOld.toFixed(2)}ms`);

// 2. محاكاة المعمارية الجديدة: الحساب يتم مرة واحدة فقط في useMemo
const startNew = performance.now();
const branchPunchesMap = new Map();
const branchEmpsMap = new Map();

for (const b of branches) {
  branchPunchesMap.set(b.id, []);
  branchEmpsMap.set(b.id, []);
}
for (const e of employees) {
  if (branchEmpsMap.has(e.branchId)) branchEmpsMap.get(e.branchId).push(e);
}
for (const p of punches) {
  if (p.date === targetDate && branchPunchesMap.has(p.branchId)) {
    branchPunchesMap.get(p.branchId).push(p);
  }
}

// 10 re-renders now just read from the memoized map:
let totalNewCount = 0;
for (let render = 0; render < 10; render++) {
  let count = 0;
  for (const b of branches) {
    const bPunches = branchPunchesMap.get(b.id) || [];
    count += bPunches.length;
  }
  totalNewCount += count;
}
const elapsedNew = performance.now() - startNew;
console.log(`⚡ Pre-indexed Memoized (1 compute + 10 renders) elapsed: ${elapsedNew.toFixed(2)}ms`);

assert.strictEqual(totalNewCount, totalOldCount, 'Counts must match exactly across all renders!');
assert.ok(elapsedNew < elapsedOld, `Memoized approach (${elapsedNew.toFixed(2)}ms) must be significantly faster than re-executing (${elapsedOld.toFixed(2)}ms)`);
console.log(`🚀 Performance improvement: ${(elapsedOld / elapsedNew).toFixed(1)}x faster!`);
console.log('✅ [PASS] Dashboard Pre-Indexing Benchmark passed successfully!');
