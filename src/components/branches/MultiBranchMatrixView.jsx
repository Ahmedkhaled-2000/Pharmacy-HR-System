import React, { useState } from 'react';
import { Building2, Calendar, CheckCircle2, AlertTriangle, ArrowLeft, Clock, ShieldCheck } from 'lucide-react';
import {
  getBranchOperatingHours,
  calcHourlyStaffDensity,
  calcSimultaneousOvertime,
  calcBranchCoverageMetrics
} from '../../utils/branchTimelineEngine';

/**
 * 🌐 MultiBranchMatrixView
 * مصفوفة مقارنة كافة الفروع مع التواريخ المستقلة وساعات العمل الخاصة بكل فرع
 */
export default function MultiBranchMatrixView({
  branches = [],
  shifts = [],
  rosters = [],
  employees = [],
  state = null,
  graceMinutes = 30,
  defaultDate = '',
  onSelectBranch = () => {}
}) {
  // حالة التاريخ الموحد أو التواريخ المستقلة لكل فرع
  const [branchDates, setBranchDates] = useState(() => {
    const initial = {};
    for (const b of branches) {
      if (b && b.id) initial[b.id] = defaultDate || new Date().toISOString().slice(0, 10);
    }
    return initial;
  });

  const [unifiedDate, setUnifiedDate] = useState(defaultDate || new Date().toISOString().slice(0, 10));

  // تحديث تاريخ فرع محدد
  const handleBranchDateChange = (branchId, dateVal) => {
    setBranchDates((prev) => ({
      ...prev,
      [branchId]: dateVal
    }));
  };

  // تطبيق تاريخ موحد على كافة الفروع
  const handleApplyUnifiedDate = (dateVal) => {
    setUnifiedDate(dateVal);
    const updated = {};
    for (const b of branches) {
      if (b && b.id) updated[b.id] = dateVal;
    }
    setBranchDates(updated);
  };

  return (
    <div
      style={{
        background: '#ffffff',
        border: '1px solid #e2e8f0',
        borderRadius: '12px',
        padding: '20px',
        boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
      }}
    >
      {/* الترويسة وأدوات التحكم بالمصفوفة */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '20px',
          paddingBottom: '14px',
          borderBottom: '1px solid #f1f5f9'
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Building2 size={20} color="#0284c7" />
            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>
              مصفوفة مقارنة تغطية كافة الفروع (Multi-Branch Coverage Matrix)
            </h3>
          </div>
          <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#64748b' }}>
            استعراض شامل لسلامة التغطية وساعات العمل لكافة الفروع مع إمكانية تحديد يوم مستقل لكل فرع
          </p>
        </div>

        {/* محدد التاريخ الموحد السريع */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <label style={{ fontSize: '12.5px', fontWeight: 700, color: '#475569' }}>
            تطبيق تاريخ موحد:
          </label>
          <div style={{ position: 'relative' }}>
            <input
              type="date"
              value={unifiedDate}
              onChange={(e) => handleApplyUnifiedDate(e.target.value)}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                fontSize: '13px',
                fontWeight: 700,
                color: '#0f172a',
                background: '#f8fafc'
              }}
            />
          </div>
        </div>
      </div>

      {/* جدول مصفوفة الفروع */}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
          <thead>
            <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0', color: '#334155', fontWeight: 800 }}>
              <th style={{ padding: '12px 14px', textAlign: 'right', width: '220px' }}>الفرع</th>
              <th style={{ padding: '12px 10px', textAlign: 'center', width: '150px' }}>ساعات عمل الفرع</th>
              <th style={{ padding: '12px 10px', textAlign: 'center', width: '160px' }}>تاريخ الفحص</th>
              <th style={{ padding: '12px 10px', textAlign: 'center', width: '280px' }}>مخطط التغطية (24 ساعة)</th>
              <th style={{ padding: '12px 10px', textAlign: 'center', width: '165px' }}>التغطية وعجز الصيادلة</th>
              <th style={{ padding: '12px 10px', textAlign: 'center', width: '130px' }}>التداخل الوظيفي</th>
              <th style={{ padding: '12px 14px', textAlign: 'center', width: '100px' }}>إجراء</th>
            </tr>
          </thead>
          <tbody>
            {branches.length === 0 ? (
              <tr>
                <td colSpan="7" style={{ textAlign: 'center', padding: '30px', color: '#64748b' }}>
                  لا توجد فروع مسجلة بالمنظومة حتى الآن.
                </td>
              </tr>
            ) : (
              branches.map((b, idx) => {
                const targetDate = branchDates[b.id] || unifiedDate;
                const opHours = getBranchOperatingHours(b);
                const density = calcHourlyStaffDensity(shifts, targetDate, b, employees, null, 'all');
                const simList = calcSimultaneousOvertime(shifts, rosters, employees, targetDate, b, null, graceMinutes, state);
                const metrics = calcBranchCoverageMetrics(density, shifts, b, simList);

                const coveragePercent = metrics.coveragePercent;
                const coveredHours = metrics.coveredHoursCount;
                const expected = metrics.expectedHours;
                const gapHours = metrics.gapHoursCount;
                const pharmGapHours = metrics.pharmacistGapHoursCount;
                const overlapCount = metrics.simultaneousOvertimeCount;

                return (
                  <tr
                    key={b.id || idx}
                    style={{
                      borderBottom: '1px solid #f1f5f9',
                      background: idx % 2 === 0 ? '#ffffff' : '#fafafa'
                    }}
                  >
                    {/* اسم وبيانات الفرع */}
                    <td style={{ padding: '12px 14px' }}>
                      <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '13.5px' }}>
                        {b.name || 'فرع بدون اسم'}
                      </div>
                      <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>
                        كود الفرع: {b.branchCode || b.id}
                      </div>
                    </td>

                    {/* ساعات عمل الفرع من ملفه */}
                    <td style={{ padding: '10px', textAlign: 'center' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          background: opHours.is24h ? '#ecfdf5' : '#f0f9ff',
                          color: opHours.is24h ? '#065f46' : '#0369a1',
                          border: `1px solid ${opHours.is24h ? '#a7f3d0' : '#bae6fd'}`,
                          padding: '3px 10px',
                          borderRadius: '12px',
                          fontSize: '11.5px',
                          fontWeight: 700
                        }}
                      >
                        {opHours.is24h ? <ShieldCheck size={13} /> : <Clock size={13} />}
                        {opHours.label}
                      </span>
                    </td>

                    {/* محدد التاريخ المستقل للفرع */}
                    <td style={{ padding: '10px', textAlign: 'center' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Calendar size={14} color="#64748b" />
                        <input
                          type="date"
                          value={targetDate}
                          onChange={(e) => handleBranchDateChange(b.id, e.target.value)}
                          style={{
                            padding: '4px 8px',
                            borderRadius: '6px',
                            border: '1px solid #cbd5e1',
                            fontSize: '12px',
                            fontWeight: 700,
                            color: '#0f172a',
                            background: '#ffffff'
                          }}
                        />
                      </div>
                    </td>

                    {/* شريط التغطية المصغر 24 ساعة */}
                    <td style={{ padding: '10px' }}>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(24, 1fr)',
                          gap: '2px',
                          background: '#f1f5f9',
                          padding: '3px',
                          borderRadius: '6px',
                          height: '24px',
                          alignItems: 'center'
                        }}
                        title={`تغطية ${coveredHours} من ${expected} ساعة`}
                      >
                        {density.map((item) => {
                          const isCovered = item.count > 0;
                          const isInHours = item.isInBranchHours;
                          const isPharmGap = Boolean(item.isPharmacistGap);

                          let bg = '#e2e8f0';
                          if (isCovered && isPharmGap) bg = '#f97316';
                          else if (isCovered) bg = item.count >= 2 ? '#10b981' : '#f59e0b';
                          else if (isInHours) bg = '#ef4444';

                          return (
                            <div
                              key={item.hour}
                              style={{
                                height: '18px',
                                background: bg,
                                borderRadius: '2px',
                                transition: 'transform 0.15s ease'
                              }}
                              title={`س ${item.hourLabel}: ${item.count} موظفين (${item.pharmacistCount ?? 0} صيدلي)${isPharmGap ? ' — ⚠️ عجز صيدلي' : ''}`}
                            />
                          );
                        })}
                      </div>
                    </td>

                    {/* شارة نسبة التغطية وعجز الصيادلة */}
                    <td style={{ padding: '10px', textAlign: 'center' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '3px 10px',
                            borderRadius: '12px',
                            fontSize: '12px',
                            fontWeight: 800,
                            background: coveragePercent >= 95 && pharmGapHours === 0 ? '#dcfce7' : gapHours > 0 ? '#fee2e2' : '#fef3c7',
                            color: coveragePercent >= 95 && pharmGapHours === 0 ? '#15803d' : gapHours > 0 ? '#dc2626' : '#b45309',
                            border: `1px solid ${coveragePercent >= 95 && pharmGapHours === 0 ? '#86efac' : gapHours > 0 ? '#fca5a5' : '#fde68a'}`
                          }}
                        >
                          {coveragePercent >= 95 && pharmGapHours === 0 ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                          <span>{coveragePercent}%</span>
                          {gapHours > 0 && <span style={{ fontSize: '10.5px' }}>({gapHours} س خلو)</span>}
                        </div>
                        {pharmGapHours > 0 && (
                          <span
                            style={{
                              fontSize: '10.5px',
                              fontWeight: 800,
                              color: '#c2410c',
                              background: '#ffedd5',
                              border: '1px solid #fed7aa',
                              borderRadius: '8px',
                              padding: '1px 7px'
                            }}
                          >
                            ⚠️ {pharmGapHours} س عجز صيدلي
                          </span>
                        )}
                      </div>
                    </td>

                    {/* شارة التداخل الوظيفي غير المخطط */}
                    <td style={{ padding: '10px', textAlign: 'center' }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '3px 10px',
                          borderRadius: '12px',
                          fontSize: '11.5px',
                          fontWeight: 800,
                          background: overlapCount > 0 ? '#ffedd5' : '#f0fdf4',
                          color: overlapCount > 0 ? '#c2410c' : '#15803d',
                          border: `1px solid ${overlapCount > 0 ? '#fed7aa' : '#bbf7d0'}`
                        }}
                      >
                        {overlapCount > 0 ? `${overlapCount} تداخل وظيفي` : '0 تداخل'}
                      </span>
                    </td>

                    {/* زر الاستعراض التفصيلي */}
                    <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                      <button
                        type="button"
                        onClick={() => onSelectBranch(b.id, targetDate)}
                        style={{
                          background: '#e0f2fe',
                          color: '#0369a1',
                          border: '1px solid #bae6fd',
                          borderRadius: '6px',
                          padding: '5px 10px',
                          fontSize: '12px',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                      >
                        <span>تفاصيل</span>
                        <ArrowLeft size={13} />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

