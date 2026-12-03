import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  buildPayrollIndexes,
  computeEmployeeSummaryPure,
  computeBatchPayrollSummaries
} from '../src/utils/payrollSummaryEngine.js';
import {
  DAY_FLAG,
  buildCycleDataPartition,
  buildEmployeeCycleDayGrid,
  pruneStateForPayrollCycle,
  computePayrollStabilitySignatures,
  computeEmployeeDataHash
} from '../src/utils/payrollPartitionEngine.js';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';
import {
  ensurePayrollSnapshotsSchema,
  invalidatePayrollSnapshotCache,
  registerPayrollRoutes
} from '../server/payroll-snapshots.js';

function createRealisticMultiMonthDataset(empCount = 30, histMonths = 6) {
  const branches = [
    { id: 'br_1', name: 'الفرع الرئيسي', branchCode: 'BR-101' },
    { id: 'br_2', name: 'فرع المعادي', branchCode: 'BR-102' },
    { id: 'br_3', name: 'فرع مدينة نصر', branchCode: 'BR-103' }
  ];

  const employees = [];
  const rosters = [];
  const shifts = [];
  const requests = [];
  const lateIncidents = [];
  const adjustments = [];
  const loans = [];
  const secondments = [];
  const _deletedIds = [];

  for (let i = 0; i < 500; i++) {
    _deletedIds.push(`req_del_${i}`, `leave_del_${i}`);
  }

  for (let e = 0; e < empCount; e++) {
    const id = `emp_${e + 1}`;
    const code = String(1001 + e);
    const isFlex = e % 7 === 0;
    const isMultiBranch = e % 5 === 0 && !isFlex;

    const emp = {
      id,
      code,
      name: `موظف اختبار ${e + 1}`,
      branchId: e % 2 === 0 ? 'br_1' : 'br_2',
      salary: 6000 + (e % 5) * 500,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 0,
      noMonthlySchedule: isFlex,
      weeklyRestDays: ['الجمعة'],
      dailyAllowanceAmount: e % 3 === 0 ? 50 : 0,
      managementAllowance: e === 1 ? 1000 : 0,
      transportAllowance: 200,
      photoUrl: 'data:image/jpeg;base64,' + 'A'.repeat(2048),
      faceDescriptor: new Array(128).fill(0.12345),
      handDescriptor: new Array(64).fill(0.54321),
      documents: [{ name: 'id_card', url: 'data:image/png;base64,' + 'B'.repeat(2048) }]
    };

    if (isMultiBranch) {
      emp.branchesDetails = [
        { branchId: 'br_1', salary: 5200, workHoursPerDay: 8, workDaysPerMonth: 26, breakHours: 0 },
        { branchId: 'br_2', salary: 3900, workHoursPerDay: 6, workDaysPerMonth: 26, breakHours: 0 }
      ];
    }
    employees.push(emp);

    if (!isFlex) {
      rosters.push({
        id: `ros_${id}_2026-11`,
        employeeId: id,
        employeeCode: code,
        branchId: emp.branchId,
        month: '2026-11',
        status: 'approved',
        updatedAt: '2026-10-20T10:00:00.000Z',
        schedule: {
          'السبت': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
          'الأحد': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
          'الاثنين': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
          'الثلاثاء': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
          'الأربعاء': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
          'الخميس': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
          'الجمعة': { type: 'off', isOff: true, hours: 0 }
        }
      });
    }

    // Current cycle 2026-11 (2026-10-21 .. 2026-11-20)
    for (let d = 21; d <= 31; d++) {
      const dateStr = `2026-10-${String(d).padStart(2, '0')}`;
      const isLate = (d % 6 === 0 && !isFlex);
      shifts.push({
        id: `sh_${id}_${dateStr}`,
        employeeId: id,
        employeeCode: code,
        branchId: isMultiBranch && d % 2 === 0 ? 'br_2' : emp.branchId,
        date: dateStr,
        timeIn: isLate ? '09:22' : '09:00',
        timeOut: d % 8 === 0 ? '19:00' : '17:00',
        overtimeStatus: d % 8 === 0 ? 'approved' : 'none',
        isOvertimeApproved: d % 8 === 0,
        status: 'completed'
      });
      if (isLate) {
        lateIncidents.push({
          id: `late_inc_${id}_${dateStr}_0922`,
          employeeId: id,
          employeeCode: code,
          branchId: emp.branchId,
          date: dateStr,
          scheduledStartTime: '09:00',
          actualPunchInTime: '09:22',
          lateMinutes: 22,
          deductionMinutes: 30,
          penaltyAmount: 35,
          status: 'active'
        });
      }
    }

    for (let d = 1; d <= 20; d++) {
      const dateStr = `2026-11-${String(d).padStart(2, '0')}`;
      if (d === 5 && e === 2) {
        // Paid leave day
        requests.push({
          id: `req_lv_paid_${id}`,
          type: 'leave',
          leaveType: 'annual',
          employeeId: id,
          employeeCode: code,
          branchId: emp.branchId,
          startDate: dateStr,
          endDate: dateStr,
          date: dateStr,
          status: 'approved',
          adminApproved: true
        });
        continue;
      }
      if (d === 6 && e === 3) {
        // Unpaid leave day
        requests.push({
          id: `req_lv_unpaid_${id}`,
          type: 'unpaid_leave',
          leaveType: 'unpaid',
          employeeId: id,
          employeeCode: code,
          branchId: emp.branchId,
          startDate: dateStr,
          endDate: dateStr,
          date: dateStr,
          status: 'approved',
          adminApproved: true
        });
        continue;
      }
      if (d === 7 && e === 4) {
        // Approved permission
        requests.push({
          id: `req_perm_${id}`,
          type: 'late_permission',
          employeeId: id,
          employeeCode: code,
          branchId: emp.branchId,
          date: dateStr,
          hours: 1,
          status: 'approved',
          adminApproved: true
        });
      }
      shifts.push({
        id: `sh_${id}_${dateStr}`,
        employeeId: id,
        employeeCode: code,
        branchId: emp.branchId,
        date: dateStr,
        timeIn: (d === 7 && e === 4) ? '10:00' : '09:00',
        timeOut: '17:00',
        status: 'completed'
      });
    }

    // Historical months noise (to simulate real multi-month production volume)
    for (let hm = 1; hm <= histMonths; hm++) {
      const mStr = `2026-${String(10 - hm).padStart(2, '0')}`;
      for (let d = 1; d <= 25; d++) {
        const hDate = `${mStr}-${String(d).padStart(2, '0')}`;
        shifts.push({
          id: `hist_${id}_${hDate}`,
          employeeId: id,
          employeeCode: code,
          branchId: emp.branchId,
          date: hDate,
          timeIn: '09:05',
          timeOut: '17:05',
          status: 'completed'
        });
        if (d % 5 === 0) {
          requests.push({
            id: `hist_req_${id}_${hDate}`,
            type: 'late_permission',
            employeeId: id,
            employeeCode: code,
            date: hDate,
            status: 'approved',
            adminApproved: true
          });
        }
      }
    }

    if (e % 4 === 0) {
      adjustments.push({
        id: `adj_b_${id}`,
        employeeId: id,
        employeeCode: code,
        date: '2026-11-10',
        type: 'bonus',
        amount: 250,
        reason: 'مكافأة أداء'
      });
    }

    if (e === 1 || e === 5) {
      loans.push({
        id: `loan_${id}`,
        employeeId: id,
        employeeCode: code,
        branchId: emp.branchId,
        amount: 1000,
        totalAmount: 1000,
        paidAmount: 1000,
        remainingAmount: 0,
        status: 'paid',
        loanType: 'monthly',
        date: '2026-11-12',
        paymentsHistory: [
          { id: `pay_auto_2026-11_${id}`, month: '2026-11', date: '2026-11-20', amount: 1000, type: 'payroll_auto' }
        ]
      });
    }
  }

  secondments.push({
    id: 'sec_1',
    employeeId: 'emp_4',
    employeeCode: '1004',
    targetBranchId: 'br_3',
    targetBranchName: 'فرع مدينة نصر',
    startDate: '2026-11-01',
    endDate: '2026-11-15',
    scheduleType: 'variable',
    secondmentAllowance: 600,
    status: 'ACTIVE'
  });

  return {
    employees,
    branches,
    rosters,
    shifts,
    requests,
    leaveRequests: [],
    leaveHistory: [],
    lateIncidents,
    adjustments,
    loans,
    secondments,
    _deletedIds,
    orgSettings: {
      payrollPeriodType: 'cycle',
      payrollPayoutStartDay: 21,
      payrollPayoutEndDay: 20,
      payrollPayoutStartTime: '00:00',
      payrollPayoutEndTime: '23:59',
      whatsappRequestsConfig: { configRevision: 1, recipients: [] }
    }
  };
}

console.log('🧪 Running Test 1: 100% Accounting Parity (Partitioned O(1) vs Legacy Raw Scan)...');
const state30 = createRealisticMultiMonthDataset(30, 5);
const legacyIndexes = {
  empByIdMap: new Map(state30.employees.flatMap((e) => [[String(e.id), e], [String(e.code), e]])),
  shiftsByEmpIdMap: null,
  adjustmentsByEmpIdMap: null,
  secondmentsByEmpIdMap: null,
  requestsByEmpIdMap: null,
  lateIncidentsByEmpIdMap: null,
  loansByEmpIdMap: null,
  partition: null,
  partitionedState: state30
};
// Build raw non-partitioned maps using legacy grouping to force non-partition path inside sub-engines
function rawMapBy(list) {
  const m = new Map();
  for (const x of list || []) {
    if (!x) continue;
    if (x.employeeId) {
      const k = String(x.employeeId);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    }
    if (x.employeeCode && String(x.employeeCode) !== String(x.employeeId)) {
      const k = String(x.employeeCode);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    }
  }
  return m;
}
legacyIndexes.shiftsByEmpIdMap = rawMapBy(state30.shifts);
legacyIndexes.adjustmentsByEmpIdMap = rawMapBy(state30.adjustments);
legacyIndexes.secondmentsByEmpIdMap = rawMapBy(state30.secondments);
legacyIndexes.requestsByEmpIdMap = rawMapBy(state30.requests);
legacyIndexes.lateIncidentsByEmpIdMap = rawMapBy(state30.lateIncidents);
legacyIndexes.loansByEmpIdMap = rawMapBy(state30.loans);

const tLegacyStart = performance.now();
const legacyResults = new Map();
for (const emp of state30.employees) {
  legacyResults.set(emp.id, computeEmployeeSummaryPure(emp.id, state30, {
    monthStr: '2026-11',
    indexes: legacyIndexes
  }));
}
const legacyMs = performance.now() - tLegacyStart;

const pruned30 = pruneStateForPayrollCycle(state30, '2026-11');
const tPartStart = performance.now();
const partIndexes = buildPayrollIndexes(pruned30, '2026-11');
const partResults = new Map();
for (const emp of pruned30.employees) {
  partResults.set(emp.id, computeEmployeeSummaryPure(emp.id, partIndexes.partitionedState, {
    monthStr: '2026-11',
    indexes: partIndexes
  }));
}
const partMs = performance.now() - tPartStart;

const numericFields = [
  'hours',
  'actualWorkedHours',
  'baseEarnings',
  'approvedOvertimeHours',
  'overtimeEarnings',
  'paidLeaveDaysCount',
  'absenceDaysCount',
  'lateDeduction',
  'lateDeductionMinutes',
  'lateIncidentsCount',
  'loanDeduction',
  'totalBonus',
  'totalAllowances',
  'netSalary'
];

for (const emp of state30.employees) {
  const leg = legacyResults.get(emp.id);
  const opt = partResults.get(emp.id);
  for (const field of numericFields) {
    assert.equal(
      opt[field],
      leg[field],
      `Mismatch on ${emp.id}.${field}: partitioned=${opt[field]} vs legacy=${leg[field]}`
    );
  }
}
console.log(`✅ Parity 100% matched across all 30 employees & 14 numeric fields! Legacy=${legacyMs.toFixed(1)}ms vs Partitioned=${partMs.toFixed(1)}ms (${(legacyMs / Math.max(partMs, 0.1)).toFixed(1)}x faster)`);

console.log('🧪 Running Test 2: Cycle Pruning & Heavy Field Stripping + Fingerprint Stability...');
assert.equal(pruned30.employees[0].photoUrl, undefined, 'photoUrl must be stripped');
assert.equal(pruned30.employees[0].faceDescriptor, undefined, 'faceDescriptor must be stripped');
assert.equal(pruned30.employees[0].handDescriptor, undefined, 'handDescriptor must be stripped');
assert.equal(pruned30.employees[0].documents, undefined, 'documents must be stripped');
assert.ok(pruned30.shifts.length < state30.shifts.length, `Expected shifts pruned (${pruned30.shifts.length} < ${state30.shifts.length})`);

const sigA = computePayrollStabilitySignatures(state30, '2026-11');
const mutatedUnrelatedOrg = {
  ...state30,
  rosters: [...state30.rosters],
  secondments: [...state30.secondments],
  orgSettings: {
    ...state30.orgSettings,
    whatsappRequestsConfig: { configRevision: 99, recipients: [{ phone: '20100' }] }
  }
};
const sigB = computePayrollStabilitySignatures(mutatedUnrelatedOrg, '2026-11');
assert.deepEqual(sigA, sigB, 'Unrelated orgSettings or cloned rosters/secondments arrays must not alter stability signature');
console.log('✅ Pruning & Content-Stable Fingerprint verified!');

console.log('🧪 Running Test 3: Dirty-Employee Incremental Recalculation + EmployeeCycleDayGrid + Timeline...');
const batch1 = computeBatchPayrollSummaries(
  pruned30.employees.map((e) => e.id),
  pruned30,
  { monthStr: '2026-11', includeDayGrids: true }
);
assert.equal(Object.keys(batch1.summaries).length, 30);
assert.ok((batch1.dayGrids.emp_3.flags.some((f) => (f & DAY_FLAG.HAS_PAID_LEAVE) !== 0)), 'DayGrid must flag paid leave');
assert.ok((batch1.dayGrids.emp_4.flags.some((f) => (f & DAY_FLAG.IS_SECONDMENT) !== 0)), 'DayGrid must flag secondment');

// Mutate ONLY 1 employee adjustment
const mutated1Emp = {
  ...pruned30,
  adjustments: [
    ...pruned30.adjustments,
    { id: 'adj_new_10', employeeId: 'emp_10', date: '2026-11-15', type: 'bonus', amount: 500 }
  ]
};
const pMutated = buildCycleDataPartition(mutated1Emp, '2026-11');
let changedHashCount = 0;
for (const e of pruned30.employees) {
  const nextHash = computeEmployeeDataHash(e.id, mutated1Emp, pMutated, '2026-11', null);
  if (nextHash !== batch1.hashes[e.id]) changedHashCount++;
}
assert.equal(changedHashCount, 1, `Expected strictly 1 dirty employee hash, got ${changedHashCount}`);

const batch2 = computeBatchPayrollSummaries(
  mutated1Emp.employees.map((e) => e.id),
  mutated1Emp,
  { monthStr: '2026-11', previousHashes: batch1.hashes, previousSummaries: batch1.summaries }
);
assert.equal(batch2.summaries.emp_10.totalBonus, batch1.summaries.emp_10.totalBonus + 500);
assert.equal(batch2.summaries.emp_2.netSalary, batch1.summaries.emp_2.netSalary);

const tl = buildEmployeeMonthTimeline({ emp: state30.employees[2], month: '2026-11', state: batch1.partition ? { ...pruned30, _payrollPartition: batch1.partition } : pruned30 });
assert.ok(tl.rows.length >= 30, 'Timeline must cover full cycle');
console.log('✅ Incremental Dirty-Employee Memo + TypedArray DayGrid + Timeline verified!');

console.log('🧪 Running Test 4: Scale Benchmark (120 Employees × 6 Historical Months)...');
const state120 = createRealisticMultiMonthDataset(120, 6);
const pruned120 = pruneStateForPayrollCycle(state120, '2026-11');
const t120Start = performance.now();
const batch120 = computeBatchPayrollSummaries(
  pruned120.employees.map((e) => e.id),
  pruned120,
  { monthStr: '2026-11' }
);
const ms120 = performance.now() - t120Start;
assert.equal(Object.keys(batch120.summaries).length, 120);
console.log(`✅ 120 Employees (pruned from ${state120.shifts.length} historical shifts -> ${pruned120.shifts.length} cycle shifts) computed in ${ms120.toFixed(1)}ms!`);

console.log('🧪 Running Test 5: Server Payroll Snapshot & Frozen Cycle API Routes...');
const executedQueries = [];
const mockRows = new Map();
const mockDb = {
  async query(sql, params = []) {
    executedQueries.push({ sql, params });
    if (sql.includes('CREATE TABLE')) return { rows: [] };
    if (sql.includes('DELETE FROM public.payroll_cycle_snapshots')) {
      for (const [k, v] of mockRows.entries()) {
        if (v.tenant_key === params[0] && !v.is_frozen) mockRows.delete(k);
      }
      return { rows: [] };
    }
    if (sql.includes('SELECT version FROM public.app_settings')) return { rows: [{ version: 42 }] };
    if (sql.includes('INSERT INTO public.payroll_cycle_snapshots')) {
      const k = `${params[0]}:${params[1]}:${params[2]}`;
      const existing = mockRows.get(k);
      mockRows.set(k, {
        tenant_key: params[0],
        cycle_month: params[1],
        branch_scope: params[2],
        state_version: params[3],
        is_frozen: existing?.is_frozen && !params[4] ? true : params[4],
        emp_count: params[5],
        payload_jsonb: JSON.parse(params[6]),
        computed_at: new Date().toISOString()
      });
      return { rows: [] };
    }
    if (sql.includes('FROM public.payroll_cycle_snapshots')) {
      const k = `${params[0]}:${params[1]}:${params[2]}`;
      const r = mockRows.get(k);
      return { rows: r ? [r] : [] };
    }
    if (sql.includes('UPDATE public.payroll_cycle_snapshots SET is_frozen = FALSE')) {
      for (const [, v] of mockRows.entries()) {
        if (v.tenant_key === params[0] && v.cycle_month === params[1]) v.is_frozen = false;
      }
      return { rows: [] };
    }
    return { rows: [] };
  }
};
const redisStore = new Map();
const mockRedis = {
  async get(k) { return redisStore.get(k) || null; },
  async set(k, v) { redisStore.set(k, v); },
  async del(k) { redisStore.delete(k); },
  async keys(pat) {
    const prefix = pat.replace('*', '');
    return Array.from(redisStore.keys()).filter((k) => k.startsWith(prefix));
  }
};
const routes = {};
const mockApp = {
  get(paths, fn) { (Array.isArray(paths) ? paths : [paths]).forEach((p) => { routes[`GET:${p}`] = fn; }); },
  post(paths, fn) { (Array.isArray(paths) ? paths : [paths]).forEach((p) => { routes[`POST:${p}`] = fn; }); }
};
const mkRes = () => {
  const o = { statusCode: 200, body: null };
  return {
    status(c) { o.statusCode = c; return this; },
    json(b) { o.body = b; return o; }
  };
};

await ensurePayrollSnapshotsSchema(mockDb);
registerPayrollRoutes(mockApp, mockDb, mockRedis, 'pharmacy-tracker-data', () => ({ allowed: true }));

// Save active 2026-12 and frozen 2026-11
await routes['POST:/api/payroll/snapshots']({ headers: {}, body: { month: '2026-11', branchId: 'all', isFrozen: true, fingerprint: 'fp11', summaries: { emp_1: { netSalary: 6000 } } } }, mkRes());
await routes['POST:/api/payroll/snapshots']({ headers: {}, body: { month: '2026-12', branchId: 'all', isFrozen: false, fingerprint: 'fp12', summaries: { emp_1: { netSalary: 6200 } } } }, mkRes());

// Invalidate non-frozen caches on saveSettingsToStorage
await invalidatePayrollSnapshotCache(mockDb, mockRedis, 'pharmacy-tracker-data');
const resFrozen = await routes['GET:/api/payroll/summary']({ headers: {}, query: { month: '2026-11', branchId: 'all' } }, mkRes());
const resActive = await routes['GET:/api/payroll/summary']({ headers: {}, query: { month: '2026-12', branchId: 'all' } }, mkRes());
assert.equal(resFrozen.body.cached, true, 'Frozen snapshot must survive invalidation');
assert.equal(resFrozen.body.isFrozen, true);
assert.equal(resActive.body.cached, false, 'Non-frozen active snapshot must be invalidated');

// Explicitly unfreeze
await routes['POST:/api/payroll/unfreeze']({ headers: {}, body: { month: '2026-11' } }, mkRes());
const resAfterUnfreeze = await routes['GET:/api/payroll/summary']({ headers: {}, query: { month: '2026-11', branchId: 'all' } }, mkRes());
assert.equal(resAfterUnfreeze.body.isFrozen, false);
console.log('✅ Server Payroll Snapshot Schema + Frozen Ledger + Invalidation verified!');
