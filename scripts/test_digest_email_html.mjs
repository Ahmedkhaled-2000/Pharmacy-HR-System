import assert from 'node:assert/strict';
import { generateDailyDigestHTML } from '../src/utils/gmailService.js';
import { compileDailyDigestData } from '../src/utils/digestDataEngine.js';

console.log('🧪 Starting test_digest_email_html.mjs...');

const targetDate = '2026-11-11';

// Setup mock state with pending requests, approved today requests, and shifts
const mockState = {
  employees: [
    { id: 'emp_1', code: '101', name: 'أحمد محمود', jobTitle: 'صيدلي أول', branchId: 'b_1' },
    { id: 'emp_2', code: '102', name: 'سارة علي', jobTitle: 'مساعد صيدلي', branchId: 'b_1' }
  ],
  branches: [
    { id: 'b_1', code: 'B1', name: 'فرع الحضرة' }
  ],
  activeShifts: {
    'emp_1': {
      id: 'act_1',
      employeeId: 'emp_1',
      branchId: 'b_1',
      date: targetDate,
      timeIn: '05:00',
      startTime: `${targetDate}T05:00:00`,
      startEpoch: Date.now() - (2 * 3600 * 1000),
      shiftName: 'وردية صباحية',
      source: 'بصمة حية'
    }
  },
  shifts: [
    {
      id: 'sh_1',
      employeeId: 'emp_2',
      branchId: 'b_1',
      date: targetDate,
      timeIn: '01:00',
      timeOut: '07:00',
      hours: 6.0,
      shiftName: 'وردية ليلية',
      source: 'بصمة عادية'
    }
  ],
  requests: [
    {
      id: 'req_pending_1',
      employeeId: 'emp_1',
      type: 'loan',
      date: '2026-11-10',
      createdAt: '2026-11-10T14:00:00Z',
      status: 'pending',
      amount: 2000,
      reason: 'سلفة مصاريف علاجية'
    },
    {
      id: 'req_app_1',
      employeeId: 'emp_2',
      type: 'leave',
      date: targetDate,
      status: 'approved',
      adminStatus: 'approved',
      approvedAt: `${targetDate}T10:00:00Z`,
      reason: 'إجازة اعتيادية'
    }
  ],
  leaveRequests: [],
  branchSales: []
};

const digestData = compileDailyDigestData(mockState, targetDate);
const html = generateDailyDigestHTML(digestData, { systemUrl: 'https://pharmacy.example.com' });

// 1. Check Operational Health Banner
assert.ok(html.includes('الحالة التشغيلية') || html.includes('مؤشر الانضباط') || html.includes('التشغيل'), 'Email should include Operational Health indicator');

// 2. Check Shift Table Columns
assert.ok(html.includes('الوردية'), 'Shifts table must include shift name column header');
assert.ok(html.includes('الانصراف') || html.includes('الخروج'), 'Shifts table must include punch out column header');
assert.ok(html.includes('مدة العمل') || html.includes('ساعات العمل') || html.includes('الساعات'), 'Shifts table must include work hours duration column');

// 3. Check Requests Dual Sections
assert.ok(html.includes('طلبات بانتظار قرار الإدارة') || html.includes('بانتظار القرار'), 'Must contain Pending Admin Requests section');
assert.ok(html.includes('طلبات تم اعتمادها اليوم') || html.includes('معتمدة اليوم'), 'Must contain Approved Today Requests section');

// 4. Check 1-Click Action Links
assert.ok(html.includes('tab='), 'Must contain direct 1-click action tab deep link');

console.log('✅ ALL CHECKS PASSED FOR test_digest_email_html.mjs!');

