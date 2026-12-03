import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildEmployeeMonthTimeline } from '../src/utils/payrollTimelineHelper.js';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}\n`, err);
    process.exitCode = 1;
  }
}

// 1. Verify buildEmployeeMonthTimeline matches shifts recorded via employeeCode
test('payrollTimelineHelper matches shift by employeeCode even if employeeId differs', () => {
  const emp = {
    id: 'emp_real_102',
    code: '102',
    name: 'صبري إبراهيم',
    salary: 6000,
    workDaysPerMonth: 26,
    workHoursPerDay: 8,
    branchId: 'b1'
  };
  const state = {
    employees: [emp],
    branches: [{ id: 'b1', name: 'الفرع الرئيسي' }],
    orgSettings: {
      payrollPeriodType: 'cycle',
      payrollPayoutStartDay: 21,
      payrollPayoutEndDay: 20
    },
    shifts: [
      {
        id: 'shift_legacy_code',
        employeeId: 'legacy_999',
        employeeCode: '102',
        branchId: 'b1',
        date: '2026-10-25',
        timeIn: '09:00',
        timeOut: '17:00',
        hours: 8,
        status: 'completed'
      }
    ],
    requests: [],
    leaveRequests: [],
    leaveHistory: [],
    permissions: [],
    employeePermissions: [],
    shiftSwaps: [],
    adjustments: [],
    lateIncidents: [],
    loans: [],
    secondments: [],
    rosters: []
  };

  const timeline = buildEmployeeMonthTimeline({
    emp,
    month: '2026-11',
    state,
    startCutoff: '2026-10-21',
    endCutoff: '2026-11-20'
  });

  const shiftRow = timeline.rows.find((r) => r.date === '2026-10-25' && r.type === 'shift');
  assert.ok(shiftRow, 'Shift recorded with employeeCode must appear in timeline');
  assert.equal(timeline.stats.workedShiftsCount, 1);
  assert.equal(shiftRow.regularHours, 8);
});

// 2. Verify payroll.worker.js yields between chunks via setTimeout so cancel can preempt queued jobs
test('payroll.worker.js yields between chunks and clears pending timer on cancel/new compute', () => {
  const src = fs.readFileSync('src/workers/payroll.worker.js', 'utf8');
  assert.match(src, /setTimeout\(processNextChunk,\s*0\)/, 'Worker must yield via setTimeout(processNextChunk, 0)');
  assert.match(src, /clearTimeout\(activeTimerId\)/, 'Worker must clear pending chunk timer on cancel or new job');
});

// 3. Verify server/hr-backend.js protects historical shifts against stale/cycle-pruned clobber while respecting _deletedIds
test('server/hr-backend.js contains Historical Shift Wipe Guard and forwards incomingDeletedIds', () => {
  const backendSrc = fs.readFileSync('server/hr-backend.js', 'utf8');
  assert.match(backendSrc, /isOutsideIncomingWindow \|\| isSuspiciousBulkDrop/, 'Backend must preserve shifts outside pruned window or bulk drop');
  assert.match(backendSrc, /incomingDeletedIds:\s*stateValue\._deletedIds/, 'POST /api/settings must forward _deletedIds to guard');
  assert.match(backendSrc, /incomingDeletedIds:\s*slicesToApply\._deletedIds/, 'POST /api/settings/slice must forward _deletedIds to guard');
});

console.log(`\nTotal passed: ${passed}/3`);
