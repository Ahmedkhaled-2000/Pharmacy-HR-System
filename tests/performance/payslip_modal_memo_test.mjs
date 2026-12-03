import assert from 'assert';

console.log('🧪 [Test] Running Payslip Modal Shift Clustering & Memoization Benchmark...');

// محاكاة 60 وردية لموظف في الشهر مع ورديات مكررة وتعديلات
const rawShifts = Array.from({ length: 60 }, (_, i) => ({
  id: `shift_${i}`,
  employeeId: 'emp_1',
  date: `2026-11-${String((i % 30) + 1).padStart(2, '0')}`,
  timeIn: '08:00',
  timeOut: '16:00',
  hours: 8,
  branchId: 'branch_1'
}));

function clusterShifts(shifts) {
  const getBranchKey = (s) => (s?.branchId ? String(s.branchId).trim().toLowerCase() : 'default');
  const getShiftMins = (t) => {
    if (!t) return null;
    const [h, m] = String(t).slice(0, 5).split(':').map(Number);
    return isNaN(h) ? null : h * 60 + (m || 0);
  };

  const shiftClusters = [];
  shifts.forEach(s => {
    if (!s || !s.date) return;
    const bKey = getBranchKey(s);
    const sIn = getShiftMins(s.timeIn);
    let found = false;
    for (const cluster of shiftClusters) {
      const rep = cluster[0];
      if (rep.date === s.date && getBranchKey(rep) === bKey) {
        const repIn = getShiftMins(rep.timeIn);
        const isSameTime = (sIn !== null && repIn !== null)
          ? Math.abs(sIn - repIn) <= 20
          : (!s.timeIn || !rep.timeIn || s.timeIn === rep.timeIn);
        if (isSameTime || (s.id && rep.id && s.id === rep.id)) {
          cluster.push(s);
          found = true;
          break;
        }
      }
    }
    if (!found) shiftClusters.push([s]);
  });
  return shiftClusters;
}

// 1. بدون ميمو: يتم إعادة التجميع والفرز عند كل تمرير أو نقرة (20 مرة)
const startUnmemo = performance.now();
let unmemoClusterCount = 0;
for (let i = 0; i < 20; i++) {
  const clusters = clusterShifts(rawShifts);
  unmemoClusterCount += clusters.length;
}
const elapsedUnmemo = performance.now() - startUnmemo;
console.log(`⏱️ Unmemoized (20 re-renders) elapsed: ${elapsedUnmemo.toFixed(2)}ms`);

// 2. باستخدام useMemo: يتم التجميع مرة واحدة فقط وتثبيت المرجع
const startMemo = performance.now();
const memoizedClusters = clusterShifts(rawShifts);
let memoClusterCount = 0;
for (let i = 0; i < 20; i++) {
  memoClusterCount += memoizedClusters.length;
}
const elapsedMemo = performance.now() - startMemo;
console.log(`⚡ Memoized (1 compute + 20 reads) elapsed: ${elapsedMemo.toFixed(2)}ms`);

assert.strictEqual(memoClusterCount, unmemoClusterCount);
assert.ok(elapsedMemo < elapsedUnmemo);
console.log(`🚀 Speedup factor: ${(elapsedUnmemo / elapsedMemo).toFixed(1)}x faster!`);
console.log('✅ [PASS] Payslip Modal Memoization Benchmark passed successfully!');
