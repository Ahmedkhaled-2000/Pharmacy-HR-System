import assert from 'node:assert/strict';
import {
  buildEnrichedActiveShiftEntry,
  mergeAuthoritativeActiveShiftsForSlice,
  buildLiveAttendanceSnapshot,
  detectStaleOrDuplicatePunchReplay
} from '../server/live-attendance-helpers.js';
import { parseJsonAndCommitETag } from '../src/utils/apiClient.js';
import {
  applySafeEntityShiftChange,
  mergeLiveAttendanceIntoState
} from '../src/utils/stateMerger.js';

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

await runCase('1. parseJsonAndCommitETag does NOT commit ETag and clears prior ETag when JSON stream aborts', async () => {
  const etagMap = new Map();
  const cleanUrl = 'https://example.test/api/settings?key=pharmacy-tracker-data';
  etagMap.set(cleanUrl, '"v1758465_old"');

  const abortedResponse = {
    headers: { get: (h) => (h.toLowerCase() === 'etag' ? '"v1758497_new"' : null) },
    json: async () => {
      throw new SyntaxError('Unexpected end of JSON input');
    }
  };

  await assert.rejects(
    () => parseJsonAndCommitETag({ response: abortedResponse, cleanUrl, useETag: true, etagMap }),
    /Unexpected end of JSON input/
  );
  assert.equal(etagMap.has(cleanUrl), false, 'aborted response must clear stale ETag so next poll does not get false 304');
});

await runCase('2. parseJsonAndCommitETag commits ETag ONLY after full JSON succeeds', async () => {
  const etagMap = new Map();
  const cleanUrl = 'https://example.test/api/settings?key=pharmacy-tracker-data';
  const okResponse = {
    headers: { get: (h) => (h.toLowerCase() === 'etag' ? '"v1758498_ok"' : null) },
    json: async () => ({ success: true, value: { activeShifts: {} } })
  };

  const parsed = await parseJsonAndCommitETag({ response: okResponse, cleanUrl, useETag: true, etagMap });
  assert.equal(parsed.success, true);
  assert.equal(etagMap.get(cleanUrl), '"v1758498_ok"');
});

await runCase('3. mergeAuthoritativeActiveShiftsForSlice preserves Nada (119) & Marwan (1146) when stale client saves slice', async () => {
  const today = '2026-12-01';
  const employeesList = [
    { id: 'emp_1789240567148', code: '112', name: 'محمد الحضري' },
    { id: 'emp_1789243330471', code: '119', name: 'ندى اشرف' },
    { id: 'emp_1789320128545_iz83s', code: '1146', name: 'مروان محمود' },
    { id: 'emp_1789240708342', code: '113', name: 'بلال صبحي' }
  ];

  const serverActive = {
    '112': { shiftId: 's_112', branchId: 'b_wh', date: today, timeIn: '10:59', startEpoch: 1000, updatedAt: 1000 },
    '119': { shiftId: 's_119', branchId: 'b_wh', date: today, timeIn: '11:49', startEpoch: 2000, updatedAt: 2000 },
    '1146': { shiftId: 's_1146', branchId: 'b_wh', date: today, timeIn: '12:11', startEpoch: 3000, updatedAt: 3000 },
    '113': { shiftId: 's_113', branchId: 'b_med', date: today, timeIn: '07:54', startEpoch: 500, updatedAt: 500 }
  };

  // جهاز قديم (من 11:00 ص) أرسل فقط 112 بدون 119 أو 1146، مع إغلاق فعلي لـ 113 في shifts
  const staleIncomingActive = {
    '112': { shiftId: 's_112', branchId: 'b_wh', date: today, timeIn: '10:59', startEpoch: 1000, updatedAt: 1000 }
  };
  const mergedShifts = [
    { id: 's_113', employeeId: 'emp_1789240708342', employeeCode: '113', branchId: 'b_med', date: today, timeIn: '07:54', timeOut: '13:39', status: 'completed', isLiveActive: false }
  ];

  const res = mergeAuthoritativeActiveShiftsForSlice({
    existingActiveShifts: serverActive,
    incomingActiveShifts: staleIncomingActive,
    mergedShifts,
    endedEmpIds: ['113'],
    employeesList,
    isExplicitShiftEndOperation: false,
    today,
    nowTime: '13:45'
  });

  assert.ok(res.activeShifts['112'], '112 must remain');
  assert.ok(res.activeShifts['119'], '119 (Nada) must be preserved');
  assert.ok(res.activeShifts['1146'], '1146 (Marwan) must be preserved');
  assert.equal(res.activeShifts['113'], undefined, '113 (closed & ended) must NOT resurrect');
  assert.equal(res.preservedCount, 2);
});

await runCase('4. applySafeEntityShiftChange blocks blind overwrite of activeShifts & shifts on entityId=all socket broadcast', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const nowEpoch = Date.now();
  const localState = {
    _deletedIds: [],
    _endedShiftEmpIds: [],
    activeShifts: {
      '112': { shiftId: 's_112', employeeId: 'emp_112', employeeCode: '112', branchId: 'b_wh', date: today, timeIn: '10:59', startEpoch: nowEpoch - 7200000, updatedAt: nowEpoch - 7200000 },
      '119': { shiftId: 's_119', employeeId: 'emp_119', employeeCode: '119', branchId: 'b_wh', date: today, timeIn: '11:49', startEpoch: nowEpoch - 3600000, updatedAt: nowEpoch - 3600000 },
      '1146': { shiftId: 's_1146', employeeId: 'emp_1146', employeeCode: '1146', branchId: 'b_wh', date: today, timeIn: '12:11', startEpoch: nowEpoch - 1800000, updatedAt: nowEpoch - 1800000 }
    },
    shifts: [
      { id: 's_112', employeeId: 'emp_112', date: today, timeIn: '10:59', isLiveActive: true, status: 'active' },
      { id: 's_119', employeeId: 'emp_119', date: today, timeIn: '11:49', isLiveActive: true, status: 'active' },
      { id: 's_1146', employeeId: 'emp_1146', date: today, timeIn: '12:11', isLiveActive: true, status: 'active' }
    ]
  };

  // وصول بث Socket من عميل قديم فيه 112 فقط
  const afterActiveSocket = applySafeEntityShiftChange(localState, {
    entityType: 'activeShifts',
    entityId: 'all',
    data: {
      '112': localState.activeShifts['112']
    },
    action: 'update'
  });

  assert.ok(afterActiveSocket.activeShifts['119'], 'Socket entity:changed must preserve local activeShift for 119');
  assert.ok(afterActiveSocket.activeShifts['1146'], 'Socket entity:changed must preserve local activeShift for 1146');

  const afterShiftsSocket = applySafeEntityShiftChange(afterActiveSocket, {
    entityType: 'shifts',
    entityId: 'all',
    data: [localState.shifts[0]],
    action: 'update'
  });

  const ids = new Set(afterShiftsSocket.shifts.map(s => s.id));
  assert.ok(ids.has('s_119') && ids.has('s_1146'), 'Socket shifts:all merge must preserve open recent shifts');
});

await runCase('5. buildLiveAttendanceSnapshot + mergeLiveAttendanceIntoState refreshes stale client with Nada & Marwan immediately', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const nowEpoch = Date.now();

  const enriched119 = buildEnrichedActiveShiftEntry({
    employeeId: 'emp_1789243330471',
    empObj: { id: 'emp_1789243330471', code: '119', name: 'ندى اشرف' },
    branchId: 'branch_1789240173448',
    branchName: 'عماد القيم - المخزن',
    date: today,
    time: '11:49',
    nowEpoch
  });
  assert.equal(enriched119.branchName, 'عماد القيم - المخزن');
  assert.equal(enriched119.employeeCode, '119');

  const fullServerData = {
    activeShifts: {
      '112': { shiftId: 's_112', employeeId: 'emp_112', employeeCode: '112', branchId: 'branch_1789240173448', date: today, timeIn: '10:59', startEpoch: nowEpoch - 5000000, updatedAt: nowEpoch - 5000000 },
      '119': enriched119,
      '1146': buildEnrichedActiveShiftEntry({
        employeeId: 'emp_1789320128545_iz83s',
        empObj: { id: 'emp_1789320128545_iz83s', code: '1146', name: 'مروان محمود' },
        branchId: 'branch_1789240173448',
        branchName: 'عماد القيم - المخزن',
        date: today,
        time: '12:11',
        nowEpoch
      })
    },
    shifts: [
      { id: 'old_oct_shift', employeeId: 'emp_102', date: '2026-10-25', timeIn: '09:00', timeOut: '17:00', status: 'completed' },
      { id: enriched119.shiftId, employeeId: 'emp_1789243330471', employeeCode: '119', branchId: 'branch_1789240173448', date: today, timeIn: '11:49', isLiveActive: true, status: 'active' }
    ],
    lateIncidents: [
      { id: 'late_old', date: '2026-10-25', lateMinutes: 15 },
      { id: `late_119_${today}`, employeeId: 'emp_1789243330471', date: today, lateMinutes: 49, status: 'approved' }
    ]
  };

  const liveSnap = buildLiveAttendanceSnapshot({
    stateData: fullServerData,
    targetDate: today,
    version: 1758500,
    updatedAt: new Date().toISOString()
  });

  assert.equal(liveSnap.todayShifts.length, 1, 'historical shifts excluded from compact live feed');
  assert.equal(liveSnap.todayLateIncidents.length, 1, 'historical late incidents excluded from compact live feed');

  // عميل متجمد على حالة 11:00 ص
  const staleClientState = {
    employees: [{ id: 'emp_1789243330471', code: '119' }],
    activeShifts: {
      '112': fullServerData.activeShifts['112']
    },
    shifts: [
      { id: 'old_oct_shift', employeeId: 'emp_102', date: '2026-10-25', timeIn: '09:00', timeOut: '17:00', status: 'completed' }
    ],
    lateIncidents: [],
    _deletedIds: [],
    _endedShiftEmpIds: []
  };

  const merged = mergeLiveAttendanceIntoState(staleClientState, liveSnap);
  assert.ok(merged.activeShifts['119'], 'stale client must immediately get 119');
  assert.ok(merged.activeShifts['1146'], 'stale client must immediately get 1146');
  assert.ok(merged.shifts.some(s => s.id === 'old_oct_shift'), 'historical shifts must stay intact');
  assert.ok(merged.shifts.some(s => s.id === enriched119.shiftId), 'today live shift must be merged');
  assert.ok(merged.lateIncidents.some(l => l.id === `late_119_${today}`), 'today late incident must be merged');
});

await runCase('6. detectStaleOrDuplicatePunchReplay catches offline replay from yesterday without overwriting active shift', async () => {
  const calcDiff = (d1, t1, d2, t2) => {
    const dt1 = new Date(`${d1}T${t1}:00`);
    const dt2 = new Date(`${d2}T${t2}:00`);
    return (dt2.getTime() - dt1.getTime()) / 60000;
  };
  const possibleKeys = new Set(['1146', 'emp_1789320128545_iz83s']);
  const todayOpen = {
    shiftId: 'shift_marwan_today',
    employeeId: 'emp_1789320128545_iz83s',
    employeeCode: '1146',
    date: '2026-12-01',
    timeIn: '12:11'
  };
  const completedYesterday = {
    id: 'shift_marwan_yesterday',
    employeeId: 'emp_1789320128545_iz83s',
    employeeCode: '1146',
    date: '2026-11-30',
    timeIn: '12:12',
    timeOut: '18:13',
    status: 'completed'
  };

  // أ: إعادة إرسال 2026-11-30 12:12 أثناء وجود وردية نشطة اليوم 2026-12-01 12:11
  const resActive = detectStaleOrDuplicatePunchReplay({
    currentShifts: [completedYesterday],
    possibleKeys,
    targetDate: '2026-11-30',
    targetTime: '12:12',
    candidateOpen: todayOpen,
    actionType: 'check_in',
    calculateMinutesDiff: calcDiff
  });
  assert.equal(resActive.isReplay, true);
  assert.equal(resActive.reason, 'older_than_active_shift');

  // ب: حتى بعد إغلاق وردية اليوم (candidateOpen = null)، تمنع الوردية المكتملة أمس الإعادة المكررة
  const resHistory = detectStaleOrDuplicatePunchReplay({
    currentShifts: [completedYesterday],
    possibleKeys,
    targetDate: '2026-11-30',
    targetTime: '12:12',
    candidateOpen: null,
    actionType: 'check_in',
    calculateMinutesDiff: calcDiff
  });
  assert.equal(resHistory.isReplay, true);
  assert.equal(resHistory.reason, 'duplicate_historical_punch');

  // ج: بصمة جديدة شرعية اليوم 2026-12-01 12:15 (أو انصراف اليوم 18:00) تمر بشكل طبيعي
  const resLegitCheckout = detectStaleOrDuplicatePunchReplay({
    currentShifts: [completedYesterday],
    possibleKeys,
    targetDate: '2026-12-01',
    targetTime: '18:00',
    candidateOpen: todayOpen,
    actionType: 'check_out',
    calculateMinutesDiff: calcDiff
  });
  assert.equal(resLegitCheckout.isReplay, false);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
