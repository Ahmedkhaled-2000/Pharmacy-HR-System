import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  RefreshCw,
  Printer,
  FileSpreadsheet,
  AlertTriangle,
  Clock,
  Activity,
  Layers,
  ChevronRight,
  ChevronLeft,
  ArrowLeftRight,
  Info
} from 'lucide-react';
import BranchTimelineGantt from './BranchTimelineGantt';
import BranchStaffDensityChart from './BranchStaffDensityChart';
import BranchSimultaneousOvertimeCard from './BranchSimultaneousOvertimeCard';
import MultiBranchMatrixView from './MultiBranchMatrixView';
import PunchDrilldownModal from './PunchDrilldownModal';
import {
  getBranchOperatingHours,
  calcHourlyStaffDensity,
  calcSimultaneousOvertime,
  buildEmployeeTimelineData,
  calcBranchCoverageMetrics
} from '../../utils/branchTimelineEngine';
import { isBranchMatch } from '../../utils/branchMatcher';
import { getRealTodayStr } from '../../utils/formatters';
import { exportBranchTimelineExcel } from '../../utils/branchTimelineExcelExporter';
import { triggerDirectPrint } from '../../utils/printHelper';

/**
 * 🏢 BranchAttendanceTimelineModule
 * الشاشة المتكاملة لمتابعة بصمات الفرع وتداخل الورديات (Branch Punches & Overlap Timeline)
 * في قائمة الفروع بالإدارة العليا
 */
export default function BranchAttendanceTimelineModule({
  state,
  onSwitchSubTab,
  showToast
}) {
  const branches = useMemo(() => (state?.branches || []).filter((b) => b && b.id), [state?.branches]);
  const employees = useMemo(() => (state?.employees || []).filter((e) => e && e.id), [state?.employees]);
  const shifts = useMemo(() => state?.shifts || [], [state?.shifts]);
  const rosters = useMemo(() => state?.rosters || [], [state?.rosters]);

  // التاريخ المختار (افتراضي: تاريخ اليوم الفعلي في مصر)
  const [selectedDate, setSelectedDate] = useState(() => {
    return typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
  });

  // حساب دقيقة الوقت اللحظي اليوم (0 - 1440) بتوقيت القاهرة (Africa/Cairo — يدعم التوقيت الصيفي والشتوي تلقائياً)
  const [liveTick, setLiveTick] = useState(0);
  useEffect(() => {
    const today = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
    if (selectedDate !== today) return undefined;
    const timer = setInterval(() => setLiveTick((t) => t + 1), 30000);
    return () => clearInterval(timer);
  }, [selectedDate]);

  const liveMinute = useMemo(() => {
    void liveTick;
    const today = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
    if (selectedDate !== today) return null;
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Cairo',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).formatToParts(new Date());
      const h = parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10) % 24;
      const m = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);
      return h * 60 + m;
    } catch {
      const now = new Date();
      return ((now.getUTCHours() + 2) % 24) * 60 + now.getUTCMinutes();
    }
  }, [selectedDate, liveTick]);

  // الفرع المختار (افتراضي: الفرع الأول أو 'matrix' إذا رغب في المصفوفة)
  const [selectedBranchId, setSelectedBranchId] = useState(() => {
    return branches.length > 0 ? String(branches[0].id) : 'matrix';
  });

  // نمط العرض: 'single' (فرع محدد تفصيلي) أو 'matrix' (مصفوفة مقارنة كافة الفروع)
  const [viewMode, setViewMode] = useState('single');

  // الساعة المحددة في الرسم البياني لتسليط الضوء
  const [selectedHour, setSelectedHour] = useState(null);

  // تصفية الوظيفة في مخطط الكثافة الساعية
  const [roleFilter, setRoleFilter] = useState('all');

  // اتجاه خط الوقت (افتراضي: 'rtl' بحيث تبدأ 00:00 من اليمين بجوار اسم الموظف)
  const [timeDirection, setTimeDirection] = useState(() => {
    try {
      return localStorage.getItem('branch_timeline_direction') || 'rtl';
    } catch {
      return 'rtl';
    }
  });

  // مراجع مزامنة التمرير الأفقي بين المخطط الزمني (Gantt) والرسم البياني للكثافة (Density Chart)
  const ganttScrollRef = useRef(null);
  const ganttTrackRef = useRef(null);
  const densityScrollRef = useRef(null);
  const densityTrackRef = useRef(null);
  const scrollSyncLockRef = useRef(null);

  const syncTrackScroll = useCallback((source) => {
    if (scrollSyncLockRef.current && scrollSyncLockRef.current !== source) return;

    const srcScrollEl = source === 'gantt' ? ganttScrollRef.current : densityScrollRef.current;
    const srcTrackEl = source === 'gantt' ? ganttTrackRef.current : densityTrackRef.current;
    const dstScrollEl = source === 'gantt' ? densityScrollRef.current : ganttScrollRef.current;
    const dstTrackEl = source === 'gantt' ? densityTrackRef.current : ganttTrackRef.current;
    if (!srcScrollEl || !srcTrackEl || !dstScrollEl || !dstTrackEl) return;

    const srcScrollRect = srcScrollEl.getBoundingClientRect();
    const srcTrackRect = srcTrackEl.getBoundingClientRect();
    const dstScrollRect = dstScrollEl.getBoundingClientRect();
    const dstTrackRect = dstTrackEl.getBoundingClientRect();
    if (srcTrackRect.width <= 0 || dstTrackRect.width <= 0) return;

    const isRTL = timeDirection === 'rtl';
    const srcCenterX = srcScrollRect.left + srcScrollRect.width / 2;
    const rawU = isRTL
      ? (srcTrackRect.right - srcCenterX) / srcTrackRect.width
      : (srcCenterX - srcTrackRect.left) / srcTrackRect.width;
    const u = Math.max(0, Math.min(1, rawU));

    const dstCenterX = dstScrollRect.left + dstScrollRect.width / 2;
    const targetPointX = isRTL
      ? dstTrackRect.right - u * dstTrackRect.width
      : dstTrackRect.left + u * dstTrackRect.width;
    const deltaX = targetPointX - dstCenterX;
    if (Math.abs(deltaX) < 1) return;

    scrollSyncLockRef.current = source;
    dstScrollEl.scrollLeft += deltaX;
    requestAnimationFrame(() => {
      scrollSyncLockRef.current = null;
    });
  }, [timeDirection]);

  // حالة تحديث البيانات
  const [isRefreshing, setIsRefreshing] = useState(false);

  // حالة نافذة المعاينة السريعة للبصمات
  const [selectedDrilldown, setSelectedDrilldown] = useState(null);

  // الفرع النشط حالياً
  const currentBranch = useMemo(() => {
    return branches.find((b) => String(b.id) === String(selectedBranchId)) || branches[0] || null;
  }, [branches, selectedBranchId]);

  // ساعات عمل الفرع المعتمدة من ملفه (24 ساعة أو ساعات محددة)
  const branchOperatingHours = useMemo(() => {
    return getBranchOperatingHours(currentBranch);
  }, [currentBranch]);

  // موظفو الفرع المختار (مطابقة شاملة وموحدة 100% تطابق دليل الموظفين ووحدة الحضور وتشمل التعيين الأساسي، المتعدد، الانتداب، الروستر، والبصمات)
  const branchEmployees = useMemo(() => {
    if (!currentBranch) return [];

    return employees.filter((emp) => {
      if (!emp || !emp.id) return false;

      // 1. فحص وجود تعيين نشط للموظف في هذا الفرع حالياً (أساسي أو متعدد)
      const hasActiveInThisBranch = isBranchMatch(emp.branchId || emp.branchCode || emp.branchName || emp.branch, currentBranch) ||
        (Array.isArray(emp.branchesDetails) && emp.branchesDetails.some((bd) => {
          if (!bd || bd.status === 'cycle_terminated' || bd.isTerminatedInCycle || bd.status === 'terminated' || bd.isResigned) return false;
          return isBranchMatch(bd.branchId || bd.id || bd.code || bd.branchName || bd.name, currentBranch);
        }));

      // 2. فحص الاستقالة أو إنهاء الخدمة أو النقل من هذا الفرع المحدد (Branch-Specific Resignation/Termination)
      // إذا كان الموظف مسجلاً في الأرشيف التاريخي للفرع أو تم إنهاء خدمته فيه وليس لديه تعيين نشط حالياً بهذا الفرع،
      // يُستبعد تماماً ولا يظهر إلا إذا سجل بصمة فعلية اليوم بهذا الفرع حصراً
      const isTerminatedFromThisBranch =
        (Array.isArray(emp.archivedBranchesDetails) && emp.archivedBranchesDetails.some((ab) => isBranchMatch(ab.branchId, currentBranch))) ||
        (Array.isArray(emp.branchesDetails) && emp.branchesDetails.some((bd) => isBranchMatch(bd.branchId, currentBranch) && (bd.status === 'cycle_terminated' || bd.isTerminatedInCycle || bd.status === 'terminated' || bd.isResigned)));

      if (!hasActiveInThisBranch && isTerminatedFromThisBranch) {
        const hasShiftInThisBranchToday = Array.isArray(shifts) && shifts.some((s) => {
          if (!s || s.status === 'cancelled' || s.isCancelled) return false;
          const sDate = String(s.date || '').slice(0, 10);
          if (sDate !== selectedDate) return false;
          const isEmpMatch = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
          if (!isEmpMatch) return false;
          return isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, currentBranch);
        });
        if (!hasShiftInThisBranchToday) return false;
        return true;
      }

      // 3. استبعاد الموظفين المستقيلين أو غير النشطين كلياً في المنظومة ما لم تكن لهم وردية مسجلة اليوم بالفرع
      if (emp.is_active === false || emp.status === 'تم الاستقالة' || emp.status === 'resigned') {
        const hasShiftToday = Array.isArray(shifts) && shifts.some((s) => {
          if (!s || s.status === 'cancelled' || s.isCancelled) return false;
          const sDate = String(s.date || '').slice(0, 10);
          if (sDate !== selectedDate) return false;
          const isEmpMatch = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
          if (!isEmpMatch) return false;
          return isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, currentBranch);
        });
        if (!hasShiftToday) return false;
      }

      // 4. المطابقة المباشرة للفرع الأساسي بكامل كائن الفرع (معرف، كود، اسم)
      const matchPrimary = isBranchMatch(emp.branchId || emp.branchCode || emp.branchName || emp.branch, currentBranch);
      if (matchPrimary) return true;

      // 5. المطابقة عبر التعيينات المتعددة والتاريخية النشطة بالفرع (branchesDetails)
      const matchDetails = Array.isArray(emp.branchesDetails) && emp.branchesDetails.some((bd) => {
        if (!bd || bd.status === 'cycle_terminated' || bd.isTerminatedInCycle || bd.status === 'terminated' || bd.isResigned) return false;
        return isBranchMatch(bd.branchId || bd.id || bd.code || bd.branchName || bd.name, currentBranch);
      });
      if (matchDetails) return true;

      // 6. المطابقة عبر الانتداب الساري إلى هذا الفرع (secondments)
      const isSecondedToBranch = Array.isArray(state?.secondments) && state.secondments.some((sec) => {
        if (!sec || sec.status === 'RECALLED' || sec.status === 'CANCELLED' || sec.isDeleted) return false;
        const isEmpMatch = String(sec.employeeId) === String(emp.id) || (emp.code && String(sec.employeeCode) === String(emp.code));
        if (!isEmpMatch) return false;
        if (sec.startDate && selectedDate < String(sec.startDate).slice(0, 10)) return false;
        if (sec.endDate && selectedDate > String(sec.endDate).slice(0, 10)) return false;
        return isBranchMatch(sec.targetBranchId, currentBranch);
      });
      if (isSecondedToBranch) return true;

      // 7. المطابقة عبر الجداول الشهرية المعتمدة (Rosters) لهذا الفرع في تاريخ اليوم حصراً
      const hasRosterToday = Array.isArray(rosters) && rosters.some((r) => {
        if (!r || r.isDeleted) return false;
        const isEmpMatch = String(r.employeeId) === String(emp.id) || (emp.code && String(r.employeeCode) === String(emp.code));
        if (!isEmpMatch) return false;
        if (!isBranchMatch(r.branchId || r.branchCode || r.branchName, currentBranch)) return false;
        if (r.month && String(r.month).slice(0, 7) !== selectedDate.slice(0, 7)) return false;
        const dayNum = parseInt(selectedDate.slice(8, 10), 10);
        if (r.shifts && typeof r.shifts === 'object') {
          const dayVal = r.shifts[dayNum] || r.shifts[String(dayNum)];
          if (!dayVal || dayVal === 'off' || dayVal.isOff) return false;
          return true;
        }
        return false;
      });
      if (hasRosterToday) return true;

      // 8. المطابقة عبر بصمات وورديات الفرع الفعلية لليوم المختار (shifts)
      const hasShiftInBranchToday = Array.isArray(shifts) && shifts.some((s) => {
        if (!s || s.status === 'cancelled' || s.isCancelled) return false;
        const sDate = String(s.date || '').slice(0, 10);
        if (sDate !== selectedDate) return false;
        const isEmpMatch = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
        if (!isEmpMatch) return false;
        return isBranchMatch(s.branchId || s.actualBranchId || s.branchCode || s.branchName, currentBranch);
      });
      if (hasShiftInBranchToday) return true;

      // 9. المطابقة عبر الورديات الحية النشطة في الكشك (activeShifts)
      if (state?.activeShifts && typeof state?.activeShifts === 'object') {
        const activeShift = state.activeShifts[String(emp.id)] || (emp.code && state.activeShifts[String(emp.code)]);
        if (activeShift && isBranchMatch(activeShift.branchId || activeShift.actualBranchId, currentBranch)) {
          return true;
        }
      }

      return false;
    });
  }, [employees, currentBranch, shifts, rosters, state?.secondments, state?.activeShifts, selectedDate]);

  // فترة سماح تسليم وتسلم الوردية بالدقائق (افتراضياً 30 دقيقة - قابلة للتخصيص اليدوي)
  const [handoverGraceMinutes, setHandoverGraceMinutes] = useState(30);

  // حساب حالات الساعات الإضافية المتزامنة مع تطبيق فترة سماح تسليم الوردية (نفس الوظيفة فقط + استثناء مدير الفرع + الروستر الشهري)
  const simultaneousOvertimeList = useMemo(() => {
    if (!currentBranch) return [];
    return calcSimultaneousOvertime(shifts, rosters, branchEmployees, selectedDate, currentBranch, liveMinute, handoverGraceMinutes, state);
  }, [shifts, rosters, branchEmployees, selectedDate, currentBranch, liveMinute, handoverGraceMinutes, state]);

  // تجهيز أسطر الموظفين للمخطط الزمني
  const timelineRows = useMemo(() => {
    return branchEmployees.map((emp) => {
      return buildEmployeeTimelineData(emp, shifts, rosters, selectedDate, currentBranch, simultaneousOvertimeList, liveMinute, state);
    });
  }, [branchEmployees, shifts, rosters, selectedDate, currentBranch, simultaneousOvertimeList, liveMinute, state]);

  // ملخص رادار الأدوار المباشر فوق المخطط الزمني
  const roleRadarSummary = useMemo(() => {
    const map = new Map();
    for (const row of timelineRows) {
      if (!row) continue;
      const rg = row.roleGroup || { groupKey: 'staff', groupLabel: 'موظف', isExempt: false };
      if (!map.has(rg.groupKey)) {
        map.set(rg.groupKey, {
          groupKey: rg.groupKey,
          groupLabel: rg.groupLabel,
          isExempt: Boolean(rg.isExempt || row.isBranchManagerExempt),
          total: 0,
          attended: 0,
          active: 0
        });
      }
      const entry = map.get(rg.groupKey);
      entry.total += 1;
      if (row.hasAttendance) entry.attended += 1;
      if (row.isActive) entry.active += 1;
    }
    return Array.from(map.values());
  }, [timelineRows]);

  // حساب كثافة وتداخل الموظفين لكل ساعة (الكلي للمؤشرات والتصدير + المصفى بالوظيفة للرسم البياني)
  const baseHourlyDensity = useMemo(() => {
    return calcHourlyStaffDensity(shifts, selectedDate, currentBranch, branchEmployees, liveMinute, 'all');
  }, [shifts, selectedDate, currentBranch, branchEmployees, liveMinute]);

  const hourlyDensity = useMemo(() => {
    if (!roleFilter || roleFilter === 'all') return baseHourlyDensity;
    return calcHourlyStaffDensity(shifts, selectedDate, currentBranch, branchEmployees, liveMinute, roleFilter);
  }, [baseHourlyDensity, shifts, selectedDate, currentBranch, branchEmployees, liveMinute, roleFilter]);

  // مؤشرات الأداء والتغطية
  const coverageMetrics = useMemo(() => {
    return calcBranchCoverageMetrics(baseHourlyDensity, shifts, currentBranch, simultaneousOvertimeList);
  }, [baseHourlyDensity, shifts, currentBranch, simultaneousOvertimeList]);

  // التنقل السريع بين الأيام
  const handleShiftDay = (direction) => {
    const current = new Date(selectedDate);
    current.setDate(current.getDate() + direction);
    setSelectedDate(current.toISOString().slice(0, 10));
  };

  const handleSetToday = () => {
    setSelectedDate(new Date().toISOString().slice(0, 10));
  };

  // تحديث البيانات
  const handleRefresh = () => {
    setIsRefreshing(true);
    setTimeout(() => {
      setIsRefreshing(false);
      if (typeof showToast === 'function') {
        showToast('تم تحديث بيانات بصمات وتداخل الفرع بنجاح', 'success');
      }
    }, 350);
  };

  // الانتقال من المصفوفة إلى فرع محدد
  const handleSelectBranchFromMatrix = (branchId, dateVal) => {
    setSelectedBranchId(String(branchId));
    if (dateVal) setSelectedDate(dateVal);
    setViewMode('single');
  };

  const handleToggleTimeDirection = () => {
    const next = timeDirection === 'rtl' ? 'ltr' : 'rtl';
    setTimeDirection(next);
    try {
      localStorage.setItem('branch_timeline_direction', next);
    } catch { }
    if (typeof showToast === 'function') {
      showToast(next === 'rtl' ? 'تم ضبط خط الساعات ليبدأ من اليمين (00:00)' : 'تم ضبط خط الساعات ليبدأ من اليسار (00:00)', 'info');
    }
  };

  // تصدير مصنف الإكسل البصري الشامل بالرسم البياني وتداخل الورديات
  const handleExportExcel = async () => {
    try {
      await exportBranchTimelineExcel({
        timelineRows,
        currentBranch,
        selectedDate,
        branchOperatingHours,
        hourlyDensity: baseHourlyDensity,
        coverageMetrics,
        simultaneousOvertimeList,
        rosters,
        state,
        graceMinutes: handoverGraceMinutes,
        orgSettings: state?.orgSettings,
        showToast
      });
    } catch (err) {
      console.error('Failed to export branch timeline excel:', err);
      if (typeof showToast === 'function') {
        showToast('حدث خطأ أثناء تصدير ملف الإكسل', 'error');
      }
    }
  };

  // بناء كود HTML نظيف ومعزول 100% للطباعة بصيغة A4 بالعرض (Landscape)
  const buildIsolatedTimelinePrintHTML = () => {
    const orgName = state?.orgSettings?.name || 'مجموعة صيدليات النخبة';
    const bName = currentBranch?.name || 'الفرع';
    const opHours = branchOperatingHours?.label || '24 ساعة';

    const exportDateStr = new Date(selectedDate).toLocaleDateString('ar-EG', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
    const printTimeStr = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

    // بناء ساعات الـ 24 ساعة حسب اتجاه timeDirection
    const hoursArray = Array.from({ length: 24 }).map((_, h) => h);

    const hoursHeaderHTML = hoursArray.map(h => {
      const isInBranch = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;
      const bg = isInBranch ? '#f8fafc' : '#e2e8f0';
      const color = isInBranch ? '#0f172a' : '#94a3b8';
      return `<th style="background: ${bg}; color: ${color}; font-size: 8px; font-weight: 700; padding: 4px 1px; width: 2.7%; text-align: center; border: 1px solid #cbd5e1;">${String(h).padStart(2, '0')}</th>`;
    }).join('');

    const rowsHTML = timelineRows.map((r, idx) => {
      const emp = r.employee || {};
      const segments = Array.isArray(r.segments) && r.segments.length > 0
        ? r.segments
        : (r.intervals || (r.interval ? [r.interval] : []));
      const hasAttendance = r.hasAttendance;
      const simOt = r.simultaneousOvertime;
      const isExempt = Boolean(r.isBranchManagerExempt || r.isExempt);

      const hourlyCells = hoursArray.map((h) => {
        const sampleMinute = h * 60 + 30;
        const hourStart = h * 60;
        const hourEnd = (h + 1) * 60;
        let isPresent = false;
        let matchedSeg = null;
        if (hasAttendance && segments.length > 0) {
          for (const seg of segments) {
            if (!seg) continue;
            if (seg.isOvernight && !seg.type && !seg.isCarryOverFromPrevDay && !seg.isNextDayWrapAround && seg.endMin < seg.startMin) {
              if (sampleMinute >= seg.startMin || sampleMinute <= seg.endMin) {
                isPresent = true;
                matchedSeg = seg;
                break;
              }
            } else if (seg.isCarryOverFromPrevDay || seg.isNextDayWrapAround) {
              const overlap = Math.min(seg.endMin, hourEnd) - Math.max(seg.startMin, hourStart);
              if (overlap > 0 || (sampleMinute >= seg.startMin && sampleMinute <= seg.endMin)) {
                isPresent = true;
                matchedSeg = seg;
                break;
              }
            } else if (sampleMinute >= seg.startMin && sampleMinute <= seg.endMin) {
              isPresent = true;
              matchedSeg = seg;
              break;
            }
          }
        }

        const isInBranch = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;

        if (isPresent && matchedSeg) {
          let cellBg = '#10b981';
          let label = '✓';
          if (matchedSeg.isActive) {
            cellBg = '#0284c7';
            label = 'جاري';
          } else if (matchedSeg.isNextDayWrapAround) {
            cellBg = '#d97706';
            label = '↪ ليلي';
          } else if (simOt) {
            cellBg = '#ea580c';
            label = 'تداخل';
          } else if (matchedSeg.isCarryOverFromPrevDay) {
            cellBg = '#d97706';
            label = '◀ ليلي';
          } else if (matchedSeg.isOvernight || matchedSeg.type?.startsWith('overnight')) {
            cellBg = '#d97706';
            label = 'ليلي';
          }
          return `<td style="background: ${cellBg}; color: #ffffff; font-size: 7px; font-weight: 800; text-align: center; border: 1px solid #cbd5e1; padding: 2px 0;">${label}</td>`;
        } else {
          const bg = isInBranch ? (idx % 2 === 0 ? '#ffffff' : '#f8fafc') : '#f1f5f9';
          return `<td style="background: ${bg}; border: 1px solid #e2e8f0; padding: 2px 0;"></td>`;
        }
      }).join('');

      const exemptBadgeHTML = isExempt
        ? `<span style="background: #e0f2fe; color: #0369a1; border: 1px solid #7dd3fc; border-radius: 4px; padding: 0 4px; font-size: 7.5px; font-weight: 800; margin-right: 4px;">🛡️ مستثنى</span>`
        : '';
      const rosterHintHTML = r.rosterScheduledLabel
        ? `<div style="font-size: 7.5px; color: #64748b;">روستر: ${r.rosterScheduledLabel}</div>`
        : '';

      return `
        <tr style="height: 24px;">
          <td style="font-weight: bold; text-align: center; border: 1px solid #cbd5e1; font-size: 9px;">${idx + 1}</td>
          <td style="text-align: right; font-weight: bold; padding: 2px 5px; border: 1px solid #cbd5e1; font-size: 9.5px; white-space: nowrap;">${emp.name || 'موظف'}${exemptBadgeHTML}</td>
          <td style="text-align: right; color: #475569; padding: 2px 4px; border: 1px solid #cbd5e1; font-size: 8.5px; white-space: nowrap;"><div>${emp.jobTitle || emp.role || 'موظف'}</div>${rosterHintHTML}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; font-size: 9px; font-weight: bold; direction: ltr;">${r.firstPunch || '--:--'}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; font-size: 9px; font-weight: bold; direction: ltr;">${r.lastPunch || '--:--'}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; font-size: 9px; font-weight: bold; color: #0284c7; direction: ltr;">${r.totalHoursFormatted ? `${r.totalHoursFormatted} س` : '--:--'}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; font-size: 8.5px; font-weight: bold; color: ${isExempt ? '#0369a1' : (hasAttendance ? '#15803d' : '#64748b')};">${r.statusLabel}</td>
          ${hourlyCells}
        </tr>
      `;
    }).join('');

    // سطر كثافة الموظفين بالساعة
    const densityCells = hoursArray.map(h => {
      const dItem = baseHourlyDensity.find(d => d.hour === h);
      const count = dItem ? dItem.count : 0;
      const isInBranch = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;
      const isPharmGap = Boolean(dItem?.isPharmacistGap);
      let bg = '#10b981';
      const color = '#ffffff';
      if (!isInBranch) {
        bg = '#94a3b8';
      } else if (count === 0) {
        bg = '#ef4444';
      } else if (isPharmGap) {
        bg = '#ea580c';
      } else if (count === 1) {
        bg = '#f59e0b';
      } else if (count >= 4) {
        bg = '#6366f1';
      }
      return `<td style="background: ${bg}; color: ${color}; font-weight: 900; font-size: 8.5px; text-align: center; border: 1px solid #cbd5e1; padding: 3px 0;" title="${isPharmGap ? 'عجز صيدلي' : ''}">${count}</td>`;
    }).join('');

    const covPercent = coverageMetrics?.coveragePercent ?? 0;
    const gapHours = coverageMetrics?.gapHoursCount ?? 0;
    const pharmGapHours = coverageMetrics?.pharmacistGapHoursCount ?? 0;
    const peakStaff = coverageMetrics?.peakStaffCount ?? coverageMetrics?.maxStaff ?? 0;
    const maxNonMgr = coverageMetrics?.maxNonManagerStaff ?? peakStaff;
    const presentStaff = timelineRows.filter(r => r.hasAttendance).length;

    return `
      <div style="direction: rtl; font-family: 'Cairo', 'Tajawal', sans-serif; padding: 0 4px; width: 100%;">
        <!-- ترويسة التقرير الرسمية -->
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0f766e; padding-bottom: 6px; margin-bottom: 8px;">
          <div>
            <div style="font-size: 15px; font-weight: 900; color: #0f766e;">${orgName}</div>
            <div style="font-size: 13px; font-weight: 800; color: #0f172a; margin-top: 2px;">⏱️ تقرير متابعة بصمات الفرع وتداخل الورديات اليومية (24H Timeline Gantt)</div>
            <div style="font-size: 10px; color: #475569; margin-top: 2px;">
              فرع: <strong style="color: #0f172a;">${bName}</strong> | ساعات العمل المعتمدة: <strong>${opHours}</strong> | تاريخ اليوم: <strong>${exportDateStr}</strong> | التداخل: <strong>نفس الوظيفة فقط (مدير الفرع مستثنى)</strong>
            </div>
          </div>
          <div style="text-align: left; font-size: 9px; color: #64748b;">
            <div>تاريخ الاستخراج: ${selectedDate}</div>
            <div>وقت الطباعة: ${printTimeStr}</div>
            <div style="color: #0f766e; font-weight: bold; margin-top: 2px;">نظام إدارة الصيدليات الموحد</div>
          </div>
        </div>

        <!-- بطاقات الـ KPI الإحصائية المدمجة للطباعة -->
        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 8px;">
          <div style="border: 1px solid #86efac; background: #f0fdf4; border-radius: 6px; padding: 4px 8px; text-align: center;">
            <div style="font-size: 8.5px; color: #166534; font-weight: bold;">نسبة التغطية الفعلية</div>
            <div style="font-size: 13px; font-weight: 900; color: #15803d;">${covPercent}% <span style="font-size: 9px; font-weight: normal;">(${presentStaff}/${timelineRows.length})</span></div>
          </div>
          <div style="border: 1px solid ${pharmGapHours > 0 || gapHours > 0 ? '#fca5a5' : '#86efac'}; background: ${pharmGapHours > 0 || gapHours > 0 ? '#fef2f2' : '#f0fdf4'}; border-radius: 6px; padding: 4px 8px; text-align: center;">
            <div style="font-size: 8.5px; color: ${pharmGapHours > 0 || gapHours > 0 ? '#991b1b' : '#166534'}; font-weight: bold;">ساعات عجز الصيادلة والخلو</div>
            <div style="font-size: 12px; font-weight: 900; color: ${pharmGapHours > 0 || gapHours > 0 ? '#dc2626' : '#15803d'};">${pharmGapHours} س عجز صيادلة <span style="font-size: 8.5px; font-weight: 700;">(خلو: ${gapHours} س)</span></div>
          </div>
          <div style="border: 1px solid #bae6fd; background: #f0f9ff; border-radius: 6px; padding: 4px 8px; text-align: center;">
            <div style="font-size: 8.5px; color: #075985; font-weight: bold;">أعلى ذروة تواجد (Overlap)</div>
            <div style="font-size: 12.5px; font-weight: 900; color: #0284c7;">${peakStaff} موظفين <span style="font-size: 8.5px; font-weight: 700;">(غير المدير: ${maxNonMgr})</span></div>
          </div>
          <div style="border: 1px solid #fde68a; background: #fffbeb; border-radius: 6px; padding: 4px 8px; text-align: center;">
            <div style="font-size: 8.5px; color: #92400e; font-weight: bold;">دليل الألوان (نفس الوظيفة)</div>
            <div style="font-size: 8px; color: #475569; font-weight: bold; margin-top: 2px;">
              <span style="color: #10b981;">■ عادي</span> · <span style="color: #0284c7;">■ جاري</span> · <span style="color: #ea580c;">■ تداخل</span> · <span style="color: #d97706;">■ ليلي</span>
            </div>
          </div>
        </div>

        <!-- جدول المخطط الزمني الكامل 24 ساعة -->
        <table style="width: 100%; border-collapse: collapse; table-layout: fixed; margin-bottom: 8px;">
          <thead>
            <tr style="background: #1e293b; color: #ffffff; height: 24px;">
              <th style="width: 25px; border: 1px solid #cbd5e1; font-size: 9px; text-align: center;">#</th>
              <th style="width: 130px; border: 1px solid #cbd5e1; font-size: 9.5px; text-align: right; padding-right: 5px;">اسم الموظف</th>
              <th style="width: 85px; border: 1px solid #cbd5e1; font-size: 8.5px; text-align: right; padding-right: 4px;">الوظيفة</th>
              <th style="width: 50px; border: 1px solid #cbd5e1; font-size: 8.5px; text-align: center;">أول بصمة</th>
              <th style="width: 50px; border: 1px solid #cbd5e1; font-size: 8.5px; text-align: center;">آخر بصمة</th>
              <th style="width: 45px; border: 1px solid #cbd5e1; font-size: 8.5px; text-align: center;">الساعات</th>
              <th style="width: 65px; border: 1px solid #cbd5e1; font-size: 8.5px; text-align: center;">حالة اليوم</th>
              ${hoursHeaderHTML}
            </tr>
          </thead>
          <tbody>
            ${rowsHTML}
            <!-- سطر الكثافة بالساعة -->
            <tr style="height: 22px; background: #f1f5f9;">
              <td colspan="7" style="font-weight: 900; font-size: 8.5px; text-align: left; padding-left: 6px; border: 1px solid #cbd5e1; color: #1e293b;">
                👥 عدد المتواجدين بالساعة (Hourly Density):
              </td>
              ${densityCells}
            </tr>
          </tbody>
        </table>

        <!-- خانة التوقيعات والاعتماد الرسمي أسفل التقرير -->
        <div style="display: flex; justify-content: space-between; align-items: center; border-top: 1px dashed #cbd5e1; padding-top: 6px; margin-top: 6px; font-size: 9px; color: #475569;">
          <div>توقيع مدير الفرع: ____________________________</div>
          <div>توقيع المشرف الإداري: ____________________________</div>
          <div>اعتماد إدارة الموارد البشرية: ____________________________</div>
        </div>
      </div>
    `;
  };

  // الطباعة المعزولة بصيغة A4 بالعرض
  const handlePrint = () => {
    const html = buildIsolatedTimelinePrintHTML();
    triggerDirectPrint(html, `تقرير_بصمات_${currentBranch?.name || 'الفرع'}_${selectedDate}`, 'landscape');
  };

  return (
    <div className="bylaws-card" style={{ padding: '24px', direction: 'rtl' }}>
      {/* ── شريط التنقل العلوي بين أقسام الفروع ── */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '20px',
          paddingBottom: '14px',
          borderBottom: '1px solid #e2e8f0'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onSwitchSubTab('list')}
            style={{ fontWeight: 700, fontSize: '13px' }}
          >
            🏢 إدارة الفروع
          </button>
          <span style={{ color: '#cbd5e1' }}>/</span>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onSwitchSubTab('roster')}
            style={{ fontWeight: 700, fontSize: '13px' }}
          >
            📅 الجدول الشهري (Roster)
          </button>
          <span style={{ color: '#cbd5e1' }}>/</span>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => onSwitchSubTab('sales')}
            style={{ fontWeight: 700, fontSize: '13px' }}
          >
            📈 المبيعات والتارجت
          </button>
          <span style={{ color: '#cbd5e1' }}>/</span>
          <span
            style={{
              background: '#e0f2fe',
              color: '#0369a1',
              padding: '4px 12px',
              borderRadius: '20px',
              fontWeight: 800,
              fontSize: '13px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            ⏱️ متابعة بصمات الفرع وتداخل الورديات
          </span>
        </div>

        {/* أزرار التبديل والتصدير */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={() => setViewMode(viewMode === 'single' ? 'matrix' : 'single')}
            style={{
              background: viewMode === 'matrix' ? '#0284c7' : '#f8fafc',
              color: viewMode === 'matrix' ? '#ffffff' : '#0369a1',
              border: '1px solid #bae6fd',
              borderRadius: '8px',
              padding: '6px 14px',
              fontSize: '13px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <Layers size={15} />
            <span>{viewMode === 'matrix' ? '🏢 عرض الفرع المفرد' : '🌐 مصفوفة كافة الفروع'}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleTimeDirection}
            style={{
              background: timeDirection === 'rtl' ? '#eff6ff' : '#f8fafc',
              color: '#0284c7',
              border: '1px solid #bae6fd',
              borderRadius: '8px',
              padding: '6px 12px',
              fontSize: '12.5px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 1px 2px rgba(0,0,0,0.03)'
            }}
            title="تبديل اتجاه خط الساعات بين اليمين (00:00) واليسار"
          >
            <ArrowLeftRight size={14} />
            <span>{timeDirection === 'rtl' ? 'الساعات: 00:00 يميناً' : 'الساعات: 00:00 يساراً'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            style={{
              background: '#f0fdf4',
              color: '#15803d',
              border: '1px solid #bbf7d0',
              borderRadius: '8px',
              padding: '6px 12px',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 1px 2px rgba(0,0,0,0.03)'
            }}
            title="تصدير مصنف إكسل ذكي بالرسم البياني وتداخل الورديات"
          >
            <FileSpreadsheet size={15} />
            <span>Excel (بصري + تداخل)</span>
          </button>

          <button
            type="button"
            onClick={handlePrint}
            style={{
              background: '#f8fafc',
              color: '#475569',
              border: '1px solid #cbd5e1',
              borderRadius: '8px',
              padding: '6px 12px',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 1px 2px rgba(0,0,0,0.03)'
            }}
            title="طباعة تقرير المخطط الزمني المعزول A4 بالعرض"
          >
            <Printer size={15} />
            <span>طباعة المخطط (A4)</span>
          </button>
        </div>
      </div>

      {/* ── شريط أدوات التصفية والتحكم (التاريخ والفرع) ── */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '14px',
          background: '#f8fafc',
          border: '1px solid #e2e8f0',
          borderRadius: '12px',
          padding: '14px 18px',
          marginBottom: '20px'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: '#0f172a' }}>
            متابعة البصمات اليومية
          </h2>

          {/* محدد الفرع */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '13px', fontWeight: 700, color: '#475569' }}>الفرع:</span>
            <select
              value={selectedBranchId}
              onChange={(e) => {
                setSelectedBranchId(e.target.value);
                if (viewMode === 'matrix') setViewMode('single');
              }}
              style={{
                padding: '6px 14px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                fontSize: '13.5px',
                fontWeight: 800,
                color: '#0f172a',
                background: '#ffffff'
              }}
            >
              {branches.map((b) => {
                const op = getBranchOperatingHours(b);
                return (
                  <option key={b.id} value={b.id}>
                    {b.name} ({op.is24h ? '24 ساعة' : op.label})
                  </option>
                );
              })}
            </select>
          </div>

          {/* محدد التاريخ مع أزرار التنقل السريع */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontSize: '13px', fontWeight: 700, color: '#475569' }}>التاريخ:</span>
            <div style={{ display: 'flex', alignItems: 'center', background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '2px 4px' }}>
              <button
                type="button"
                onClick={() => handleShiftDay(-1)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px', color: '#64748b' }}
                title="اليوم السابق"
              >
                <ChevronRight size={16} />
              </button>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                style={{
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 800,
                  color: '#0f172a',
                  padding: '4px 6px',
                  outline: 'none'
                }}
              />
              <button
                type="button"
                onClick={() => handleShiftDay(1)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px', color: '#64748b' }}
                title="اليوم التالي"
              >
                <ChevronLeft size={16} />
              </button>
            </div>
            <button
              type="button"
              onClick={handleSetToday}
              style={{
                background: '#e0f2fe',
                color: '#0369a1',
                border: '1px solid #bae6fd',
                borderRadius: '6px',
                padding: '4px 10px',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              اليوم
            </button>
          </div>

          {/* ⏱️ مؤقت وفترة سماح تسليم وتسلم الوردية (مع القائمة المنسدلة والإدخال اليدوي المباشر) */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              background: '#ffffff',
              border: '1px solid #fed7aa',
              borderRadius: '8px',
              padding: '4px 10px',
              boxShadow: '0 1px 2px rgba(234, 88, 12, 0.05)'
            }}
            title="فترة سماح تسليم وتسلم الوردية: لن يُعتبر تواجد الزملاء أثناء التسليم هدراً مالياً ما لم يتجاوز هذا الوقت"
          >
            <Clock size={15} color="#ea580c" />
            <span style={{ fontSize: '12px', fontWeight: 800, color: '#9a3412' }}>سماح التسليم:</span>

            {/* القائمة المنسدلة للخيارات الشائعة */}
            <select
              value={[0, 15, 30, 45, 60].includes(Number(handoverGraceMinutes)) ? String(handoverGraceMinutes) : 'custom'}
              onChange={(e) => {
                const val = e.target.value;
                if (val !== 'custom') {
                  setHandoverGraceMinutes(Number(val));
                }
              }}
              style={{
                padding: '4px 8px',
                borderRadius: '6px',
                border: '1px solid #fdba74',
                fontSize: '12px',
                fontWeight: 800,
                color: '#9a3412',
                background: '#fffaf5'
              }}
            >
              <option value="0">بدون سماح (تدقيق فوري)</option>
              <option value="15">15 دقيقة (تسليم سريع)</option>
              <option value="30">30 دقيقة (الموصى به)</option>
              <option value="45">45 دقيقة</option>
              <option value="60">60 دقيقة</option>
              <option value="custom">مخصص (يدوي)...</option>
            </select>

            {/* حقل الإدخال اليدوي المباشر لعدد الدقائق بجانب القائمة */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
              <input
                type="number"
                min="0"
                max="180"
                step="5"
                value={handoverGraceMinutes}
                onChange={(e) => {
                  const num = Math.max(0, Math.min(240, Number(e.target.value) || 0));
                  setHandoverGraceMinutes(num);
                }}
                style={{
                  width: '52px',
                  padding: '3px 4px',
                  borderRadius: '6px',
                  border: '1px solid #fdba74',
                  fontSize: '12px',
                  fontWeight: 900,
                  textAlign: 'center',
                  color: '#ea580c',
                  background: '#ffffff'
                }}
                title="أدخل عدد الدقائق يدوياً"
              />
              <span style={{ fontSize: '11px', fontWeight: 800, color: '#c2410c' }}>دقيقة</span>
            </div>
          </div>
        </div>

        {/* زر التحديث */}
        <button
          type="button"
          onClick={handleRefresh}
          style={{
            background: '#0284c7',
            color: '#ffffff',
            border: 'none',
            borderRadius: '8px',
            padding: '8px 16px',
            fontSize: '13px',
            fontWeight: 800,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            boxShadow: '0 1px 2px rgba(0,0,0,0.1)'
          }}
        >
          <RefreshCw size={15} className={isRefreshing ? 'animate-spin' : ''} />
          <span>عرض / تحديث</span>
        </button>
      </div>

      {/* ── بطاقات المؤشرات الذكية لمطابقة التغطية ── */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '12px',
          marginBottom: '20px'
        }}
      >
        {/* ساعات عمل الفرع المعتمدة */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#64748b', fontWeight: 700 }}>
            <Clock size={14} color="#0284c7" />
            <span>نظام عمل الفرع</span>
          </div>
          <div style={{ fontSize: '15px', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
            {branchOperatingHours.label}
          </div>
          <div style={{ fontSize: '11px', color: branchOperatingHours.is24h ? '#059669' : '#0284c7', marginTop: '2px', fontWeight: 700 }}>
            {branchOperatingHours.is24h ? '🟢 يعمل 24 ساعة متواصلة' : `يتطلب تغطية ${branchOperatingHours.expectedOperatingHours} ساعة`}
          </div>
        </div>

        {/* نسبة التغطية الفعلية */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#64748b', fontWeight: 700 }}>
            <Activity size={14} color="#10b981" />
            <span>نسبة التغطية الفعلية</span>
          </div>
          <div style={{ fontSize: '18px', fontWeight: 900, color: coverageMetrics.coveragePercent >= 95 ? '#15803d' : '#d97706', marginTop: '4px' }}>
            {coverageMetrics.coveragePercent}%
          </div>
          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
            تغطية {coverageMetrics.coveredHoursCount} من أصل {coverageMetrics.expectedHours} ساعة عمل
          </div>
        </div>

        {/* فجوات التغطية وعجز الصيادلة */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#64748b', fontWeight: 700 }}>
            <AlertTriangle size={14} color={coverageMetrics.pharmacistGapHoursCount > 0 || coverageMetrics.gapHoursCount > 0 ? '#dc2626' : '#10b981'} />
            <span>ساعات العجز والخلو</span>
          </div>
          <div style={{ fontSize: '17px', fontWeight: 900, color: coverageMetrics.pharmacistGapHoursCount > 0 || coverageMetrics.gapHoursCount > 0 ? '#dc2626' : '#15803d', marginTop: '4px' }}>
            {coverageMetrics.pharmacistGapHoursCount > 0
              ? `${coverageMetrics.pharmacistGapHoursCount} ساعة بدون صيدلي`
              : `${coverageMetrics.gapHoursCount} ساعة`}
          </div>
          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
            {coverageMetrics.pharmacistGapHoursCount > 0
              ? `⚠️ ${coverageMetrics.pharmacistGapHoursCount} س عجز صيدلي${coverageMetrics.gapHoursCount > 0 ? ` (${coverageMetrics.gapHoursCount} س خلو تام)` : ' (يتواجد طاقم غير صيدلي)'}`
              : coverageMetrics.gapHoursCount > 0
              ? `⚠️ يوجد ${coverageMetrics.gapHoursCount} ساعة خلو تام`
              : '✅ تغطية صيدلانية كاملة أثناء عمل الفرع'}
          </div>
        </div>

        {/* ذروة التواجد والتداخل */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#64748b', fontWeight: 700 }}>
            <Layers size={14} color="#6366f1" />
            <span>أعلى ذروة تواجد (Overlap)</span>
          </div>
          <div style={{ fontSize: '16px', fontWeight: 800, color: '#4338ca', marginTop: '4px' }}>
            {coverageMetrics.peakStaffCount ?? coverageMetrics.maxStaff} موظفين
          </div>
          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
            الذروة: {coverageMetrics.peakHoursFormatted} • غير المدير: {coverageMetrics.maxNonManagerStaff}
          </div>
        </div>
      </div>

      {/* ── المحتوى الرئيسي: وضع الفرع المفرد أو مصفوفة الفروع ── */}
      {viewMode === 'matrix' ? (
        <MultiBranchMatrixView
          branches={branches}
          shifts={shifts}
          rosters={rosters}
          employees={employees}
          state={state}
          graceMinutes={handoverGraceMinutes}
          defaultDate={selectedDate}
          onSelectBranch={handleSelectBranchFromMatrix}
        />
      ) : (
        <>
          {/* ── رادار الأدوار المباشر (Live Role Radar) ── */}
          {roleRadarSummary.length > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '10px',
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: '10px',
                padding: '10px 14px',
                marginBottom: '12px'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a', marginLeft: '4px' }}>
                  📡 رادار الأدوار المباشر:
                </span>
                {roleRadarSummary.map((rg) => {
                  const icon = rg.groupKey === 'pharmacist'
                    ? '💊'
                    : rg.groupKey === 'assistant_pharmacist'
                    ? '🧑‍⚕️'
                    : rg.groupKey === 'delivery'
                    ? '🛵'
                    : rg.groupKey === 'cashier'
                    ? '💳'
                    : rg.groupKey === 'branch_manager'
                    ? '🛡️'
                    : rg.groupKey === 'warehouse'
                    ? '📦'
                    : '👤';
                  const isFiltered = roleFilter === rg.groupKey;
                  return (
                    <button
                      key={rg.groupKey}
                      type="button"
                      onClick={() => setRoleFilter(isFiltered ? 'all' : rg.groupKey)}
                      className="branch-focusable"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        padding: '4px 10px',
                        borderRadius: '999px',
                        fontSize: '12px',
                        fontWeight: 800,
                        cursor: 'pointer',
                        background: isFiltered
                          ? '#0284c7'
                          : rg.isExempt
                          ? '#e0f2fe'
                          : '#ffffff',
                        color: isFiltered
                          ? '#ffffff'
                          : rg.isExempt
                          ? '#0369a1'
                          : '#1e293b',
                        border: `1px solid ${isFiltered ? '#0284c7' : rg.isExempt ? '#7dd3fc' : '#cbd5e1'}`
                      }}
                      title={rg.isExempt ? 'مدير فرع مستثنى من قيود التداخل' : 'اضغط لتصفية الرسم البياني الساعي حسب هذه الوظيفة'}
                    >
                      <span>{icon}</span>
                      <span>{rg.groupLabel}:</span>
                      <span style={{ direction: 'ltr' }}>{rg.attended}/{rg.total}</span>
                      {rg.active > 0 && (
                        <span
                          style={{
                            width: '7px',
                            height: '7px',
                            borderRadius: '50%',
                            background: isFiltered ? '#bae6fd' : '#10b981'
                          }}
                          title={`${rg.active} على رأس العمل الآن`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {coverageMetrics.pharmacistGapHoursCount > 0 && (
                <span
                  style={{
                    background: '#fef2f2',
                    color: '#dc2626',
                    border: '1px solid #fecaca',
                    borderRadius: '999px',
                    padding: '4px 10px',
                    fontSize: '11.5px',
                    fontWeight: 800
                  }}
                >
                  ⚠️ عجز صيادلة: {coverageMetrics.pharmacistGapHoursCount} ساعة
                </span>
              )}
            </div>
          )}

          {/* المخطط الزمني 24 ساعة لأشرطة الموظفين */}
          <BranchTimelineGantt
            timelineRows={timelineRows}
            branchOperatingHours={branchOperatingHours}
            selectedHour={selectedHour}
            highlightSimultaneousOvertime={true}
            liveMinute={liveMinute}
            timeDirection={timeDirection}
            onSelectHour={setSelectedHour}
            scrollContainerRef={ganttScrollRef}
            trackHeaderRef={ganttTrackRef}
            onTimelineScroll={() => syncTrackScroll('gantt')}
            onRowClick={(emp, row) => {
              setSelectedDrilldown({ employee: emp, rowDetails: row });
            }}
          />

          {/* الرسم البياني لتداخل الورديات وكثافة الموظفين لكل ساعة */}
          <BranchStaffDensityChart
            hourlyDensity={hourlyDensity}
            branchOperatingHours={branchOperatingHours}
            selectedHour={selectedHour}
            timeDirection={timeDirection}
            roleFilter={roleFilter}
            onChangeRoleFilter={setRoleFilter}
            availableRoleGroups={roleRadarSummary}
            scrollContainerRef={densityScrollRef}
            trackContainerRef={densityTrackRef}
            onChartScroll={() => syncTrackScroll('density')}
            onSelectHour={setSelectedHour}
          />

          {/* بطاقة كشف الساعات الإضافية المتزامنة في وجود زملاء */}
          <BranchSimultaneousOvertimeCard
            simultaneousOvertimeList={simultaneousOvertimeList}
            graceMinutes={handoverGraceMinutes}
          />

          {/* ── دليل الألوان وملاحظات وتوجيهات الإدارة (مطابقة للصورة المرفقة) ── */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
              gap: '16px',
              marginTop: '20px'
            }}
          >
            {/* دليل الألوان والمؤشرات (يسار الصورة) */}
            <div
              style={{
                background: '#ffffff',
                border: '1px solid #e2e8f0',
                borderRadius: '12px',
                padding: '16px 20px',
                boxShadow: '0 1px 2px rgba(0,0,0,0.03)'
              }}
            >
              <h4 style={{ margin: '0 0 12px 0', fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>
                🎨 دليل الألوان والمؤشرات
              </h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12.5px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)' }} />
                  <span>فترة حضور طبيعية (من أول بصمة لآخر بصمة).</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)' }} />
                  <span>وردية ليلية ممتدة بعد منتصف الليل (تظهر تكملتها على جهة 00:00 في نفس اليوم ↪).</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: 'linear-gradient(135deg, #e11d48 0%, #be123c 100%)' }} />
                  <span>تأخير في الحضور أو خروج مبكر.</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: 'linear-gradient(135deg, #ea580c 0%, #c2410c 100%)' }} />
                  <span>تداخل غير مخطط لنفس الوظيفة فقط (خارج الروستر أو إضافي متزامن).</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: 'rgba(148, 163, 184, 0.16)', border: '1.5px dashed #64748b' }} />
                  <span>نطاق الجدول الشهري المجدول بالروستر (Ghost Overlay) مع استثناء مدير الفرع 🛡️.</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: '#f1f5f9', border: '1px solid #cbd5e1' }} />
                  <span>إجازة رسمية / لم يحضر الموظف.</span>
                </div>
              </div>
            </div>

            {/* ملاحظات وتوجيهات تشغيلية (يمين الصورة) */}
            <div
              style={{
                background: '#f0f9ff',
                border: '1px solid #bae6fd',
                borderRadius: '12px',
                padding: '16px 20px',
                color: '#0369a1'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                <Info size={18} color="#0284c7" />
                <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 800, color: '#0369a1' }}>
                  ملاحظات وتوجيهات الإدارة العليا:
                </h4>
              </div>
              <ol style={{ margin: 0, paddingRight: '20px', fontSize: '12px', lineHeight: '1.8', color: '#1e293b' }}>
                <li>يتم عرض جدول بصمات يوم محدد مع اختيار الفرع وساعات عمله الرسمية.</li>
                <li>كل موظف يظهر كسطر أفقي من وقت أول بصمة إلى وقت آخر بصمة.</li>
                <li>دعم كامل للشفتات الليلية التي تمتد بعد منتصف الليل (يظهر باقي الخط الزمني على جهة 00:00 في نفس اليوم).</li>
                <li>إظهار إجمالي ساعات العمل وحالة اليوم (طبيعي / متأخر / إضافي متزامن / غياب).</li>
                <li>عرض عدد الموظفين في كل ساعة أسفل الجدول لمتابعة التداخل (OVERLAP).</li>
                <li>عند النقر على سطر الموظف، تظهر تفاصيل البصمات والأجهزة في نافذة منبثقة.</li>
                <li>إمكانية التبديل إلى "مصفوفة كافة الفروع" لمقارنة التغطية بين الفروع معاً.</li>
                <li>تصدير الجدول إلى Excel وطباعته بضغطة زر واحدة.</li>
              </ol>
            </div>
          </div>
        </>
      )}

      {/* ── نافذة الفحص المعمق للبصمات (Punch Drilldown Modal) ── */}
      {selectedDrilldown && (
        <PunchDrilldownModal
          isOpen={Boolean(selectedDrilldown)}
          onClose={() => setSelectedDrilldown(null)}
          employee={selectedDrilldown.employee}
          rowDetails={selectedDrilldown.rowDetails}
          targetDate={selectedDate}
          branchName={currentBranch?.name}
        />
      )}

      {/* ── قواعد عزل وتنسيق الطباعة A4 بالعرض وتفضيلات الوصول والحركة ── */}
      <style>{`
        .branch-focusable:focus-visible,
        .bylaws-card button:focus-visible,
        .bylaws-card select:focus-visible,
        .bylaws-card input:focus-visible {
          outline: 2px solid #0284c7 !important;
          outline-offset: 2px !important;
        }
        @media (prefers-reduced-motion: reduce) {
          .bylaws-card *,
          .bylaws-card *::before,
          .bylaws-card *::after {
            animation-duration: 0.01ms !important;
            animation-iteration-count: 1 !important;
            transition-duration: 0.01ms !important;
          }
        }
        @page {
          size: A4 landscape;
          margin: 6mm 8mm;
        }
        @media print {
          nav, header, aside, .sidebar, .top-header, .btn, button, select, input, .no-print,
          .bylaws-card > div:first-child,
          .bylaws-card > div:nth-child(2) {
            display: none !important;
          }
          * {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          body, #root, .bylaws-card {
            width: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            box-shadow: none !important;
            border: none !important;
          }
          table {
            width: 100% !important;
            min-width: 0 !important;
            table-layout: fixed !important;
          }
          tr {
            page-break-inside: avoid !important;
          }
        }
      `}</style>
    </div>
  );
}
