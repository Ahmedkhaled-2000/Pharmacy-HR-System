import assert from 'node:assert/strict';
import {
  formatArabicDateTime,
  resolveBranchManager,
  resolveBranchDecisionActor,
  resolveHigherManagementActor
} from '../src/utils/requestAttributionHelper.js';

console.log('🧪 Starting Request Attribution & Audit Trail Verification Test Suite...');

// Mock State for Testing
const mockState = {
  branches: [
    {
      id: 'branch_manar',
      name: 'منار الكومي-الحضره الجديده',
      managerId: 'emp_adham'
    },
    {
      id: 'branch_saeed',
      name: 'صيدليه سعيد بكري - قناه السويس',
      managerId: 'emp_asmaa'
    },
    {
      id: 'branch_medina',
      name: 'المدينه الجامعيه - عزبه سعد',
      managerId: '' // Unset in branch record
    }
  ],
  employees: [
    {
      id: 'emp_adham',
      code: '104',
      name: 'ادهم سمير محمد أبراهيم',
      jobTitle: 'مدير فرع',
      branchId: 'branch_manar'
    },
    {
      id: 'emp_asmaa',
      code: '1148',
      name: 'اسماء الهوارى بديوى محمد',
      jobTitle: 'مدير فرع',
      branchId: 'branch_saeed'
    },
    {
      id: 'emp_sherif',
      code: '121',
      name: 'شريف اشرف احمد عشري',
      jobTitle: 'مدير فرع',
      branchId: 'branch_medina'
    },
    {
      id: 'emp_islam',
      code: '1154',
      name: 'اسلام رضا احمد مقرب',
      jobTitle: 'مدير إداري',
      role: 'employee',
      unifiedAccess: {
        permissions: {
          topManagement: { enabled: true }
        }
      }
    }
  ],
  orgSettings: {
    generalManagerName: 'د. سيف مقرب - المدير العام للصيدليات'
  }
};

// Test 1: Arabic Date Time Formatting with Seconds
console.log('Testing Arabic date-time formatting...');
assert.equal(formatArabicDateTime(null), '—', 'Null date should return —');
assert.equal(formatArabicDateTime(''), '—', 'Empty date should return —');

const sampleDate = '2026-11-23T10:15:42.000Z';
const formatted = formatArabicDateTime(sampleDate);
assert.ok(formatted.length > 5, 'Formatted string should not be empty');
assert.ok(formatted.includes('2026'), 'Should contain the year 2026');
assert.ok(formatted.includes('نوفمبر'), 'Should contain the month name in Arabic');
assert.ok(formatted.includes('15') || formatted.includes('42'), 'Should contain time components');

// Test 2: Dynamic Branch Manager Resolution by Branch ID
console.log('Testing Branch Manager Resolution...');
const manarMgr = resolveBranchManager('branch_manar', mockState);
assert.equal(manarMgr.name, 'ادهم سمير محمد أبراهيم', 'Manar El-Komy manager must be Adham Samir');

const saeedMgr = resolveBranchManager('branch_saeed', mockState);
assert.equal(saeedMgr.name, 'اسماء الهوارى بديوى محمد', 'Saeed Bakry manager must be Asmaa El-Hawary');

// Fallback search when managerId is empty
const medinaMgr = resolveBranchManager('branch_medina', mockState);
assert.equal(medinaMgr.name, 'شريف اشرف احمد عشري', 'Medina manager must be resolved from branch employees');

// Test 3: Higher Management Resolution with Generic 'الإدارة'
console.log('Testing Higher Management Resolution for Generic Strings...');
const genericReq = {
  id: 'req_1',
  status: 'approved',
  approvedBy: 'الإدارة' // Generic text in DB
};
const resolvedGeneric = resolveHigherManagementActor(genericReq, mockState);
assert.equal(resolvedGeneric.name, 'د/ سيف مقرب (المدير العام والمالك)');
assert.equal(resolvedGeneric.role, 'المالك والمشرف العام');

// Test 4: Higher Management Resolution when an Employee with Top Management approved
console.log('Testing Higher Management Resolution for Authorized Employee...');
const employeeApprovedReq = {
  id: 'req_2',
  status: 'approved',
  approvedBy: 'اسلام رضا احمد مقرب',
  approverId: 'emp_islam'
};
const resolvedEmp = resolveHigherManagementActor(employeeApprovedReq, mockState);
assert.equal(resolvedEmp.name, 'اسلام رضا احمد مقرب');
assert.ok(resolvedEmp.role.includes('صلاحية إدارة عليا'), 'Role should denote higher management permission');

// Test 5: Branch Decision Actor Resolution
console.log('Testing Branch Decision Actor Resolution...');
const branchReq = {
  id: 'req_3',
  branchId: 'branch_manar',
  branchApproved: true,
  branchApproverName: 'مدير الفرع' // Generic placeholder
};
const branchActor = resolveBranchDecisionActor(branchReq, mockState);
assert.equal(branchActor.name, 'ادهم سمير محمد أبراهيم', 'Generic placeholder must resolve to actual branch manager');

console.log('✅ ALL 5 ADVANCED ATTRIBUTION TEST SUITES PASSED PERFECTLY (100%)!');
