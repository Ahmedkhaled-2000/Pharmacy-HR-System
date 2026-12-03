import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Users, DollarSign, Lightbulb } from 'lucide-react';

/**
 * ⚠️ BranchSimultaneousOvertimeCard
 * بطاقة التحليل الذكي للساعات الإضافية المتزامنة في وجود زملاء
 * تكشف الهدر المالي وسوء توزيع الورديات وتقدم توصيات ترشيد التكاليف
 */
export default function BranchSimultaneousOvertimeCard({
  simultaneousOvertimeList = [],
  currency = 'ج.م',
  graceMinutes = 30
}) {
  const [isExpanded, setIsExpanded] = useState(true);

  if (!simultaneousOvertimeList || simultaneousOvertimeList.length === 0) {
    return null;
  }

  const totalOtHours = simultaneousOvertimeList.reduce(
    (acc, c) => acc + (Number(c.chargeableOvertimeHours ?? c.overtimeHours) || 0),
    0
  );
  const totalCost = simultaneousOvertimeList.reduce((acc, c) => acc + (Number(c.financialCostEstimate) || 0), 0);

  return (
    <div
      style={{
        background: '#fffbeb',
        border: '1px solid #fde68a',
        borderRadius: '12px',
        padding: '16px 20px',
        marginTop: '16px',
        boxShadow: '0 1px 3px rgba(0,0,0,0.03)'
      }}
    >
      {/* رأس البطاقة */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          cursor: 'pointer',
          flexWrap: 'wrap',
          gap: '12px'
        }}
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div
            style={{
              width: '34px',
              height: '34px',
              borderRadius: '8px',
              background: '#fef3c7',
              color: '#d97706',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <AlertTriangle size={20} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#92400e' }}>
                تداخل إضافي أو خارج الروستر لنفس الوظيفة فقط — مع استثناء مدير الفرع ({simultaneousOvertimeList.length} حالات)
              </h4>
              <span
                style={{
                  background: '#fef2f2',
                  color: '#dc2626',
                  border: '1px solid #fecaca',
                  padding: '2px 8px',
                  borderRadius: '12px',
                  fontSize: '11px',
                  fontWeight: 800
                }}
              >
                نفس الوظيفة فقط
              </span>
              <span
                style={{
                  background: '#e0f2fe',
                  color: '#0369a1',
                  border: '1px solid #7dd3fc',
                  padding: '2px 8px',
                  borderRadius: '12px',
                  fontSize: '11px',
                  fontWeight: 800
                }}
              >
                🛡️ مدير الفرع مستثنى
              </span>
              {graceMinutes > 0 && (
                <span
                  style={{
                    background: '#fef3c7',
                    color: '#b45309',
                    border: '1px solid #fde68a',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    fontSize: '11px',
                    fontWeight: 800
                  }}
                >
                  سماح تسليم {graceMinutes} د
                </span>
              )}
            </div>
            <p style={{ margin: '2px 0 0 0', fontSize: '12.5px', color: '#b45309' }}>
              يتم القياس مقابل الجدول الشهري المعتمد (Monthly Roster) وبالمقارنة مع زملاء نفس الوظيفة فقط — مع استثناء مدير الفرع والتداخلات المجدولة مسبقاً {graceMinutes > 0 ? `(واستبعاد تسليم الوردية ≤ ${graceMinutes} دقيقة)` : ''}
            </p>
          </div>
        </div>

        {/* المؤشرات الإجمالية وزر الطي */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{ textAlign: 'left', direction: 'ltr' }}>
            <span style={{ fontSize: '12px', color: '#92400e', fontWeight: 700 }}>
              {totalOtHours} ساعة إضافية
            </span>
            <span style={{ fontSize: '11px', color: '#b45309', marginRight: '6px' }}>
              (تكلفة تقديرية: {totalCost.toLocaleString('ar-EG')} {currency})
            </span>
          </div>
          <button
            type="button"
            style={{
              background: 'none',
              border: 'none',
              color: '#92400e',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center'
            }}
          >
            {isExpanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
          </button>
        </div>
      </div>

      {/* تفاصيل الحالات المتزامنة */}
      {isExpanded && (
        <div style={{ marginTop: '14px', borderTop: '1px solid #fde68a', paddingTop: '14px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '12px' }}>
            {simultaneousOvertimeList.map((item, idx) => {
              const isRosterDeviation = item.overlapKind === 'unplanned_roster_deviation';
              const displayHours = Number(item.chargeableOvertimeHours ?? item.overtimeHours) || 0;
              return (
                <div
                  key={item.shiftId || idx}
                  style={{
                    background: '#ffffff',
                    border: '1px solid #fcd34d',
                    borderRadius: '10px',
                    padding: '12px 14px',
                    boxShadow: '0 1px 2px rgba(0,0,0,0.02)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '13.5px' }}>
                      {item.employeeName}
                      <span style={{ fontSize: '11px', color: '#64748b', marginRight: '6px', fontWeight: 600 }}>
                        ({item.roleGroupLabel || item.employeeRole})
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span
                        style={{
                          background: isRosterDeviation ? '#fef2f2' : '#fff7ed',
                          color: isRosterDeviation ? '#b91c1c' : '#c2410c',
                          border: `1px solid ${isRosterDeviation ? '#fecaca' : '#fed7aa'}`,
                          padding: '2px 8px',
                          borderRadius: '8px',
                          fontSize: '11px',
                          fontWeight: 800
                        }}
                      >
                        {isRosterDeviation ? 'خارج الروستر المجدول' : 'إضافي متزامن'}
                      </span>
                      <span
                        style={{
                          background: '#fff7ed',
                          color: '#c2410c',
                          border: '1px solid #ffedd5',
                          padding: '2px 8px',
                          borderRadius: '8px',
                          fontSize: '11.5px',
                          fontWeight: 800
                        }}
                      >
                        +{displayHours} س
                      </span>
                    </div>
                  </div>

                  <div style={{ fontSize: '12px', color: '#475569', marginBottom: '4px', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                    <span>
                      <strong>نطاق التداخل:</strong> من {item.otStartTime} إلى {item.otEndTime}
                    </span>
                    <span style={{ background: '#f1f5f9', color: '#334155', padding: '1px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 700 }}>
                      📅 الروستر: {item.rosterScheduledLabel || 'بدون جدول شهري'}
                    </span>
                  </div>

                  {/* قائمة الزملاء المتواجدين في نفس الوظيفة ونفس الوقت */}
                  <div
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: '8px',
                      padding: '8px 10px',
                      fontSize: '11.5px',
                      color: '#334155',
                      marginTop: '6px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700, color: '#0369a1', marginBottom: '4px' }}>
                      <Users size={13} />
                      <span>زملاء نفس الوظيفة المتواجدون بنفس الفترة ({item.simultaneousColleaguesCount}):</span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {item.simultaneousColleagues.map((colleague) => (
                        <span
                          key={colleague.id}
                          style={{
                            background: '#ffffff',
                            border: '1px solid #cbd5e1',
                            padding: '2px 8px',
                            borderRadius: '6px',
                            fontSize: '11px',
                            fontWeight: 700,
                            color: '#1e293b'
                          }}
                        >
                          {colleague.name} ({colleague.role}) - تداخل {colleague.overlapHoursFormatted} س
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* التكلفة التقديرية */}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginTop: '8px',
                      fontSize: '11.5px',
                      color: '#64748b'
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <DollarSign size={13} color="#059669" />
                      التكلفة التقديرية للتداخل:
                    </span>
                    <strong style={{ color: '#0f172a', direction: 'ltr' }}>
                      {Math.round(Number(item.financialCostEstimate) || 0).toLocaleString('ar-EG')} {currency}
                    </strong>
                  </div>
                </div>
              );
            })}
          </div>

          {/* توصية ذكية للترشيد */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              marginTop: '12px',
              background: '#f0fdf4',
              border: '1px solid #bbf7d0',
              borderRadius: '8px',
              padding: '10px 14px',
              fontSize: '12px',
              color: '#166534'
            }}
          >
            <Lightbulb size={16} color="#15803d" />
            <span>
              <strong>توصية الإدارة الذكية:</strong> يمكن توفير ما يصل إلى {Math.round(totalCost).toLocaleString('ar-EG')} {currency} عبر مطابقة الحضور مع الجدول الشهري المعتمد ومنع التداخل غير المخطط ضمن نفس الوظيفة.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

