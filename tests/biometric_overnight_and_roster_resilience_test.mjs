import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import {
  parseStoredRawPunchCairo,
  isRawCheckInAlreadyClosed,
  shouldGuardClosedManualShift,
  isPunchDebounced,
  markPunchDebounced,
  clearPunchDebounce,
  getEmployeeScheduledDayDetails,
  resolveOvernightOperationalDate,
  reconcileCheckOutOperationalDateServer,
  evaluateSameDayShiftAnomalies,
  isSafetyValveAutoClosedShift,
  stripSafetyValveNote,
  registerBiometricRoutes
} from '../server/biometric-manager.js';
import { computeSameDayAndCrossBranchMeta } from '../src/utils/attendanceIndexEngine.js';
import { parseEgyptTimeToEpoch, calculatePunchMinutesDiff } from '../server/egypt-time.js';
import { computeActiveShiftAgeHours } from '../server/data-reconciliation-engine.js';
import { mergeAuthoritativeActiveShiftsForSlice } from '../server/live-attendance-helpers.js';

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    console.log(`✅ PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`❌ FAIL: ${name}:`, err);
    failed++;
  }
}

await runCase('1. parseStoredRawPunchCairo avoids double +2h Cairo offset on raw_payload and UTC Date', () => {
  const fromPayload = parseStoredRawPunchCairo({
    punch_time: new Date('2026-12-01T09:34:00.000Z'),
    raw_payload: '1158\t2026-12-01 09:34:00\t255\t1\t0\t0'
  });
  assert.equal(fromPayload.dateStr, '2026-12-01');
  assert.equal(fromPayload.timeStr, '09:34');
  assert.equal(fromPayload.epoch, parseEgyptTimeToEpoch('2026-12-01 09:34:00'));

  const fromUtcDate = parseStoredRawPunchCairo({
    punch_time: new Date('2026-12-01T09:34:00.000Z'),
    raw_payload: ''
  });
  assert.equal(fromUtcDate.dateStr, '2026-12-01');
  assert.equal(fromUtcDate.timeStr, '09:34');

  const fromExplicitOffset = parseStoredRawPunchCairo({
    punch_time: '2026-12-01T09:34:00+02:00',
    raw_payload: ''
  });
  assert.equal(fromExplicitOffset.dateStr, '2026-12-01');
  assert.equal(fromExplicitOffset.timeStr, '09:34');
});

await runCase('2. isRawCheckInAlreadyClosed blocks reviving closed morning 09:34 punch as 23:45 checkout', () => {
  const punch0934Epoch = parseEgyptTimeToEpoch('2026-12-01 09:34:00');
  const currentShifts = [
    {
      id: 'shift_emp_1158_closed',
      employeeId: 'emp_1158',
      employeeCode: '1158',
      date: '2026-12-01',
      actualPunchDate: '2026-12-01',
      timeIn: '00:25',
      timeOut: '09:35',
      status: 'completed',
      isManual: true,
      isLiveActive: false,
      startEpoch: punch0934Epoch
    }
  ];

  assert.equal(
    isRawCheckInAlreadyClosed({
      lastInDateStr: '2026-12-01',
      lastInTime: '09:34',
      lastInEpoch: punch0934Epoch,
      currentShifts,
      possibleEmpKeys: ['emp_1158', '1158']
    }),
    true
  );

  // If shift is genuinely still active/unclosed, allow recovery
  assert.equal(
    isRawCheckInAlreadyClosed({
      lastInDateStr: '2026-12-01',
      lastInTime: '09:34',
      lastInEpoch: punch0934Epoch,
      currentShifts: [{ ...currentShifts[0], timeOut: '', status: 'active', isLiveActive: true }],
      possibleEmpKeys: ['emp_1158', '1158']
    }),
    false
  );
});

await runCase('3. shouldGuardClosedManualShift protects overlapping punches but allows night shift 14.5h later', () => {
  const manualMorning = {
    id: 'punch_manual_1',
    date: '2026-12-02',
    timeIn: '00:00',
    timeOut: '09:20',
    isManual: true,
    status: 'completed'
  };

  assert.equal(
    shouldGuardClosedManualShift({ existingShift: manualMorning, datePart: '2026-12-02', timePart: '23:52' }),
    false,
    'Night shift check-in at 23:52 (>14h after 09:20) must NOT be blocked by morning manual shift'
  );

  assert.equal(
    shouldGuardClosedManualShift({ existingShift: manualMorning, datePart: '2026-12-02', timePart: '09:35' }),
    true,
    'Punch 15 mins after manual timeOut must be guarded'
  );

  const manualOvernight = {
    id: 'punch_manual_2',
    date: '2026-12-02',
    timeIn: '22:00',
    timeOut: '06:00',
    timeOutDate: '2026-12-03',
    isManual: true,
    status: 'completed'
  };
  assert.equal(
    shouldGuardClosedManualShift({ existingShift: manualOvernight, datePart: '2026-12-02', timePart: '23:52' }),
    true,
    'Punch inside overnight manual shift window must be guarded'
  );
});

await runCase('4. isPunchDebounced is read-only until markPunchDebounced is explicitly committed', () => {
  const empId = 'emp_debounce_test';
  clearPunchDebounce(empId);
  const t0 = parseEgyptTimeToEpoch('2026-12-02 23:52:43');

  assert.equal(isPunchDebounced(empId, t0, 90000), false);
  // Simulate failed attempt: markPunchDebounced NOT called -> retry at exact same epoch is NOT blocked
  assert.equal(isPunchDebounced(empId, t0, 90000), false);

  // Now commit after success
  markPunchDebounced(empId, t0);
  assert.equal(isPunchDebounced(empId, t0, 90000), true);
  assert.equal(isPunchDebounced(empId, t0 + 95000, 90000), false);
  clearPunchDebounce(empId);
});

await runCase('5. resolveOvernightOperationalDate + getEmployeeScheduledDayDetails support floating, monthly night rosters, leave & secondments', () => {
  const floatingEmp = {
    id: 'emp_float',
    code: '1158',
    branchId: 'b1',
    noMonthlySchedule: true,
    isFloatingStaff: true,
    weeklyRestDays: ['الجمعة']
  };
  const baseState = {
    branches: [{ id: 'b1', name: 'فرع 1' }, { id: 'b2', name: 'فرع 2' }],
    rosters: [],
    requests: [],
    secondments: []
  };

  // Floating employee on Friday (rest) -> Saturday 00:25 stays on Saturday
  const satAfterFri = resolveOvernightOperationalDate({
    empObj: floatingEmp,
    datePart: '2026-11-28',
    timePart: '00:25',
    stateData: baseState,
    currentShifts: []
  });
  assert.equal(satAfterFri.operationalDate, '2026-11-28');
  assert.equal(satAfterFri.isPostMidnightInForYesterday, false);

  // Floating employee on normal weekday -> 00:23 attributes to yesterday
  const tuePostMidnight = resolveOvernightOperationalDate({
    empObj: floatingEmp,
    datePart: '2026-12-01',
    timePart: '00:23',
    stateData: baseState,
    currentShifts: []
  });
  assert.equal(tuePostMidnight.operationalDate, '2026-11-30');
  assert.equal(tuePostMidnight.isPostMidnightInForYesterday, true);

  // Floating employee with approved leave -> isOff: true
  const leaveSched = getEmployeeScheduledDayDetails(floatingEmp, '2026-12-02', {
    ...baseState,
    requests: [{ id: 'lv1', employeeId: 'emp_float', type: 'leave', status: 'approved', startDate: '2026-12-02', endDate: '2026-12-02' }]
  });
  assert.equal(leaveSched.isOff, true);

  // Monthly roster employee: 2026-12-02 starts 23:00, 2026-12-03 starts 00:00
  const rosteredEmp = { id: 'emp_rost', code: '200', branchId: 'b1', noMonthlySchedule: false };
  const rosterState = {
    ...baseState,
    rosters: [{
      id: 'r_dec',
      employeeId: 'emp_rost',
      branchId: 'b2',
      month: '2026-12',
      status: 'approved',
      schedule: {
        '2026-12-02': { type: 'shift', start: '23:00', end: '07:00', hours: 8 },
        '2026-12-03': { type: 'shift', start: '00:00', end: '08:00', hours: 8 }
      }
    }]
  };

  // Arriving at 23:05 on 2026-12-02 at branch b2 belongs to 2026-12-02 (NOT hijacked to 2026-12-03!)
  const lateNightOnDec2 = resolveOvernightOperationalDate({
    empObj: rosteredEmp,
    datePart: '2026-12-02',
    timePart: '23:05',
    stateData: rosterState,
    currentShifts: [],
    targetBranchId: 'b2'
  });
  assert.equal(lateNightOnDec2.operationalDate, '2026-12-02');

  // Arriving early at 23:50 on 2026-12-03 for 2026-12-04 00:00 shift (when 2026-12-03 is off) -> attributes to 2026-12-04
  const rosterEarlyState = {
    ...baseState,
    rosters: [{
      id: 'r_dec2',
      employeeId: 'emp_rost',
      branchId: 'b2',
      month: '2026-12',
      status: 'approved',
      schedule: {
        '2026-12-03': { type: 'off', isOff: true },
        '2026-12-04': { type: 'shift', start: '00:00', end: '08:00', hours: 8 }
      }
    }]
  };
  const earlyNight = resolveOvernightOperationalDate({
    empObj: rosteredEmp,
    datePart: '2026-12-03',
    timePart: '23:50',
    stateData: rosterEarlyState,
    currentShifts: [],
    targetBranchId: 'b2'
  });
  assert.equal(earlyNight.operationalDate, '2026-12-04');
  assert.equal(earlyNight.isEarlyOvernightIn, true);
  assert.ok(calculatePunchMinutesDiff('2026-12-04', '00:00', '2026-12-03', '23:50') < 0, 'Early arrival must yield negative/zero lateness');

  // Explicit no_shift yesterday with work today: post-midnight punch stays today
  const noShiftRosterState = {
    ...baseState,
    rosters: [{
      id: 'r_noshift',
      employeeId: 'emp_rost',
      branchId: 'b1',
      month: '2026-12',
      status: 'approved',
      schedule: {
        '2026-12-02': { type: 'no_shift', isNoShift: true, isOff: false, hours: 0 },
        '2026-12-03': { type: 'shift', start: '08:00', end: '16:00', hours: 8 }
      }
    }]
  };
  const afterNoShift = resolveOvernightOperationalDate({
    empObj: rosteredEmp,
    datePart: '2026-12-03',
    timePart: '01:00',
    stateData: noShiftRosterState,
    currentShifts: [],
    targetBranchId: 'b1'
  });
  assert.equal(afterNoShift.operationalDate, '2026-12-03');
  assert.equal(afterNoShift.isPostMidnightInForYesterday, false);
});

await runCase('6. computeActiveShiftAgeHours & mergeAuthoritativeActiveShiftsForSlice protect post-midnight active shifts', () => {
  const activeEntry = {
    shiftId: 'shift_post_mid',
    employeeId: 'emp_1158',
    employeeCode: '1158',
    branchId: 'b1',
    date: '2026-11-30',
    actualPunchDate: '2026-12-01',
    timeIn: '00:23',
    startEpoch: parseEgyptTimeToEpoch('2026-12-01 00:23:00'),
    updatedAt: parseEgyptTimeToEpoch('2026-12-01 00:23:00')
  };

  const ageHours = computeActiveShiftAgeHours(
    activeEntry,
    '2026-12-01',
    '00:46',
    parseEgyptTimeToEpoch('2026-12-01 00:46:00')
  );
  assert.ok(ageHours < 1 && ageHours > 0.3, `Expected ~0.38h, got ${ageHours}`);

  const merged = mergeAuthoritativeActiveShiftsForSlice({
    existingActiveShifts: { '1158': activeEntry },
    incomingActiveShifts: {},
    mergedShifts: [],
    endedEmpIds: [],
    employeesList: [{ id: 'emp_1158', code: '1158', name: 'كريم' }],
    today: '2026-12-01',
    nowTime: '00:46',
    calculateMinutesDiff: calculatePunchMinutesDiff
  });
  assert.ok(merged.activeShifts['1158'], 'Post-midnight active shift must be preserved by slice merge');
  assert.equal(merged.preservedCount, 1);
});

await runCase('7. End-to-end ADMS /iclock/cdata simulation reproduces Karim 1158 sequence cleanly without TDZ crash or lost check-in', async () => {
  clearPunchDebounce('emp_1158_e2e');
  const app = express();
  app.use(express.text({ type: '*/*' }));

  let state = {
    employees: [{
      id: 'emp_1158_e2e',
      code: '1158',
      name: 'كريم محمد علي حسن',
      branchId: 'b_saeed',
      noMonthlySchedule: true,
      isFloatingStaff: true,
      workHoursPerDay: 8,
      weeklyRestDays: ['الجمعة']
    }],
    branches: [{ id: 'b_saeed', name: 'صيدليه سعيد بكري' }],
    shifts: [{
      id: 'punch_manual_dec2_morning',
      employeeId: 'emp_1158_e2e',
      employeeCode: '1158',
      branchId: 'b_saeed',
      date: '2026-12-02',
      timeIn: '00:00',
      timeOut: '09:20',
      hours: 9.33,
      isManual: true,
      manualPunch: true,
      adminApproved: true,
      status: 'completed'
    }],
    activeShifts: {},
    requests: [],
    notifications: [],
    secondments: [],
    orgSettings: { biometricWhatsAppAlerts: { enabled: false, antiBounceEnabled: true, antiBounceSeconds: 90 } }
  };

  const rawPunches = [];
  const fakeDb = {
    query: async (sql, params = []) => {
      const q = String(sql);
      if (q.includes('FROM public.system_companies')) return { rows: [] };
      if (q.includes('FROM public.biometric_devices')) {
        return { rows: [{ serial_number: 'EUF_TEST', device_name: 'جهاز سعيد', branch_id: 'b_saeed', branch_name: 'صيدليه سعيد بكري', company_id: 'comp_primary_default' }] };
      }
      if (q.includes('FROM public.employee_biometric_profiles')) {
        return { rows: [{ employee_id: 'emp_1158_e2e', device_user_pin: '1158' }] };
      }
      if (q.includes('FROM public.biometric_device_users')) return { rows: [] };
      if (q.includes('FROM public.employee_branch_pins')) return { rows: [] };
      if (q.includes('FROM public.biometric_raw_punches')) return { rows: [] };
      if (q.includes('INSERT INTO public.biometric_raw_punches')) {
        rawPunches.push({
          sn: params[0], pin: params[1], punch_time: params[2], action_type: params[8],
          process_status: q.includes("'DUPLICATE'") ? 'DUPLICATE' : 'PROCESSED'
        });
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const roomStub = { emit: () => {} };
  const fakeIo = { emit: () => {}, to: () => roomStub };

  const origSetTimeout = globalThis.setTimeout;
  const origSetInterval = globalThis.setInterval;
  globalThis.setTimeout = (...args) => { const t = origSetTimeout(...args); t?.unref?.(); return t; };
  globalThis.setInterval = (...args) => { const t = origSetInterval(...args); t?.unref?.(); return t; };
  try {
    registerBiometricRoutes(
      app,
      fakeDb,
      fakeIo,
      null,
      async () => JSON.parse(JSON.stringify(state)),
      async (_k, nextState) => { state = JSON.parse(JSON.stringify(nextState)); }
    );
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.setInterval = origSetInterval;
  }

  const server = app.listen(0);
  const port = server.address().port;
  const postAdms = (bodyText) => new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/iclock/cdata?SN=EUF_TEST&table=ATTLOG',
      method: 'POST',
      agent: false,
      headers: { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(bodyText) }
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('error', reject);
    req.end(bodyText);
  });

  try {
    // 1) Night check-in at 2026-12-02 23:52:43 (after closed 00:00->09:20 manual shift)
    const r1 = await postAdms('1158\t2026-12-02 23:52:43\t255\t1\t0\t0\t0\t0\t0\t0\t5774');
    assert.equal(r1.status, 200);
    assert.equal(r1.text, 'OK: 1');
    assert.ok(state.activeShifts['emp_1158_e2e'], 'Night shift at 23:52 must open activeShift');
    assert.equal(state.activeShifts['emp_1158_e2e'].timeIn, '23:52');

    // 2) Immediate duplicate within 90s -> debounced cleanly
    const rDup = await postAdms('1158\t2026-12-02 23:52:49\t255\t1\t0\t0\t0\t0\t0\t0\t5774');
    assert.equal(rDup.status, 200);

    // 3) Check-out at 2026-12-03 09:12:39 -> closes the 23:52 shift with 9.33 hours!
    const r2 = await postAdms('1158\t2026-12-03 09:12:39\t255\t1\t0\t0\t0\t0\t0\t0\t5780');
    assert.equal(r2.status, 200);
    assert.equal(state.activeShifts['emp_1158_e2e'], undefined, 'Check-out must clear activeShifts');

    const nightShift = state.shifts.find(s => s.timeIn === '23:52');
    assert.ok(nightShift, 'Night shift 23:52 -> 09:12 must exist in shifts');
    assert.equal(nightShift.timeOut, '09:12');
    assert.equal(nightShift.timeOutDate, '2026-12-03');
    assert.equal(nightShift.hours, 9.33);
    assert.equal(nightShift.regularHours, 8);
    assert.equal(nightShift.overtimeHours, 1.33);
    assert.equal(rawPunches[0].action_type, 'check_in');
    assert.equal(rawPunches[1].process_status, 'DUPLICATE');
    assert.equal(rawPunches[2].action_type, 'check_out');
  } finally {
    await new Promise(resolve => server.close(resolve));
    clearPunchDebounce('emp_1158_e2e');
  }
});

await runCase('11. Early overnight check-in at 19:22 after morning shift resolves to 2026-11-28, while regular evening shift stays on same day', () => {
  const empSabry = { id: 'emp_102', code: '102', name: 'صبري', branchId: 'b_qanah' };
  const rosters = [
    {
      id: 'r_sabry_qanah',
      employeeId: 'emp_102',
      branchId: 'b_qanah',
      month: '2026-12',
      status: 'approved',
      schedule: {
        '2026-11-27': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah' },
        '2026-11-28': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah' }
      }
    }
  ];
  const stateData = { employees: [empSabry], rosters };
  const currentShifts = [
    { id: 's_morning', employeeId: 'emp_102', employeeCode: '102', branchId: 'b_qanah', date: '2026-11-27', timeIn: '00:25', timeOut: '09:17', hours: 8.87 }
  ];

  const resEarly = resolveOvernightOperationalDate({
    empObj: empSabry,
    datePart: '2026-11-27',
    timePart: '19:22',
    stateData,
    currentShifts,
    targetBranchId: 'b_qanah'
  });
  assert.equal(resEarly.operationalDate, '2026-11-28');
  assert.equal(resEarly.actualPunchDate, '2026-11-27');
  assert.equal(resEarly.isEarlyOvernightIn, true);
  assert.equal(resEarly.isOvernight, true);

  // Regular scheduled evening shift at 18:30 on 2026-11-27 with no morning shift stays on 2026-11-27!
  const empEvening = { id: 'emp_eve', code: '201', branchId: 'b_qanah' };
  const eveState = {
    employees: [empEvening],
    rosters: [
      {
        id: 'r_eve',
        employeeId: 'emp_eve',
        branchId: 'b_qanah',
        status: 'approved',
        schedule: {
          '2026-11-27': { type: 'shift', start: '18:30', end: '02:30', hours: 8, branchId: 'b_qanah' },
          '2026-11-28': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah' }
        }
      }
    ]
  };
  const resRegularEve = resolveOvernightOperationalDate({
    empObj: empEvening,
    datePart: '2026-11-27',
    timePart: '18:32',
    stateData: eveState,
    currentShifts: [],
    targetBranchId: 'b_qanah'
  });
  assert.equal(resRegularEve.operationalDate, '2026-11-27');
  assert.equal(resRegularEve.isEarlyOvernightIn, false);
});

await runCase('12. Check-out reconciler, same-day anomaly guard (>16h / <3h gap), and FE multi-shift & cross-branch badges work end-to-end', () => {
  const empSabry = { id: 'emp_102', code: '102', name: 'صبري', branchId: 'b_qanah' };
  const stateData = {
    employees: [empSabry],
    rosters: [
      {
        id: 'r_qanah',
        employeeId: 'emp_102',
        branchId: 'b_qanah',
        status: 'approved',
        schedule: {
          '2026-11-27': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah' },
          '2026-11-28': { type: 'shift', start: '00:00', end: '09:00', hours: 9, branchId: 'b_qanah' }
        }
      }
    ]
  };
  const sMorning = { id: 's1', employeeId: 'emp_102', branchId: 'b_qanah', date: '2026-11-27', timeIn: '00:25', timeOut: '09:17', hours: 8.87 };
  const sEarlyNight = { id: 's2', employeeId: 'emp_102', branchId: 'b_qanah', date: '2026-11-27', actualPunchDate: '2026-11-27', timeIn: '19:22', isEarlyOvernightIn: false };

  const recon = reconcileCheckOutOperationalDateServer({
    origShift: sEarlyNight,
    outDate: '2026-11-28',
    outTime: '09:22',
    empObj: empSabry,
    stateData,
    currentShifts: [sMorning, sEarlyNight],
    targetBranchId: 'b_qanah'
  });
  assert.equal(recon.reassigned, true);
  assert.equal(recon.effectiveDate, '2026-11-28');
  assert.equal(recon.actualPunchDate, '2026-11-27');
  assert.equal(recon.autoReconciledToNextDay, true);

  // Same-day anomaly guard (>16h combined)
  const notifications = [];
  const s2OnSameDay = { ...sEarlyNight, timeOut: '09:22', timeOutDate: '2026-11-28', hours: 14, branchName: 'سعيد بكري' };
  const anomRes = evaluateSameDayShiftAnomalies({
    shiftRecord: s2OnSameDay,
    currentShifts: [sMorning, s2OnSameDay],
    empObj: empSabry,
    branchId: 'b_qanah',
    targetDate: '2026-11-27',
    notifications
  });
  assert.equal(anomRes.hasMultiple, true);
  assert.ok(anomRes.anomaly?.isExcessiveHours, 'Combined 22.87h must trigger excessive hours alert');
  assert.equal(notifications.length, 1);

  // FE meta computation for same-day gap (10.08h) + cross-branch hint on 2026-11-26
  const branchMap = new Map([
    ['b_qanah', { id: 'b_qanah', name: 'قناة السويس' }],
    ['b_medina', { id: 'b_medina', name: 'المدينة الجامعية' }]
  ]);
  const s26Qanah = { id: 'sq26', branchId: 'b_qanah', date: '2026-11-26', timeIn: '01:40', timeOut: '09:20' };
  const s26Medina = { id: 'sm26', branchId: 'b_medina', date: '2026-11-26', timeIn: '16:01', timeOut: '00:10' };
  const metaMap = computeSameDayAndCrossBranchMeta([sMorning, s2OnSameDay, s26Qanah, s26Medina], branchMap);

  const s2Meta = metaMap.get('s2');
  assert.equal(s2Meta.sameDaySiblingMeta.order, 2);
  assert.equal(s2Meta.sameDaySiblingMeta.gapHours, 10.08);
  assert.equal(s2Meta.sameDaySiblingMeta.prevTimeIn, '00:25');
  assert.equal(s2Meta.sameDaySiblingMeta.prevTimeOut, '09:17');

  const sq26Meta = metaMap.get('sq26');
  assert.equal(sq26Meta.otherBranchCoverageHints.length, 1);
  assert.equal(sq26Meta.otherBranchCoverageHints[0].branchName, 'المدينة الجامعية');
  assert.equal(sq26Meta.otherBranchCoverageHints[0].timeIn, '16:01');
});

function createAdmsBatchHarness(initialStorage) {
  const storage = structuredClone(initialStorage);
  const rawPunches = [];
  let nextRawId = 1;
  let saveDone = Promise.resolve();

  const db = {
    async query(sql, params = []) {
      const upper = String(sql).trim().toUpperCase();
      if (upper.includes('FROM PUBLIC.BIOMETRIC_TIME_SETTINGS')) return { rows: [{ mode: 'winter', timezone_offset: 2 }], rowCount: 1 };
      if (upper.includes('FROM PUBLIC.SYSTEM_COMPANIES')) {
        return { rows: [{ id: 'comp_primary_default', company_name: 'مجموعة الصيدليات', company_code: 'MAIN-001', storage_key: 'pharmacy-tracker-data', status: 'active' }], rowCount: 1 };
      }
      if (upper.includes('FROM PUBLIC.BIOMETRIC_DEVICES') || upper.includes('UPDATE PUBLIC.BIOMETRIC_DEVICES')) {
        return {
          rows: [{
            id: 'dev_836',
            serial_number: 'EUF7242701836',
            device_name: 'جهاز بصمة فرع المدينة الجامعية',
            branch_id: 'br_medina',
            branch_name: 'المدينه الجامعيه - عزبه سعد',
            company_id: 'comp_primary_default',
            device_info: {}
          }],
          rowCount: 1
        };
      }
      if (upper.includes('FROM PUBLIC.EMPLOYEE_BIOMETRIC_PROFILES')) {
        return {
          rows: [
            { employee_id: 'emp_113', device_user_pin: '113' },
            { employee_id: 'emp_156', device_user_pin: '156' },
            { employee_id: 'emp_121', device_user_pin: '121' }
          ],
          rowCount: 3
        };
      }
      if (upper.includes('INTO PUBLIC.BIOMETRIC_RAW_PUNCHES')) {
        if (params.length === 11) {
          // CONFIRMED branch
          rawPunches.push({
            id: nextRawId++,
            device_serial: params[0],
            device_user_pin: params[1],
            punch_time: params[2],
            employee_id: params[5],
            employee_name: params[6],
            action_type: 'CONFIRMED',
            process_status: 'PROCESSED',
            process_notes: params[8],
            raw_payload: params[9]
          });
        } else {
          // Normal PROCESSED branch (12 params)
          rawPunches.push({
            id: nextRawId++,
            device_serial: params[0],
            device_user_pin: params[1],
            punch_time: params[2],
            employee_id: params[5],
            employee_name: params[6],
            branch_id: params[7],
            action_type: params[8],
            process_status: 'PROCESSED',
            process_notes: params[9],
            raw_payload: params[10]
          });
        }
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  const io = {
    to() { return { emit() {} }; },
    emit() {}
  };

  const app = express();
  app.use(express.text({ type: '*/*' }));
  app.use(express.json());
  let resolveLastSave = null;
  const getSettingsFromStorage = async () => storage;
  const saveSettingsToStorage = async (_key, nextState) => {
    Object.assign(storage, nextState);
    if (resolveLastSave) {
      resolveLastSave();
      resolveLastSave = null;
    }
  };

  registerBiometricRoutes(app, db, io, null, getSettingsFromStorage, saveSettingsToStorage, null, {});

  async function postBridgeBatch(sn, bodyText) {
    saveDone = new Promise((r) => { resolveLastSave = r; });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/iclock/cdata?SN=${encodeURIComponent(sn)}&table=ATTLOG&bridge=1`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Sentinel-Bridge': '1' },
        body: bodyText
      });
      assert.equal(resp.status, 200);
      await Promise.race([saveDone, new Promise((r) => setTimeout(r, 200))]);
    } finally {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    }
  }

  return { storage, rawPunches, postBridgeBatch };
}

await runCase('13. Retroactive bridge punches (07:59 -> 13:44) arriving AFTER newer Kiosk shift (14:07) must NOT be swallowed as CONFIRMED and must preserve active 14:07 shift', async () => {
  clearPunchDebounce('emp_113');
  const ep1407 = parseEgyptTimeToEpoch('2026-12-10 14:07:00');
  const { storage, rawPunches, postBridgeBatch } = createAdmsBatchHarness({
    orgSettings: { biometricWhatsAppAlerts: { reconciliationEnabled: false } },
    branches: [
      { id: 'br_medina', name: 'المدينه الجامعيه - عزبه سعد' },
      { id: 'br_emad', name: 'عماد القيم - المخزن' }
    ],
    employees: [
      { id: 'emp_113', code: '113', name: 'بلال محمد صبحي عبد الحميد', branchId: 'br_emad', workHoursPerDay: 8 }
    ],
    shifts: [
      {
        id: 'shift_kiosk_1407',
        employeeId: 'emp_113',
        employeeCode: '113',
        employeeName: 'بلال محمد صبحي عبد الحميد',
        date: '2026-12-10',
        actualPunchDate: '2026-12-10',
        timeIn: '14:07',
        timeOut: '',
        branchId: 'br_emad',
        branchName: 'عماد القيم - المخزن',
        isLiveActive: true,
        status: 'active',
        source: 'kiosk',
        startEpoch: ep1407
      }
    ],
    activeShifts: {
      emp_113: { shiftId: 'shift_kiosk_1407', date: '2026-12-10', actualPunchDate: '2026-12-10', timeIn: '14:07', startEpoch: ep1407, branchId: 'br_emad' },
      '113': { shiftId: 'shift_kiosk_1407', date: '2026-12-10', actualPunchDate: '2026-12-10', timeIn: '14:07', startEpoch: ep1407, branchId: 'br_emad' }
    },
    requests: [],
    notifications: [],
    rosters: []
  });

  await postBridgeBatch('EUF7242701836', '113\t2026-12-10 07:59:53\t255\t1\n113\t2026-12-10 13:44:42\t255\t1');

  assert.equal(rawPunches.length, 2);
  assert.equal(rawPunches[0].action_type, 'check_in');
  assert.equal(rawPunches[1].action_type, 'check_out');

  const morningShift = storage.shifts.find((s) => s.branchId === 'br_medina' && s.timeIn === '07:59');
  assert.ok(morningShift, 'Morning shift 07:59->13:44 must be created');
  assert.equal(morningShift.timeOut, '13:44');
  assert.equal(morningShift.status, 'completed');
  assert.equal(morningShift.hours, 5.75);

  // Kiosk 14:07 shift must remain untouched & active!
  assert.equal(storage.activeShifts.emp_113?.shiftId, 'shift_kiosk_1407');
  assert.equal(storage.activeShifts['113']?.shiftId, 'shift_kiosk_1407');
  const kioskShift = storage.shifts.find((s) => s.id === 'shift_kiosk_1407');
  assert.equal(kioskShift.timeOut, '');
  assert.equal(kioskShift.isLiveActive, true);
});

await runCase('14. Delayed overnight check-out (00:05) + new check-in (14:19) after 20h safety valve closed Dec 9 (14:18->00:00) recovers Dec 9 and opens Dec 10 without phantom 14.23h shift', async () => {
  clearPunchDebounce('emp_156');
  const epDec9 = parseEgyptTimeToEpoch('2026-12-09 14:18:00');
  const { storage, rawPunches, postBridgeBatch } = createAdmsBatchHarness({
    orgSettings: { biometricWhatsAppAlerts: { reconciliationEnabled: false } },
    branches: [{ id: 'br_medina', name: 'المدينه الجامعيه - عزبه سعد' }],
    employees: [{ id: 'emp_156', code: '156', name: 'إياد عمرو محمد الصغير', branchId: 'br_medina', workHoursPerDay: 9 }],
    shifts: [
      {
        id: 'shift_iyad_dec9',
        employeeId: 'emp_156',
        employeeCode: '156',
        employeeName: 'إياد عمرو محمد الصغير',
        date: '2026-12-09',
        actualPunchDate: '2026-12-09',
        timeIn: '14:18',
        timeOut: '00:00',
        timeOutDate: '2026-12-10',
        hours: 9,
        actualWorkedHours: 9,
        regularHours: 9,
        branchId: 'br_medina',
        branchName: 'المدينه الجامعيه - عزبه سعد',
        isLiveActive: false,
        status: 'completed',
        statusLabel: 'حضور مكتمل (صمام الأمان - 20 ساعة)',
        notes: '[أغلقت بواسطة صمام الأمان لتجاوز 20 ساعة بدون انصراف - نهاية الجدول: 00:00]',
        source: 'biometric_device',
        startEpoch: epDec9
      }
    ],
    activeShifts: {},
    requests: [],
    notifications: [],
    rosters: []
  });

  await postBridgeBatch('EUF7242701836', '156\t2026-12-10 00:05:35\t255\t1\n156\t2026-12-10 14:19:43\t255\t1');

  assert.equal(rawPunches.length, 2);
  assert.equal(rawPunches[0].action_type, 'check_out');
  assert.equal(rawPunches[1].action_type, 'check_in');

  const dec9Shift = storage.shifts.find((s) => s.id === 'shift_iyad_dec9');
  assert.equal(dec9Shift.timeOut, '00:05');
  assert.equal(dec9Shift.timeOutDate, '2026-12-10');
  assert.equal(dec9Shift.hours, 9.8);
  assert.equal(isSafetyValveAutoClosedShift(dec9Shift), false);
  assert.equal(stripSafetyValveNote(dec9Shift.notes), '');

  const dec10Shift = storage.shifts.find((s) => s.date === '2026-12-10');
  assert.ok(dec10Shift, 'Dec 10 shift starting at 14:19 must be created');
  assert.equal(dec10Shift.timeIn, '14:19');
  assert.equal(dec10Shift.timeOut, '');
  assert.equal(dec10Shift.isLiveActive, true);
  assert.equal(storage.activeShifts.emp_156?.timeIn, '14:19');

  // Must NOT create bogus 5.23h overtime request on Dec 10!
  const dec10Ot = storage.requests.filter((r) => r.date === '2026-12-10' && r.type === 'overtime');
  assert.equal(dec10Ot.length, 0);
});

await runCase('15. Delayed overnight check-out (00:55) after 20h safety valve closed Dec 9 (17:20->01:00) recovers Dec 9 without creating phantom Dec 10 shift', async () => {
  clearPunchDebounce('emp_121');
  const epDec9 = parseEgyptTimeToEpoch('2026-12-09 17:20:00');
  const { storage, rawPunches, postBridgeBatch } = createAdmsBatchHarness({
    orgSettings: { biometricWhatsAppAlerts: { reconciliationEnabled: false } },
    branches: [{ id: 'br_medina', name: 'المدينه الجامعيه - عزبه سعد' }],
    employees: [{ id: 'emp_121', code: '121', name: 'شريف اشرف احمد عشري', branchId: 'br_medina', workHoursPerDay: 9 }],
    shifts: [
      {
        id: 'shift_sherif_dec9',
        employeeId: 'emp_121',
        employeeCode: '121',
        employeeName: 'شريف اشرف احمد عشري',
        date: '2026-12-09',
        actualPunchDate: '2026-12-09',
        timeIn: '17:20',
        timeOut: '01:00',
        timeOutDate: '2026-12-10',
        hours: 9,
        actualWorkedHours: 9,
        regularHours: 9,
        branchId: 'br_medina',
        branchName: 'المدينه الجامعيه - عزبه سعد',
        isLiveActive: false,
        status: 'completed',
        statusLabel: 'حضور مكتمل (صمام الأمان - 20 ساعة)',
        notes: '[أغلقت بواسطة صمام الأمان لتجاوز 20 ساعة بدون انصراف - نهاية الجدول: 01:00]',
        source: 'biometric_device',
        startEpoch: epDec9
      }
    ],
    activeShifts: {},
    requests: [],
    notifications: [],
    rosters: []
  });

  await postBridgeBatch('EUF7242701836', '121\t2026-12-10 00:55:29\t255\t1');

  assert.equal(rawPunches.length, 1);
  assert.equal(rawPunches[0].action_type, 'check_out');
  assert.equal(storage.shifts.length, 1);
  const dec9Shift = storage.shifts[0];
  assert.equal(dec9Shift.timeOut, '00:55');
  assert.equal(dec9Shift.timeOutDate, '2026-12-10');
  assert.equal(dec9Shift.hours, 7.58);
  assert.equal(isSafetyValveAutoClosedShift(dec9Shift), false);
});

console.log(`\n📊 Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
