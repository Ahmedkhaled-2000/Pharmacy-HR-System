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
  registerBiometricRoutes
} from '../server/biometric-manager.js';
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

console.log(`\n📊 Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
