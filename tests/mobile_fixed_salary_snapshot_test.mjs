import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildAuthoritativeEmployeeSnapshotPayroll,
  filterEmployeeAdjustmentsForSnapshot,
  filterEmployeeLateIncidentsForSnapshot,
  getEmployeeDayScheduleServer
} from '../server/employee-payroll-snapshot.js';

const baseOrgSettings = {
  payrollStartDay: 21,
  payrollEndDay: 20,
  payrollPayoutStartDay: 21,
  payrollPayoutEndDay: 20
};

describe('Task 8: Server Employee Payroll Snapshot SSOT', () => {
  it('Test 1: monthly_hourly employee with shifts older than 45 days in queried cycle still returns full authoritativePayrollSummary & authoritativeTimeline', () => {
    const emp = {
      id: 'emp_mh_1',
      code: '501',
      name: 'محمد صلاح',
      branchId: 'br_main',
      wageMode: 'monthly_hourly',
      salary: 600, // 600 * 8 = 4800 -> dailyRate 184.62, hourlyRate 23.08
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 0
    };

    const settings = {
      orgSettings: baseOrgSettings,
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      employees: [emp],
      shifts: [
        {
          id: 'sh_old_1',
          employeeId: 'emp_mh_1',
          employeeCode: '501',
          branchId: 'br_main',
          date: '2026-11-22',
          timeIn: '08:00',
          timeOut: '16:00',
          breakHours: 0,
          status: 'completed'
        },
        {
          id: 'sh_old_2',
          employeeId: 'emp_mh_1',
          employeeCode: '501',
          branchId: 'br_main',
          date: '2026-11-23',
          timeIn: '08:00',
          timeOut: '18:00',
          breakHours: 0,
          isOvertimeApproved: true,
          overtimeStatus: 'approved',
          status: 'completed'
        }
      ],
      rosters: [
        {
          id: 'ros_mh_1',
          employeeId: 'emp_mh_1',
          branchId: 'br_main',
          month: '2026-12',
          status: 'approved',
          schedule: {
            '2026-11-22': { type: 'shift', start: '08:00', end: '16:00', hours: 8 },
            '2026-11-23': { type: 'shift', start: '08:00', end: '16:00', hours: 8 }
          }
        }
      ],
      adjustments: [
        { id: 'adj_1', employeeId: 'emp_mh_1', date: '2026-12-01', type: 'bonus', amount: 200, reason: 'تميز' },
        { id: 'adj_other', employeeId: 'emp_other', date: '2026-12-01', type: 'bonus', amount: 500 }
      ],
      lateIncidents: [
        { id: 'li_1', employeeId: 'emp_mh_1', date: '2026-12-05', lateMinutes: 12, deductionMinutes: 0, penaltyAmount: 0 },
        { id: 'li_other', employeeId: 'emp_other', date: '2026-12-05', lateMinutes: 20, deductionMinutes: 30, penaltyAmount: 50 }
      ],
      requests: [],
      loans: []
    };

    const filteredAdj = filterEmployeeAdjustmentsForSnapshot(settings, 'emp_mh_1', '501');
    const filteredLate = filterEmployeeLateIncidentsForSnapshot(settings, 'emp_mh_1', '501');
    assert.equal(filteredAdj.length, 1);
    assert.equal(filteredAdj[0].id, 'adj_1');
    assert.equal(filteredLate.length, 1);
    assert.equal(filteredLate[0].id, 'li_1');

    // Today is 2027-01-15 (> 45 days after 2026-11-22/23!)
    const snap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp,
      settings,
      monthStr: '2026-12',
      todayStr: '2027-01-15'
    });

    assert.equal(snap.month, '2026-12');
    assert.equal(snap.authoritativePayrollSummary.wageMode, 'monthly_hourly');
    assert.equal(snap.authoritativePayrollSummary.hourlyRate, 23.08);
    assert.equal(snap.authoritativePayrollSummary.actualWorkedHours, 16);
    assert.equal(snap.authoritativePayrollSummary.approvedOvertimeHours, 2);
    assert.equal(snap.authoritativePayrollSummary.baseEarnings, 369.28);
    assert.equal(snap.authoritativePayrollSummary.overtimeEarnings, 46.16);
    assert.equal(snap.authoritativePayrollSummary.totalBonus, 200);
    assert.equal(snap.authoritativePayrollSummary.netSalary, 615.44);
    assert.equal(snap.authoritativeTimeline.stats.workedShiftsCount, 2);
    const row22 = snap.authoritativeTimeline.rows.find((r) => r.date === '2026-11-22');
    assert.ok(row22 && row22.type === 'shift' && row22.regularHours === 8);
  });

  it('Test 2: fixed_salary Logic 1 (fixed_full) with 1 unpaid leave day & ignored overtime', () => {
    const emp = {
      id: 'emp_l1',
      code: '101',
      name: 'أحمد منصور',
      branchId: 'br_main',
      wageMode: 'fixed_salary',
      salary: 5200,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 1,
      weeklyRestDays: ['الجمعة'],
      fixedSalaryConfig: {
        monthlyBaseSalary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHoursPerDay: 1,
        logicType: 'fixed_full',
        enableLatePenaltyPolicy: false
      }
    };

    const settings = {
      orgSettings: baseOrgSettings,
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      employees: [emp],
      shifts: [
        {
          id: 'sh_l1_1',
          employeeId: 'emp_l1',
          branchId: 'br_main',
          date: '2026-12-01',
          timeIn: '08:00',
          timeOut: '19:00',
          breakHours: 1,
          isOvertimeApproved: true,
          overtimeStatus: 'approved',
          status: 'completed'
        }
      ],
      requests: [
        {
          id: 'req_leave_unpaid_1',
          type: 'leave',
          leaveType: 'unpaid',
          employeeId: 'emp_l1',
          startDate: '2026-12-02',
          endDate: '2026-12-02',
          status: 'approved',
          adminApproved: true
        }
      ],
      rosters: [],
      lateIncidents: [
        { id: 'li_ignored', employeeId: 'emp_l1', date: '2026-12-01', lateMinutes: 45, deductionMinutes: 60, penaltyAmount: 25 }
      ],
      adjustments: [],
      loans: []
    };

    const snap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp,
      settings,
      monthStr: '2026-12',
      todayStr: '2026-12-20'
    });

    const sum = snap.authoritativePayrollSummary;
    assert.equal(sum.wageMode, 'fixed_salary');
    assert.equal(sum.fixedLogicType, 'fixed_full');
    assert.equal(sum.dailyRate, 200);
    assert.equal(sum.hourlyRate, 25); // gross 200 / 8 (NO break subtracted)
    assert.equal(sum.completedCycle, true);
    assert.equal(sum.baseEarnings, 5200);
    assert.equal(sum.unpaidLeaveDaysCount, 1);
    assert.equal(sum.unpaidLeaveDeduction, 200);
    assert.equal(sum.approvedOvertimeHours, 0);
    assert.equal(sum.overtimeEarnings, 0);
    assert.equal(sum.lateDeduction, 0);
    assert.equal(sum.netSalary, 5000);
  });

  it('Test 3: fixed_salary Logic 2 (fixed_punch_day) with rejected deficit day returning "لم يتم قضاء عدد الساعات المعتمدة لك" in timeline & summary', () => {
    const emp = {
      id: 'emp_l2',
      code: '201',
      name: 'سارة علي',
      branchId: 'br_main',
      wageMode: 'fixed_salary',
      salary: 3600,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 1,
      weeklyRestDays: ['الجمعة'],
      fixedSalaryConfig: {
        monthlyBaseSalary: 3600,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHoursPerDay: 1,
        logicType: 'fixed_punch_day',
        requireMinHoursThreshold: true,
        thresholdMode: 'percentage',
        thresholdValue: 75, // 6 net hours required
        enableLatePenaltyPolicy: false
      }
    };

    const settings = {
      orgSettings: baseOrgSettings,
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      employees: [emp],
      shifts: [
        {
          id: 'sh_l2_deficit',
          employeeId: 'emp_l2',
          branchId: 'br_main',
          date: '2026-12-03',
          timeIn: '09:00',
          timeOut: '15:00', // 6 gross - 1 break = 5 net < 6 required
          breakHours: 1,
          fixedHoursApprovalStatus: 'rejected',
          status: 'completed'
        },
        {
          id: 'sh_l2_ot',
          employeeId: 'emp_l2',
          branchId: 'br_main',
          date: '2026-12-04',
          timeIn: '08:00',
          timeOut: '19:00', // 11 gross - 1 break = 10 net (8 reg + 2 ot)
          breakHours: 1,
          isOvertimeApproved: true,
          overtimeStatus: 'approved',
          status: 'completed'
        }
      ],
      requests: [
        {
          id: 'req_fdh_emp_l2_2026-12-03',
          type: 'fixed_day_hours_approval',
          employeeId: 'emp_l2',
          date: '2026-12-03',
          status: 'rejected',
          adminRejected: true
        }
      ],
      rosters: [
        {
          id: 'ros_l2',
          employeeId: 'emp_l2',
          branchId: 'br_main',
          month: '2026-12',
          status: 'approved',
          schedule: {
            '2026-12-03': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
            '2026-12-04': { type: 'shift', start: '08:00', end: '16:00', hours: 8 }
          }
        }
      ],
      lateIncidents: [],
      adjustments: [],
      loans: []
    };

    const snap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp,
      settings,
      monthStr: '2026-12',
      todayStr: '2026-12-05'
    });

    const sum = snap.authoritativePayrollSummary;
    assert.equal(sum.wageMode, 'fixed_salary');
    assert.equal(sum.fixedLogicType, 'fixed_punch_day');
    assert.equal(sum.dailyRate, 138.46);
    assert.equal(sum.hourlyRate, 17.31);
    assert.equal(sum.hoursDeficitDaysCount, 1);
    assert.equal(sum.fixedHoursDeficitDeduction, 138.46);
    assert.equal(sum.deficitMessage, 'لم يتم قضاء عدد الساعات المعتمدة لك');
    assert.equal(sum.approvedOvertimeHours, 2);
    assert.equal(sum.overtimeEarnings, 34.62);

    const deficitRow = snap.authoritativeTimeline.rows.find((r) => r.date === '2026-12-03');
    assert.ok(deficitRow);
    assert.equal(deficitRow.hoursDeficitStatus, 'rejected');
    assert.equal(deficitRow.hoursDeficitReason, 'لم يتم قضاء عدد الساعات المعتمدة لك');
    assert.equal(deficitRow.hoursDeficitDeduction, 138.46);
  });

  it('Test 4: fixed_salary Logic 3 (fixed_actual_strict) with strict late/early + unpaid vs paid permission + optional stacked lateIncidents', () => {
    const emp = {
      id: 'emp_l3',
      code: '301',
      name: 'نورهان حسن',
      branchId: 'br_main',
      wageMode: 'fixed_salary',
      salary: 5200, // daily = 200, hourly = 25, minuteRate = 25/60
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 0,
      weeklyRestDays: ['الجمعة'],
      fixedSalaryConfig: {
        monthlyBaseSalary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHoursPerDay: 0,
        logicType: 'fixed_actual_strict',
        graceMinutes: 15,
        enableLatePenaltyPolicy: true
      }
    };

    const customLatePolicy = {
      enabled: true,
      tiers: [
        {
          id: 't_16_30',
          minMinutes: 16,
          maxMinutes: 30,
          name: '16-30',
          penalties: [
            { occurrence: 1, action: 'deduction', label: 'خصم 30 دقيقة', deductionMinutes: 30, isDefaultBeyond: true }
          ]
        },
        {
          id: 't_over_30',
          minMinutes: 31,
          maxMinutes: 9999,
          name: '31+',
          penalties: [
            { occurrence: 1, action: 'deduction', label: 'خصم 60 دقيقة', deductionMinutes: 60, isDefaultBeyond: true }
          ]
        }
      ]
    };

    const settings = {
      orgSettings: {
        ...baseOrgSettings,
        latePenaltyPolicy: customLatePolicy
      },
      latePenaltyPolicy: customLatePolicy,
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      employees: [emp],
      shifts: [
        // Day 1: 30m late (>15m grace -> 30m strict) + 10m early -> 40m strict + 30m tiered late fine
        {
          id: 'sh_l3_1',
          employeeId: 'emp_l3',
          branchId: 'br_main',
          date: '2026-12-01',
          timeIn: '09:30',
          timeOut: '16:50',
          breakHours: 0,
          status: 'completed'
        },
        // Day 2: 60m late with UNPAID permission -> strict 60m deducted, tiered fine WAIVED
        {
          id: 'sh_l3_2',
          employeeId: 'emp_l3',
          branchId: 'br_main',
          date: '2026-12-02',
          timeIn: '10:00',
          timeOut: '17:00',
          breakHours: 0,
          status: 'completed'
        },
        // Day 3: 60m late with PAID permission -> BOTH strict & tiered waived
        {
          id: 'sh_l3_3',
          employeeId: 'emp_l3',
          branchId: 'br_main',
          date: '2026-12-03',
          timeIn: '10:00',
          timeOut: '17:00',
          breakHours: 0,
          status: 'completed'
        }
      ],
      rosters: [
        {
          id: 'ros_l3',
          employeeId: 'emp_l3',
          branchId: 'br_main',
          month: '2026-12',
          status: 'approved',
          schedule: {
            '2026-12-01': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
            '2026-12-02': { type: 'shift', start: '09:00', end: '17:00', hours: 8 },
            '2026-12-03': { type: 'shift', start: '09:00', end: '17:00', hours: 8 }
          }
        }
      ],
      requests: [
        {
          id: 'perm_unpaid',
          type: 'late_permission',
          permType: 'late',
          employeeId: 'emp_l3',
          date: '2026-12-02',
          hours: 1,
          compensationType: 'unpaid',
          isUnpaid: true,
          status: 'approved',
          adminApproved: true
        },
        {
          id: 'perm_paid',
          type: 'late_permission',
          permType: 'late',
          employeeId: 'emp_l3',
          date: '2026-12-03',
          hours: 1,
          compensationType: 'paid',
          isUnpaid: false,
          status: 'approved',
          adminApproved: true
        }
      ],
      lateIncidents: [],
      adjustments: [],
      loans: []
    };

    const snap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp,
      settings,
      monthStr: '2026-12',
      todayStr: '2026-12-04'
    });

    const sum = snap.authoritativePayrollSummary;
    assert.equal(sum.wageMode, 'fixed_salary');
    assert.equal(sum.fixedLogicType, 'fixed_actual_strict');
    assert.equal(sum.enableLatePenaltyPolicy, true);
    // Day 1: 30m late + Day 2: 60m late = 90m; Day 1: 10m early
    assert.equal(sum.fixedStrictLateMinutes, 90);
    assert.equal(sum.fixedStrictEarlyMinutes, 10);
    // Strict deduction: Day 1 (40 * 25/60 = 16.67) + Day 2 (60 * 25/60 = 25.00) = 41.67
    assert.equal(sum.fixedStrictTimeDeduction, 41.67);
    // Tiered deduction: Day 1 only (30 * 25/60 = 12.50); Day 2 & Day 3 waived by permissions
    assert.equal(sum.tieredLateDeduction, 12.5);
    assert.equal(sum.lateDeduction, 54.17);
  });

  it('Test 5: wageHistory isolates earlier monthly_hourly cycle from later fixed_salary switch and includes loans deduction', () => {
    const emp = {
      id: 'emp_hist',
      code: '401',
      name: 'ياسمين طارق',
      branchId: 'br_main',
      wageMode: 'fixed_salary',
      salary: 5200,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 0,
      fixedSalaryConfig: {
        monthlyBaseSalary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHoursPerDay: 0,
        logicType: 'fixed_full',
        effectiveFromCycle: '2026-12'
      },
      wageHistory: [
        {
          effectiveFromCycle: '2026-11',
          wageMode: 'monthly_hourly',
          salary: 600,
          workHoursPerDay: 8,
          workDaysPerMonth: 26,
          breakHours: 0
        },
        {
          effectiveFromCycle: '2026-12',
          wageMode: 'fixed_salary',
          salary: 5200,
          fixedSalaryConfig: {
            monthlyBaseSalary: 5200,
            workHoursPerDay: 8,
            workDaysPerMonth: 26,
            breakHoursPerDay: 0,
            logicType: 'fixed_full'
          }
        }
      ]
    };

    const settings = {
      orgSettings: baseOrgSettings,
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      employees: [emp],
      shifts: [
        {
          id: 'sh_nov',
          employeeId: 'emp_hist',
          branchId: 'br_main',
          date: '2026-11-10',
          timeIn: '08:00',
          timeOut: '16:00',
          breakHours: 0,
          status: 'completed'
        }
      ],
      loans: [
        {
          id: 'loan_dec',
          employeeId: 'emp_hist',
          amount: 500,
          monthlyDeduction: 500,
          monthsCount: 1,
          dueMonth: '2026-12',
          startMonth: '2026-12',
          status: 'approved',
          adminApproved: true
        }
      ],
      rosters: [],
      requests: [],
      adjustments: [],
      lateIncidents: []
    };

    const novSnap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp,
      settings,
      monthStr: '2026-11',
      todayStr: '2026-12-20'
    });
    assert.equal(novSnap.authoritativePayrollSummary.wageMode, 'monthly_hourly');
    assert.equal(novSnap.authoritativePayrollSummary.hourlyRate, 23.08);
    assert.equal(novSnap.authoritativePayrollSummary.baseEarnings, 184.64);
    assert.equal(novSnap.authoritativePayrollSummary.loanDeduction, 0);

    const decSnap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp,
      settings,
      monthStr: '2026-12',
      todayStr: '2026-12-20'
    });
    assert.equal(decSnap.authoritativePayrollSummary.wageMode, 'fixed_salary');
    assert.equal(decSnap.authoritativePayrollSummary.fixedLogicType, 'fixed_full');
    assert.equal(decSnap.authoritativePayrollSummary.baseEarnings, 5200);
    assert.equal(decSnap.authoritativePayrollSummary.loanDeduction, 500);
    assert.equal(decSnap.authoritativePayrollSummary.netSalary, 4700);
  });

  it('Test 6: getEmployeeDayScheduleServer prioritizes cycle/calendar month roster, normalizes Arabic hamza + numeric weekday keys, and enforces branch isolation', () => {
    const emp = {
      id: 'emp_ros_1',
      code: '601',
      name: 'كريم مجدي',
      branchId: 'br_main',
      wageMode: 'fixed_salary',
      salary: 5200,
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 0,
      weeklyRestDays: ['الجمعة'],
      fixedSalaryConfig: {
        monthlyBaseSalary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHoursPerDay: 0,
        logicType: 'fixed_actual_strict',
        graceMinutes: 0,
        enableLatePenaltyPolicy: false
      }
    };

    const settings = {
      orgSettings: baseOrgSettings,
      branches: [
        { id: 'br_main', name: 'الفرع الرئيسي' },
        { id: 'br_other', name: 'الفرع الآخر' }
      ],
      employees: [emp],
      rosters: [
        // Older month roster for br_main (must NOT win over 2026-12!)
        {
          id: 'ros_nov',
          employeeId: 'emp_ros_1',
          branchId: 'br_main',
          month: '2026-11',
          status: 'approved',
          schedule: {
            'الأحد': { type: 'shift', start: '08:00', end: '16:00', hours: 8 }
          }
        },
        // Different branch roster for 2026-12 (must NOT bleed into br_main!)
        {
          id: 'ros_dec_other',
          employeeId: 'emp_ros_1',
          branchId: 'br_other',
          month: '2026-12',
          status: 'approved',
          schedule: {
            'الاحد': { type: 'shift', start: '06:00', end: '14:00', hours: 8 },
            '1': { type: 'shift', start: '06:00', end: '14:00', hours: 8 }
          }
        },
        // Target month 2026-12 roster for br_main using hamza-less 'الاحد' and numeric '1' (Monday)
        {
          id: 'ros_dec_main',
          employeeId: 'emp_ros_1',
          branchId: 'br_main',
          month: '2026-12',
          status: 'approved',
          schedule: {
            'الاحد': { type: 'shift', start: '10:00', end: '18:00', hours: 8 },
            '1': { type: 'shift', start: '09:00', end: '17:00', hours: 8 }
          }
        }
      ],
      shifts: [
        // 2026-12-06 is Sunday: 10:30 vs 10:00 -> 30m late (not 08:00 -> 150m or 06:00 -> 270m)
        {
          id: 'sh_sun',
          employeeId: 'emp_ros_1',
          branchId: 'br_main',
          date: '2026-12-06',
          timeIn: '10:30',
          timeOut: '18:00',
          breakHours: 0,
          status: 'completed'
        },
        // 2026-12-07 is Monday (jsDay 1): 09:15 vs 09:00 -> 15m late
        {
          id: 'sh_mon',
          employeeId: 'emp_ros_1',
          branchId: 'br_main',
          date: '2026-12-07',
          timeIn: '09:15',
          timeOut: '17:00',
          breakHours: 0,
          status: 'completed'
        }
      ],
      requests: [],
      adjustments: [],
      lateIncidents: [],
      loans: []
    };

    const snap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp,
      settings,
      monthStr: '2026-12',
      todayStr: '2026-12-08'
    });

    assert.equal(snap.authoritativePayrollSummary.fixedStrictLateMinutes, 45);
    const sunRow = snap.authoritativeTimeline.rows.find((r) => r.date === '2026-12-06');
    const monRow = snap.authoritativeTimeline.rows.find((r) => r.date === '2026-12-07');
    assert.equal(sunRow.strictLateMinutes, 30);
    assert.equal(monRow.strictLateMinutes, 15);

    // Direct check of getEmployeeDayScheduleServer for month prioritization + hamza/numeric keys
    const directSun = getEmployeeDayScheduleServer(emp, '2026-12-06', settings, 'br_main');
    assert.equal(directSun?.start, '10:00');
    const directMon = getEmployeeDayScheduleServer(emp, '2026-12-07', settings, 'br_main');
    assert.equal(directMon?.start, '09:00');

    // Cross-branch isolation: empIso has ONLY a roster at br_other; br_main must NOT fall back to it
    const empIso = { ...emp, id: 'emp_iso_1', code: '602' };
    const isoSettings = {
      orgSettings: baseOrgSettings,
      branches: [
        { id: 'br_main', name: 'الفرع الرئيسي' },
        { id: 'br_other', name: 'الفرع الآخر' }
      ],
      employees: [empIso],
      rosters: [
        {
          id: 'ros_only_other',
          employeeId: 'emp_iso_1',
          branchId: 'br_other',
          month: '2026-12',
          status: 'approved',
          schedule: {
            'الاحد': { type: 'no_shift', isNoShift: true, isOff: false, start: '', end: '', hours: 0 }
          }
        }
      ],
      shifts: [
        {
          id: 'sh_iso_sun',
          employeeId: 'emp_iso_1',
          branchId: 'br_main',
          date: '2026-12-06',
          timeIn: '09:00',
          timeOut: '17:00',
          breakHours: 0,
          status: 'completed'
        }
      ],
      requests: [],
      adjustments: [],
      lateIncidents: [],
      loans: []
    };

    assert.equal(getEmployeeDayScheduleServer(empIso, '2026-12-06', isoSettings, 'br_main'), null);
    const isoSnap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp: empIso,
      settings: isoSettings,
      monthStr: '2026-12',
      todayStr: '2026-12-06'
    });
    assert.equal(isoSnap.authoritativePayrollSummary.noShiftDaysCount, 0);
    assert.equal(isoSnap.authoritativePayrollSummary.fixedDailyBreakdown['2026-12-06']?.isNoShift, false);
  });

  it('Test 7: monthly_hourly historical wageHistory cycle uses effective policy rate & breakHours for tiered late penalties', () => {
    const emp = {
      id: 'emp_mh_hist',
      code: '701',
      name: 'مريم عادل',
      branchId: 'br_main',
      wageMode: 'fixed_salary',
      salary: 5200, // current fixed salary (hourlyRate 25.00 without break) — must NOT be used for 2026-11!
      workHoursPerDay: 8,
      workDaysPerMonth: 26,
      breakHours: 0,
      fixedSalaryConfig: {
        monthlyBaseSalary: 5200,
        workHoursPerDay: 8,
        workDaysPerMonth: 26,
        breakHoursPerDay: 0,
        logicType: 'fixed_full',
        effectiveFromCycle: '2026-12'
      },
      wageHistory: [
        {
          effectiveFromCycle: '2026-11',
          wageMode: 'monthly_hourly',
          salary: 600, // 600 * 8 = 4800 -> dailyRate 184.62 -> netHours 7 -> hourlyRate 26.37
          workHoursPerDay: 8,
          workDaysPerMonth: 26,
          breakHours: 1
        },
        {
          effectiveFromCycle: '2026-12',
          wageMode: 'fixed_salary',
          salary: 5200,
          fixedSalaryConfig: {
            monthlyBaseSalary: 5200,
            workHoursPerDay: 8,
            workDaysPerMonth: 26,
            breakHoursPerDay: 0,
            logicType: 'fixed_full'
          }
        }
      ]
    };

    const customLatePolicy = {
      enabled: true,
      tiers: [
        {
          id: 't_over_30',
          minMinutes: 31,
          maxMinutes: 9999,
          name: '31+',
          penalties: [
            { occurrence: 1, action: 'deduction', label: 'خصم 60 دقيقة', deductionMinutes: 60, isDefaultBeyond: true }
          ]
        }
      ]
    };

    const settings = {
      orgSettings: { ...baseOrgSettings, latePenaltyPolicy: customLatePolicy },
      latePenaltyPolicy: customLatePolicy,
      branches: [{ id: 'br_main', name: 'الفرع الرئيسي' }],
      employees: [emp],
      rosters: [
        {
          id: 'ros_mh_nov',
          employeeId: 'emp_mh_hist',
          branchId: 'br_main',
          month: '2026-11',
          status: 'approved',
          schedule: {
            '2026-11-10': { type: 'shift', start: '08:00', end: '16:00', hours: 8 }
          }
        }
      ],
      shifts: [
        {
          id: 'sh_mh_nov',
          employeeId: 'emp_mh_hist',
          branchId: 'br_main',
          date: '2026-11-10',
          timeIn: '09:00', // 60m late -> 60m tiered deduction
          timeOut: '17:00', // 8 gross - 1 break = 7 net
          breakHours: 1,
          status: 'completed'
        }
      ],
      requests: [],
      adjustments: [],
      lateIncidents: [],
      loans: []
    };

    const novSnap = buildAuthoritativeEmployeeSnapshotPayroll({
      emp,
      settings,
      monthStr: '2026-11',
      todayStr: '2026-12-20'
    });
    const sum = novSnap.authoritativePayrollSummary;
    assert.equal(sum.wageMode, 'monthly_hourly');
    assert.equal(sum.hourlyRate, 26.37);
    // 60m * (26.37 / 60) = 26.37 (NOT 25.00 from current emp.salary=5200 / break=0!)
    assert.equal(sum.lateDeduction, 26.37);
    assert.equal(sum.lateDeductionMinutes, 60);
    assert.equal(sum.lateIncidentsList.length, 1);
    assert.equal(sum.lateIncidentsList[0].penaltyAmount, 26.37);
  });
});
