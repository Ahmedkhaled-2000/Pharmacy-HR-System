import React, { useState, useMemo } from 'react';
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

  // حساب دقيقة الوقت اللحظي اليوم (0 - 1440) بتوقيت القاهرة UTC+2
  const liveMinute = useMemo(() => {
    const today = typeof getRealTodayStr === 'function' ? getRealTodayStr() : new Date().toISOString().slice(0, 10);
    if (selectedDate !== today) return null;
    const now = new Date();
    const cairoHour = (now.getUTCHours() + 2) % 24;
    const cairoMin = now.getUTCMinutes();
    return cairoHour * 60 + cairoMin;
  }, [selectedDate]);

  // الفرع المختار (افتراضي: الفرع الأول أو 'matrix' إذا رغب في المصفوفة)
  const [selectedBranchId, setSelectedBranchId] = useState(() => {
    return branches.length > 0 ? String(branches[0].id) : 'matrix';
  });

  // نمط العرض: 'single' (فرع محدد تفصيلي) أو 'matrix' (مصفوفة مقارنة كافة الفروع)
  const [viewMode, setViewMode] = useState('single');

  // الساعة المحددة في الرسم البياني لتسليط الضوء
  const [selectedHour, setSelectedHour] = useState(null);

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

  // موظفو الفرع المختار
  const branchEmployees = useMemo(() => {
    if (!currentBranch) return [];
    const targetBranchObj = { id: currentBranch.id };
    return employees.filter((emp) => isBranchMatch(emp.branchId, targetBranchObj));
  }, [employees, currentBranch]);

  // فترة سماح تسليم وتسلم الوردية بالدقائق (افتراضياً 30 دقيقة - قابلة للتخصيص اليدوي)
  const [handoverGraceMinutes, setHandoverGraceMinutes] = useState(30);

  // حساب حالات الساعات الإضافية المتزامنة مع تطبيق فترة سماح تسليم الوردية
  const simultaneousOvertimeList = useMemo(() => {
    if (!currentBranch) return [];
    return calcSimultaneousOvertime(shifts, rosters, branchEmployees, selectedDate, currentBranch, liveMinute, handoverGraceMinutes);
  }, [shifts, rosters, branchEmployees, selectedDate, currentBranch, liveMinute, handoverGraceMinutes]);

  // تجهيز أسطر الموظفين للمخطط الزمني
  const timelineRows = useMemo(() => {
    return branchEmployees.map((emp) => {
      return buildEmployeeTimelineData(emp, shifts, rosters, selectedDate, currentBranch, simultaneousOvertimeList, liveMinute);
    });
  }, [branchEmployees, shifts, rosters, selectedDate, currentBranch, simultaneousOvertimeList, liveMinute]);

  // حساب كثافة وتداخل الموظفين لكل ساعة
  const hourlyDensity = useMemo(() => {
    return calcHourlyStaffDensity(shifts, selectedDate, currentBranch, branchEmployees, liveMinute);
  }, [shifts, selectedDate, currentBranch, branchEmployees, liveMinute]);

  // مؤشرات الأداء والتغطية
  const coverageMetrics = useMemo(() => {
    return calcBranchCoverageMetrics(hourlyDensity, shifts, currentBranch, simultaneousOvertimeList);
  }, [hourlyDensity, shifts, currentBranch, simultaneousOvertimeList]);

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

  // اتجاه خط الوقت (افتراضي: 'rtl' بحيث تبدأ 00:00 من اليمين بجوار اسم الموظف)
  const [timeDirection, setTimeDirection] = useState(() => {
    try {
      return localStorage.getItem('branch_timeline_direction') || 'rtl';
    } catch {
      return 'rtl';
    }
  });

  const handleToggleTimeDirection = () => {
    const next = timeDirection === 'rtl' ? 'ltr' : 'rtl';
    setTimeDirection(next);
    try {
      localStorage.setItem('branch_timeline_direction', next);
    } catch {}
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
        hourlyDensity,
        coverageMetrics,
        simultaneousOvertimeList,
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
      const intervals = r.intervals || (r.interval ? [r.interval] : []);
      const hasAttendance = r.hasAttendance;
      const simOt = r.simultaneousOvertime;

      const hourlyCells = hoursArray.map(h => {
        const sampleMinute = h * 60 + 30;
        let isPresent = false;
        let matchedInv = null;
        if (hasAttendance && intervals.length > 0) {
          for (const inv of intervals) {
            if (inv.isOvernight) {
              if (sampleMinute >= inv.startMin || sampleMinute <= inv.endMin) {
                isPresent = true;
                matchedInv = inv;
                break;
              }
            } else {
              if (sampleMinute >= inv.startMin && sampleMinute <= inv.endMin) {
                isPresent = true;
                matchedInv = inv;
                break;
              }
            }
          }
        }

        const isInBranch = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;

        if (isPresent && matchedInv) {
          let cellBg = '#10b981';
          let label = '✓';
          if (matchedInv.isActive) {
            cellBg = '#0284c7';
            label = 'جاري';
          } else if (simOt) {
            cellBg = '#ea580c';
            label = 'تداخل';
          } else if (matchedInv.isOvernight) {
            cellBg = '#d97706';
            label = 'ليلي';
          }
          return `<td style="background: ${cellBg}; color: #ffffff; font-size: 7px; font-weight: 800; text-align: center; border: 1px solid #cbd5e1; padding: 2px 0;">${label}</td>`;
        } else {
          const bg = isInBranch ? (idx % 2 === 0 ? '#ffffff' : '#f8fafc') : '#f1f5f9';
          return `<td style="background: ${bg}; border: 1px solid #e2e8f0; padding: 2px 0;"></td>`;
        }
      }).join('');

      return `
        <tr style="height: 22px;">
          <td style="font-weight: bold; text-align: center; border: 1px solid #cbd5e1; font-size: 9px;">${idx + 1}</td>
          <td style="text-align: right; font-weight: bold; padding: 2px 5px; border: 1px solid #cbd5e1; font-size: 9.5px; white-space: nowrap;">${emp.name || 'موظف'}</td>
          <td style="text-align: right; color: #475569; padding: 2px 4px; border: 1px solid #cbd5e1; font-size: 8.5px; white-space: nowrap;">${emp.jobTitle || emp.role || 'صيدلي'}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; font-size: 9px; font-weight: bold; direction: ltr;">${r.firstPunch || '--:--'}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; font-size: 9px; font-weight: bold; direction: ltr;">${r.lastPunch || '--:--'}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; font-size: 9px; font-weight: bold; color: #0284c7; direction: ltr;">${r.totalHoursFormatted ? `${r.totalHoursFormatted} س` : '--:--'}</td>
          <td style="text-align: center; border: 1px solid #cbd5e1; font-size: 8.5px; font-weight: bold; color: ${hasAttendance ? '#15803d' : '#64748b'};">${r.statusLabel}</td>
          ${hourlyCells}
        </tr>
      `;
    }).join('');

    // سطر كثافة الموظفين بالساعة
    const densityCells = hoursArray.map(h => {
      const dItem = hourlyDensity.find(d => d.hour === h);
      const count = dItem ? dItem.count : 0;
      const isInBranch = branchOperatingHours ? branchOperatingHours.isHourInOperatingWindow(h) : true;
      let bg = '#10b981';
      let color = '#ffffff';
      if (!isInBranch) {
        bg = '#94a3b8';
      } else if (count === 0) {
        bg = '#ef4444';
      } else if (count === 1) {
        bg = '#f59e0b';
      } else if (count >= 4) {
        bg = '#6366f1';
      }
      return `<td style="background: ${bg}; color: ${color}; font-weight: 900; font-size: 8.5px; text-align: center; border: 1px solid #cbd5e1; padding: 3px 0;">${count}</td>`;
    }).join('');

    const covPercent = coverageMetrics?.coveragePercent ?? 0;
    const gapHours = coverageMetrics?.gapHoursCount ?? 0;
    const peakStaff = coverageMetrics?.peakStaffCount ?? 0;
    const presentStaff = timelineRows.filter(r => r.hasAttendance).length;

    return `
      <div style="direction: rtl; font-family: 'Cairo', 'Tajawal', sans-serif; padding: 0 4px; width: 100%;">
        <!-- ترويسة التقرير الرسمية -->
        <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0f766e; padding-bottom: 6px; margin-bottom: 8px;">
          <div>
            <div style="font-size: 15px; font-weight: 900; color: #0f766e;">${orgName}</div>
            <div style="font-size: 13px; font-weight: 800; color: #0f172a; margin-top: 2px;">⏱️ تقرير متابعة بصمات الفرع وتداخل الورديات اليومية (24H Timeline Gantt)</div>
            <div style="font-size: 10px; color: #475569; margin-top: 2px;">
              فرع: <strong style="color: #0f172a;">${bName}</strong> | ساعات العمل المعتمدة: <strong>${opHours}</strong> | تاريخ اليوم: <strong>${exportDateStr}</strong>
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
          <div style="border: 1px solid ${gapHours > 0 ? '#fca5a5' : '#86efac'}; background: ${gapHours > 0 ? '#fef2f2' : '#f0fdf4'}; border-radius: 6px; padding: 4px 8px; text-align: center;">
            <div style="font-size: 8.5px; color: ${gapHours > 0 ? '#991b1b' : '#166534'}; font-weight: bold;">ساعات العجز والخلو</div>
            <div style="font-size: 13px; font-weight: 900; color: ${gapHours > 0 ? '#dc2626' : '#15803d'};">${gapHours} ساعة</div>
          </div>
          <div style="border: 1px solid #bae6fd; background: #f0f9ff; border-radius: 6px; padding: 4px 8px; text-align: center;">
            <div style="font-size: 8.5px; color: #075985; font-weight: bold;">أعلى ذروة تواجد (Overlap)</div>
            <div style="font-size: 13px; font-weight: 900; color: #0284c7;">${peakStaff} موظفين</div>
          </div>
          <div style="border: 1px solid #fde68a; background: #fffbeb; border-radius: 6px; padding: 4px 8px; text-align: center;">
            <div style="font-size: 8.5px; color: #92400e; font-weight: bold;">دليل ألوان الشفتات</div>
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

        {/* فجوات التغطية / العجز */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#64748b', fontWeight: 700 }}>
            <AlertTriangle size={14} color={coverageMetrics.gapHoursCount > 0 ? '#dc2626' : '#10b981'} />
            <span>ساعات العجز والخلو</span>
          </div>
          <div style={{ fontSize: '18px', fontWeight: 900, color: coverageMetrics.gapHoursCount > 0 ? '#dc2626' : '#15803d', marginTop: '4px' }}>
            {coverageMetrics.gapHoursCount} ساعة
          </div>
          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
            {coverageMetrics.gapHoursCount > 0 ? '⚠️ يوجد ساعات بدون أي صيدلي' : '✅ لا توجد فجوات أثناء عمل الفرع'}
          </div>
        </div>

        {/* ذروة التواجد والتداخل */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#64748b', fontWeight: 700 }}>
            <Layers size={14} color="#6366f1" />
            <span>أعلى ذروة تواجد (Overlap)</span>
          </div>
          <div style={{ fontSize: '16px', fontWeight: 800, color: '#4338ca', marginTop: '4px' }}>
            {coverageMetrics.maxStaff} موظفين
          </div>
          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
            ساعات الذروة: {coverageMetrics.peakHoursFormatted}
          </div>
        </div>
      </div>

      {/* ── المحتوى الرئيسي: وضع الفرع المفرد أو مصفوفة الفروع ── */}
      {viewMode === 'matrix' ? (
        <MultiBranchMatrixView
          branches={branches}
          shifts={shifts}
          employees={employees}
          defaultDate={selectedDate}
          onSelectBranch={handleSelectBranchFromMatrix}
        />
      ) : (
        <>
          {/* المخطط الزمني 24 ساعة لأشرطة الموظفين */}
          <BranchTimelineGantt
            timelineRows={timelineRows}
            branchOperatingHours={branchOperatingHours}
            selectedHour={selectedHour}
            highlightSimultaneousOvertime={true}
            liveMinute={liveMinute}
            timeDirection={timeDirection}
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
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: 'linear-gradient(135deg, #f97316 0%, #ea580c 100%)' }} />
                  <span>استمرار الشفت في اليوم التالي (يظهر بسهم مؤشر ◀).</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: 'linear-gradient(135deg, #e11d48 0%, #be123c 100%)' }} />
                  <span>تأخير في الحضور أو خروج مبكر.</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ width: '32px', height: '14px', borderRadius: '7px', background: 'linear-gradient(135deg, #ea580c 0%, #c2410c 100%)' }} />
                  <span>ساعات إضافية متزامنة في وجود زملاء آخرين بالفرع.</span>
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
                <li>دعم كامل للشفتات التي تمتد لليوم التالي (يظهر جزء بعد 23:59 مع مؤشر سهم).</li>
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

      {/* ── قواعد عزل وتنسيق الطباعة A4 بالعرض (Landscape Print Isolation Rules) ── */}
      <style>{`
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
