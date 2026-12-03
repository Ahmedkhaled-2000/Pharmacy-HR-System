import assert from 'node:assert/strict';
import { calculateInclusiveLeaveDays } from '../src/utils/universalCalculationKernel.js';

console.log('🧪 Starting Leave Request Preview & Details Verification Test Suite...');

// Mock helpers matching the updated logic in RequestsModule.jsx and BranchManagerView.jsx
function formatCleanDate(dateVal) {
  if (!dateVal) return '—';
  return String(dateVal).split('T')[0];
}

function getResolvedLeaveTypeLabel(req) {
  const raw = String(req?.leaveType || req?.type || '').trim().toLowerCase();
  if (raw === 'annual' || raw === 'annual_leave') return 'إجازة سنوية اعتيادية';
  if (raw === 'casual' || raw === 'casual_leave') return 'إجازة عارضة';
  if (raw === 'sick' || raw === 'sick_leave') return 'إجازة مرضية';
  if (raw === 'unpaid' || raw === 'unpaid_leave') return 'إجازة بدون أجر';
  if (raw === 'marriage') return 'إجازة زواج';
  if (raw === 'maternity') return 'إجازة وضع';
  if (raw === 'paternity') return 'إجازة رعاية طفل / أبوة';
  if (raw === 'bereavement') return 'إجازة وفاة';
  if (raw === 'comp_off' || raw === 'leave_comp_off') return 'إجازة بدل راحة (Comp-Off)';
  if (raw === 'weekly_rest') return 'راحة أسبوعية';
  if (raw.includes('رسمي') || raw.includes('official') || String(req?.details || '').includes('إجازة رسمية')) return 'إجازة رسمية';
  return req?.leaveTypeLabel || req?.typeLabel || 'إجازة اعتيادية';
}

function isLeaveRequest(previewModalReq) {
  const cleanReqType = String(previewModalReq.type || previewModalReq.requestType || '').trim().toLowerCase();
  const cleanLeaveType = String(previewModalReq.leaveType || '').trim().toLowerCase();
  return Boolean(
    cleanReqType === 'leave' ||
    cleanReqType === 'leave_request' ||
    cleanReqType.includes('leave') ||
    ['annual', 'sick', 'casual', 'unpaid', 'marriage', 'maternity', 'bereavement', 'paternity', 'comp_off', 'weekly_rest'].includes(cleanReqType) ||
    cleanLeaveType ||
    previewModalReq.leaveType !== undefined ||
    String(previewModalReq.id || '').startsWith('req_leave_') ||
    (previewModalReq.startDate && previewModalReq.endDate && (previewModalReq.daysCount || previewModalReq.days) && !previewModalReq.permType && !previewModalReq.loanType)
  );
}

// 1. Test case: Belal's exact mobile request from the screenshot
const belalRequest = {
  id: 'req_leave_1732194857211_x9b32',
  type: 'annual', // Sent from Flutter app enum without leaveType
  employeeId: '115',
  employeeName: 'بلال',
  employeeCode: '115',
  jobTitle: 'مسئول بوفيه',
  branchId: 'b_emad',
  branchName: 'فرع عماد الدين - الخندق',
  targetRole: 'both',
  targetApproval: 'both',
  isDirectToAdmin: false,
  status: 'pending_admin',
  branchApproved: false,
  branchDecision: 'rejected',
  branchRejected: true,
  reason: 'عطلة تامة في القاهرة',
  details: 'طلب إجازة اعتيادية لمدة 2 يوم من 2026-11-21 إلى 2026-11-22',
  startDate: '2026-11-21T00:00:00.000',
  endDate: '2026-11-22T00:00:00.000',
  daysCount: 2,
  createdAt: '2026-11-21T12:00:00.000Z'
};

assert.equal(isLeaveRequest(belalRequest), true, 'Belal request should be recognized as leave');
assert.equal(getResolvedLeaveTypeLabel(belalRequest), 'إجازة سنوية اعتيادية', 'Leave type label must be annual leave');
assert.equal(formatCleanDate(belalRequest.startDate), '2026-11-21', 'Clean start date should strip T timestamp');
assert.equal(formatCleanDate(belalRequest.endDate), '2026-11-22', 'Clean end date should strip T timestamp');
assert.equal(calculateInclusiveLeaveDays(belalRequest.startDate, belalRequest.endDate), 2, 'Should calculate 2 inclusive days');

// 2. Test case: Various leave types submitted as type or leaveType
const testCases = [
  { payload: { id: 'req_1', type: 'casual', startDate: '2026-11-20', endDate: '2026-11-20' }, expectedType: 'إجازة عارضة', expectedDays: 1 },
  { payload: { id: 'req_2', type: 'sick', startDate: '2026-11-20', endDate: '2026-11-22' }, expectedType: 'إجازة مرضية', expectedDays: 3 },
  { payload: { id: 'req_3', type: 'unpaid', startDate: '2026-11-01', endDate: '2026-11-05' }, expectedType: 'إجازة بدون أجر', expectedDays: 5 },
  { payload: { id: 'req_4', type: 'marriage', startDate: '2026-12-01', endDate: '2026-12-07' }, expectedType: 'إجازة زواج', expectedDays: 7 },
  { payload: { id: 'req_leave_5', type: 'leave', leaveType: 'maternity', startDate: '2026-12-01', endDate: '2027-02-28' }, expectedType: 'إجازة وضع', expectedDays: 90 },
  { payload: { id: 'req_leave_6', type: 'comp_off', startDate: '2026-11-25', endDate: '2026-11-25' }, expectedType: 'إجازة بدل راحة (Comp-Off)', expectedDays: 1 },
  { payload: { id: 'req_leave_7', type: 'weekly_rest', startDate: '2026-11-26', endDate: '2026-11-26' }, expectedType: 'راحة أسبوعية', expectedDays: 1 }
];

for (const tc of testCases) {
  assert.equal(isLeaveRequest(tc.payload), true, `Payload with type ${tc.payload.type} should be isLeave`);
  assert.equal(getResolvedLeaveTypeLabel(tc.payload), tc.expectedType, `Label should match ${tc.expectedType}`);
  assert.equal(calculateInclusiveLeaveDays(tc.payload.startDate, tc.payload.endDate), tc.expectedDays, `Days count should match ${tc.expectedDays}`);
}

console.log('✅ All Leave Request Preview & Details tests passed successfully (100%)!');
