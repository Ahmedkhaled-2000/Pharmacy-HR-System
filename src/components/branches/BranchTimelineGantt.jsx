import React, { useState, useRef } from 'react';
import { AlertTriangle, ArrowRight, ArrowLeft, User, Clock } from 'lucide-react';
import {
  minutesToTime,
  formatRosterScheduledLabel,
  packTimelineSegmentsIntoLanes
} from '../../utils/branchTimelineEngine';

/**
 * ⏱️ BranchTimelineGantt
 * المخطط الزمني الأفقي 24 ساعة بمطابقة تامة للمخطط المرجعي
 * يدعم عكس خطوط الساعات (RTL) لتبدأ الساعة 00:00 من جهة اسم الموظف يميناً
 * مع خط التتبع التفاعلي (Interactive Mouse Needle) والبطاقات العائمة الذكية (Floating Tooltips)
 */
export default function BranchTimelineGantt({
  timelineRows = [],
  branchOperatingHours = null,
  selectedHour = null,
  highlightSimultaneousOvertime = true,
  liveMinute = null,
  timeDirection = 'rtl',
  onSelectHour = () => {},
  scrollContainerRef = null,
  trackHeaderRef = null,
  onTimelineScroll = undefined,
  onRowClick = () => {}
}) {
  const tableRef = useRef(null);
  const isRTL = timeDirection === 'rtl';

  // حالة مؤشر الماوس التفاعلي والوقت المقابل لموقع المؤشر
  const [hoverPosition, setHoverPosition] = useState(null); // { xPercent: number, timeStr: string, clientX: number, clientY: number }
  const [hoveredRowData, setHoveredRowData] = useState(null);
  const [hoveredShiftId, setHoveredShiftId] = useState(null);

  // معالجة حركة الماوس لحساب الوقت اللحظي عند موضع المؤشر بدقة مع دعم RTL و LTR
  const handleTimelineMouseMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = isRTL
      ? Math.max(0, Math.min(rect.width, rect.right - e.clientX))
      : Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const percent = (x / rect.width) * 100;
    const minute = Math.min(1439, Math.floor((percent / 100) * 1440));
    setHoverPosition({
      xPercent: percent,
      minute,
      timeStr: minutesToTime(minute),
      clientX: e.clientX,
      clientY: e.clientY
    });
  };

  const handleTimelineMouseLeave = () => {
    setHoverPosition(null);
  };

  return (
    <div
      style={{
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        borderRadius: '12px',
        overflow: 'hidden',
        boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05), 0 2px 4px -2px rgba(0,0,0,0.05)',
        position: 'relative'
      }}
    >
      <div
        ref={scrollContainerRef}
        onScroll={onTimelineScroll}
        style={{ overflowX: 'auto', width: '100%', direction: 'rtl' }}
      >
        {/* الجدول يتبع اتجاه RTL بحيث تكون أسماء الموظفين على اليمين والملخص على اليسار */}
        <table
          ref={tableRef}
          style={{
            width: '100%',
            minWidth: '1250px',
            borderCollapse: 'collapse',
            fontSize: '13px',
            direction: 'rtl'
          }}
        >
          <thead>
            <tr
              style={{
                background: '#f1f5f9',
                borderBottom: '2px solid #cbd5e1',
                color: '#1e293b',
                fontWeight: 800
              }}
            >
              <th style={{ padding: '12px 8px', textAlign: 'center', width: '45px', borderLeft: '1px solid #e2e8f0' }}>#</th>
              <th style={{ padding: '12px 14px', textAlign: 'right', width: '190px', borderLeft: '1px solid #e2e8f0' }}>
                اسم الموظف
              </th>
              
              {/* شبكة رؤوس ساعات الـ 24 ساعة (00:00 -> 23:59) - تدعم RTL لتبدأ 00:00 من جهة اسم الموظف يميناً */}
              <th
                ref={trackHeaderRef}
                style={{
                  padding: '0',
                  textAlign: 'center',
                  minWidth: '720px',
                  borderLeft: '1px solid #e2e8f0',
                  direction: isRTL ? 'rtl' : 'ltr'
                }}
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(24, 1fr)',
                    width: '100%',
                    height: '100%',
                    position: 'relative'
                  }}
                >
                  {Array.from({ length: 24 }).map((_, h) => {
                    const isSelected = selectedHour === h;
                    const isInBranchHours = branchOperatingHours
                      ? branchOperatingHours.isHourInOperatingWindow(h)
                      : true;

                    return (
                      <div
                        key={h}
                        onClick={() => onSelectHour(isSelected ? null : h)}
                        title="اضغط لتسليط الضوء على هذه الساعة ومزامنتها مع الرسم البياني"
                        style={{
                          fontSize: '11px',
                          fontWeight: isSelected ? 900 : 700,
                          color: isSelected ? '#0284c7' : isInBranchHours ? '#0f172a' : '#94a3b8',
                          background: isSelected ? '#bae6fd' : isInBranchHours ? 'transparent' : '#e2e8f0',
                          padding: '14px 0 6px',
                          borderLeft: isRTL ? '1px solid #cbd5e1' : 'none',
                          borderRight: isRTL ? 'none' : '1px solid #cbd5e1',
                          position: 'relative',
                          cursor: 'pointer'
                        }}
                      >
                        {String(h).padStart(2, '0')}:00
                        {h === 23 && (
                          <span
                            style={{
                              position: 'absolute',
                              [isRTL ? 'left' : 'right']: '2px',
                              top: '1px',
                              fontSize: '8.5px',
                              fontWeight: 800,
                              color: '#dc2626',
                              background: '#fee2e2',
                              padding: '0px 3px',
                              borderRadius: '4px',
                              lineHeight: '12px'
                            }}
                            title="نهاية اليوم 23:59"
                          >
                            23:59
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </th>

              {/* أعمدة الملخص يسار الجدول */}
              <th style={{ padding: '12px 8px', textAlign: 'center', width: '85px', borderLeft: '1px solid #e2e8f0' }}>أول بصمة</th>
              <th style={{ padding: '12px 8px', textAlign: 'center', width: '85px', borderLeft: '1px solid #e2e8f0' }}>آخر بصمة</th>
              <th style={{ padding: '12px 8px', textAlign: 'center', width: '95px', borderLeft: '1px solid #e2e8f0' }}>إجمالي الساعات</th>
              <th style={{ padding: '12px 10px', textAlign: 'center', width: '150px' }}>حالة اليوم</th>
            </tr>
          </thead>
          <tbody>
            {timelineRows.length === 0 ? (
              <tr>
                <td colSpan="7" style={{ textAlign: 'center', padding: '40px', color: '#64748b', direction: 'rtl' }}>
                  لا يوجد موظفون أو بيانات مسجلة لهذا الفرع في هذا التاريخ.
                </td>
              </tr>
            ) : (
              timelineRows.map((row, idx) => {
                const emp = row.employee;
                const intervals = row.intervals || (row.interval ? [row.interval] : []);
                const hasAttendance = row.hasAttendance;
                const simOt = row.simultaneousOvertime;
                const isActive = row.isActive;
                const isExempt = Boolean(row.isBranchManagerExempt || row.isExempt);
                const rosterIntervals = row.rosterInfo?.intervals || row.rosterIntervals || [];
                const rosterLabel = row.rosterScheduledLabel || formatRosterScheduledLabel(row.rosterInfo);

                return (
                  <tr
                    key={emp.id || idx}
                    tabIndex={0}
                    className="branch-focusable"
                    onClick={() => onRowClick(emp, row)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onRowClick(emp, row);
                      }
                    }}
                    onMouseEnter={() => setHoveredRowData(row)}
                    onMouseLeave={() => setHoveredRowData(null)}
                    style={{
                      borderBottom: '1px solid #e2e8f0',
                      background: idx % 2 === 0 ? '#ffffff' : '#f8fafc',
                      cursor: 'pointer',
                      transition: 'background 0.15s ease'
                    }}
                  >
                    {/* رقم السطر (يمين) */}
                    <td style={{ textAlign: 'center', fontWeight: 800, color: '#475569', borderLeft: '1px solid #e2e8f0' }}>
                      {idx + 1}
                    </td>

                    {/* اسم الموظف والمسمى الوظيفي (يمين) */}
                    <td style={{ padding: '10px 14px', borderLeft: '1px solid #e2e8f0', textAlign: 'right' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div
                          style={{
                            width: '32px',
                            height: '32px',
                            borderRadius: '50%',
                            background: isActive ? '#e0f2fe' : '#e2e8f0',
                            color: isActive ? '#0284c7' : '#475569',
                            border: `1px solid ${isActive ? '#7dd3fc' : '#cbd5e1'}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '11px',
                            fontWeight: 800,
                            flexShrink: 0
                          }}
                        >
                          {emp.name ? emp.name.slice(0, 2) : <User size={14} />}
                        </div>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap', fontSize: '13px' }}>
                              {emp.name || 'موظف'}
                            </span>
                            {isExempt && (
                              <span
                                style={{
                                  fontSize: '10px',
                                  fontWeight: 800,
                                  background: '#e0f2fe',
                                  color: '#0369a1',
                                  border: '1px solid #7dd3fc',
                                  borderRadius: '999px',
                                  padding: '1px 6px',
                                  whiteSpace: 'nowrap'
                                }}
                                title="مستثنى من قيود التداخل الوظيفي"
                              >
                                🛡️ مستثنى
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: '11px', color: '#64748b' }}>
                            {emp.jobTitle || emp.role || 'موظف'}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* منطقة المخطط الزمني 24 ساعة */}
                    <td
                      style={{
                        padding: '4px 0',
                        position: 'relative',
                        borderLeft: '1px solid #e2e8f0',
                        direction: isRTL ? 'rtl' : 'ltr',
                        overflow: 'hidden',
                        userSelect: 'none'
                      }}
                      onMouseMove={handleTimelineMouseMove}
                      onMouseLeave={handleTimelineMouseLeave}
                    >
                      {/* شبكة الأعمدة الإرشادية */}
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(24, 1fr)',
                          position: 'absolute',
                          top: 0,
                          bottom: 0,
                          left: 0,
                          right: 0,
                          pointerEvents: 'none'
                        }}
                      >
                        {Array.from({ length: 24 }).map((_, h) => {
                          const isInBranchHours = branchOperatingHours
                            ? branchOperatingHours.isHourInOperatingWindow(h)
                            : true;
                          return (
                            <div
                              key={h}
                              style={{
                                borderLeft: isRTL ? '1px solid #f1f5f9' : 'none',
                                borderRight: isRTL ? 'none' : '1px solid #f1f5f9',
                                background: selectedHour === h
                                  ? 'rgba(2, 132, 199, 0.12)'
                                  : isInBranchHours
                                  ? 'transparent'
                                  : 'rgba(226, 232, 240, 0.35)'
                              }}
                            />
                          );
                        })}
                      </div>

                      {/* مؤشر الوقت اللحظي الأحمر (Live Time Needle) */}
                      {liveMinute !== null && (
                        <div
                          style={{
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            [isRTL ? 'right' : 'left']: `${(liveMinute / 1440) * 100}%`,
                            width: '2px',
                            background: '#ef4444',
                            zIndex: 15,
                            pointerEvents: 'none'
                          }}
                        >
                          <div
                            style={{
                              position: 'absolute',
                              top: '1px',
                              [isRTL ? 'right' : 'left']: '-4px',
                              width: '10px',
                              height: '10px',
                              borderRadius: '50%',
                              background: '#ef4444',
                              boxShadow: '0 0 6px rgba(239, 68, 68, 0.8)'
                            }}
                          />
                        </div>
                      )}

                      {/* خط مؤشر الماوس التفاعلي التتبعي (Interactive Mouse Guideline) */}
                      {hoverPosition && (
                        <div
                          style={{
                            position: 'absolute',
                            top: 0,
                            bottom: 0,
                            [isRTL ? 'right' : 'left']: `${hoverPosition.xPercent}%`,
                            width: '0px',
                            borderLeft: '1.5px dashed #0284c7',
                            zIndex: 20,
                            pointerEvents: 'none'
                          }}
                        />
                      )}

                      {/* أشرطة الحضور الأفقية مع Ghost Roster Overlay وامتداد اليوم السابق وباقي خط منتصف الليل (Cyclic Wrap-Around + Lane Packing) */}
                      {(() => {
                        const segmentsToRender = hasAttendance
                          ? (row.segments && row.segments.length > 0
                            ? row.segments
                            : intervals.map((inv, invIdx) => ({
                                segmentId: `fallback_${invIdx}`,
                                startMin: inv.startMin,
                                endMin: inv.endMin,
                                firstPunch: inv.firstPunch,
                                lastPunch: inv.lastPunch,
                                isActive: inv.isActive,
                                isOvernight: inv.isOvernight
                              })))
                          : [];
                        const packedResult = packTimelineSegmentsIntoLanes(segmentsToRender);
                        const trackHeightPx = packedResult.laneCount <= 1 ? 38 : Math.max(38, packedResult.laneCount * 32 + 6);

                        return (
                      <div style={{ position: 'relative', height: `${trackHeightPx}px`, width: '100%', overflow: 'hidden' }}>
                        {/* طبقة الروستر المجدول الشبحية (Ghost Roster Overlay Bar) */}
                        {rosterIntervals.map((rInv, rIdx) => {
                          const gStart = Math.max(0, Number(rInv.startMin) || 0);
                          const gEnd = rInv.isOvernight ? 1440 : Math.min(1440, Number(rInv.endMin) || 0);
                          if (gEnd <= gStart) return null;
                          const gPos = (gStart / 1440) * 100;
                          const gWidth = Math.max(2, ((gEnd - gStart) / 1440) * 100);
                          return (
                            <div
                              key={`ghost_${rIdx}`}
                              style={{
                                position: 'absolute',
                                [isRTL ? 'right' : 'left']: `${gPos}%`,
                                width: `${gWidth}%`,
                                top: '2px',
                                bottom: '2px',
                                border: '1.5px dashed #64748b',
                                background: 'rgba(148, 163, 184, 0.14)',
                                borderRadius: '10px',
                                zIndex: 4,
                                pointerEvents: 'none'
                              }}
                              title={`مجدول بالروستر: ${minutesToTime(rInv.startMin)}–${minutesToTime(rInv.endMin)}${rInv.isOvernight ? ' (ليلي)' : ''}`}
                            />
                          );
                        })}

                        {hasAttendance ? (
                          packedResult.items.map(({ seg, startMin, barPosPercent, barWidthPercent, laneIndex, hasCloseAfter, hasCloseBefore }, segIdx) => {
                              const isCompact = barWidthPercent < 13;
                              const isTiny = barWidthPercent < 5.5;
                              const segSimOt = seg.simultaneousOvertime !== undefined
                                ? seg.simultaneousOvertime
                                : (!seg.isCarryOverFromPrevDay && !seg.isNextDayWrapAround ? simOt : null);

                              const showAfterMicroTag = isTiny && seg.type === 'overnight_morning' && !hasCloseAfter;
                              const showBeforeMicroTag = isTiny && seg.type !== 'overnight_morning' && startMin >= 1360 && !hasCloseBefore;
                              const laneTopPx = packedResult.laneCount <= 1 ? 5 : laneIndex * 32 + 4;
                              const tagTopPx = packedResult.laneCount <= 1 ? 9 : laneIndex * 32 + 8;
                              const segLinkKey = seg.pairGroupId || seg.shiftId || null;
                              const isLinkedHover = Boolean(hoveredShiftId && segLinkKey && hoveredShiftId === segLinkKey);

                              // تحديد ألوان وتدرج الشريط (لون عنبري موحد للورديات الليلية وما بعد منتصف الليل — بدون أي أشرطة بنفسجية)
                              let pillBg = 'linear-gradient(135deg, #10b981 0%, #059669 100%)';
                              let pillBorder = '#047857';
                              let pillShadow = '0 2px 6px rgba(16, 185, 129, 0.3)';

                              if (segSimOt && highlightSimultaneousOvertime) {
                                pillBg = 'repeating-linear-gradient(45deg, #ea580c, #ea580c 8px, #c2410c 8px, #c2410c 16px)';
                                pillBorder = '#9a3412';
                                pillShadow = '0 2px 8px rgba(234, 88, 12, 0.4)';
                              } else if (seg.isActive) {
                                pillBg = 'linear-gradient(135deg, #0ea5e9 0%, #0284c7 100%)';
                                pillBorder = '#0369a1';
                                pillShadow = '0 2px 8px rgba(14, 165, 233, 0.4)';
                              } else if (seg.isNextDayWrapAround || seg.isOvernight || seg.type?.startsWith('overnight')) {
                                pillBg = 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)';
                                pillBorder = '#b45309';
                                pillShadow = '0 2px 6px rgba(245, 158, 11, 0.3)';
                              } else if (row.status === 'late' || row.status === 'early_exit') {
                                pillBg = 'linear-gradient(135deg, #f43f5e 0%, #e11d48 100%)';
                                pillBorder = '#be123c';
                                pillShadow = '0 2px 6px rgba(244, 63, 94, 0.3)';
                              }
                              if (isLinkedHover) {
                                pillShadow = '0 0 0 2.5px #38bdf8, 0 4px 12px rgba(56, 189, 248, 0.45)';
                              }

                              // استدارة الحواف للورديات الممتدة
                              let bRadius = '14px';
                              if (seg.type === 'overnight_evening') {
                                bRadius = isRTL ? '4px 14px 14px 4px' : '14px 4px 4px 14px';
                              } else if (seg.type === 'overnight_morning') {
                                bRadius = isRTL
                                  ? (isTiny ? '6px 0 0 6px' : '14px 4px 4px 14px')
                                  : (isTiny ? '0 6px 6px 0' : '4px 14px 14px 4px');
                              } else if (isTiny && startMin >= 1360) {
                                bRadius = isRTL ? '0 8px 8px 0' : '8px 0 0 8px';
                              }

                              return (
                                <React.Fragment key={seg.segmentId || segIdx}>
                                  <div
                                    onMouseEnter={() => {
                                      if (segLinkKey) setHoveredShiftId(segLinkKey);
                                    }}
                                    onMouseLeave={() => {
                                      if (segLinkKey) setHoveredShiftId(null);
                                    }}
                                    style={{
                                      position: 'absolute',
                                      [isRTL ? 'right' : 'left']: `${barPosPercent}%`,
                                      width: `${barWidthPercent}%`,
                                      height: '28px',
                                      top: `${laneTopPx}px`,
                                      background: pillBg,
                                      border: `1px solid ${pillBorder}`,
                                      borderRadius: bRadius,
                                      color: '#ffffff',
                                      display: 'flex',
                                      direction: isRTL ? 'rtl' : 'ltr',
                                      alignItems: 'center',
                                      justifyContent: isCompact ? 'center' : 'space-between',
                                      padding: isTiny ? '0 1px' : '0 5px',
                                      boxShadow: pillShadow,
                                      zIndex: isLinkedHover ? 12 : 8,
                                      overflow: 'hidden',
                                      transition: 'transform 0.15s ease, box-shadow 0.15s ease'
                                    }}
                                    title={seg.label || `${seg.firstPunch} - ${seg.lastPunch}`}
                                  >
                                    {isTiny ? (
                                      barWidthPercent >= 1.6 ? (
                                        <span style={{ fontSize: '9px', fontWeight: 900, lineHeight: 1 }}>
                                          {seg.isNextDayWrapAround ? '↪' : (seg.type === 'overnight_morning' ? (isRTL ? '◀' : '▶') : '•')}
                                        </span>
                                      ) : null
                                    ) : isCompact ? (
                                      <span style={{ fontSize: '9.5px', fontWeight: 900, direction: 'ltr', whiteSpace: 'nowrap' }}>
                                        {seg.isNextDayWrapAround
                                          ? `↪ ${seg.lastPunch}`
                                          : (seg.type === 'overnight_morning'
                                              ? (isRTL ? `${seg.lastPunch} ◀` : `◀ ${seg.lastPunch}`)
                                              : seg.firstPunch)}
                                      </span>
                                    ) : (
                                    <>
                                      {/* شارة البداية */}
                                      <span
                                        style={{
                                          background: 'rgba(0, 0, 0, 0.3)',
                                          color: '#ffffff',
                                          padding: '1px 5px',
                                          borderRadius: '7px',
                                          fontSize: '10px',
                                          fontWeight: 900,
                                          direction: 'ltr',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: '3px',
                                          whiteSpace: 'nowrap',
                                          flexShrink: 0
                                        }}
                                      >
                                        {seg.isNextDayWrapAround ? (
                                          <span style={{ fontSize: '9px' }}>↪ بعد منتصف الليل</span>
                                        ) : seg.type === 'overnight_morning' ? (
                                          <>
                                            <span style={{ fontSize: '9px' }}>{isRTL ? 'الأمس ◀' : '◀ الأمس'}</span>
                                          </>
                                        ) : (
                                          <>
                                            <span style={{ width: '5px', height: '5px', borderRadius: '50%', background: '#4ade80' }} />
                                            {seg.firstPunch}
                                          </>
                                        )}
                                      </span>

                                      {/* شارة الوسط (جاري أو إضافي متزامن - تظهر فقط عند اتساع المساحة لمنع التداخل) */}
                                      {seg.isActive && barWidthPercent >= 18 && (
                                        <span
                                          style={{
                                            fontSize: '9.5px',
                                            fontWeight: 800,
                                            background: '#ffffff',
                                            color: '#0284c7',
                                            padding: '1px 5px',
                                            borderRadius: '6px',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '3px',
                                            whiteSpace: 'nowrap',
                                            flexShrink: 0
                                          }}
                                        >
                                          <span style={{ width: '5px', height: '5px', borderRadius: '50%', background: '#0284c7' }} />
                                          جاري
                                        </span>
                                      )}

                                      {simOt && segSimOt && highlightSimultaneousOvertime && !seg.isActive && barWidthPercent > 20 && (
                                        <span
                                          style={{
                                            fontSize: '9.5px',
                                            fontWeight: 800,
                                            background: '#ffffff',
                                            color: '#ea580c',
                                            padding: '1px 5px',
                                            borderRadius: '6px',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '3px',
                                            whiteSpace: 'nowrap',
                                            flexShrink: 0
                                          }}
                                        >
                                          <AlertTriangle size={10} />
                                          إضافي
                                        </span>
                                      )}

                                      {/* شارة النهاية */}
                                      <span
                                        style={{
                                          background: 'rgba(0, 0, 0, 0.3)',
                                          color: '#ffffff',
                                          padding: '1px 5px',
                                          borderRadius: '7px',
                                          fontSize: '10px',
                                          fontWeight: 900,
                                          direction: 'ltr',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: '3px',
                                          whiteSpace: 'nowrap',
                                          flexShrink: 0
                                        }}
                                      >
                                        {seg.type === 'overnight_evening' ? (
                                          <>
                                            <span>{isRTL ? `${seg.nextDayExitTime || seg.lastPunch} غداً` : `غداً ${seg.nextDayExitTime || seg.lastPunch}`}</span>
                                            {isRTL ? <ArrowLeft size={10} /> : <ArrowRight size={10} />}
                                          </>
                                        ) : (
                                          <>
                                            {seg.lastPunch}
                                            {seg.isOvernight && (isRTL ? <ArrowLeft size={10} /> : <ArrowRight size={10} />)}
                                          </>
                                        )}
                                      </span>
                                    </>
                                  )}
                                  </div>
                                  {showAfterMicroTag && (
                                    <span
                                      onMouseEnter={() => {
                                        if (segLinkKey) setHoveredShiftId(segLinkKey);
                                      }}
                                      onMouseLeave={() => {
                                        if (segLinkKey) setHoveredShiftId(null);
                                      }}
                                      style={{
                                        position: 'absolute',
                                        [isRTL ? 'right' : 'left']: `calc(${barPosPercent + barWidthPercent}% + 4px)`,
                                        top: `${tagTopPx}px`,
                                        height: '20px',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '3px',
                                        padding: '0 6px',
                                        borderRadius: '999px',
                                        fontSize: '9.5px',
                                        fontWeight: 800,
                                        background: segSimOt ? '#fff7ed' : '#fffbeb',
                                        color: segSimOt ? '#c2410c' : '#92400e',
                                        border: `1px solid ${segSimOt ? '#fdba74' : '#fde68a'}`,
                                        whiteSpace: 'nowrap',
                                        zIndex: 7,
                                        pointerEvents: 'auto'
                                      }}
                                      title={seg.label || `امتداد حتى ${seg.lastPunch}`}
                                    >
                                      {seg.isNextDayWrapAround
                                        ? `↪ بعد منتصف الليل ${seg.lastPunch}`
                                        : (isRTL ? `${seg.lastPunch} الأمس ◀` : `◀ الأمس ${seg.lastPunch}`)}
                                    </span>
                                  )}
                                  {showBeforeMicroTag && (
                                    <span
                                      style={{
                                        position: 'absolute',
                                        [isRTL ? 'left' : 'right']: `calc(${100 - barPosPercent}% + 4px)`,
                                        top: `${tagTopPx}px`,
                                        height: '20px',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        padding: '0 6px',
                                        borderRadius: '999px',
                                        fontSize: '9.5px',
                                        fontWeight: 800,
                                        background: '#fffbeb',
                                        color: '#92400e',
                                        border: '1px solid #fde68a',
                                        whiteSpace: 'nowrap',
                                        zIndex: 7,
                                        pointerEvents: 'none',
                                        direction: 'ltr'
                                      }}
                                      title={seg.label || `${seg.firstPunch} - ${seg.lastPunch}`}
                                    >
                                      {isRTL ? `◀ ${seg.firstPunch}` : `${seg.firstPunch} ▶`}
                                    </span>
                                  )}
                                </React.Fragment>
                              );
                            })
                        ) : (
                          <div
                            style={{
                              height: '100%',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: '#64748b',
                              fontSize: '11px',
                              fontStyle: 'italic',
                              direction: 'rtl',
                              position: 'relative',
                              zIndex: 6
                            }}
                          >
                            {rosterIntervals.length > 0
                              ? `مجدول بالروستر (${rosterLabel}) — لم تسجل بصمات`
                              : row.rosterInfo?.status === 'off'
                              ? 'راحة مجدولة بالروستر الشهري'
                              : 'لم تسجل بصمات لهذا اليوم'}
                            {row.prevDayCarryOverEndTime ? ` • (خروج وردية الأمس: ${row.prevDayCarryOverEndTime} — بدون بصمة دخول اليوم)` : ''}
                          </div>
                        )}
                      </div>
                        );
                      })()}
                    </td>

                    {/* أول بصمة (يسار) */}
                    <td style={{ textAlign: 'center', fontWeight: 800, color: hasAttendance ? '#0f172a' : '#94a3b8', borderLeft: '1px solid #e2e8f0', direction: 'ltr' }}>
                      <div>{row.firstPunch}</div>
                    </td>

                    {/* آخر بصمة (يسار) */}
                    <td style={{ textAlign: 'center', fontWeight: 800, color: hasAttendance ? '#0f172a' : '#94a3b8', borderLeft: '1px solid #e2e8f0', direction: 'ltr' }}>
                      {row.lastPunch}
                    </td>

                    {/* إجمالي الساعات (يسار) */}
                    <td style={{ textAlign: 'center', fontWeight: 800, color: '#0284c7', borderLeft: '1px solid #e2e8f0', direction: 'ltr' }}>
                      {row.totalHoursFormatted}
                    </td>

                    {/* شارة حالة اليوم (أقصى اليسار مع حماية ضد الفيضان) */}
                    <td style={{ textAlign: 'center', padding: '6px 8px', maxWidth: '150px', overflow: 'hidden' }}>
                      <span
                        style={{
                          display: 'inline-block',
                          maxWidth: '100%',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          padding: '3px 8px',
                          borderRadius: '12px',
                          fontSize: '11px',
                          fontWeight: 800,
                          background:
                            row.status === 'normal'
                              ? '#dcfce7'
                              : row.status === 'active'
                              ? '#e0f2fe'
                              : row.status === 'simultaneous_overtime'
                              ? '#ffedd5'
                              : row.status === 'overnight'
                              ? '#fef3c7'
                              : row.status === 'late' || row.status === 'early_exit'
                              ? '#ffe4e6'
                              : '#f1f5f9',
                          color:
                            row.status === 'normal'
                              ? '#15803d'
                              : row.status === 'active'
                              ? '#0284c7'
                              : row.status === 'simultaneous_overtime'
                              ? '#c2410c'
                              : row.status === 'overnight'
                              ? '#b45309'
                              : row.status === 'late' || row.status === 'early_exit'
                              ? '#be123c'
                              : '#64748b',
                          border: `1px solid ${
                            row.status === 'normal'
                              ? '#86efac'
                              : row.status === 'active'
                              ? '#bae6fd'
                              : row.status === 'simultaneous_overtime'
                              ? '#fdba74'
                              : row.status === 'overnight'
                              ? '#fde68a'
                              : row.status === 'late' || row.status === 'early_exit'
                              ? '#fecdd3'
                              : '#cbd5e1'
                          }`
                        }}
                        title={row.statusLabel}
                      >
                        {row.statusLabel}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* ── شارة الوقت العائمة عند حركة الماوس (Floating Time Badge) ── */}
      {hoverPosition && (
        <div
          style={{
            position: 'fixed',
            top: `${hoverPosition.clientY - 35}px`,
            left: `${hoverPosition.clientX}px`,
            transform: 'translateX(-50%)',
            background: '#0f172a',
            color: '#ffffff',
            padding: '3px 8px',
            borderRadius: '6px',
            fontSize: '11px',
            fontWeight: 800,
            pointerEvents: 'none',
            zIndex: 9999,
            boxShadow: '0 4px 10px rgba(0,0,0,0.25)',
            display: 'flex',
            alignItems: 'center',
            gap: '4px'
          }}
        >
          <Clock size={12} color="#38bdf8" />
          <span>{hoverPosition.timeStr}</span>
        </div>
      )}

      {/* ── بطاقة معلومات الموظف العائمة التفصيلية (Floating Employee Presence Card) ── */}
      {hoveredRowData && hoverPosition && (
        <div
          style={{
            position: 'fixed',
            top: `${Math.min(window.innerHeight - 280, hoverPosition.clientY + 15)}px`,
            left: `${Math.min(window.innerWidth - 320, Math.max(10, hoverPosition.clientX - 150))}px`,
            background: '#ffffff',
            color: '#0f172a',
            border: '1px solid #cbd5e1',
            borderRadius: '12px',
            padding: '12px 16px',
            fontSize: '12px',
            boxShadow: '0 10px 25px -5px rgba(0,0,0,0.2)',
            pointerEvents: 'none',
            zIndex: 9998,
            width: '305px',
            direction: 'rtl',
            textAlign: 'right'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #f1f5f9', paddingBottom: '6px', marginBottom: '8px', gap: '6px' }}>
            <div>
              <strong style={{ fontSize: '13px', color: '#0284c7' }}>{hoveredRowData.employee?.name}</strong>
              <div style={{ fontSize: '11px', color: '#64748b' }}>
                {hoveredRowData.roleGroup?.groupLabel || hoveredRowData.employee?.jobTitle || hoveredRowData.employee?.role || 'موظف'}
              </div>
            </div>
            <span
              style={{
                fontSize: '10.5px',
                fontWeight: 800,
                padding: '2px 6px',
                borderRadius: '6px',
                background: (hoveredRowData.isBranchManagerExempt || hoveredRowData.isExempt)
                  ? '#e0f2fe'
                  : hoveredRowData.isActive
                  ? '#e0f2fe'
                  : '#dcfce7',
                color: (hoveredRowData.isBranchManagerExempt || hoveredRowData.isExempt)
                  ? '#0369a1'
                  : hoveredRowData.isActive
                  ? '#0284c7'
                  : '#15803d',
                whiteSpace: 'nowrap'
              }}
            >
              {(hoveredRowData.isBranchManagerExempt || hoveredRowData.isExempt) ? '🛡️ مستثنى' : hoveredRowData.statusLabel}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ color: '#64748b' }}>الروستر المعتمد:</span>
              <strong style={{ color: '#334155', fontSize: '11.5px' }}>
                {hoveredRowData.rosterScheduledLabel || formatRosterScheduledLabel(hoveredRowData.rosterInfo)}
              </strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>أول بصمة حضور:</span>
              <strong style={{ direction: 'ltr' }}>{hoveredRowData.firstPunch}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>آخر بصمة انصراف:</span>
              <strong style={{ direction: 'ltr' }}>{hoveredRowData.lastPunch}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>إجمالي الساعات الفعلية:</span>
              <strong style={{ color: '#0284c7', direction: 'ltr' }}>{hoveredRowData.totalHoursFormatted} س</strong>
            </div>

            {/* حالة التداخل الوظيفي */}
            {hoveredRowData.isBranchManagerExempt || hoveredRowData.isExempt ? (
              <div style={{ marginTop: '6px', background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '6px', padding: '5px 8px', fontSize: '11px', color: '#0369a1', fontWeight: 700 }}>
                🛡️ مدير فرع مستثنى من حسابات التداخل الوظيفي
              </div>
            ) : hoveredRowData.simultaneousOvertime ? (
              <div style={{ marginTop: '6px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '6px 8px', fontSize: '11px', color: '#b45309' }}>
                <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '3px' }}>
                  <AlertTriangle size={12} />
                  <span>
                    {hoveredRowData.simultaneousOvertime.overlapKind === 'unplanned_roster_deviation'
                      ? 'تداخل خارج الروستر (نفس الوظيفة)'
                      : 'إضافي متزامن (نفس الوظيفة)'}: {hoveredRowData.simultaneousOvertime.chargeableOvertimeHours ?? hoveredRowData.simultaneousOvertime.overtimeHours} س
                  </span>
                </div>
                <div>الزملاء: {hoveredRowData.simultaneousOvertime.simultaneousColleagues.map((c) => c.name).join('، ')}</div>
              </div>
            ) : (
              <div style={{ marginTop: '4px', fontSize: '11px', color: '#15803d', fontWeight: 700 }}>
                ✅ لا يوجد تداخل غير مخطط لنفس الوظيفة
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
