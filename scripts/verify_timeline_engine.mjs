import assert from 'node:assert';
import {
  getBranchOperatingHours,
  calcHourlyStaffDensity,
  calcSimultaneousOvertime,
  buildEmployeeTimelineData,
  calcBranchCoverageMetrics,
  timeToMinutes,
  minutesToTime
} from '../src/utils/branchTimelineEngine.js';

console.log('🧪 Starting Branch Timeline Engine Verification...');

// 1. Test Branch Operating Hours
const branch24h = { id: 'b1', name: 'فرع سعيد بكري', openingTime: '', closingTime: '' };
const branchLimited = { id: 'b2', name: 'فرع المحطة', openingTime: '08:00', closingTime: '02:00' };

const op24 = getBranchOperatingHours(branch24h);
assert.strictEqual(op24.is24h, true, 'Branch with empty times should be 24h');
assert.strictEqual(op24.isHourInOperatingWindow(3), true, 'Hour 3 should be in 24h branch');
assert.strictEqual(op24.expectedOperatingHours, 24, '24h branch should expect 24 operating hours');

const opLim = getBranchOperatingHours(branchLimited);
assert.strictEqual(opLim.is24h, false, 'Branch with 08:00-02:00 should not be 24h');
assert.strictEqual(opLim.expectedOperatingHours, 18, '08:00 to 02:00 next day is 18 operating hours');
assert.strictEqual(opLim.isHourInOperatingWindow(10), true, 'Hour 10 is in operating window');
assert.strictEqual(opLim.isHourInOperatingWindow(5), false, 'Hour 5 AM is closed (outside operating window)');

// 2. Test Time Conversion
assert.strictEqual(timeToMinutes('08:30'), 510);
assert.strictEqual(minutesToTime(510), '08:30');

// 3. Test Staff Density & Overlap
const mockEmployees = [
  { id: 'e1', name: 'د. أحمد', branchId: 'b1' },
  { id: 'e2', name: 'د. سارة', branchId: 'b1' },
  { id: 'e3', name: 'كاشير كريم', branchId: 'b1' }
];

const mockShifts = [
  // e1 works 08:00 to 16:00
  {
    id: 's1',
    employeeId: 'e1',
    branchId: 'b1',
    date: '2026-10-27',
    checkIn: '2026-10-27T08:00:00',
    checkOut: '2026-10-27T16:00:00',
    regularHours: 8,
    overtimeHours: 0
  },
  // e2 works 14:00 to 22:00 (Overlap from 14:00 to 16:00 with e1)
  {
    id: 's2',
    employeeId: 'e2',
    branchId: 'b1',
    date: '2026-10-27',
    checkIn: '2026-10-27T14:00:00',
    checkOut: '2026-10-27T22:00:00',
    regularHours: 8,
    overtimeHours: 0
  },
  // e3 works 15:00 to 20:00 (Overtime 18:00 to 20:00 while e2 is also present)
  {
    id: 's3',
    employeeId: 'e3',
    branchId: 'b1',
    date: '2026-10-27',
    checkIn: '2026-10-27T15:00:00',
    checkOut: '2026-10-27T20:00:00',
    regularHours: 3,
    overtimeHours: 2 // Overtime from 18:00 to 20:00
  }
];

const density = calcHourlyStaffDensity(mockShifts, '2026-10-27', branch24h, mockEmployees);
assert.strictEqual(density.length, 24, 'Density array must have 24 hours');
assert.strictEqual(density[7].count, 0, 'Hour 07:00 should have 0 staff');
assert.strictEqual(density[8].count, 1, 'Hour 08:00 should have 1 staff (e1)');
assert.strictEqual(density[14].count, 2, 'Hour 14:00 should have 2 staff (e1 + e2)');
assert.strictEqual(density[15].count, 3, 'Hour 15:00 should have 3 staff (e1 + e2 + e3)');
assert.strictEqual(density[17].count, 2, 'Hour 17:00 should have 2 staff (e2 + e3)');

// 4. Test Simultaneous Overtime Detection with Handover Grace Period
const simOvertimeStrict = calcSimultaneousOvertime(mockShifts, [], mockEmployees, '2026-10-27', branch24h, null, 0);
assert.strictEqual(simOvertimeStrict.length, 1, 'Should detect 1 employee with simultaneous overtime (0 grace)');
assert.strictEqual(simOvertimeStrict[0].employeeId, 'e3', 'e3 had overtime');
assert.strictEqual(simOvertimeStrict[0].simultaneousColleagues.length >= 1, true, 'e3 had colleagues present during overtime');
assert.strictEqual(simOvertimeStrict[0].simultaneousColleagues[0].name, 'د. سارة', 'e2 was present during e3 overtime');

// Overlap was 2 hours (120 mins). With 30 min grace period, chargeable is 90 mins (1.5 hrs).
const simOvertimeGrace30 = calcSimultaneousOvertime(mockShifts, [], mockEmployees, '2026-10-27', branch24h, null, 30);
assert.strictEqual(simOvertimeGrace30.length, 1, 'Still detected as it exceeds 30 min grace');
assert.strictEqual(simOvertimeGrace30[0].graceMinutesApplied, 30, 'Grace period applied should be 30');

// Test short overlap within grace period (e.g. 15 mins handover)
const mockShortOverlapShifts = [
  { id: 'so1', employeeId: 'e1', branchId: 'b1', date: '2026-10-27', timeIn: '08:00', timeOut: '16:15', overtimeHours: 0.25 },
  { id: 'so2', employeeId: 'e2', branchId: 'b1', date: '2026-10-27', timeIn: '16:00', timeOut: '00:00', overtimeHours: 0 }
];
// Overlap is 15 mins during handover. With grace = 30, it should be excused!
const shortSimGrace30 = calcSimultaneousOvertime(mockShortOverlapShifts, [], mockEmployees, '2026-10-27', branch24h, null, 30);
assert.strictEqual(shortSimGrace30.length, 0, 'Short 15 min handover overlap should be excused with 30 min grace');
// With grace = 0 (strict mode), it is caught!
const shortSimStrict = calcSimultaneousOvertime(mockShortOverlapShifts, [], mockEmployees, '2026-10-27', branch24h, null, 0);
assert.strictEqual(shortSimStrict.length, 1, 'With 0 min grace, 15 min overlap is detected in strict mode');

// 5. Test Overnight Cyclic Wrap-Around
const overnightShift = {
  id: 'on1',
  employeeId: 'e1',
  branchId: 'b1',
  date: '2026-11-09',
  timeIn: '17:18',
  timeOut: '00:33'
};
const empTimeline = buildEmployeeTimelineData({ id: 'e1', name: 'أدهم سمير' }, [overnightShift], [], '2026-11-09', branch24h, []);
assert.strictEqual(empTimeline.isOvernight, true, 'Shift should be overnight');
assert.strictEqual(empTimeline.segments.length, 2, 'Overnight shift must produce 2 cyclic segments');
assert.strictEqual(empTimeline.segments[0].type, 'overnight_evening', 'Segment 1 should be evening');
assert.strictEqual(empTimeline.segments[0].startMin, 1038, 'Start at 17:18 (1038m)');
assert.strictEqual(empTimeline.segments[0].endMin, 1440, 'End at 23:59 (1440m)');
assert.strictEqual(empTimeline.segments[1].type, 'overnight_morning', 'Segment 2 should be morning wrap');
assert.strictEqual(empTimeline.segments[1].startMin, 0, 'Start at 00:00 (0m)');
assert.strictEqual(empTimeline.segments[1].endMin, 33, 'End at 00:33 (33m)');

console.log('✅ ALL Branch Timeline Engine unit tests passed successfully!');

