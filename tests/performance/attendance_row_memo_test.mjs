import assert from 'assert';

console.log('🧪 [Test] Running Attendance Row & Timeline Dependency Benchmark...');

// 1. محاكاة 50 موظف في قائمة الحضور
const employees = Array.from({ length: 50 }, (_, i) => ({
  id: `emp_${i}`,
  code: 1000 + i,
  name: `موظف تجريبي ${i}`,
  branchId: `branch_${i % 5}`,
  workHoursPerDay: 8
}));

// محاكاة 5000 بصمة
const punches = Array.from({ length: 5000 }, (_, i) => ({
  id: `punch_${i}`,
  employeeId: `emp_${i % 50}`,
  date: '2026-11-19',
  timeIn: '08:00',
  timeOut: '16:00',
  actualWorkedHours: 8
}));

// مؤشر سريع للبصمات حسب الموظف
const punchesByEmpId = new Map();
punches.forEach(p => {
  if (!punchesByEmpId.has(p.employeeId)) punchesByEmpId.set(p.employeeId, []);
  punchesByEmpId.get(p.employeeId).push(p);
});

// دالة حساب مقاييس صف الموظف
function computeRowMetrics(emp) {
  const empPunches = punchesByEmpId.get(emp.id) || [];
  const totalHours = empPunches.reduce((acc, p) => acc + (p.actualWorkedHours || 0), 0);
  return {
    empId: emp.id,
    punchCount: empPunches.length,
    totalHours
  };
}

// أ) قياس الحساب بدون كاش عند إعادة تصيير الجدول بالكامل لـ 15 دورة (مثلاً عند فتح نافذة أو نقر زر)
const startUnmemo = performance.now();
let unmemoSum = 0;
for (let cycle = 0; cycle < 15; cycle++) {
  employees.forEach(emp => {
    const metrics = computeRowMetrics(emp);
    unmemoSum += metrics.totalHours;
  });
}
const elapsedUnmemo = performance.now() - startUnmemo;
console.log(`⏱️ Unmemoized Table Rows (15 re-renders × 50 emps) elapsed: ${elapsedUnmemo.toFixed(2)}ms`);

// ب) قياس مع استخدام كاش/تثبيت المرجع (يتم الحساب مرة واحدة وتخزينه في Map أو useMemo)
const startMemo = performance.now();
const rowMetricsCache = new Map();
let memoSum = 0;
for (let cycle = 0; cycle < 15; cycle++) {
  employees.forEach(emp => {
    let metrics = rowMetricsCache.get(emp.id);
    if (!metrics) {
      metrics = computeRowMetrics(emp);
      rowMetricsCache.set(emp.id, metrics);
    }
    memoSum += metrics.totalHours;
  });
}
const elapsedMemo = performance.now() - startMemo;
console.log(`⚡ Memoized Table Rows (1 compute + 15 reads × 50 emps) elapsed: ${elapsedMemo.toFixed(2)}ms`);

assert.strictEqual(memoSum, unmemoSum);
assert.ok(elapsedMemo < elapsedUnmemo);
console.log(`🚀 Speedup factor: ${(elapsedUnmemo / elapsedMemo).toFixed(1)}x faster!`);
console.log('✅ [PASS] Attendance Row Memoization Benchmark passed successfully!');
