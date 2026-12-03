import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeAdjustmentMonetaryBreakdown,
  buildPrivacySafeBranchAdjustmentRequest,
  formatAdjustmentDisplayForRole,
  mutateAdjustmentRequestAndSyncState,
  isPlainAdjustmentRequest
} from '../src/utils/adjustmentCalculationEngine.js';
import { createDatePredicate } from '../src/utils/periodEngine.js';
import {
  getEmployeeCycleAdjustmentsHistory,
  computeAdjustmentEditImpactPreview
} from '../src/utils/requestHistoryHelper.js';
import {
  resolveAdjustmentAmountServer,
  upsertAdjustmentFromRequestServer
} from '../server/adjustment-helpers.js';

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    console.log(`✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`❌ FAIL: ${name}:`, err.message || err);
    failed++;
  }
}

const sampleEmpScale2 = {
  id: 'emp_102',
  code: '102',
  name: 'صبري إبراهيم',
  branchId: 'branch_manar',
  salary: 875,
  workHoursPerDay: 8,
  workDaysPerMonth: 26,
  branchesDetails: [
    { branchId: 'branch_manar', branchName: 'منار الكومي', salary: 875, workHoursPerDay: 8, workDaysPerMonth: 26 },
    { branchId: 'branch_madina', branchName: 'المدينة الجامعية', salary: 600, workHoursPerDay: 9, workDaysPerMonth: 26 }
  ]
};

const sampleState = {
  orgSettings: { payrollPayoutStartDay: 21, payrollPayoutEndDay: 20 },
  branches: [
    { id: 'branch_manar', name: 'منار الكومي' },
    { id: 'branch_madina', name: 'المدينة الجامعية' }
  ],
  employees: [sampleEmpScale2],
  requests: [],
  adjustments: []
};

await runCase('1. computeAdjustmentMonetaryBreakdown computes exact fixed, days & hours rates per branch', async () => {
  const daysManar = computeAdjustmentMonetaryBreakdown({
    emp: sampleEmpScale2,
    branchId: 'branch_manar',
    date: '2026-12-01',
    unitType: 'days',
    unitValue: 2,
    state: sampleState
  });
  // (875 * 8) / 26 = 269.23 => 2 * 269.23 = 538.46
  assert.equal(daysManar.dailyRate, 269.23);
  assert.equal(daysManar.amount, 538.46);

  const hoursMadina = computeAdjustmentMonetaryBreakdown({
    emp: sampleEmpScale2,
    branchId: 'branch_madina',
    date: '2026-12-01',
    unitType: 'hours',
    unitValue: 3.5,
    state: sampleState
  });
  // (600 * 9) / 26 = 207.69 daily, hourly = 207.69 / 9 = 23.08 => 3.5 * 23.08 = 80.78
  assert.equal(hoursMadina.hourlyRate, 23.08);
  assert.equal(hoursMadina.amount, 80.78);

  const fixed = computeAdjustmentMonetaryBreakdown({
    emp: sampleEmpScale2,
    branchId: 'branch_manar',
    date: '2026-12-01',
    unitType: 'fixed',
    unitValue: 250,
    state: sampleState
  });
  assert.equal(fixed.amount, 250);
});

await runCase('2. Branch Manager privacy guard blocks salary/rate/EGP leak on days and hours adjustments', async () => {
  const built = buildPrivacySafeBranchAdjustmentRequest({
    emp: sampleEmpScale2,
    branch: { id: 'branch_manar', name: 'منار الكومي' },
    kind: 'penalty',
    unitType: 'days',
    unitValue: 1.5,
    date: '2026-12-01',
    reason: 'إهمال متكرر'
  });

  assert.equal(built.request.amount, null);
  assert.equal(built.request.unitType, 'days');
  assert.equal(built.request.unitValue, 1.5);
  assert.equal(built.request.hideFinancialEquivalentFromBranch, true);
  assert.equal(built.request.dailyRate, undefined);
  assert.equal(built.request.hourlyRate, undefined);
  assert.ok(!built.notification.message.includes('269.23'), 'Notification must not leak daily rate');

  // Even after admin approves and fills amount=403.85, Branch Manager viewer remains masked
  const approvedForRoleCheck = { ...built.request, amount: 403.85, status: 'approved', adminApproved: true };
  const branchDisplay = formatAdjustmentDisplayForRole(approvedForRoleCheck, 'branch');
  assert.equal(branchDisplay.isMasked, true);
  assert.ok(!branchDisplay.primaryText.includes('403.85'), 'Branch display must mask monetary equivalent for day/hour items');
  assert.ok(!branchDisplay.primaryText.includes('ج.م'));

  const adminDisplay = formatAdjustmentDisplayForRole(approvedForRoleCheck, 'admin');
  assert.equal(adminDisplay.isMasked, false);
  assert.ok(adminDisplay.primaryText.includes('403.85'));
});

await runCase('3. Higher Management preview edit + approve switches penalty->bonus and days->hours cleanly without duplicates', async () => {
  const { request: bmReq } = buildPrivacySafeBranchAdjustmentRequest({
    reqId: 'req_adj_test_1',
    emp: sampleEmpScale2,
    branch: { id: 'branch_manar', name: 'منار الكومي' },
    kind: 'penalty',
    unitType: 'days',
    unitValue: 2,
    date: '2026-12-01',
    reason: 'تأخر بالعمل'
  });

  const s0 = { ...sampleState, requests: [bmReq], adjustments: [] };

  // أولاً: حفظ التعديل فقط (تبديل إلى مكافأة 4 ساعات) مع بقاء الحالة pending_admin
  const step1 = mutateAdjustmentRequestAndSyncState({
    req: bmReq,
    state: s0,
    updates: {
      type: 'bonus',
      unitType: 'hours',
      unitValue: 4,
      targetBranchId: 'branch_manar',
      date: '2026-12-01',
      reason: 'تبين وجود جهد إضافي بالفرع',
      adminNotes: 'تم تعديل الإجراء إلى مكافأة 4 ساعات'
    },
    actorName: 'د/ سيف',
    actorRole: 'owner',
    mode: 'update_attributes'
  });

  assert.equal(step1.updatedRequest.type, 'bonus');
  assert.equal(step1.updatedRequest.unitType, 'hours');
  assert.equal(step1.updatedRequest.unitValue, 4);
  assert.equal(step1.updatedRequest.amount, 134.6); // 4 * 33.65
  assert.equal(step1.updatedRequest.originalType, 'penalty');
  assert.equal(step1.updatedRequest.originalUnitType, 'days');
  assert.equal(step1.updatedRequest.originalUnitValue, 2);
  assert.equal(step1.updatedRequest.originalAmount, 538.46);
  assert.equal(step1.updatedRequest.modifiedByAdmin, true);
  assert.equal(step1.nextState.adjustments.length, 0, 'update_attributes before approval must not push into adjustments yet');

  // ثانياً: اعتماد التعديل الجديد مباشرة من نافذة المعاينة
  const step2 = mutateAdjustmentRequestAndSyncState({
    req: step1.updatedRequest,
    state: step1.nextState,
    updates: {
      type: 'bonus',
      unitType: 'hours',
      unitValue: 4,
      targetBranchId: 'branch_manar',
      date: '2026-12-01',
      reason: 'تبين وجود جهد إضافي بالفرع',
      adminNotes: 'اعتماد نهائي'
    },
    actorName: 'د/ سيف',
    actorRole: 'owner',
    mode: 'approve_modified'
  });

  assert.equal(step2.updatedRequest.status, 'modified');
  assert.equal(step2.updatedRequest.adminApproved, true);
  assert.equal(step2.nextState.adjustments.length, 1);
  assert.equal(step2.nextState.adjustments[0].type, 'bonus');
  assert.equal(step2.nextState.adjustments[0].amount, 134.6);
  assert.equal(step2.nextState.adjustments[0].requestId, 'req_adj_test_1');

  // ثالثاً: إعادة التعديل بعد الاعتماد لا تكرر السجل في adjustments
  const step3 = mutateAdjustmentRequestAndSyncState({
    req: step2.updatedRequest,
    state: step2.nextState,
    updates: {
      type: 'bonus',
      unitType: 'fixed',
      unitValue: 300,
      date: '2026-12-01',
      reason: 'تعديل المبلغ إلى 300 ثابت'
    },
    actorName: 'د/ سيف',
    actorRole: 'owner',
    mode: 'update_attributes'
  });

  assert.equal(step3.nextState.adjustments.length, 1, 'Editing already-approved request must update in place without duplicates');
  assert.equal(step3.nextState.adjustments[0].amount, 300);
});

await runCase('4. getEmployeeCycleAdjustmentsHistory deduplicates linked request+adjustment & computes cycle risk', async () => {
  const s = {
    ...sampleState,
    requests: [
      { id: 'req_adj_10', employeeId: 'emp_102', branchId: 'branch_manar', type: 'penalty', unitType: 'days', unitValue: 2, amount: 538.46, date: '2026-12-01', status: 'approved', adminApproved: true, reason: 'تأخير' }
    ],
    adjustments: [
      { id: 'adj_pen_req_adj_10', requestId: 'req_adj_10', employeeId: 'emp_102', branchId: 'branch_manar', type: 'deduction', amount: 538.46, date: '2026-12-01', reason: 'تأخير' },
      { id: 'adj_direct_1', employeeId: 'emp_102', branchId: 'branch_manar', type: 'deduction', unitType: 'fixed', unitValue: 1500, amount: 1500, date: '2026-11-28', reason: 'عجز' }
    ]
  };
  const hist = getEmployeeCycleAdjustmentsHistory({ state: s, req: s.requests[0], employee: sampleEmpScale2, viewerRole: 'admin' });
  assert.equal(hist.allInCycle.length, 2, 'Linked req_adj_10 + adj_pen_req_adj_10 must be merged into 1 row');
  assert.equal(hist.summary.totalDeductionAmount, 2038.46);

  const previewRisk = computeAdjustmentEditImpactPreview({
    req: s.requests[0],
    employee: sampleEmpScale2,
    targetKind: 'penalty',
    targetUnitType: 'days',
    targetUnitValue: 2,
    targetBranchId: 'branch_manar',
    targetDate: '2026-12-01',
    state: s,
    cycleSummary: hist.summary
  });
  assert.equal(previewRisk.isHighDeductionRisk, true, 'Cumulative deduction >25% of monthlySalary (7000) triggers risk alert');
});

await runCase('5. Server helpers match frontend rate formulas and upsert both bonus and penalty adjustments', async () => {
  const srvReqPen = {
    id: 'req_adj_srv_1',
    employeeId: 'emp_102',
    branchId: 'branch_manar',
    type: 'penalty',
    unitType: 'days',
    unitValue: 2,
    amount: null,
    date: '2026-12-01',
    reason: 'مخالفة إدارية'
  };
  const resolved = resolveAdjustmentAmountServer({ reqObj: srvReqPen, empObj: sampleEmpScale2 });
  assert.equal(resolved.amount, 538.46);

  const srvSettings = { adjustments: [] };
  const entry = upsertAdjustmentFromRequestServer({
    settings: srvSettings,
    decidedRequest: srvReqPen,
    empObj: sampleEmpScale2,
    normKind: 'penalty'
  });
  assert.equal(entry.type, 'deduction');
  assert.equal(entry.amount, 538.46);
  assert.equal(srvSettings.adjustments.length, 1);

  // Upsert again does not duplicate
  upsertAdjustmentFromRequestServer({
    settings: srvSettings,
    decidedRequest: { ...srvReqPen, unitValue: 1, unitType: 'days' },
    empObj: sampleEmpScale2,
    normKind: 'penalty'
  });
  assert.equal(srvSettings.adjustments.length, 1);
  assert.equal(srvSettings.adjustments[0].amount, 269.23);
});

await runCase('6. BranchManagerView adjustments tab includes branchSentRequests (admin_only bonus/deduction requests)', async () => {
  const legacyBonusReq = {
    id: 'req_bonus_1796129306320_2vk9h',
    type: 'bonus',
    amount: 1,
    reason: 'للتطور في العمل',
    status: 'pending_admin',
    branchId: 'branch_1789240173448',
    employeeId: 'emp_1789320128545_iz83s',
    submittedByBranchManager: true,
    targetApproval: 'admin_only',
    createdAt: '2026-12-01T12:48:26.320Z'
  };
  assert.equal(isPlainAdjustmentRequest(legacyBonusReq), true);
  const inDecCycle = createDatePredicate({ filterMode: 'month', selectedMonth: '2026-12', orgSettings: { payrollStartDay: 21 } })(legacyBonusReq.date || legacyBonusReq.createdAt);
  assert.equal(inDecCycle, true);

  const bmvSrc = fs.readFileSync(new URL('../src/components/branch-manager/BranchManagerView.jsx', import.meta.url), 'utf8');
  assert.match(bmvSrc, /\[\.\.\.\(branchSentRequests \|\| \[\]\),\s*\.\.\.\(branchRequests \|\| \[\]\)\]/);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
