import assert from 'node:assert/strict';
import { compileDailyDigestData } from '../src/utils/digestDataEngine.js';

console.log('🧪 Starting test_digest_engine.mjs...');

const targetDate = '2026-11-11';

// Setup mock state
const mockState = {
  employees: [
    { id: 'emp_1', code: '101', name: 'أحمد محمود', jobTitle: 'صيدلي أول', branchId: 'b_1' },
    { id: 'emp_2', code: '102', name: 'سارة علي', jobTitle: 'مساعد صيدلي', branchId: 'b_1' },
    { id: 'emp_3', code: '103', name: 'محمد فوزي', jobTitle: 'كاشير', branchId: 'b_2' }
  ],
  branches: [
    { id: 'b_1', code: 'B1', name: 'فرع الحضرة' },
    { id: 'b_2', code: 'B2', name: 'فرع المنار' }
  ],
  // Active shift for emp_1 (clocked in 3 hours ago)
  activeShifts: {
    'emp_1': {
      id: 'act_1',
      employeeId: 'emp_1',
      employeeCode: '101',
      branchId: 'b_1',
      date: targetDate,
      timeIn: '05:00',
      startTime: `${targetDate}T05:00:00`,
      startEpoch: Date.now() - (3 * 3600 * 1000), // 3 hours ago
      shiftName: 'وردية صباحية',
      source: 'بصمة حية'
    }
  },
  // Completed shift for emp_2 (worked 4 hours) AND a second shift for emp_2 (worked 3 hours)
  shifts: [
    {
      id: 'sh_1',
      employeeId: 'emp_2',
      branchId: 'b_1',
      date: targetDate,
      timeIn: '01:00',
      timeOut: '05:00',
      hours: 4.0,
      shiftName: 'وردية أولى',
      source: 'بصمة عادية'
    },
    {
      id: 'sh_2',
      employeeId: 'emp_2',
      branchId: 'b_1',
      date: targetDate,
      timeIn: '06:00',
      timeOut: '09:00',
      hours: 3.0,
      shiftName: 'وردية ثانية (إضافي)',
      source: 'بصمة عادية'
    }
  ],
  // Mix of requests:
  requests: [
    // 1. Old approved request (from last month) - MUST BE EXCLUDED from display
    {
      id: 'req_old_approved',
      employeeId: 'emp_1',
      type: 'leave',
      date: '2026-10-01',
      status: 'approved',
      adminStatus: 'approved',
      approvedAt: '2026-10-01T10:00:00Z',
      reason: 'إجازة قديمة جداً'
    },
    // 2. Old pending request waiting for admin decision (e.g. submitted 3 days ago, still pending)
    {
      id: 'req_pending_admin',
      employeeId: 'emp_3',
      type: 'loan',
      date: '2026-11-08',
      createdAt: '2026-11-08T09:00:00Z',
      status: 'pending',
      adminStatus: 'pending',
      amount: 1500,
      reason: 'سلفة نقدية عاجلة'
    },
    // 3. Request approved TODAY
    {
      id: 'req_approved_today',
      employeeId: 'emp_2',
      type: 'permission',
      date: targetDate,
      createdAt: `${targetDate}T08:00:00Z`,
      status: 'approved',
      adminStatus: 'approved',
      approvedAt: `${targetDate}T09:30:00Z`,
      reason: 'إذن خروج ساعتين'
    },
    // 4. Old rejected request - MUST BE EXCLUDED
    {
      id: 'req_old_rejected',
      employeeId: 'emp_1',
      type: 'bonus',
      date: '2026-10-15',
      status: 'rejected',
      adminStatus: 'rejected',
      reason: 'مكافأة قديمة مرفوضة'
    }
  ],
  leaveRequests: [],
  branchSales: []
};

const result = compileDailyDigestData(mockState, targetDate);

console.log('Result totalHoursToday:', result.totalHoursToday);
console.log('Result requestsSummary:', result.requestsSummary);

// 1. Check Total Hours: should be 7 hours completed (4 + 3) + approx 3 hours active = approx 10 hours (> 7)
assert.ok(result.totalHoursToday >= 9.5, `Expected totalHoursToday >= 9.5 including active shifts, got ${result.totalHoursToday}`);

// 2. Check Multi-shift support for emp_2 in branch b_1
const b1 = result.branchSummaries.find(b => b.id === 'b_1');
assert.ok(b1, 'Branch b_1 must exist in summaries');
const emp2Shifts = b1.presentEmployees.filter(p => p.id === 'emp_2');
assert.equal(emp2Shifts.length, 2, `Expected emp_2 to have 2 distinct shift entries, found ${emp2Shifts.length}`);

// 3. Check Pending Admin Requests
assert.equal(result.requestsSummary.pendingAdminCount, 1, `Expected pendingAdminCount == 1, got ${result.requestsSummary.pendingAdminCount}`);
assert.equal(result.requestsSummary.pendingAdminRequests[0].id, 'req_pending_admin');

// 4. Check Approved Today Requests
assert.equal(result.requestsSummary.approvedTodayCount, 1, `Expected approvedTodayCount == 1, got ${result.requestsSummary.approvedTodayCount}`);
assert.equal(result.requestsSummary.approvedTodayRequests[0].id, 'req_approved_today');

// 5. Stale historical requests must NOT be in pending or approved today
const hasOldInPending = (result.requestsSummary.pendingAdminRequests || []).some(r => r.id === 'req_old_approved');
const hasOldInApproved = (result.requestsSummary.approvedTodayRequests || []).some(r => r.id === 'req_old_approved');
assert.equal(hasOldInPending, false, 'Old approved request should not be in pending');
assert.equal(hasOldInApproved, false, 'Old approved request should not be in approved today');

console.log('✅ ALL CHECKS PASSED FOR test_digest_engine.mjs!');

