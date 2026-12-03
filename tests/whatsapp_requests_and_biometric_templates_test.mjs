import assert from 'node:assert/strict';
import {
  ALL_REQUEST_TYPE_KEYS,
  normalizeWhatsAppRequestTypeKey
} from '../src/utils/whatsappRequestTemplates.js';
import {
  normalizeRequestIdCore,
  buildRequestIdAliasSet,
  collectUnifiedRequests
} from '../src/utils/requestsSelector.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';
import {
  normalizeServerRequestTypeKey
} from '../server/request-whatsapp-templates.js';
import {
  serverIsUpperManagementEmployee,
  serverIsDualApprovalRequest,
  explainServerRequestRouting,
  collectUnifiedServerPendingRequests,
  handleIncomingWhatsAppRequestCommand,
  runWhatsAppRequestsParityAudit
} from '../server/request-whatsapp-notifier.js';
import {
  DEFAULT_ATTENDANCE_TEMPLATES,
  resolveBiometricTemplateWithUpgrade,
  formatAttendanceAlert
} from '../server/biometric-manager.js';

let passed = 0;
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    passed++;
    console.log(`✅ [PASS] ${name}`);
  }).catch((err) => {
    console.error(`❌ [FAIL] ${name}:`, err);
    process.exitCode = 1;
  });
}

await test('1. All new & Android request types normalize identically across client and server', () => {
  const mustHave = ['paternity', 'missed_punch', 'late_penalty', 'evaluation_response', 'secondment', 'branch_transfer', 'overtime'];
  for (const k of mustHave) {
    assert.ok(ALL_REQUEST_TYPE_KEYS.includes(k), `Missing ${k} in ALL_REQUEST_TYPE_KEYS`);
  }

  const pairs = [
    [{ type: 'paternity' }, 'paternity'],
    [{ type: 'leave', leaveType: 'weeklyRest' }, 'weekly_rest'],
    [{ type: 'leave', leaveType: 'compOff' }, 'leave_comp_off'],
    [{ type: 'missed_punch' }, 'missed_punch'],
    [{ type: 'late_penalty' }, 'late_penalty'],
    [{ type: 'evaluation_response' }, 'evaluation_response'],
    [{ type: 'secondment' }, 'secondment'],
    [{ type: 'branch_transfer' }, 'branch_transfer'],
    [{ type: 'loan', loanType: 'medicine' }, 'meds'],
    [{ type: 'overtime', hours: 3.35 }, 'overtime']
  ];

  for (const [input, expected] of pairs) {
    assert.equal(normalizeWhatsAppRequestTypeKey(input), expected, `Client failed for ${JSON.stringify(input)}`);
    assert.equal(normalizeServerRequestTypeKey(input), expected, `Server failed for ${JSON.stringify(input)}`);
  }
});

await test('2. Iterative ID prefix normalization & unified collector match server & client', () => {
  assert.equal(normalizeRequestIdCore('req_leave_12345'), '12345');
  assert.equal(normalizeRequestIdCore('req_photo_punch_999'), '999');
  const aliases = buildRequestIdAliasSet('req_photo_punch_999');
  assert.ok(aliases.has('999'));
  assert.ok(aliases.has('photo_punch_999'));
  assert.ok(aliases.has('req_photo_punch_999'));

  const mockState = {
    requests: [
      { id: 'req_1', type: 'overtime', employeeId: 'e1', employeeName: 'مروان', status: 'pending', hours: 3.35, date: '2026-11-26' },
      { id: 'req_photo_punch_999', type: 'biometric_verification', employeeId: 'e2', employeeName: 'الحضري', status: 'pending', date: '2026-11-26' },
      { id: 'req_dev_map', type: 'device_punch_mapping', employeeId: 'e3', status: 'pending' }
    ],
    leaveRequests: [
      { id: 'leave_10', leaveType: 'annual', employeeId: 'e1', employeeName: 'مروان', status: 'pending', startDate: '2026-11-27T00:00:00.000' }
    ],
    loans: [
      { id: 'loan_5', type: 'loan', loanType: 'medicine', employeeId: 'e1', employeeName: 'مروان', status: 'pending', amount: 450 }
    ],
    lateIncidents: [
      { id: 'inc_7', employeeId: 'e1', employeeName: 'مروان', date: '2026-11-25', penaltyAmount: 100, objection: { status: 'pending', reason: 'طارئ' } }
    ]
  };

  const clientUnified = collectUnifiedRequests(mockState);
  const serverPending = collectUnifiedServerPendingRequests(mockState);
  assert.equal(clientUnified.pendingRequests.length, 5, 'Client unified collector should return 5 non-device-map pending requests');
  assert.equal(serverPending.length, 5, 'Server unified collector should match client count (5)');
  const leaveRow = clientUnified.pendingRequests.find((r) => r.id === 'leave_10');
  assert.ok(leaveRow, 'leave_10 should be in clientUnified.pendingRequests');
});

await test('3. Direct-to-admin routing covers مدير إداري (112), job isManagement, branch manager, and loans', () => {
  const settings = {
    orgSettings: {
      jobs: [
        { id: 'job_admin', title: 'منسق عمليات', isManagement: true },
        { id: 'job_ph', title: 'صيدلي', isManagement: false }
      ]
    },
    branches: [
      { id: 'br_1', name: 'عماد القيم - المخزن', managerId: 'emp_112' }
    ],
    employees: [
      { id: 'emp_112', code: '112', name: 'محمد الحضري', jobTitle: 'مدير إداري', branchId: 'br_1' },
      { id: 'emp_coord', code: '115', name: 'أحمد منسق', jobId: 'job_admin', jobTitle: 'منسق عمليات', branchId: 'br_1' },
      { id: 'emp_ph', code: '1146', name: 'مروان', jobId: 'job_ph', jobTitle: 'صيدلي', branchId: 'br_1' }
    ]
  };

  assert.equal(serverIsUpperManagementEmployee(settings.employees[0], settings), true);
  assert.equal(serverIsUpperManagementEmployee(settings.employees[1], settings), true);
  assert.equal(serverIsUpperManagementEmployee(settings.employees[2], settings), false);

  assert.equal(serverIsDualApprovalRequest({ type: 'overtime', employeeId: 'emp_112', branchId: 'br_1' }, settings), false);
  assert.equal(serverIsDualApprovalRequest({ type: 'leave', employeeId: 'emp_coord', branchId: 'br_1' }, settings), false);
  assert.equal(serverIsDualApprovalRequest({ type: 'loan', employeeId: 'emp_ph', branchId: 'br_1' }, settings), false);
  assert.equal(serverIsDualApprovalRequest({ type: 'overtime', employeeId: 'emp_ph', branchId: 'br_1' }, settings), true);

  const expl = explainServerRequestRouting({ employeeId: 'emp_112', branchId: 'br_1', type: 'overtime' }, settings);
  assert.equal(expl.isDirectToAdmin, true);
  assert.equal(expl.isManagementEmployee, true);
});

await test('4. Unlimited طلبات pagination (>10), Auto-Mint codes, details, and old overtime edit+approve', async () => {
  const pendingMany = Array.from({ length: 16 }, (_, idx) => ({
    id: `req_old_${idx + 1}`,
    type: idx === 0 ? 'overtime' : 'leave',
    employeeId: 'emp_1',
    employeeName: `موظف ${idx + 1}`,
    employeeCode: String(100 + idx),
    branchId: 'br_1',
    hours: idx === 0 ? 3.5 : undefined,
    daysCount: idx === 0 ? undefined : 1,
    date: '2026-11-10',
    status: 'pending',
    createdAt: new Date(Date.now() - (idx + 5) * 86400000).toISOString()
  }));

  const stateStore = {
    orgSettings: {
      whatsappRequestsConfig: {
        enabled: true,
        configRevision: 2,
        recipients: [{ id: 'r1', phone: '201012345678', label: 'د/ سيف', role: 'owner', canDecide: true, enabled: true }]
      }
    },
    branches: [{ id: 'br_1', name: 'الفرع الرئيسي', managerId: '' }],
    employees: [{ id: 'emp_1', code: '100', name: 'موظف 1', phone: '201099999999', branchId: 'br_1' }],
    requests: pendingMany,
    shifts: [{ id: 'sh_old_1', employeeId: 'emp_1', date: '2026-11-10', hours: 8, overtimeHours: 3.5, overtimeStatus: 'pending' }],
    leaveRequests: [],
    loans: [],
    shiftSwaps: [],
    resignationRequests: [],
    permissionRequests: [],
    adjustments: [],
    lateIncidents: [],
    rosters: [],
    notifications: []
  };

  let nextSc = 2001;
  const mintedRows = [];
  const fakeDb = {
    async query(sql, params = []) {
      if (sql.includes('SELECT setting_value FROM public.outstock_settings')) return { rows: [] };
      if (sql.includes('SELECT request_id, MAX(short_code)')) {
        return { rows: mintedRows.map((m) => ({ request_id: m.request_id, short_code: m.short_code })) };
      }
      if (sql.includes('INSERT INTO public.whatsapp_request_messages')) {
        const sc = nextSc++;
        mintedRows.push({ short_code: sc, request_id: params[0], recipient_phone: params[1] });
        return { rows: [{ short_code: sc }] };
      }
      if (sql.includes('SELECT * FROM public.whatsapp_request_messages WHERE short_code = $1')) {
        const found = mintedRows.find((m) => m.short_code === Number(params[0]));
        return { rows: found ? [found] : [] };
      }
      if (sql.includes('SELECT request_id FROM public.whatsapp_request_messages WHERE short_code = $1')) {
        const found = mintedRows.find((m) => m.short_code === Number(params[0]));
        return { rows: found ? [{ request_id: found.request_id }] : [] };
      }
      return { rows: [] };
    }
  };

  const reply = await handleIncomingWhatsAppRequestCommand({
    db: fakeDb,
    io: null,
    redis: null,
    storageKey: 'test',
    withSettingsWriteLock: async (_k, fn) => await fn(),
    getSettingsFromStorage: async () => stateStore,
    saveSettingsToStorage: async (_k, st) => ({ version: 2, state: st }),
    senderPhone: '201012345678',
    message: 'طلبات'
  });

  assert.equal(mintedRows.length, 16, 'Auto-Mint must assign short_codes to ALL 16 old/pending requests');
  assert.ok(reply.includes('16 طلب'), 'Reply footer chunk must indicate all 16 pending requests');
  assert.ok(reply.includes('#2016'), 'Final chunk must contain the 16th auto-minted code');

  const detailedReply = await handleIncomingWhatsAppRequestCommand({
    db: fakeDb,
    io: null,
    redis: null,
    storageKey: 'test',
    withSettingsWriteLock: async (_k, fn) => await fn(),
    getSettingsFromStorage: async () => stateStore,
    saveSettingsToStorage: async (_k, st) => ({ version: 2, state: st }),
    senderPhone: '201012345678',
    senderLid: '219468919754781',
    senderJid: '219468919754781@lid',
    message: 'طلبات',
    returnDetailed: true
  });
  assert.equal(detailedReply.replies.length, 2, '16 pending requests with CHUNK_SIZE=12 should produce 2 ordered chunks in replies');
  assert.ok(detailedReply.replies[0].includes('جزء 1/2'), 'First chunk should be part 1/2');
  assert.ok(detailedReply.replies[1].includes('جزء 2/2'), 'Second chunk should be part 2/2');

  const detailsReply = await handleIncomingWhatsAppRequestCommand({
    db: fakeDb,
    io: null,
    redis: null,
    storageKey: 'test',
    withSettingsWriteLock: async (_k, fn) => await fn(),
    getSettingsFromStorage: async () => stateStore,
    saveSettingsToStorage: async (_k, st) => ({ version: 3, state: st }),
    senderPhone: '201012345678',
    message: 'تفاصيل #2001'
  });
  assert.ok(detailsReply.includes('موظف 1'), 'Details command should render full request summary');

  const editReply = await handleIncomingWhatsAppRequestCommand({
    db: fakeDb,
    io: null,
    redis: null,
    storageKey: 'test',
    withSettingsWriteLock: async (_k, fn) => await fn(),
    getSettingsFromStorage: async () => stateStore,
    saveSettingsToStorage: async (_k, st) => ({ version: 4, state: st }),
    senderPhone: '201012345678',
    message: 'تعديل #2001 2.5 س'
  });
  assert.ok(editReply.includes('2.5'), 'Should confirm adjusted overtime hours');
  assert.equal(stateStore.requests[0].status, 'approved');
  assert.equal(stateStore.requests[0].overtimeHours, 2.5);
  assert.equal(stateStore.shifts[0].overtimeStatus, 'approved');
  assert.equal(stateStore.shifts[0].overtimeHours, 2.5);
});

await test('5. Biometric attendance templates include {employee_code}, auto-upgrade old defaults, and keep custom edits', () => {
  for (const key of ['admin_check_in', 'admin_check_out', 'admin_break_start', 'admin_break_end', 'employee_check_in', 'employee_check_out', 'open_shift_15h_warning']) {
    assert.ok(DEFAULT_ATTENDANCE_TEMPLATES[key].includes('{employee_code}'), `${key} default template must contain {employee_code}`);
  }

  const oldUntouchedAdminCheckIn = `🔔 *إشعار تسجيل حضور لحظي* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`;

  const upgraded = resolveBiometricTemplateWithUpgrade({ admin_check_in: oldUntouchedAdminCheckIn }, 'admin_check_in');
  assert.ok(upgraded.includes('{employee_code}'), 'Untouched legacy template must upgrade automatically to include {employee_code}');

  const customTemplate = 'بصمة مخصصة: {اسم_الموظف} (كود {كود_الموظف}) الساعة {الوقت}';
  const preserved = resolveBiometricTemplateWithUpgrade({ admin_check_in: customTemplate }, 'admin_check_in');
  assert.equal(preserved, customTemplate, 'Customized template must stay untouched');

  const formatted = formatAttendanceAlert(preserved, {
    اسم_الموظف: 'مروان محمود',
    كود_الموظف: '1146',
    الوقت: '21:14'
  });
  assert.equal(formatted, 'بصمة مخصصة: مروان محمود (كود 1146) الساعة 21:14');
});

await test('6. smartMergeStates preserves newer biometricWhatsAppAlerts templates without rebound', () => {
  const merged = smartMergeStates(
    {
      orgSettings: {
        biometricWhatsAppAlerts: {
          configRevision: 5,
          updatedAt: '2026-11-27T08:00:00.000Z',
          recipientPhones: ['201055555555'],
          templates: { admin_check_in: 'قالب مخصص محدث {employee_code}' }
        }
      }
    },
    {
      orgSettings: {
        biometricWhatsAppAlerts: {
          configRevision: 2,
          updatedAt: '2026-11-26T08:00:00.000Z',
          recipientPhones: ['201055555555'],
          templates: { admin_check_in: 'قالب قديم' }
        }
      }
    }
  );
  assert.equal(merged.orgSettings.biometricWhatsAppAlerts.configRevision, 5);
  assert.equal(merged.orgSettings.biometricWhatsAppAlerts.templates.admin_check_in, 'قالب مخصص محدث {employee_code}');
});

await test('7. Parity Audit & Safe Cleanup matches Admin unified collector (24 vs 46 root causes)', async () => {
  let store = {
    adminHiddenRequestIds: ['req_hidden_1'],
    _deletedIds: ['req_deleted_1'],
    shifts: [
      { id: 'sh_appr_1', employeeId: 'e1', date: '2026-11-15', timeIn: '09:00', adminApproved: true }
    ],
    requests: [
      // 1 genuine pending
      { id: 'req_real_pending', type: 'overtime', employeeId: 'e1', employeeName: 'مروان', date: '2026-11-12', hours: 1.53, status: 'pending' },
      // 2 biometric_verification whose shift is already approved
      { id: 'req_bio_sh', type: 'biometric_verification', targetAction: 'shift_start', shiftId: 'sh_appr_1', employeeId: 'e1', employeeName: 'مروان', date: '2026-11-15', status: 'pending' },
      // 3 rejected_photo
      { id: 'req_bio_rej', type: 'biometric_verification', employeeId: 'e2', employeeName: 'بلال', date: '2026-11-14', status: 'rejected_photo' },
      // 4 hidden from admin
      { id: 'req_hidden_1', type: 'leave', employeeId: 'e1', employeeName: 'أحمد', date: '2026-11-10', status: 'pending' },
      // 5 system auto late penalty
      { id: 'req_late_inc_99', type: 'late_penalty', subType: 'lateness', source: 'system', employeeId: 'e1', date: '2026-11-11', status: 'pending' },
      // 6 stale pending duplicate of approved loan
      { id: 'req_loan_dup', type: 'loan', employeeId: 'e1', employeeName: 'مروان', amount: 500, date: '2026-11-13', status: 'pending' },
      // 7 approved leave whose copy in leaveRequests is stale pending
      { id: 'req_leave_decided', type: 'leave', leaveType: 'annual', employeeId: 'e1', date: '2026-11-16', status: 'approved', adminApproved: true }
    ],
    leaveRequests: [
      { id: 'leave_req_leave_decided', type: 'leave', leaveType: 'annual', employeeId: 'e1', date: '2026-11-16', status: 'pending' }
    ],
    loans: [
      { id: 'loan_req_loan_dup', requestId: 'req_loan_dup', employeeId: 'e1', amount: 500, status: 'approved', adminApproved: true }
    ],
    resignationRequests: [
      { id: 'res_1', type: 'resignation', employeeId: 'e3', employeeName: 'موظف مستقيل', status: 'pending' }
    ],
    shiftSwaps: [],
    permissionRequests: [],
    lateIncidents: [],
    adjustments: []
  };

  const clientUnified = collectUnifiedRequests(store, { authRole: 'admin', includeAdminHidden: false });
  const serverUnified = collectUnifiedServerPendingRequests(store);
  assert.equal(clientUnified.pendingRequests.length, 1, 'Client should see only 1 genuine pending request');
  assert.equal(serverUnified.length, 1, 'Server unified collector must match client exactly (1)');
  assert.equal(serverUnified[0].id, 'req_real_pending');

  const dryAudit = await runWhatsAppRequestsParityAudit({
    db: null,
    io: null,
    redis: null,
    storageKey: 'k',
    withSettingsWriteLock: async (_k, fn) => fn(),
    getSettingsFromStorage: async () => structuredClone(store),
    saveSettingsToStorage: async (_k, next) => { store = structuredClone(next); return { version: 2 }; },
    applyCleanup: false
  });
  assert.equal(dryAudit.summary.unifiedPendingCount, 1);
  assert.equal(dryAudit.summary.discrepancyCount, 7);

  const cleanRes = await runWhatsAppRequestsParityAudit({
    db: null,
    io: null,
    redis: null,
    storageKey: 'k',
    withSettingsWriteLock: async (_k, fn) => fn(),
    getSettingsFromStorage: async () => structuredClone(store),
    saveSettingsToStorage: async (_k, next) => { store = structuredClone(next); return { version: 3 }; },
    applyCleanup: true
  });
  assert.equal(cleanRes.success, true);
  assert.equal(cleanRes.cleanup.postUnifiedCount, 1);
  assert.ok(cleanRes.cleanup.reconciledArrays >= 3, 'Should reconcile stale biometric, loan, and leave duplicates');
  assert.equal(store.requests.find((r) => r.id === 'req_real_pending')?.status, 'pending', 'Genuine pending request must stay intact');
});

console.log(`\n🎉 WhatsApp & Biometric Templates Test Suite Finished: ${passed} passed.`);
