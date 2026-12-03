import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isBranchManagerExempt,
  resolveRoleOverlapGroup,
  resolveEmployeeDayRosterIntervals,
  extractTargetDateSegments,
  calcHourlyStaffDensity,
  calcSimultaneousOvertime,
  buildEmployeeTimelineData,
  calcBranchCoverageMetrics
} from '../src/utils/branchTimelineEngine.js';

const branch = {
  id: 'b1',
  branchCode: 'BR-1',
  name: 'فرع النخبة الرئيسي',
  openingTime: '08:00',
  closingTime: '23:59',
  is24Hours: false
};

const branch24h = {
  id: 'b24',
  branchCode: 'BR-24',
  name: 'فرع 24 ساعة',
  is24Hours: true
};

test('Scenario 1: Branch Manager exemption & role grouping normalization', () => {
  assert.equal(isBranchManagerExempt({ id: 'm1', jobTitle: 'مدير فرع' }), true);
  assert.equal(isBranchManagerExempt({ id: 'm2', role: 'مدير فرع' }), true);
  assert.equal(isBranchManagerExempt({ id: 'm3', jobTitle: 'Branch Manager' }), true);
  assert.equal(isBranchManagerExempt({ id: 'm4', jobTitle: 'مدير صيدلية' }), true);

  assert.equal(isBranchManagerExempt({ id: 'p1', jobTitle: 'صيدلي أول' }), false);
  assert.equal(isBranchManagerExempt({ id: 'p2', jobTitle: 'مساعد صيدلي' }), false);
  assert.equal(isBranchManagerExempt({ id: 'p3', jobTitle: 'صيدلي' }), false);
  assert.equal(isBranchManagerExempt({ id: 'd1', jobTitle: 'خدمة توصيل (دليفري)' }), false);

  const mgrGroup = resolveRoleOverlapGroup({ id: 'm1', jobTitle: 'مدير فرع' });
  assert.equal(mgrGroup.groupKey, 'branch_manager');
  assert.equal(mgrGroup.isExempt, true);

  const phGroup1 = resolveRoleOverlapGroup({ id: 'p1', jobTitle: 'صيدلي' });
  const phGroup2 = resolveRoleOverlapGroup({ id: 'p2', jobTitle: 'صيدلي أول' });
  const phGroup3 = resolveRoleOverlapGroup({ id: 'p3', jobTitle: 'صيدلي مسؤول' });
  assert.equal(phGroup1.groupKey, 'pharmacist');
  assert.equal(phGroup2.groupKey, 'pharmacist');
  assert.equal(phGroup3.groupKey, 'pharmacist');
  assert.equal(phGroup1.isExempt, false);

  assert.equal(resolveRoleOverlapGroup({ id: 'a1', jobTitle: 'مساعد صيدلي' }).groupKey, 'assistant_pharmacist');
  assert.equal(resolveRoleOverlapGroup({ id: 'd1', jobTitle: 'خدمة توصيل (دليفري)' }).groupKey, 'delivery');
  assert.equal(resolveRoleOverlapGroup({ id: 'c1', jobTitle: 'كاشير' }).groupKey, 'cashier');
  assert.equal(resolveRoleOverlapGroup({ id: 'w1', jobTitle: 'أمين مخزن' }).groupKey, 'warehouse');

  // مدير فرع لا يُحسب عليه تداخل ولا يُحسب كزميل مسبب للتداخل ضد الصيدلي
  const employees = [
    { id: 'mgr1', name: 'أحمد المدير', jobTitle: 'مدير فرع', branchId: 'b1', hourlyRate: 80 },
    { id: 'ph1', name: 'د. سارة', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 50 }
  ];
  const shifts = [
    { id: 's_mgr', employeeId: 'mgr1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '19:00', overtimeHours: 2 },
    { id: 's_ph', employeeId: 'ph1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '19:00', overtimeHours: 2 }
  ];

  const simList = calcSimultaneousOvertime(shifts, [], employees, '2026-11-15', branch, null, 30);
  assert.equal(simList.length, 0, 'Branch manager must be exempt both as subject and as colleague');
});

test('Scenario 2: Job-only grouping prevents cross-job false positives and groups صيدلي + صيدلي أول', () => {
  const employees = [
    { id: 'ph1', name: 'د. علي', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 60 },
    { id: 'ph_sr', name: 'د. منى', jobTitle: 'صيدلي أول', branchId: 'b1', hourlyRate: 70 },
    { id: 'del1', name: 'كريم دليفري', jobTitle: 'خدمة توصيل (دليفري)', branchId: 'b1', hourlyRate: 30 },
    { id: 'cash1', name: 'يوسف كاشير', jobTitle: 'كاشير', branchId: 'b1', hourlyRate: 35 },
    { id: 'asst1', name: 'نور مساعد', jobTitle: 'مساعد صيدلي', branchId: 'b1', hourlyRate: 35 }
  ];

  // صيدلي يعمل إضافي مع وجود دليفري وكاشير ومساعد صيدلي فقط -> لا يوجد تداخل وظيفي
  const crossJobShifts = [
    { id: 's1', employeeId: 'ph1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '19:00', overtimeHours: 2 },
    { id: 's2', employeeId: 'del1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '21:00', overtimeHours: 0 },
    { id: 's3', employeeId: 'cash1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '21:00', overtimeHours: 0 },
    { id: 's4', employeeId: 'asst1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '21:00', overtimeHours: 0 }
  ];
  const crossResult = calcSimultaneousOvertime(crossJobShifts, [], employees, '2026-11-15', branch, null, 30);
  assert.equal(crossResult.length, 0, 'Different job functions must never trigger overlap against each other');

  // صيدلي يتداخل خارج جدوله مع صيدلي أول -> يجب رصد التداخل لأنهما ضمن نفس المجموعة الوظيفية pharmacist
  const rosters = [
    {
      id: 'r_ph1',
      employeeId: 'ph1',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      schedule: { '2026-11-15': { type: 'shift', start: '09:00', end: '17:00' } }
    },
    {
      id: 'r_ph_sr',
      employeeId: 'ph_sr',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      schedule: { '2026-11-15': { type: 'shift', start: '17:00', end: '23:00' } }
    }
  ];
  const sameGroupShifts = [
    { id: 's1', employeeId: 'ph1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '19:00', overtimeHours: 2 },
    { id: 's2', employeeId: 'ph_sr', branchId: 'b1', date: '2026-11-15', timeIn: '17:00', timeOut: '23:00', overtimeHours: 0 }
  ];

  const sameGroupResult = calcSimultaneousOvertime(sameGroupShifts, rosters, employees, '2026-11-15', branch, null, 30);
  assert.equal(sameGroupResult.length, 1);
  assert.equal(sameGroupResult[0].employeeId, 'ph1');
  assert.equal(sameGroupResult[0].roleGroupKey, 'pharmacist');
  assert.equal(sameGroupResult[0].simultaneousColleaguesCount, 1);
  assert.equal(sameGroupResult[0].simultaneousColleagues[0].id, 'ph_sr');
});

test('Scenario 3: Monthly roster measurement distinguishes planned coverage vs unplanned out-of-roster overlap', () => {
  const employees = [
    { id: 'ph1', name: 'د. طارق', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 50 },
    { id: 'ph2', name: 'د. هدى', jobTitle: 'صيدلي أول', branchId: 'b1', hourlyRate: 55 }
  ];

  // يدعم تنسيق schedule وكذلك تنسيق shifts[dayNum]
  const fixtureRostersShifts = [
    {
      id: 'ros_1',
      employeeId: 'ph1',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      shifts: { 15: { start: '10:00', end: '18:00' }, 16: 'off' }
    },
    {
      id: 'ros_2',
      employeeId: 'ph2',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      shifts: { 15: { start: '10:00', end: '18:00' }, 16: { start: '12:00', end: '20:00' } }
    }
  ];

  const rInfo15 = resolveEmployeeDayRosterIntervals(employees[0], fixtureRostersShifts, '2026-11-15', branch);
  assert.equal(rInfo15.status, 'shift');
  assert.equal(rInfo15.intervals.length, 1);
  assert.equal(rInfo15.intervals[0].startMin, 600);
  assert.equal(rInfo15.intervals[0].endMin, 1080);

  const rInfo16 = resolveEmployeeDayRosterIntervals(employees[0], fixtureRostersShifts, '2026-11-16', branch);
  assert.equal(rInfo16.status, 'off');
  assert.equal(rInfo16.intervals.length, 0);

  // أ) تداخل مخطط ومعتمد في الروستر الشهري (كلاهما مجدول 10:00 - 18:00) -> لا يُحسب خطأ تداخل
  const plannedShifts = [
    { id: 'p1', employeeId: 'ph1', branchId: 'b1', date: '2026-11-15', timeIn: '10:00', timeOut: '18:00', overtimeHours: 0 },
    { id: 'p2', employeeId: 'ph2', branchId: 'b1', date: '2026-11-15', timeIn: '10:00', timeOut: '18:00', overtimeHours: 0 }
  ];
  const plannedResult = calcSimultaneousOvertime(plannedShifts, fixtureRostersShifts, employees, '2026-11-15', branch, null, 30);
  assert.equal(plannedResult.length, 0, 'Planned roster overlap must not be flagged as unplanned overlap');

  // ب) تداخل غير مخطط: ph1 جدوله off يوم 16 لكنه بصم 12:00 - 16:00 (بدون overtimeHours صريح) بينما ph2 مجدول 12:00 - 20:00
  const unplannedShifts = [
    { id: 'u1', employeeId: 'ph1', branchId: 'b1', date: '2026-11-16', timeIn: '12:00', timeOut: '16:00', overtimeHours: 0 },
    { id: 'u2', employeeId: 'ph2', branchId: 'b1', date: '2026-11-16', timeIn: '12:00', timeOut: '20:00', overtimeHours: 0 }
  ];
  const unplannedResult = calcSimultaneousOvertime(unplannedShifts, fixtureRostersShifts, employees, '2026-11-16', branch, null, 30);
  assert.equal(unplannedResult.length, 1, 'Only the employee punching outside their monthly roster should be flagged');
  assert.equal(unplannedResult[0].employeeId, 'ph1');
  assert.equal(unplannedResult[0].overlapKind, 'unplanned_roster_deviation');
  assert.equal(unplannedResult[0].chargeableOvertimeHours, 3.5); // 240 - 30 grace = 210 min = 3.5h
});

test('Scenario 4: Overnight carry-over from targetDate - 1 projects into density & overlap analysis', () => {
  const employees = [
    { id: 'ph_night', name: 'د. عمر الليلي', jobTitle: 'صيدلي', branchId: 'b24', hourlyRate: 50 },
    { id: 'ph_morn', name: 'د. ريم الصباحية', jobTitle: 'صيدلي أول', branchId: 'b24', hourlyRate: 50 }
  ];

  // مثال 19:43 -> 00:24 من اليوم السابق 2026-11-14
  const shortCarryShifts = [
    { id: 'sn1', employeeId: 'ph_night', branchId: 'b24', date: '2026-11-14', timeIn: '19:43', timeOut: '00:24', overtimeHours: 0 }
  ];
  const segs = extractTargetDateSegments(shortCarryShifts, '2026-11-15', branch24h);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].isCarryOverFromPrevDay, true);
  assert.equal(segs[0].startMin, 0);
  assert.equal(segs[0].endMin, 24);

  const density = calcHourlyStaffDensity(shortCarryShifts, '2026-11-15', branch24h, employees);
  assert.equal(density[0].hour, 0);
  assert.equal(density[0].pharmacistCount, 1, 'Hour 00:00 must reflect overnight carry-over pharmacist');
  assert.equal(density[0].isPharmacistGap, false);
  assert.equal(density[0].roleBreakdown.pharmacist.count, 1);

  // تداخل ليلي ممتد: ph_night جدوله يوم 14 كان 15:00 - 23:00 لكنه امتد حتى 03:00 فجر يوم 15 مع ph_morn (00:00 - 08:00)
  const rosters = [
    {
      id: 'r_night',
      employeeId: 'ph_night',
      branchId: 'b24',
      month: '2026-11',
      status: 'approved',
      schedule: {
        '2026-11-14': { type: 'shift', start: '15:00', end: '23:00' },
        '2026-11-15': { type: 'off', isOff: true }
      }
    },
    {
      id: 'r_morn',
      employeeId: 'ph_morn',
      branchId: 'b24',
      month: '2026-11',
      status: 'approved',
      schedule: {
        '2026-11-15': { type: 'shift', start: '00:00', end: '08:00' }
      }
    }
  ];
  const overlapCarryShifts = [
    { id: 'sn2', employeeId: 'ph_night', branchId: 'b24', date: '2026-11-14', timeIn: '15:00', timeOut: '03:00', overtimeHours: 4 },
    { id: 'sm1', employeeId: 'ph_morn', branchId: 'b24', date: '2026-11-15', timeIn: '00:00', timeOut: '08:00', overtimeHours: 0 }
  ];
  const carryOverlap = calcSimultaneousOvertime(overlapCarryShifts, rosters, employees, '2026-11-15', branch24h, null, 30);
  assert.equal(carryOverlap.length, 1);
  assert.equal(carryOverlap[0].employeeId, 'ph_night');
  assert.equal(carryOverlap[0].simultaneousColleagues[0].id, 'ph_morn');
  assert.equal(carryOverlap[0].simultaneousColleagues[0].rawOverlapMinutes, 180);
});

test('Scenario 5: Grace period boundary, roleFilter density, timeline data & coverage metrics', () => {
  const employees = [
    { id: 'mgr', name: 'المدير', jobTitle: 'مدير فرع', branchId: 'b1', hourlyRate: 80 },
    { id: 'ph1', name: 'د. خالد', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 50 },
    { id: 'ph2', name: 'د. سلمى', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 50 },
    { id: 'del1', name: 'ساعي', jobTitle: 'دليفري', branchId: 'b1', hourlyRate: 30 }
  ];

  // تداخل 25 دقيقة (أقل من سماح 30 دقيقة) -> لا يُحتسب
  const graceWithinShifts = [
    { id: 'g1', employeeId: 'ph1', branchId: 'b1', date: '2026-11-15', timeIn: '08:00', timeOut: '16:25', overtimeHours: 0.42 },
    { id: 'g2', employeeId: 'ph2', branchId: 'b1', date: '2026-11-15', timeIn: '16:00', timeOut: '23:59', overtimeHours: 0 }
  ];
  const withinGraceResult = calcSimultaneousOvertime(graceWithinShifts, [], employees, '2026-11-15', branch, null, 30);
  assert.equal(withinGraceResult.length, 0, 'Overlap <= 30m grace period must be excused');

  // تداخل 90 دقيقة -> يُخصم 30 دقيقة سماح ويحتسب 60 دقيقة (1 ساعة)
  const overGraceShifts = [
    { id: 'o1', employeeId: 'ph1', branchId: 'b1', date: '2026-11-15', timeIn: '08:00', timeOut: '17:30', overtimeHours: 1.5 },
    { id: 'o2', employeeId: 'ph2', branchId: 'b1', date: '2026-11-15', timeIn: '16:00', timeOut: '23:59', overtimeHours: 0 },
    { id: 'om', employeeId: 'mgr', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '17:00', overtimeHours: 0 },
    { id: 'od', employeeId: 'del1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '20:00', overtimeHours: 0 }
  ];
  const overGraceResult = calcSimultaneousOvertime(overGraceShifts, [], employees, '2026-11-15', branch, null, 30);
  assert.equal(overGraceResult.length, 1);
  assert.equal(overGraceResult[0].chargeableOvertimeHours, 1);
  assert.equal(overGraceResult[0].simultaneousColleaguesCount, 1);

  // فحص كثافة الصيادلة عبر roleFilter='pharmacist'
  const pharmacistDensity = calcHourlyStaffDensity(overGraceShifts, '2026-11-15', branch, employees, null, 'pharmacist');
  // الساعة 10:00 صباحاً: المدير + دليفري + صيدلي واحد (ph1)
  const h10 = pharmacistDensity[10];
  assert.equal(h10.count, 1);
  assert.equal(h10.totalCount, 3);
  assert.equal(h10.nonManagerCount, 2);
  assert.equal(h10.pharmacistCount, 1);
  assert.equal(h10.isBranchManagerPresent, true);
  assert.equal(h10.isPharmacistGap, false);

  // الساعة 08:00: فقط ph1 (08:00 - 17:30)، لا يوجد عجز صيادلة
  assert.equal(pharmacistDensity[8].isPharmacistGap, false);

  // لو حذفنا الصيادلة من الساعة 11:00 وأبقينا المدير والدليفري فقط -> فجوة صيدلي
  const noPharmAt10Shifts = [
    { id: 'om', employeeId: 'mgr', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '17:00' },
    { id: 'od', employeeId: 'del1', branchId: 'b1', date: '2026-11-15', timeIn: '09:00', timeOut: '20:00' }
  ];
  const gapDensity = calcHourlyStaffDensity(noPharmAt10Shifts, '2026-11-15', branch, employees);
  assert.equal(gapDensity[10].isPharmacistGap, true);

  const metrics = calcBranchCoverageMetrics(pharmacistDensity, overGraceShifts, branch, overGraceResult);
  assert.equal(metrics.peakStaffCount, metrics.maxStaff);
  assert.equal(typeof metrics.maxNonManagerStaff, 'number');
  assert.equal(typeof metrics.pharmacistGapHoursCount, 'number');
  assert.equal(metrics.simultaneousOvertimeCount, 1);

  const row = buildEmployeeTimelineData(employees[1], overGraceShifts, [], '2026-11-15', branch, overGraceResult);
  assert.equal(row.roleGroup.groupKey, 'pharmacist');
  assert.equal(row.isExempt, false);
});

test('Scenario 6: Variable-schedule (isVariable: true) pharmacist with overtimeHours: 0 produces 0 unplanned_roster_deviation warnings', () => {
  const employees = [
    { id: 'ph_var', name: 'د. مازن المرن', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 55, noMonthlySchedule: true, weeklyRestDays: ['الجمعة'] },
    { id: 'ph_reg', name: 'د. ندى المنتظمة', jobTitle: 'صيدلي', branchId: 'b1', hourlyRate: 55 }
  ];
  const rosters = [
    {
      id: 'r_ph_reg',
      employeeId: 'ph_reg',
      branchId: 'b1',
      month: '2026-11',
      status: 'approved',
      schedule: { '2026-11-15': { type: 'shift', start: '10:00', end: '18:00' } }
    }
  ];
  const shifts = [
    { id: 's_var', employeeId: 'ph_var', branchId: 'b1', date: '2026-11-15', timeIn: '10:00', timeOut: '18:00', overtimeHours: 0 },
    { id: 's_reg', employeeId: 'ph_reg', branchId: 'b1', date: '2026-11-15', timeIn: '10:00', timeOut: '18:00', overtimeHours: 0 }
  ];

  const varRosterInfo = resolveEmployeeDayRosterIntervals(employees[0], rosters, '2026-11-15', branch);
  assert.equal(varRosterInfo.isVariable, true);
  assert.equal(varRosterInfo.intervals.length, 0);

  const simList = calcSimultaneousOvertime(shifts, rosters, employees, '2026-11-15', branch, null, 30);
  const varWarnings = simList.filter((w) => w.employeeId === 'ph_var' && w.overlapKind === 'unplanned_roster_deviation');
  assert.equal(varWarnings.length, 0, 'Variable-schedule pharmacist with overtimeHours: 0 must not trigger unplanned_roster_deviation');
  assert.equal(simList.length, 0);
});
