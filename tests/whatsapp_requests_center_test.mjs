import assert from 'node:assert/strict';
import {
  REQUEST_TYPE_GROUPS,
  ALL_REQUEST_TYPE_KEYS,
  normalizeWhatsAppRequestTypeKey,
  getDefaultWhatsAppRequestsConfig,
  buildSampleRequestByType,
  renderRequestWhatsAppPreview
} from '../src/utils/whatsappRequestTemplates.js';
import { smartMergeStates } from '../src/utils/stateMerger.js';
import {
  normalizeServerRequestTypeKey,
  normalizeServerWhatsAppRequestsConfig
} from '../server/request-whatsapp-templates.js';
import {
  serverIsBranchWithoutManager,
  serverIsDualApprovalRequest,
  pickAuthoritativeWhatsAppRequestsConfig,
  handleIncomingWhatsAppRequestCommand
} from '../server/request-whatsapp-notifier.js';
import { executeServerRequestDecision } from '../server/request-decision-executor.js';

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

await test('1. All request types taxonomy & alias normalization (client & server parity)', () => {
  assert.equal(REQUEST_TYPE_GROUPS.length, 8);
  assert.ok(ALL_REQUEST_TYPE_KEYS.length >= 35, 'Should cover all request types');

  const pairs = [
    [{ type: 'leave_request', leaveType: 'annual' }, 'annual_leave'],
    [{ type: 'advance' }, 'loan'],
    [{ type: 'credit_medicine' }, 'meds'],
    [{ type: 'shift_swap' }, 'swap'],
    [{ type: 'extra_hours' }, 'overtime'],
    [{ type: 'break_forgotten' }, 'forgotten_break'],
    [{ type: 'objection' }, 'penalty_objection'],
    [{ type: 'resignation_request' }, 'resignation'],
    [{ type: 'emergency_cover' }, 'emergency_cover'],
    [{ type: 'tظلم_غير_معروف' }, 'general']
  ];

  for (const [input, expected] of pairs) {
    assert.equal(normalizeWhatsAppRequestTypeKey(input), expected);
    assert.equal(normalizeServerRequestTypeKey(input), expected);
  }
});

await test('2. Anti-rebound: deleting or editing recipient numbers never reverts in server picker or smartMergeStates', () => {
  const rev1 = {
    enabled: true,
    configRevision: 2,
    updatedAt: '2026-11-26T10:00:00.000Z',
    recipients: [
      { id: 'r1', phone: '201011111111', label: 'المالك', role: 'owner', canDecide: true, enabled: true },
      { id: 'r2', phone: '201022222222', label: 'المدير العام', role: 'gm', canDecide: true, enabled: true }
    ]
  };
  // User deletes r2 and edits r1 label (revision bumps to 3)
  const rev2 = {
    enabled: true,
    configRevision: 3,
    updatedAt: '2026-11-26T10:01:00.000Z',
    recipients: [
      { id: 'r1', phone: '201011111111', label: 'د. سيف (المالك)', role: 'owner', canDecide: true, enabled: true }
    ]
  };
  // User deletes ALL numbers (revision bumps to 4)
  const rev3Empty = {
    enabled: true,
    configRevision: 4,
    updatedAt: '2026-11-26T10:02:00.000Z',
    recipients: []
  };

  const serverChosen1 = pickAuthoritativeWhatsAppRequestsConfig(rev1, rev2);
  assert.equal(serverChosen1.recipients.length, 1);
  assert.equal(serverChosen1.recipients[0].label, 'د. سيف (المالك)');

  const serverChosen2 = pickAuthoritativeWhatsAppRequestsConfig(rev2, rev3Empty);
  assert.equal(serverChosen2.recipients.length, 0, 'Empty recipients list after delete must NOT rebound');

  const merged = smartMergeStates(
    { orgSettings: { whatsappRequestsConfig: rev3Empty } },
    { orgSettings: { whatsappRequestsConfig: rev1 } }
  );
  assert.equal(merged.orgSettings.whatsappRequestsConfig.recipients.length, 0, 'smartMergeStates must respect deletion');
  assert.equal(merged.orgSettings.whatsappRequestsConfig.configRevision, 4);

  const normalizedSrv = normalizeServerWhatsAppRequestsConfig(rev2);
  assert.equal(normalizedSrv.recipients.length, 1);
});

await test('3. Branch without manager bypasses branch wait and dispatches immediately', () => {
  const settings = {
    branches: [
      { id: 'BR_NO_MGR', name: 'فرع بدون مدير', managerId: '' },
      { id: 'BR_WITH_MGR', name: 'فرع بمدير', managerId: 'emp_mgr_1' }
    ],
    employees: [
      { id: 'emp_mgr_1', name: 'د. كريم', jobTitle: 'مدير فرع', branchId: 'BR_WITH_MGR', isBranchManager: true },
      { id: 'emp_1', name: 'د. سارة', jobTitle: 'صيدلي', branchId: 'BR_NO_MGR' }
    ]
  };

  assert.equal(serverIsBranchWithoutManager('BR_NO_MGR', settings), true);
  assert.equal(serverIsBranchWithoutManager('BR_WITH_MGR', settings), false);
  assert.equal(serverIsDualApprovalRequest({ type: 'leave', employeeId: 'emp_1' }, settings), true);
  assert.equal(serverIsDualApprovalRequest({ type: 'leave', employeeId: 'emp_mgr_1' }, settings), false);
});

await test('4. Live template rendering replaces all variables cleanly across request types', () => {
  const cfg = getDefaultWhatsAppRequestsConfig();
  for (const key of ['leave', 'loan', 'swap', 'penalty_objection', 'resignation', 'expense']) {
    const sample = buildSampleRequestByType(key, [{ id: 'e1', name: 'د. محمد', code: '201', branchId: 'b1' }], [{ id: 'b1', name: 'فرع النصر' }]);
    const rendered = renderRequestWhatsAppPreview({
      templateText: cfg.templates.default,
      sampleRequest: sample,
      orgSettings: { orgName: 'صيدليات الأمل' },
      interactiveControl: cfg.interactiveControl,
      systemOrigin: 'https://pharmasystem.net'
    });
    assert.ok(!/\{[^{}]+\}/.test(rendered), `Unreplaced template token found for ${key}: ${rendered}`);
    assert.ok(rendered.includes('#1042'), `Missing shortCode for ${key}`);
    assert.ok(rendered.includes('https://pharmasystem.net/api/wa-action/view/a/'), `Missing approve link for ${key}`);
  }
});

await test('5. Server atomic executor: loan inline override, idempotent race guard, and leave/objection side-effects', async () => {
  let storedState = {
    orgSettings: { whatsappAutoNotifyOnDecision: false },
    employees: [{ id: 'emp_10', code: '10', name: 'د. علي', branchId: 'b1', annualLeaveBalance: 21 }],
    branches: [{ id: 'b1', name: 'فرع 1' }],
    requests: [
      { id: 'req_loan_1', type: 'loan', employeeId: 'emp_10', employeeCode: '10', employeeName: 'د. علي', amount: 1000, totalAmount: 1000, status: 'pending', adminApproved: false },
      { id: 'req_leave_1', type: 'annual_leave', employeeId: 'emp_10', employeeCode: '10', employeeName: 'د. علي', startDate: '2026-11-27', endDate: '2026-11-28', daysCount: 2, status: 'pending', adminApproved: false },
      { id: 'req_obj_1', type: 'penalty_objection', penaltyId: 'inc_1', employeeId: 'emp_10', date: '2026-11-20', status: 'pending', adminApproved: false }
    ],
    loans: [],
    leaveRequests: [],
    leaveHistory: [],
    lateIncidents: [{ id: 'inc_1', employeeId: 'emp_10', date: '2026-11-20', status: 'active', penaltyAmount: 150 }],
    adjustments: [{ id: 'adj_inc_1', employeeId: 'emp_10', date: '2026-11-20', type: 'penalty', amount: 150 }],
    shifts: [],
    notifications: []
  };

  const withSettingsWriteLock = async (_k, fn) => fn();
  const getSettingsFromStorage = async () => structuredClone(storedState);
  const saveSettingsToStorage = async (_k, next) => { storedState = structuredClone(next); return { version: 2 }; };
  const emitted = [];
  const io = { emit: (ev, payload) => emitted.push({ ev, payload }) };

  // A. Approve loan with inline amount override (600 instead of 1000)
  const loanRes = await executeServerRequestDecision({
    db: null, io, redis: null, storageKey: 'k',
    withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage,
    requestId: 'req_loan_1',
    decision: 'approve',
    overrides: { amount: 600 },
    actor: { name: 'د. سيف (واتساب)', role: 'owner', phone: '201011111111', via: 'wa_quote_reply' }
  });

  assert.equal(loanRes.success, true);
  assert.equal(loanRes.alreadyDecided, false);
  assert.equal(storedState.loans.length, 1);
  assert.equal(storedState.loans[0].amount, 600);
  assert.equal(storedState.requests[0].originalAmount, 1000);
  assert.equal(storedState.requests[0].adminModified, true);
  assert.equal(storedState.requests[0].decidedVia, 'wa_quote_reply');
  assert.ok(emitted.some((e) => e.ev === 'request:updated'));

  // B. Second owner tries to reject already-approved loan -> Multi-Owner Race Guard catches it!
  const raceRes = await executeServerRequestDecision({
    db: null, io, redis: null, storageKey: 'k',
    withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage,
    requestId: 'req_loan_1',
    decision: 'reject',
    actor: { name: 'مدير آخر', role: 'gm', phone: '201022222222', via: 'wa_short_code' }
  });
  assert.equal(raceRes.alreadyDecided, true);
  assert.equal(raceRes.existingStatus, 'approved');
  assert.equal(storedState.requests[0].status, 'approved');

  // C. Approve leave -> leaveRequests + leaveHistory updated
  const leaveRes = await executeServerRequestDecision({
    db: null, io, redis: null, storageKey: 'k',
    withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage,
    requestId: 'req_leave_1',
    decision: 'approve',
    actor: { name: 'د. سيف (واتساب)', role: 'owner', phone: '201011111111', via: 'wa_magic_link' }
  });
  assert.equal(leaveRes.success, true);
  assert.equal(storedState.leaveRequests.length, 1);
  assert.equal(storedState.leaveHistory.length, 1);

  // D. Approve penalty_objection -> waives lateIncidents and deletes adjustment
  const objRes = await executeServerRequestDecision({
    db: null, io, redis: null, storageKey: 'k',
    withSettingsWriteLock, getSettingsFromStorage, saveSettingsToStorage,
    requestId: 'req_obj_1',
    decision: 'approve',
    actor: { name: 'د. سيف (واتساب)', role: 'owner', phone: '201011111111', via: 'wa_quote_reply' }
  });
  assert.equal(objRes.success, true);
  assert.equal(storedState.lateIncidents[0].status, 'cancelled');
  assert.equal(storedState.lateIncidents[0].waived, true);
  assert.equal(storedState.adjustments.length, 0);
});

await test('6. Inbound WhatsApp commands: unauthorized drop, viewer denial, !طلبات query, and quote-reply decision', async () => {
  let stateRef = {
    orgSettings: {
      whatsappAutoNotifyOnDecision: false,
      whatsappRequestsConfig: {
        enabled: true,
        configRevision: 5,
        recipients: [
          { id: 'r1', phone: '201099998888', label: 'المالك', role: 'owner', canDecide: true, enabled: true },
          { id: 'r2', phone: '201077776666', label: 'سكرتارية', role: 'viewer', canDecide: false, enabled: true }
        ]
      }
    },
    employees: [{ id: 'e1', code: '1', name: 'د. كريم' }],
    requests: [
      { id: 'req_perm_55', type: 'permission', employeeId: 'e1', employeeName: 'د. كريم', date: '2026-11-26', status: 'pending', adminApproved: false }
    ],
    permissionRequests: [],
    shifts: [],
    notifications: []
  };

  const mockDb = {
    query: async (sql, params) => {
      if (sql.includes('FROM public.outstock_settings')) return { rows: [] };
      if (sql.includes('FROM public.whatsapp_request_messages') && sql.includes('MAX(short_code)')) {
        return { rows: [{ request_id: 'req_perm_55', short_code: 1088 }] };
      }
      if (sql.includes('FROM public.whatsapp_request_messages') && sql.includes('wa_message_id = $1')) {
        if (params[0] === 'WAM_QUOTE_99') {
          return { rows: [{ id: 1, short_code: 1088, request_id: 'req_perm_55', recipient_phone: '201099998888' }] };
        }
        return { rows: [] };
      }
      return { rows: [] };
    }
  };

  const common = {
    db: mockDb,
    io: { emit: () => {} },
    redis: null,
    storageKey: 'k',
    withSettingsWriteLock: async (_k, fn) => fn(),
    getSettingsFromStorage: async () => structuredClone(stateRef),
    saveSettingsToStorage: async (_k, next) => { stateRef = structuredClone(next); return { version: 2 }; }
  };

  // Unauthorized sender -> silent null
  const unauthReply = await handleIncomingWhatsAppRequestCommand({
    ...common, senderPhone: '201500000000', message: 'قبول #1088'
  });
  assert.equal(unauthReply, null);

  // Viewer without decision permission -> denial notice
  const viewerReply = await handleIncomingWhatsAppRequestCommand({
    ...common, senderPhone: '201077776666', quotedMessageId: 'WAM_QUOTE_99', message: 'قبول'
  });
  assert.ok(viewerReply && viewerReply.includes('للمتابعة والاطلاع فقط'));

  // !طلبات query -> lists pending request with #1088
  const listReply = await handleIncomingWhatsAppRequestCommand({
    ...common, senderPhone: '201099998888', message: '!طلبات'
  });
  assert.ok(listReply && listReply.includes('#1088') && listReply.includes('د. كريم'));

  // Authorized owner quote-reply -> approves req_perm_55
  const approveReply = await handleIncomingWhatsAppRequestCommand({
    ...common, senderPhone: '201099998888', quotedMessageId: 'WAM_QUOTE_99', message: 'موافق'
  });
  assert.ok(approveReply && approveReply.includes('تم اعتماد وتنفيذ الطلب بنجاح'));
  assert.equal(stateRef.requests[0].status, 'approved');
  assert.equal(stateRef.requests[0].decidedVia, 'wa_quote_reply');
});

if (process.exitCode === 1) {
  console.error('❌ Some tests failed.');
  process.exit(1);
}
console.log(`\n🎉 ALL ${passed}/6 WHATSAPP REQUESTS CENTER TEST SUITES PASSED!`);
process.exit(0);
