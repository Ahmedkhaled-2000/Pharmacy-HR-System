import fs from 'fs';
import { getCycleDateRange } from '../src/utils/periodEngine.js';
import { getRealTodayStr } from '../src/utils/formatters.js';
import { getEmployeeDaySchedule, arabicWeekday } from '../src/utils/rosterEngine.js';
import { getEffectiveShiftHours } from '../src/utils/latePenaltyEngine.js';
import { calculateAuthoritativeCycleSummary } from '../src/utils/unifiedPayrollEngine.js';

async function main() {
  const state = JSON.parse(fs.readFileSync('full_state.json', 'utf8'));
  const emp = state.employees.find(e => e.code === '121');
  console.log('Employee:', emp.name, 'code:', emp.code, 'hireDate:', emp.hireDate);

  const monthStr = '2026-11';
  const range = getCycleDateRange(monthStr, state.orgSettings);
  console.log('Range:', range);

  const today = getRealTodayStr ? getRealTodayStr() : '2026-11-14';
  console.log('Today:', today);

  let dates = [];
  let cur = new Date(range.startDate);
  const end = new Date(range.endDate);
  while (cur <= end) {
    const cy = cur.getFullYear();
    const cm = cur.getMonth() + 1;
    const cd = cur.getDate();
    dates.push(`${cy}-${String(cm).padStart(2, '0')}-${String(cd).padStart(2, '0')}`);
    cur.setDate(cur.getDate() + 1);
  }

  // Let's test what getAbsenceDaysCount does in DataContext:
  const empIdStr = String(emp.id);
  const empCodeStr = String(emp.code);

  const absenceDates = [];
  for (const dateStr of dates) {
    if (dateStr >= today) continue;
    const daySchedule = getEmployeeDaySchedule(empIdStr, dateStr, state);
    if (!daySchedule || daySchedule.type === 'off' || daySchedule.isOff || daySchedule.variable || daySchedule.isVariable) continue;

    const dayName = arabicWeekday(dateStr);
    const isProfileRest = (
      (Array.isArray(emp?.weeklyRestDays) && emp.weeklyRestDays.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === dayName.replace(/[إأآ]/g, 'ا'))) ||
      (Array.isArray(emp?.weekly_off_days) && emp.weekly_off_days.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === dayName.replace(/[إأآ]/g, 'ا'))) ||
      (Array.isArray(emp?.offDays) && emp.offDays.some((d) => String(d).trim().replace(/[إأآ]/g, 'ا') === dayName.replace(/[إأآ]/g, 'ا')))
    );
    if (isProfileRest) continue;

    const hasShift = (state.shifts || []).some(s => {
      if (!s || s.date !== dateStr) return false;
      if (s.isCancelled || s.status === 'cancelled' || s.isRejectedPhoto || s.status === 'rejected_photo') return false;
      if (typeof s.statusLabel === 'string' && (s.statusLabel.includes('ملغي') || s.statusLabel.includes('مرفوض'))) return false;
      const matchEmp = String(s.employeeId) === empIdStr || (empCodeStr && String(s.employeeCode || s.employeeId) === empCodeStr);
      if (!matchEmp) return false;
      const effHours = getEffectiveShiftHours(s, state);
      return effHours > 0 || (s.timeIn && s.timeOut);
    });
    if (hasShift) continue;

    const allLeaveRequests = [...(state.leaveRequests || []), ...(state.requests || []), ...(state.leaveHistory || [])];
    const hasLeave = allLeaveRequests.some(r => {
      if (!r) return false;
      const matchesEmp = String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode || r.employeeId) === empCodeStr);
      if (!matchesEmp) return false;
      const isAppr = r.status === 'approved' || r.adminApproved;
      if (!isAppr) return false;
      const sDate = r.startDate || r.date;
      const eDate = r.endDate || r.startDate || r.date;
      return Boolean(sDate && eDate && sDate <= dateStr && eDate >= dateStr);
    });
    if (hasLeave) continue;

    absenceDates.push({ dateStr, dayName, daySchedule });
  }

  console.log('Absence dates in DataContext logic:', absenceDates);

  const empAdjs = (state.adjustments || []).filter(a => a.employeeId === emp.id || a.employeeCode === '121');
  console.log('Employee 121 adjustments:', empAdjs);
}

main().catch(console.error);
