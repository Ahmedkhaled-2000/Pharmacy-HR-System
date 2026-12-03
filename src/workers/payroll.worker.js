import { buildPayrollIndexes, computeEmployeeSummaryPure } from '../utils/payrollSummaryEngine.js';
import { computeEmployeeDataHash } from '../utils/payrollPartitionEngine.js';

/**
 * ⚡ Web Worker مخصص لحسابات مسير الرواتب مع:
 * 1. CycleDataPartition O(1) — بناء الفهارس لمرة واحدة فقط.
 * 2. Progressive Row Streaming — دفعة أولى فورية من 4 موظفين لعرض الجدول لحظياً (< 30ms).
 * 3. Dirty-Employee Incremental Cache — تخطي الموظفين غير المتغيرة بصمتهم وإعادة استخدام ملخصهم.
 */
let activeJobId = 0;
let activeTimerId = null;

// مخزن ذري داخلي على مستوى العامل: cycleKey -> Map<empId, { hash, summary }>
const workerEmpMemoStore = new Map();

function getCycleMemo(cycleKey) {
  if (!cycleKey) return null;
  let m = workerEmpMemoStore.get(cycleKey);
  if (!m) {
    if (workerEmpMemoStore.size >= 8) {
      const oldestKey = workerEmpMemoStore.keys().next().value;
      workerEmpMemoStore.delete(oldestKey);
    }
    m = new Map();
    workerEmpMemoStore.set(cycleKey, m);
  }
  return m;
}

self.onmessage = (event) => {
  const payload = event?.data;
  if (!payload) return;

  if (payload.type === 'cancel') {
    if (!payload.jobId || payload.jobId === activeJobId) {
      activeJobId++;
      if (activeTimerId !== null) {
        clearTimeout(activeTimerId);
        activeTimerId = null;
      }
    }
    return;
  }

  if (payload.type !== 'compute') return;

  if (activeTimerId !== null) {
    clearTimeout(activeTimerId);
    activeTimerId = null;
  }

  const {
    jobId,
    empIds = [],
    stateSnapshot,
    monthStr = null,
    targetBranchId = null,
    cycleKey = ''
  } = payload;

  activeJobId = jobId;

  try {
    const indexes = buildPayrollIndexes(stateSnapshot, monthStr, { targetBranchId });
    const pState = indexes.partitionedState || stateSnapshot;
    const partition = indexes.partition;
    const localCache = new Map();
    const cycleMemo = getCycleMemo(cycleKey || `${monthStr || 'auto'}|${targetBranchId || 'all'}`);
    const totalCount = empIds.length;

    let start = 0;
    let chunkIndex = 0;

    const processNextChunk = () => {
      activeTimerId = null;
      if (activeJobId !== jobId) return; // إلغاء فوري إذا بدأ طلب أحدث

      if (start >= totalCount) {
        self.postMessage({
          type: 'done',
          jobId,
          totalCount
        });
        return;
      }

      // البث التفاعلي المتدرج: الدفعة الأولى 4 موظفين (عرض فوري < 30ms)، الثانية 6، ثم 10
      const chunkSize = chunkIndex === 0 ? 4 : (chunkIndex === 1 ? 6 : 10);
      const end = Math.min(start + chunkSize, totalCount);
      const chunkSummaries = {};
      const chunkHashes = {};

      for (let i = start; i < end; i++) {
        const empId = empIds[i];
        if (!empId) continue;
        try {
          const empHash = computeEmployeeDataHash(empId, pState, partition, monthStr, targetBranchId);
          chunkHashes[empId] = empHash;

          const memoEntry = cycleMemo?.get(String(empId));
          if (memoEntry && memoEntry.hash === empHash && memoEntry.summary) {
            chunkSummaries[empId] = memoEntry.summary;
          } else {
            const computed = computeEmployeeSummaryPure(empId, pState, {
              monthStr,
              targetBranchId,
              indexes,
              cacheMap: localCache
            });
            chunkSummaries[empId] = computed;
            if (cycleMemo) {
              cycleMemo.set(String(empId), { hash: empHash, summary: computed });
            }
          }
        } catch (err) {
          chunkSummaries[empId] = {
            hours: 0,
            baseEarnings: 0,
            totalBonus: 0,
            totalDeduction: 0,
            absenceDeduction: 0,
            netSalary: 0,
            approvedOvertimeHours: 0,
            overtimeEarnings: 0,
            _error: err?.message || 'calc_error'
          };
        }
      }

      if (activeJobId !== jobId) return;

      self.postMessage({
        type: 'chunk',
        jobId,
        summaries: chunkSummaries,
        empHashes: chunkHashes,
        completedCount: end,
        totalCount
      });

      start = end;
      chunkIndex++;

      if (start >= totalCount) {
        if (activeJobId === jobId) {
          self.postMessage({
            type: 'done',
            jobId,
            totalCount
          });
        }
      } else {
        // تنازل سريع لـ Event Loop بين الدفعات حتى تتمكن رسائل cancel أو الشهر الجديد من مقاطعة الحساب فوراً
        activeTimerId = setTimeout(processNextChunk, 0);
      }
    };

    processNextChunk();
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId,
      error: err?.message || 'Worker calculation failed'
    });
  }
};
