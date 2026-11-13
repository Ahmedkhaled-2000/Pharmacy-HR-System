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

  const totalOtHours = simultaneousOvertimeList.reduce((acc, c) => acc + (Number(c.overtimeHours) || 0), 0);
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
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#92400e' }}>
                رصد ساعات إضافية متزامنة في وجود زملاء بالفرع ({simultaneousOvertimeList.length} حالات)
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
                تنبيه تشغيلي ومالي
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
              تم رصد تسجيل ساعات إضافية لموظفين بينما كان هناك زملاء آخرون على رأس العمل بنفس الفرع {graceMinutes > 0 ? `(مع استبعاد تداخلات تسليم وتسلم الوردية أقل من ${graceMinutes} دقيقة)` : ''}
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
            {simultaneousOvertimeList.map((item, idx) => (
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
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <div style={{ fontWeight: 800, color: '#0f172a', fontSize: '13.5px' }}>
                    {item.employeeName}
                    <span style={{ fontSize: '11px', color: '#64748b', marginRight: '6px', fontWeight: 600 }}>
                      ({item.employeeRole})
                    </span>
                  </div>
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
                    +{item.overtimeHours} س إضافي
                  </span>
                </div>

                <div style={{ fontSize: '12px', color: '#475569', marginBottom: '6px' }}>
                  <strong>فترة الإضافي المسجلة:</strong> من {item.otStartTime} إلى {item.otEndTime}
                </div>

                {/* قائمة الزملاء المتواجدين في نفس الوقت */}
                <div
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: '8px',
                    padding: '8px 10px',
                    fontSize: '11.5px',
                    color: '#334155'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700, color: '#0369a1', marginBottom: '4px' }}>
                    <Users size={13} />
                    <span>الزملاء المتواجدون بالفرع في نفس الفترة ({item.simultaneousColleaguesCount}):</span>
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
                    تكلفة الساعات الإضافية:
                  </span>
                  <strong style={{ color: '#0f172a', direction: 'ltr' }}>
                    {item.financialCostEstimate.toLocaleString('ar-EG')} {currency}
                  </strong>
                </div>
              </div>
            ))}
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
              <strong>توصية الإدارة الذكية:</strong> يمكن توفير ما يصل إلى {totalCost.toLocaleString('ar-EG')} {currency} عبر تعديل مواعيد الورديات أو إلزام الفرع بعدم تشغيل إضافي عند تواجد صيدلي آخر متاح.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

