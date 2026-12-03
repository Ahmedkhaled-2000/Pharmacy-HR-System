import React, { useMemo } from 'react';
import { calculateInclusiveLeaveDays } from '../../utils/universalCalculationKernel';
import {
  LEAVE_TYPE_CATALOG,
  getEmployeeCyclePermissionsHistory,
  getEmployeeCycleLeavesHistory,
  computePermissionFinancialImpactPreview,
  computePermissionDurationEditPreview,
  computeLeaveEditImpactPreview,
  addCalendarDaysIso,
  formatPermissionDurationArabic,
  normalizeLeaveTypeKey,
  resolveLeaveTypeInfo,
  getEmployeeCycleAdjustmentsHistory,
  computeAdjustmentEditImpactPreview
} from '../../utils/requestHistoryHelper';
import {
  formatArabicDateTime,
  formatElapsedArabicDuration
} from '../../utils/requestAttributionHelper';
import AdjustmentUnitInputCard from '../common/AdjustmentUnitInputCard';
import {
  formatUnitQuantityArabic,
  normalizeAdjustmentKind,
  normalizeAdjustmentUnitType
} from '../../utils/adjustmentCalculationEngine';

/**
 * Horizontal 3-step approval stepper showing elapsed durations and direct-admin bypass clarity.
 */
export function ApprovalTimelineStepper({ req, branchStage, higherMgmtTimestamp }) {
  if (!req) return null;
  const createdIso = req.createdAt || req.submittedAt || null;
  const branchIso = branchStage?.timestamp || null;
  const adminIso = higherMgmtTimestamp || null;

  const isAdminDecided = Boolean(req.status === 'approved' || req.status === 'rejected' || req.adminApproved);
  const isRejected = req.status === 'rejected' || req.isRejected;

  const durCreatedToBranch = createdIso && branchIso ? formatElapsedArabicDuration(createdIso, branchIso) : null;
  const durBranchToAdmin = (branchIso || createdIso) && adminIso
    ? formatElapsedArabicDuration(branchIso || createdIso, adminIso)
    : null;

  const steps = [
    {
      key: 'submit',
      icon: '📤',
      title: '1. إرسال الطلب',
      statusText: createdIso ? formatArabicDateTime(createdIso) : 'مسجل',
      active: true,
      bg: '#f0f9ff',
      border: '#bae6fd',
      color: '#0369a1'
    },
    {
      key: 'branch',
      icon: branchStage?.kind === 'auto_admin' ? '⚡' : (branchStage?.kind === 'rejected' ? '❌' : (branchStage?.kind === 'approved' || branchStage?.kind === 'submitted' ? '✅' : '🏢')),
      title: branchStage?.kind === 'submitted' ? '2. رفع مدير الفرع' : '2. موقف مدير الفرع',
      statusText: branchStage?.badgeText || 'بانتظار المراجعة',
      subText: durCreatedToBranch ? `خلال ${durCreatedToBranch}` : (branchStage?.kind === 'auto_admin' ? 'تجاوز إداري مباشر' : null),
      active: branchStage?.kind !== 'pending',
      bg: branchStage?.kind === 'rejected' ? '#fef2f2' : (branchStage?.kind === 'approved' || branchStage?.kind === 'submitted' ? '#f0fdf4' : '#f8fafc'),
      border: branchStage?.kind === 'rejected' ? '#fecaca' : (branchStage?.kind === 'approved' || branchStage?.kind === 'submitted' ? '#bbf7d0' : '#e2e8f0'),
      color: branchStage?.kind === 'rejected' ? '#b91c1c' : (branchStage?.kind === 'approved' || branchStage?.kind === 'submitted' ? '#15803d' : '#475569')
    },
    {
      key: 'admin',
      icon: isRejected ? '🔴' : (isAdminDecided ? '👑' : '⏳'),
      title: '3. الإدارة العليا',
      statusText: isRejected ? 'مرفوض من الإدارة' : (isAdminDecided ? 'معتمد نهائياً ومطبق' : 'بانتظار القرار النهائي'),
      subText: durBranchToAdmin ? `خلال ${durBranchToAdmin}` : null,
      active: isAdminDecided,
      bg: isRejected ? '#fef2f2' : (isAdminDecided ? '#ecfdf5' : '#fffbeb'),
      border: isRejected ? '#fecaca' : (isAdminDecided ? '#86efac' : '#fde68a'),
      color: isRejected ? '#b91c1c' : (isAdminDecided ? '#047857' : '#b45309')
    }
  ];

  return (
    <div style={{
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
      gap: '8px',
      background: '#f8fafc',
      padding: '10px 12px',
      borderRadius: '10px',
      border: '1px solid #e2e8f0'
    }}>
      {steps.map((s) => (
        <div key={s.key} style={{
          background: s.bg,
          border: `1px solid ${s.border}`,
          borderRadius: '8px',
          padding: '8px 10px',
          display: 'flex',
          flexDirection: 'column',
          gap: '2px'
        }}>
          <div style={{ fontSize: '11.5px', fontWeight: 800, color: s.color, display: 'flex', alignItems: 'center', gap: '5px' }}>
            <span>{s.icon}</span>
            <span>{s.title}</span>
          </div>
          <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#1e293b', lineHeight: 1.4 }}>
            {s.statusText}
          </div>
          {s.subText && (
            <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>
              ⏱️ {s.subText}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Renders:
 * 1) Admin/Owner-only Paid vs Unpaid compensation toggle + live financial impact preview
 * 2) Employee's permissions history table during the payroll cycle of the previewed permission
 */
export function PermissionCycleHistoryAndControls({
  req,
  employee,
  state,
  canEditCompensation = false,
  selectedCompensation = 'paid',
  onSelectCompensation,
  onSaveCompensation,
  canEditDuration = false,
  selectedHours = null,
  syncTimeRange = true,
  onChangeHours,
  onToggleSyncTimeRange,
  onSaveDuration,
  isSaving = false,
  isCycleFrozen = false
}) {
  const historyData = useMemo(
    () => getEmployeeCyclePermissionsHistory({ state, req, employee }),
    [state, req, employee]
  );

  const currentMode = (req?.compensationType === 'unpaid' || req?.isUnpaid === true || req?.isUnpaidPermission === true) ? 'unpaid' : 'paid';
  const effectiveChoice = canEditCompensation ? (selectedCompensation || currentMode) : currentMode;
  const isApproved = req?.status === 'approved' || req?.adminApproved === true || req?.isApproved === true;
  const isCancelledOrRejected = req?.isCancelled || req?.status === 'cancelled' || req?.status === 'rejected' || req?.isRejected;
  const hasPendingChange = canEditCompensation && isApproved && !isCancelledOrRejected && effectiveChoice !== currentMode;

  const baseReqHours = useMemo(() => {
    const h = parseFloat(req?.hours);
    if (!isNaN(h) && h > 0) return Math.round(h * 100) / 100;
    if (req?.durationMinutes) return Math.round((parseFloat(req.durationMinutes) / 60) * 100) / 100;
    const curRow = historyData.allInCycle.find((p) => p.isCurrent);
    return curRow?.resolvedHours || 2;
  }, [req, historyData.allInCycle]);

  const effectiveHours = useMemo(() => {
    if (!canEditDuration || selectedHours === null || selectedHours === undefined || selectedHours === '') {
      return baseReqHours;
    }
    const parsed = parseFloat(selectedHours);
    return !isNaN(parsed) && parsed > 0 ? Math.max(0.25, Math.min(24, Math.round(parsed * 100) / 100)) : baseReqHours;
  }, [canEditDuration, selectedHours, baseReqHours]);

  const hasDurationChange = canEditDuration && !isCancelledOrRejected && Math.abs(effectiveHours - baseReqHours) > 0.001;
  const hasOriginalHoursDiff = req?.originalHours !== undefined && req?.originalHours !== null && Math.abs(Number(req.originalHours) - baseReqHours) > 0.001;

  const impact = useMemo(
    () => computePermissionFinancialImpactPreview({
      perm: req,
      employee,
      targetCompensationType: effectiveChoice,
      targetHours: effectiveHours,
      state
    }),
    [req, employee, effectiveChoice, effectiveHours, state]
  );

  const durationPreview = useMemo(
    () => computePermissionDurationEditPreview({
      perm: req,
      employee,
      targetHours: effectiveHours,
      targetCompensationType: effectiveChoice,
      syncTimeRange,
      state
    }),
    [req, employee, effectiveHours, effectiveChoice, syncTimeRange, state]
  );

  const { cycleRange, allInCycle, summary } = historyData;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '12px' }}>
      {/* ── Duration Edit Control (Higher Mgmt & Owner Only) ── */}
      {(canEditDuration || hasOriginalHoursDiff) && (
        <div style={{
          background: '#ffffff',
          border: '1.5px solid #f59e0b',
          borderRadius: '10px',
          padding: '12px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ fontWeight: 800, fontSize: '13px', color: '#92400e', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span>⏱️</span>
              <span>تعديل عدد ساعات الإذن (صلاحية الإدارة العليا والمالك):</span>
            </div>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
              {hasOriginalHoursDiff && (
                <span style={{
                  fontSize: '11.5px',
                  fontWeight: 800,
                  background: '#eff6ff',
                  color: '#1d4ed8',
                  border: '1px solid #bfdbfe',
                  padding: '2px 8px',
                  borderRadius: '6px'
                }}>
                  📌 طلب الموظف الأصلي: {req.originalHours} س ← المعدّل إدارياً: {baseReqHours} س
                </span>
              )}
              <span style={{ fontSize: '12px', fontWeight: 800, color: '#b45309', background: '#fef3c7', padding: '2px 9px', borderRadius: '6px', border: '1px solid #fcd34d' }}>
                {formatPermissionDurationArabic(effectiveHours)}
              </span>
            </div>
          </div>

          {canEditDuration && !isCancelledOrRejected && (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                {[0.5, 1, 1.5, 2, 3, 4].map((preset) => {
                  const isActive = Math.abs(effectiveHours - preset) < 0.01;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={isSaving}
                      onClick={() => onChangeHours?.(preset)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: '7px',
                        border: isActive ? '2px solid #d97706' : '1px solid #cbd5e1',
                        background: isActive ? '#fef3c7' : '#f8fafc',
                        color: isActive ? '#92400e' : '#475569',
                        fontWeight: 800,
                        fontSize: '12px',
                        cursor: isSaving ? 'wait' : 'pointer'
                      }}
                    >
                      {preset === 0.5 ? '30 د' : `${preset} س`}
                    </button>
                  );
                })}

                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginRight: 'auto' }}>
                  <button
                    type="button"
                    disabled={isSaving || effectiveHours <= 0.25}
                    onClick={() => onChangeHours?.(Math.max(0.25, Math.round((effectiveHours - 0.25) * 100) / 100))}
                    style={{ width: '28px', height: '30px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f8fafc', fontWeight: 900, cursor: 'pointer' }}
                    title="إنقاص 15 دقيقة"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min="0.25"
                    max="12"
                    step="0.25"
                    disabled={isSaving}
                    value={effectiveHours}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (!isNaN(val)) onChangeHours?.(val);
                    }}
                    style={{
                      width: '74px',
                      textAlign: 'center',
                      padding: '5px 6px',
                      borderRadius: '7px',
                      border: '1.5px solid #d97706',
                      fontWeight: 900,
                      fontSize: '13px',
                      color: '#78350f',
                      background: '#fff'
                    }}
                  />
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#78350f' }}>ساعة</span>
                  <button
                    type="button"
                    disabled={isSaving || effectiveHours >= 12}
                    onClick={() => onChangeHours?.(Math.min(12, Math.round((effectiveHours + 0.25) * 100) / 100))}
                    style={{ width: '28px', height: '30px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f8fafc', fontWeight: 900, cursor: 'pointer' }}
                    title="زيادة 15 دقيقة"
                  >
                    +
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', fontSize: '12px', background: '#fffbeb', padding: '7px 10px', borderRadius: '7px', border: '1px solid #fde68a' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: 700, color: '#78350f', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={Boolean(syncTimeRange)}
                    onChange={(e) => onToggleSyncTimeRange?.(e.target.checked)}
                    disabled={isSaving}
                  />
                  <span>مزامنة التوقيت ({req?.permType === 'early' ? 'البداية' : 'النهاية'}) تلقائياً مع الساعات</span>
                </label>
                <span dir="ltr" style={{ fontWeight: 800, color: '#92400e' }}>
                  {durationPreview.syncedRange.startTime} ➔ {durationPreview.syncedRange.endTime}
                </span>
              </div>

              {hasDurationChange && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div style={{
                    fontSize: '12px',
                    fontWeight: 700,
                    color: '#1e3a8a',
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    padding: '7px 10px',
                    borderRadius: '7px'
                  }}>
                    🧮 معاينة الأثر: تغيير من {durationPreview.prevHours} س إلى {durationPreview.nextHours} س
                    {durationPreview.hourlyRate > 0 && effectiveChoice === 'paid' && (
                      <> · فرق الأجر التقديري: <strong dir="ltr">{durationPreview.amountDelta >= 0 ? `+${durationPreview.amountDelta.toFixed(2)}` : durationPreview.amountDelta.toFixed(2)} ج.م</strong></>
                    )}
                  </div>
                  {durationPreview.reductionWarning && (
                    <div style={{ fontSize: '12px', fontWeight: 800, color: '#9a3412', background: '#ffedd5', border: '1px solid #fdba74', padding: '7px 10px', borderRadius: '7px' }}>
                      {durationPreview.reductionWarning}
                    </div>
                  )}
                </div>
              )}

              {isCycleFrozen && isApproved && (
                <div style={{ fontSize: '12px', fontWeight: 800, color: '#991b1b', background: '#fef2f2', border: '1px solid #fecaca', padding: '7px 10px', borderRadius: '7px' }}>
                  🔒 تنبيه: دورة الراتب مقفلة/مجمدة؛ يتطلب تعديل إذن معتمد صلاحية المالك.
                </div>
              )}

              {hasDurationChange && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                  <button
                    type="button"
                    disabled={isSaving || (isApproved && isCycleFrozen)}
                    onClick={() => onSaveDuration?.({
                      hours: effectiveHours,
                      syncTimeRange: Boolean(syncTimeRange),
                      compensationType: effectiveChoice
                    })}
                    className="btn btn-start"
                    style={{
                      padding: '7px 16px',
                      fontSize: '12.5px',
                      fontWeight: 800,
                      background: '#d97706',
                      color: '#fff',
                      borderRadius: '8px',
                      opacity: (isSaving || (isApproved && isCycleFrozen)) ? 0.65 : 1
                    }}
                  >
                    {isSaving
                      ? '⏳ جاري الحفظ وتحديث البصمات...'
                      : (isApproved
                        ? `💾 حفظ وتطبيق المدة الجديدة (${effectiveHours} س) وتحديث البصمات`
                        : `💾 حفظ المدة المعدلة (${effectiveHours} س) قبل الاعتماد`)}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ── Compensation Mode Control / Read-Only Badge ── */}
      <div style={{
        background: '#ffffff',
        border: '1.5px solid #fcd34d',
        borderRadius: '10px',
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ fontWeight: 800, fontSize: '13px', color: '#78350f', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>💰</span>
            <span>احتساب ساعات الإذن في الراتب وساعات العمل:</span>
          </div>
          {!canEditCompensation && (
            <span style={{
              padding: '3px 10px',
              borderRadius: '6px',
              fontSize: '12px',
              fontWeight: 800,
              background: currentMode === 'unpaid' ? '#fef3c7' : '#dcfce7',
              color: currentMode === 'unpaid' ? '#b45309' : '#15803d',
              border: `1px solid ${currentMode === 'unpaid' ? '#fcd34d' : '#86efac'}`
            }}>
              {currentMode === 'unpaid' ? '🛡️ غير مدفوع الأجر (إعفاء فقط)' : '✅ مدفوع الأجر (يُحتسب بساعات العمل)'}
            </span>
          )}
        </div>

        {canEditCompensation && !isCancelledOrRejected && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '8px' }}>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => onSelectCompensation?.('paid')}
                style={{
                  padding: '9px 12px',
                  borderRadius: '8px',
                  border: effectiveChoice === 'paid' ? '2px solid #059669' : '1px solid #cbd5e1',
                  background: effectiveChoice === 'paid' ? '#ecfdf5' : '#f8fafc',
                  color: effectiveChoice === 'paid' ? '#065f46' : '#475569',
                  fontWeight: 800,
                  fontSize: '12.5px',
                  cursor: isSaving ? 'wait' : 'pointer',
                  textAlign: 'right',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px'
                }}
              >
                <span>✅ ساعات مدفوعة الأجر (تُضاف لرصيد ساعات العمل)</span>
                {effectiveChoice === 'paid' && <span>●</span>}
              </button>

              <button
                type="button"
                disabled={isSaving}
                onClick={() => onSelectCompensation?.('unpaid')}
                style={{
                  padding: '9px 12px',
                  borderRadius: '8px',
                  border: effectiveChoice === 'unpaid' ? '2px solid #d97706' : '1px solid #cbd5e1',
                  background: effectiveChoice === 'unpaid' ? '#fffbeb' : '#f8fafc',
                  color: effectiveChoice === 'unpaid' ? '#92400e' : '#475569',
                  fontWeight: 800,
                  fontSize: '12.5px',
                  cursor: isSaving ? 'wait' : 'pointer',
                  textAlign: 'right',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px'
                }}
              >
                <span>🛡️ ساعات غير مدفوعة (إعفاء من جزاء التأخير فقط)</span>
                {effectiveChoice === 'unpaid' && <span>●</span>}
              </button>
            </div>

            <div style={{
              fontSize: '12px',
              fontWeight: 700,
              color: effectiveChoice === 'unpaid' ? '#92400e' : '#065f46',
              background: effectiveChoice === 'unpaid' ? '#fffbeb' : '#f0fdf4',
              border: `1px solid ${effectiveChoice === 'unpaid' ? '#fde68a' : '#bbf7d0'}`,
              padding: '7px 10px',
              borderRadius: '7px'
            }}>
              {impact.summaryText}
            </div>

            {isCycleFrozen && (
              <div style={{
                fontSize: '12px',
                fontWeight: 800,
                color: '#991b1b',
                background: '#fef2f2',
                border: '1px solid #fecaca',
                padding: '7px 10px',
                borderRadius: '7px'
              }}>
                🔒 تنبيه: دورة الراتب الخاصة بهذا التاريخ مقفلة/مجمدة. يتطلب تعديل الصرف صلاحية المالك أو إلغاء التجميد أولاً.
              </div>
            )}

            {hasPendingChange && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={isSaving || isCycleFrozen}
                  onClick={() => onSaveCompensation?.(effectiveChoice)}
                  className="btn btn-start"
                  style={{
                    padding: '7px 16px',
                    fontSize: '12.5px',
                    fontWeight: 800,
                    background: effectiveChoice === 'unpaid' ? '#d97706' : '#059669',
                    color: '#fff',
                    borderRadius: '8px',
                    opacity: (isSaving || isCycleFrozen) ? 0.65 : 1
                  }}
                >
                  {isSaving
                    ? '⏳ جاري الحفظ وتحديث البصمات...'
                    : `💾 حفظ وتطبيق التحويل إلى (${effectiveChoice === 'unpaid' ? 'غير مدفوع' : 'مدفوع الأجر'})`}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* ── Cycle Permissions History Table ── */}
      <div style={{
        background: '#ffffff',
        border: '1px solid #fde68a',
        borderRadius: '10px',
        padding: '12px 14px'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
          <h5 style={{ margin: 0, fontSize: '13.5px', fontWeight: 800, color: '#78350f', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>📋</span>
            <span>سجل أذونات الموظف خلال دورة الشهر ({cycleRange?.label || 'الدورة الحالية'})</span>
          </h5>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <span style={{
              fontSize: '11.5px',
              fontWeight: 800,
              padding: '3px 9px',
              borderRadius: '6px',
              background: summary.isOverQuota ? '#fee2e2' : '#fef3c7',
              color: summary.isOverQuota ? '#b91c1c' : '#92400e',
              border: `1px solid ${summary.isOverQuota ? '#fecaca' : '#fcd34d'}`
            }}>
              العادية: {summary.normalActiveCount} / {summary.maxPermissionsPerMonth} {summary.isOverQuota ? '⚠️ تجاوز الحد' : ''}
            </span>
            <span style={{ fontSize: '11.5px', fontWeight: 800, padding: '3px 9px', borderRadius: '6px', background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0' }}>
              مدفوع: {summary.paidHours} س
            </span>
            <span style={{ fontSize: '11.5px', fontWeight: 800, padding: '3px 9px', borderRadius: '6px', background: '#f8fafc', color: '#475569', border: '1px solid #cbd5e1' }}>
              غير مدفوع: {summary.unpaidHours} س
            </span>
          </div>
        </div>

        {allInCycle.length === 0 ? (
          <div style={{ padding: '12px', textAlign: 'center', color: '#64748b', fontSize: '12.5px', background: '#f8fafc', borderRadius: '8px' }}>
            لا توجد أذونات أخرى مسجلة لهذا الموظف خلال دورة الشهر المحددة.
          </div>
        ) : (
          <div className="table-responsive" style={{ maxHeight: '220px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'right' }}>
              <thead>
                <tr style={{ background: '#fef9c3', color: '#78350f', position: 'sticky', top: 0, zIndex: 1 }}>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #fde68a' }}>التاريخ واليوم</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #fde68a' }}>نوع الإذن</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #fde68a' }}>الفترة والمدة</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #fde68a' }}>الاحتساب</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #fde68a' }}>الحالة</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #fde68a' }}>السبب</th>
                </tr>
              </thead>
              <tbody>
                {allInCycle.map((p, idx) => (
                  <tr
                    key={p.id || idx}
                    style={{
                      background: p.isCurrent ? '#fffbeb' : (idx % 2 === 0 ? '#ffffff' : '#f8fafc'),
                      borderBottom: '1px solid #f1f5f9',
                      fontWeight: p.isCurrent ? 700 : 500
                    }}
                  >
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span>{p.resolvedDate}</span>
                      {p.weekdayLabel && <span style={{ color: '#64748b', fontSize: '11px' }}> ({p.weekdayLabel})</span>}
                      {p.isCurrent && (
                        <span style={{ marginRight: '5px', background: '#0284c7', color: '#fff', fontSize: '10px', padding: '1px 6px', borderRadius: '4px', fontWeight: 800 }}>
                          📍 الحالي
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      {p.permType === 'early' ? 'انصراف مبكر' : (p.permType === 'late' ? 'تأخير صباحي' : 'إذن')}
                      {p.isExceptional && (
                        <span style={{ marginRight: '4px', background: '#f3e8ff', color: '#7e22ce', fontSize: '10px', padding: '1px 5px', borderRadius: '4px', fontWeight: 800 }}>
                          استثنائي
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span dir="ltr">{p.startTime || p.fromTime || '—'} - {p.endTime || p.toTime || '—'}</span>
                      <strong style={{ marginRight: '5px', color: '#92400e' }}>({p.resolvedHours} س)</strong>
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{
                        padding: '2px 7px',
                        borderRadius: '5px',
                        fontSize: '11px',
                        fontWeight: 800,
                        background: p.isUnpaid ? '#fef3c7' : '#dcfce7',
                        color: p.isUnpaid ? '#b45309' : '#15803d'
                      }}>
                        {p.isUnpaid ? 'غير مدفوع' : 'مدفوع'}
                      </span>
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{
                        padding: '2px 7px',
                        borderRadius: '5px',
                        fontSize: '11px',
                        fontWeight: 800,
                        background: p.statusMeta.bg,
                        color: p.statusMeta.color,
                        border: `1px solid ${p.statusMeta.border}`
                      }}>
                        {p.statusMeta.label}
                      </span>
                    </td>
                    <td style={{ padding: '6px 8px', maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.reason || p.details || ''}>
                      {p.reason || p.details || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Renders:
 * 1) Admin/Owner-only Leave Type selector + live balance/salary impact preview
 * 2) Employee's leaves history table during the payroll cycle of the previewed leave
 */
export function LeaveCycleHistoryAndControls({
  req,
  employee,
  state,
  canEditLeaveType = false,
  selectedLeaveType = '',
  onSelectLeaveType,
  onSaveLeaveType,
  canEditDuration = false,
  selectedStartDate = '',
  selectedEndDate = '',
  selectedDaysCount = null,
  onChangeDatesAndDays,
  onSaveLeaveAttributes,
  isSaving = false,
  isCycleFrozen = false
}) {
  const historyData = useMemo(
    () => getEmployeeCycleLeavesHistory({ state, req, employee }),
    [state, req, employee]
  );

  const currentTypeKey = normalizeLeaveTypeKey(req);
  const effectiveChoice = canEditLeaveType ? (selectedLeaveType || currentTypeKey) : currentTypeKey;
  const effectiveInfo = resolveLeaveTypeInfo(effectiveChoice);
  const isApproved = req?.status === 'approved' || req?.adminApproved === true;
  const isCancelledOrRejected = req?.isCancelled || req?.status === 'cancelled' || req?.status === 'rejected' || req?.isRejected;

  const { cycleRange, allInCycle, summary } = historyData;

  const baseStartStr = String(req?.startDate || req?.date || '').slice(0, 10);
  const baseEndStr = String(req?.endDate || baseStartStr).slice(0, 10);
  const baseDaysCount = useMemo(() => {
    const cur = allInCycle.find((l) => l.isCurrent);
    return cur?.resolvedDaysCount || calculateInclusiveLeaveDays(baseStartStr, baseEndStr);
  }, [allInCycle, baseStartStr, baseEndStr]);

  const effectiveStartDate = (canEditDuration && selectedStartDate) ? String(selectedStartDate).slice(0, 10) : baseStartStr;
  const effectiveEndDate = (canEditDuration && selectedEndDate)
    ? (selectedEndDate < effectiveStartDate ? effectiveStartDate : String(selectedEndDate).slice(0, 10))
    : baseEndStr;
  const reqDaysCount = (canEditDuration && selectedDaysCount)
    ? Math.max(1, Math.round(parseFloat(selectedDaysCount) || 1))
    : calculateInclusiveLeaveDays(effectiveStartDate, effectiveEndDate);

  const hasTypeChange = canEditLeaveType && !isCancelledOrRejected && effectiveChoice !== currentTypeKey;
  const hasDurationChange = canEditDuration && !isCancelledOrRejected && (
    effectiveStartDate !== baseStartStr ||
    effectiveEndDate !== baseEndStr ||
    reqDaysCount !== baseDaysCount
  );
  const canSubmitEdit = (isApproved ? (hasTypeChange || hasDurationChange) : (hasTypeChange || hasDurationChange));
  const hasOriginalDaysDiff = req?.originalDaysCount !== undefined && req?.originalDaysCount !== null && Number(req.originalDaysCount) !== baseDaysCount;

  const editPreview = useMemo(
    () => computeLeaveEditImpactPreview({
      req,
      employee,
      targetLeaveType: effectiveChoice,
      targetStartDate: effectiveStartDate,
      targetEndDate: effectiveEndDate,
      state,
      allInCycle
    }),
    [req, employee, effectiveChoice, effectiveStartDate, effectiveEndDate, state, allInCycle]
  );

  const insufficientCompOff = effectiveChoice === 'comp_off' && summary.compOffBalance < (currentTypeKey === 'comp_off' ? Math.max(0, reqDaysCount - baseDaysCount) : reqDaysCount);
  const handleDaysStep = (nextDaysRaw) => {
    const nextDays = Math.max(1, Math.min(60, Math.round(parseFloat(nextDaysRaw) || 1)));
    const baseS = effectiveStartDate || new Date().toISOString().slice(0, 10);
    const nextE = addCalendarDaysIso(baseS, nextDays - 1);
    onChangeDatesAndDays?.({ startDate: baseS, endDate: nextE, daysCount: nextDays });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '12px' }}>
      {/* ── Leave Type & Duration Control (Admin / Owner Only) ── */}
      {((canEditLeaveType || canEditDuration) && !isCancelledOrRejected) && (
        <div style={{
          background: '#ffffff',
          border: '1.5px solid #86efac',
          borderRadius: '10px',
          padding: '12px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <label style={{ fontWeight: 800, fontSize: '13px', color: '#166534', display: 'flex', alignItems: 'center', gap: '6px', margin: 0 }}>
              <span>🏷️</span>
              <span>تعديل نوع ومدة الإجازة (صلاحية الإدارة العليا والمالك):</span>
            </label>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
              {hasOriginalDaysDiff && (
                <span style={{
                  fontSize: '11.5px',
                  fontWeight: 800,
                  background: '#eff6ff',
                  color: '#1d4ed8',
                  border: '1px solid #bfdbfe',
                  padding: '2px 8px',
                  borderRadius: '6px'
                }}>
                  📌 طلب الموظف الأصلي: {req.originalDaysCount} يوم ← المعدّل إدارياً: {baseDaysCount} يوم
                </span>
              )}
              <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#047857', background: '#ecfdf5', padding: '2px 8px', borderRadius: '6px', border: '1px solid #a7f3d0' }}>
                المدة: {reqDaysCount} {reqDaysCount === 1 ? 'يوم' : 'أيام'}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            {canEditLeaveType && (
              <select
                disabled={isSaving}
                value={effectiveChoice}
                onChange={(e) => onSelectLeaveType?.(e.target.value)}
                style={{
                  flex: '1 1 250px',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1.5px solid #16a34a',
                  fontSize: '13px',
                  fontWeight: 800,
                  background: '#ffffff',
                  color: '#0f172a'
                }}
              >
                {LEAVE_TYPE_CATALOG.map((lt) => (
                  <option key={lt.key} value={lt.key}>
                    {lt.icon} {lt.label} — {lt.isUnpaid ? 'غير مدفوعة' : 'مدفوعة'}
                  </option>
                ))}
              </select>
            )}

            {canSubmitEdit && (
              <button
                type="button"
                disabled={isSaving || (isApproved && isCycleFrozen)}
                onClick={() => {
                  if (onSaveLeaveAttributes) {
                    onSaveLeaveAttributes({
                      leaveType: effectiveChoice,
                      startDate: effectiveStartDate,
                      endDate: effectiveEndDate,
                      daysCount: reqDaysCount
                    });
                  } else {
                    onSaveLeaveType?.(effectiveChoice);
                  }
                }}
                className="btn btn-start"
                style={{
                  padding: '8px 16px',
                  fontSize: '12.5px',
                  fontWeight: 800,
                  background: '#059669',
                  color: '#fff',
                  borderRadius: '8px',
                  opacity: (isSaving || (isApproved && isCycleFrozen)) ? 0.65 : 1
                }}
              >
                {isSaving
                  ? '⏳ جاري الحفظ والتحديث...'
                  : (isApproved
                    ? `💾 حفظ التعديلات (${effectiveInfo.shortLabel} · ${reqDaysCount} يوم)`
                    : `💾 حفظ التعديل قبل الاعتماد (${effectiveInfo.shortLabel} · ${reqDaysCount} يوم)`)}
              </button>
            )}
          </div>

          {canEditDuration && (
            <div style={{
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              borderRadius: '8px',
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <span style={{ fontSize: '12px', fontWeight: 800, color: '#0f172a' }}>
                  📅 تعديل عدد الأيام والتواريخ (تزامن ثنائي تلقائي مع الرواتب والأرصدة):
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                  {[1, 2, 3, 5].map((presetDays) => {
                    const active = reqDaysCount === presetDays;
                    return (
                      <button
                        key={presetDays}
                        type="button"
                        disabled={isSaving}
                        onClick={() => handleDaysStep(presetDays)}
                        style={{
                          padding: '4px 9px',
                          borderRadius: '6px',
                          border: active ? '2px solid #059669' : '1px solid #cbd5e1',
                          background: active ? '#dcfce7' : '#fff',
                          color: active ? '#15803d' : '#475569',
                          fontWeight: 800,
                          fontSize: '11.5px',
                          cursor: isSaving ? 'wait' : 'pointer'
                        }}
                      >
                        {presetDays} {presetDays === 1 ? 'يوم' : 'أيام'}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={isSaving || reqDaysCount <= 1}
                    onClick={() => handleDaysStep(reqDaysCount - 1)}
                    style={{ width: '26px', height: '28px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 900, cursor: 'pointer' }}
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min="1"
                    max="60"
                    step="1"
                    disabled={isSaving}
                    value={reqDaysCount}
                    onChange={(e) => handleDaysStep(e.target.value)}
                    style={{
                      width: '60px',
                      textAlign: 'center',
                      padding: '4px 6px',
                      borderRadius: '6px',
                      border: '1.5px solid #059669',
                      fontWeight: 900,
                      fontSize: '13px',
                      color: '#065f46',
                      background: '#fff'
                    }}
                  />
                  <button
                    type="button"
                    disabled={isSaving || reqDaysCount >= 60}
                    onClick={() => handleDaysStep(reqDaysCount + 1)}
                    style={{ width: '26px', height: '28px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 900, cursor: 'pointer' }}
                  >
                    +
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '3px' }}>
                    تاريخ البدء:
                  </label>
                  <input
                    type="date"
                    disabled={isSaving}
                    value={effectiveStartDate}
                    onChange={(e) => {
                      const nextS = e.target.value;
                      if (!nextS) return;
                      const nextE = (!effectiveEndDate || effectiveEndDate < nextS) ? nextS : effectiveEndDate;
                      const nextDays = calculateInclusiveLeaveDays(nextS, nextE);
                      onChangeDatesAndDays?.({ startDate: nextS, endDate: nextE, daysCount: nextDays });
                    }}
                    style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12.5px', fontWeight: 700, boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '3px' }}>
                    تاريخ الانتهاء:
                  </label>
                  <input
                    type="date"
                    disabled={isSaving}
                    value={effectiveEndDate}
                    min={effectiveStartDate}
                    onChange={(e) => {
                      const nextE = e.target.value;
                      if (!nextE) return;
                      const clampedE = nextE < effectiveStartDate ? effectiveStartDate : nextE;
                      const nextDays = calculateInclusiveLeaveDays(effectiveStartDate, clampedE);
                      onChangeDatesAndDays?.({ startDate: effectiveStartDate, endDate: clampedE, daysCount: nextDays });
                    }}
                    style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12.5px', fontWeight: 700, boxSizing: 'border-box' }}
                  />
                </div>
              </div>
            </div>
          )}

          <div style={{
            fontSize: '12px',
            fontWeight: 700,
            color: effectiveInfo.badgeText,
            background: effectiveInfo.badgeBg,
            border: `1px solid ${effectiveInfo.badgeBorder}`,
            padding: '7px 10px',
            borderRadius: '7px'
          }}>
            {effectiveInfo.icon} {effectiveInfo.impactNote}
            {effectiveChoice === 'comp_off' && ` · المتاح برصيد بدل الراحة: ${summary.compOffBalance} يوم`}
            {effectiveInfo.isUnpaid && editPreview.dailyRate > 0 && ` · تقدير أجر المدة (${reqDaysCount} يوم): ${editPreview.estFinancialAmount.toFixed(2)} ج.م`}
          </div>

          {editPreview.conflictingShiftDates.length > 0 && (
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#9a3412', background: '#ffedd5', border: '1px solid #fdba74', padding: '7px 10px', borderRadius: '7px' }}>
              🚨 رادار تعارض البصمات: الموظف لديه بصمات حضور مسجلة بالفعل في التواريخ ({editPreview.conflictingShiftDates.join('، ')})؛ يتم استثناء أيام البصمة تلقائياً من احتساب الإجازة بالرواتب.
            </div>
          )}

          {editPreview.overlappingLeaves.length > 0 && (
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', padding: '7px 10px', borderRadius: '7px' }}>
              ⚠️ تعارض إجازات: النطاق الجديد يتداخل مع إجازة أخرى مسجلة للموظف في نفس الدورة.
            </div>
          )}

          {insufficientCompOff && (
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#9a3412', background: '#ffedd5', border: '1px solid #fdba74', padding: '6px 10px', borderRadius: '7px' }}>
              ⚠️ تنبيه: رصيد بدل الراحة المتاح ({summary.compOffBalance} يوم) أقل من مدة الإجازة المطلوبة — سيتم تصفير الرصيد إلى 0 عند الحفظ.
            </div>
          )}

          {isCycleFrozen && isApproved && (
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#991b1b', background: '#fef2f2', border: '1px solid #fecaca', padding: '7px 10px', borderRadius: '7px' }}>
              🔒 تنبيه: دورة الراتب الخاصة بهذه الإجازة مجمدة. يتطلب تعديل الإجازة المعتمدة صلاحية المالك أو إلغاء التجميد أولاً.
            </div>
          )}
        </div>
      )}

      {/* ── Cycle Leaves History Table ── */}
      <div style={{
        background: '#ffffff',
        border: '1px solid #bbf7d0',
        borderRadius: '10px',
        padding: '12px 14px'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
          <h5 style={{ margin: 0, fontSize: '13.5px', fontWeight: 800, color: '#166534', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>🗓️</span>
            <span>سجل إجازات الموظف خلال دورة الشهر ({cycleRange?.label || 'الدورة الحالية'})</span>
          </h5>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '11.5px', fontWeight: 800, padding: '3px 9px', borderRadius: '6px', background: '#dcfce7', color: '#15803d', border: '1px solid #86efac' }}>
              معتمد بالدورة: {summary.approvedDaysInCycle} يوم ({summary.paidDaysInCycle} مدفوعة / {summary.unpaidDaysInCycle} بدون أجر)
            </span>
            <span style={{ fontSize: '11.5px', fontWeight: 800, padding: '3px 9px', borderRadius: '6px', background: '#f0f9ff', color: '#0369a1', border: '1px solid #bae6fd' }}>
              الرصيد السنوي المتبقي: {summary.remainingAnnualDays} / {summary.annualTotal} يوم
            </span>
            <span style={{ fontSize: '11.5px', fontWeight: 800, padding: '3px 9px', borderRadius: '6px', background: '#faf5ff', color: '#7e22ce', border: '1px solid #e9d5ff' }}>
              بدل راحة: {summary.compOffBalance} يوم
            </span>
          </div>
        </div>

        {summary.hasOverlap && (
          <div style={{ marginBottom: '8px', padding: '7px 10px', borderRadius: '7px', background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: '12px', fontWeight: 800 }}>
            ⚠️ تحذير: توجد إجازة أخرى متداخلة في التواريخ لنفس الموظف خلال هذه الدورة!
          </div>
        )}

        {allInCycle.length === 0 ? (
          <div style={{ padding: '12px', textAlign: 'center', color: '#64748b', fontSize: '12.5px', background: '#f8fafc', borderRadius: '8px' }}>
            لا توجد إجازات أخرى مسجلة لهذا الموظف خلال دورة الشهر المحددة.
          </div>
        ) : (
          <div className="table-responsive" style={{ maxHeight: '220px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'right' }}>
              <thead>
                <tr style={{ background: '#dcfce7', color: '#14532d', position: 'sticky', top: 0, zIndex: 1 }}>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #bbf7d0' }}>نوع الإجازة</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #bbf7d0' }}>من تاريخ ➔ إلى تاريخ</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #bbf7d0' }}>الأيام</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #bbf7d0' }}>الأثر المالي</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #bbf7d0' }}>الحالة</th>
                  <th style={{ padding: '7px 8px', borderBottom: '1px solid #bbf7d0' }}>السبب</th>
                </tr>
              </thead>
              <tbody>
                {allInCycle.map((lv, idx) => (
                  <tr
                    key={lv.id || idx}
                    style={{
                      background: lv.overlapsCurrent ? '#fef2f2' : (lv.isCurrent ? '#f0fdf4' : (idx % 2 === 0 ? '#ffffff' : '#f8fafc')),
                      borderBottom: '1px solid #f1f5f9',
                      fontWeight: lv.isCurrent ? 700 : 500
                    }}
                  >
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{
                        padding: '2px 7px',
                        borderRadius: '5px',
                        fontSize: '11px',
                        fontWeight: 800,
                        background: lv.leaveTypeInfo.badgeBg,
                        color: lv.leaveTypeInfo.badgeText,
                        border: `1px solid ${lv.leaveTypeInfo.badgeBorder}`
                      }}>
                        {lv.leaveTypeInfo.icon} {lv.leaveTypeInfo.shortLabel}
                      </span>
                      {lv.isCurrent && (
                        <span style={{ marginRight: '5px', background: '#0284c7', color: '#fff', fontSize: '10px', padding: '1px 6px', borderRadius: '4px', fontWeight: 800 }}>
                          📍 الحالي
                        </span>
                      )}
                      {lv.overlapsCurrent && (
                        <span style={{ marginRight: '5px', background: '#dc2626', color: '#fff', fontSize: '10px', padding: '1px 6px', borderRadius: '4px', fontWeight: 800 }}>
                          ⚠️ تداخل
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }} dir="ltr">
                      {lv.resolvedStartDate} ➔ {lv.resolvedEndDate}
                    </td>
                    <td style={{ padding: '6px 8px', fontWeight: 800, color: '#0f766e', whiteSpace: 'nowrap' }}>
                      {lv.resolvedDaysCount} يوم
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{
                        fontSize: '11px',
                        fontWeight: 800,
                        color: lv.leaveTypeInfo.isUnpaid ? '#b45309' : '#15803d'
                      }}>
                        {lv.leaveTypeInfo.isUnpaid ? 'خصم راتب' : 'مدفوعة'}
                      </span>
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{
                        padding: '2px 7px',
                        borderRadius: '5px',
                        fontSize: '11px',
                        fontWeight: 800,
                        background: lv.statusMeta.bg,
                        color: lv.statusMeta.color,
                        border: `1px solid ${lv.statusMeta.border}`
                      }}>
                        {lv.statusMeta.label}
                      </span>
                    </td>
                    <td style={{ padding: '6px 8px', maxWidth: '180px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={lv.reason || lv.details || ''}>
                      {lv.reason || lv.details || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * لوحة معاينة وتعديل واعتماد طلب المكافأة أو الخصم في الإدارة العليا:
 * - عرض سجل مكافآت وخصومات الموظف بالدورة الحالية لمنع التكرار
 * - تبديل مكافأة↔خصم، ثابت↔أيام↔ساعات، تعديل الكمية، الفرع، التاريخ، والسبب/ملاحظة الإدارة
 * - معاينة مقارنة (المقترح من الفرع vs القرار المعدل) + تحذير سقف الخصم
 * - حفظ التعديل أو اعتماده فوراً من داخل نافذة المعاينة
 */
export function AdjustmentPreviewAndEditPanel({
  req,
  employee,
  state,
  isHigherMgmtOrOwner = false,
  isSaving = false,
  selectedKind,
  selectedUnitType,
  selectedUnitValue,
  selectedBranchId,
  selectedDate,
  selectedReason,
  selectedAdminNote,
  onChangeKind,
  onChangeUnitType,
  onChangeUnitValue,
  onChangeBranchId,
  onChangeDate,
  onChangeReason,
  onChangeAdminNote,
  onSaveEditsOnly,
  onApproveModified
}) {
  const history = useMemo(
    () => getEmployeeCycleAdjustmentsHistory({ state, req, employee, viewerRole: 'admin' }),
    [state, req, employee]
  );

  const preview = useMemo(
    () => computeAdjustmentEditImpactPreview({
      req,
      employee,
      targetKind: selectedKind,
      targetUnitType: selectedUnitType,
      targetUnitValue: selectedUnitValue,
      targetBranchId: selectedBranchId,
      targetDate: selectedDate,
      state,
      cycleSummary: history.summary
    }),
    [req, employee, selectedKind, selectedUnitType, selectedUnitValue, selectedBranchId, selectedDate, state, history.summary]
  );

  if (!req) return null;

  const { cycleMonth, cycleRange, allInCycle, summary } = history;
  const activeKind = normalizeAdjustmentKind(selectedKind || req);
  const activeUnit = normalizeAdjustmentUnitType(selectedUnitType || req);
  const isBonus = activeKind === 'bonus';
  const accentColor = isBonus ? '#15803d' : '#b91c1c';
  const accentBg = isBonus ? '#f0fdf4' : '#fef2f2';
  const accentBorder = isBonus ? '#86efac' : '#fecaca';

  const branchOptions = [];
  if (employee && Array.isArray(employee.branchesDetails) && employee.branchesDetails.length > 0) {
    employee.branchesDetails.forEach((bd) => {
      const bObj = (state?.branches || []).find((b) => String(b.id) === String(bd.branchId));
      branchOptions.push({
        id: bd.branchId,
        name: bObj?.name || bd.branchName || bd.branchId
      });
    });
  } else if (Array.isArray(state?.branches)) {
    state.branches.forEach((b) => branchOptions.push({ id: b.id, name: b.name }));
  }

  const origDesc = `${preview.origKind === 'bonus' ? '🎁 مكافأة' : '🔻 خصم'} (${
    preview.origUnitType === 'fixed'
      ? `${preview.origBreakdown.amount} ج.م`
      : `${formatUnitQuantityArabic(preview.origUnitType, preview.origUnitValue)} = ${preview.origBreakdown.amount} ج.م`
  })`;
  const nextDesc = `${isBonus ? '🎁 مكافأة' : '🔻 خصم'} (${
    activeUnit === 'fixed'
      ? `${preview.nextBreakdown.amount} ج.م`
      : `${formatUnitQuantityArabic(activeUnit, preview.nextUnitValue)} = ${preview.nextBreakdown.amount} ج.م`
  })`;

  const isEditedNow =
    preview.nextKind !== preview.origKind ||
    preview.nextUnitType !== preview.origUnitType ||
    Math.abs((preview.nextUnitValue || 0) - (preview.origUnitValue || 0)) > 0.001 ||
    String(selectedBranchId || '') !== String(req.originalBranchId || req.targetBranchId || req.branchId || '') ||
    String(selectedDate || '').slice(0, 10) !== String(req.originalDate || req.date || '').slice(0, 10) ||
    String(selectedReason || '').trim() !== String(req.originalReason ?? req.reason ?? req.details ?? '').trim();

  const isAlreadyApproved = req.status === 'approved' || req.status === 'modified' || req.adminApproved === true;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* 1. بطاقة ملخص المقارنة (المقترح مقابل المعتمد / المعدل) */}
      <div style={{
        background: accentBg,
        border: `1.5px solid ${accentBorder}`,
        borderRadius: '12px',
        padding: '14px 16px'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
          <h4 style={{ margin: 0, color: accentColor, fontSize: '14.5px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>{isBonus ? '🎁' : '🔻'}</span>
            <span>{isBonus ? 'تفاصيل ومعاينة طلب المكافأة / الحافز' : 'تفاصيل ومعاينة طلب الخصم / الجزاء الإداري'}</span>
          </h4>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {req.hideFinancialEquivalentFromBranch && (
              <span style={{ background: '#0f172a', color: '#fff', fontSize: '11px', padding: '2px 8px', borderRadius: '6px', fontWeight: 700 }}>
                🔒 محسوب سراً (محجوب عن الفرع)
              </span>
            )}
            {(req.modifiedByAdmin || isEditedNow) && (
              <span style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #93c5fd', fontSize: '11px', padding: '2px 8px', borderRadius: '6px', fontWeight: 800 }}>
                ✏️ قرار مُعدّل بالإدارة
              </span>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '10px' }}>
          <div style={{ background: '#fff', padding: '10px 12px', borderRadius: '9px', border: '1px solid #e2e8f0' }}>
            <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>📌 الطلب المقترح أصلاً:</div>
            <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginTop: '3px' }}>{origDesc}</div>
            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>📅 {req.originalDate || req.date || String(req.createdAt || '').slice(0, 10) || '—'}</div>
          </div>

          <div style={{ background: '#fff', padding: '10px 12px', borderRadius: '9px', border: `1.5px solid ${accentBorder}` }}>
            <div style={{ fontSize: '11px', color: accentColor, fontWeight: 800 }}>💰 الأثر المالي الفعلي حالياً:</div>
            <div style={{ fontSize: '15px', fontWeight: 900, color: accentColor, marginTop: '3px' }}>{nextDesc}</div>
            {isEditedNow && (
              <div style={{ fontSize: '11px', color: '#1d4ed8', fontWeight: 700, marginTop: '2px' }}>
                ⚖️ فرق الصافي عن المقترح: {preview.signedDelta >= 0 ? `+${preview.signedDelta}` : preview.signedDelta} ج.م
              </div>
            )}
          </div>
        </div>

        {preview.isHighDeductionRisk && (
          <div style={{
            marginTop: '10px',
            background: '#fef2f2',
            border: '1px solid #f87171',
            color: '#991b1b',
            padding: '8px 12px',
            borderRadius: '8px',
            fontSize: '12px',
            fontWeight: 700
          }}>
            ⚠️ تنبيه الحماية المالية: إجمالي خصومات الدورة مع هذا الخصم يصل إلى <strong>{preview.deductionRatioPct}%</strong> من الراتب التعاقدي الأساسي للموظف؛ يُنصح بمراجعة السجل قبل الاعتماد.
          </div>
        )}
      </div>

      {/* 2. لوحة التعديل الإداري المباشر داخل المعاينة (للإدارة العليا والمالك فقط) */}
      {isHigherMgmtOrOwner && (
        <div style={{
          background: '#f8fafc',
          border: '1.5px solid #cbd5e1',
          borderRadius: '12px',
          padding: '14px 16px'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>
              🎛️ تعديل المكافأة أو الخصم واعتماده من الإدارة العليا مباشرة
            </div>
            <span style={{ fontSize: '11px', color: '#475569', background: '#e2e8f0', padding: '2px 8px', borderRadius: '6px', fontWeight: 700 }}>
              إدارة عليا / المالك فقط
            </span>
          </div>

          {branchOptions.length > 1 && (
            <div className="field" style={{ marginBottom: '10px' }}>
              <label style={{ fontSize: '12px', fontWeight: 800, color: '#334155', display: 'block', marginBottom: '4px' }}>
                🏢 الفرع المنسوب له الإجراء (يحدد أجر اليوم/الساعة وكشف الفرع):
              </label>
              <select
                value={selectedBranchId || ''}
                onChange={(e) => onChangeBranchId && onChangeBranchId(e.target.value)}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff' }}
              >
                <option value="">🏢 الإدارة العليا / الفرع الأساسي</option>
                {branchOptions.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </div>
          )}

          <AdjustmentUnitInputCard
            kind={activeKind}
            onChangeKind={onChangeKind}
            unitType={activeUnit}
            onChangeUnitType={onChangeUnitType}
            unitValue={selectedUnitValue}
            onChangeUnitValue={onChangeUnitValue}
            date={selectedDate}
            onChangeDate={onChangeDate}
            reason={selectedReason}
            onChangeReason={onChangeReason}
            viewerRole="admin"
            emp={employee}
            branchId={selectedBranchId || req.branchId}
            state={state}
            compact
            showQuickReasons
            allowAdminQuickSave
          />

          <div className="field" style={{ marginTop: '10px', marginBottom: '12px' }}>
            <label style={{ fontSize: '12px', fontWeight: 800, color: '#334155', display: 'block', marginBottom: '4px' }}>
              💬 ملاحظة وقرار الإدارة العليا (اختياري):
            </label>
            <input
              type="text"
              placeholder="مثال: تم تعديل الخصم من 3 أيام إلى يوم ونصف لتناسبه مع اللائحة..."
              value={selectedAdminNote || ''}
              onChange={(e) => onChangeAdminNote && onChangeAdminNote(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff', fontSize: '12.5px' }}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={isSaving || (parseFloat(selectedUnitValue) || 0) <= 0}
              onClick={() => onSaveEditsOnly && onSaveEditsOnly()}
              style={{
                padding: '7px 14px',
                borderRadius: '8px',
                border: '1.5px solid #2563eb',
                background: '#eff6ff',
                color: '#1d4ed8',
                fontWeight: 800,
                fontSize: '12.5px',
                cursor: isSaving ? 'wait' : 'pointer'
              }}
            >
              {isSaving ? '⏳ جاري الحفظ...' : (isAlreadyApproved ? '💾 حفظ التعديل وتحديث الراتب فوراً' : '💾 حفظ التعديل دون تغيير الحالة')}
            </button>

            {!isAlreadyApproved && (
              <button
                type="button"
                disabled={isSaving || (parseFloat(selectedUnitValue) || 0) <= 0}
                onClick={() => onApproveModified && onApproveModified()}
                style={{
                  padding: '7px 16px',
                  borderRadius: '8px',
                  border: 'none',
                  background: isBonus ? 'linear-gradient(135deg, #16a34a, #15803d)' : 'linear-gradient(135deg, #dc2626, #b91c1c)',
                  color: '#fff',
                  fontWeight: 800,
                  fontSize: '12.5px',
                  cursor: isSaving ? 'wait' : 'pointer',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.12)'
                }}
              >
                {isSaving
                  ? '⏳ جاري الاعتماد...'
                  : `✓ اعتماد ${isBonus ? 'المكافأة' : 'الخصم'} (${preview.nextBreakdown.amount} ج.م)`}
              </button>
            )}
          </div>
        </div>
      )}

      {/* 3. سجل مكافآت وخصومات الموظف خلال نفس الدورة المالية */}
      <div style={{
        background: '#f8fafc',
        border: '1px solid #cbd5e1',
        borderRadius: '12px',
        padding: '12px 14px'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
          <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
            📊 سجل مكافآت وخصومات الموظف بالدورة ({cycleMonth || 'الحالية'})
            {cycleRange ? ` · (${cycleRange.startDate} ➔ ${cycleRange.endDate})` : ''}
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', fontSize: '11.5px', fontWeight: 800 }}>
            <span style={{ background: '#dcfce7', color: '#15803d', padding: '2px 8px', borderRadius: '6px' }}>
              🎁 مكافآت: +{summary.totalBonusAmount} ج.م ({summary.bonusCount})
            </span>
            <span style={{ background: '#fee2e2', color: '#b91c1c', padding: '2px 8px', borderRadius: '6px' }}>
              🔻 خصومات: -{summary.totalDeductionAmount} ج.م ({summary.deductionCount})
            </span>
          </div>
        </div>

        {allInCycle.length === 0 ? (
          <div style={{ fontSize: '12px', color: '#64748b', padding: '8px 0' }}>
            لا توجد مكافآت أو خصومات أخرى مسجلة لهذا الموظف خلال هذه الدورة.
          </div>
        ) : (
          <div style={{ overflowX: 'auto', maxHeight: '190px', overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'right' }}>
              <thead>
                <tr style={{ background: '#e2e8f0', color: '#1e293b' }}>
                  <th style={{ padding: '6px 8px' }}>التاريخ</th>
                  <th style={{ padding: '6px 8px' }}>النوع</th>
                  <th style={{ padding: '6px 8px' }}>القيمة / الأساس</th>
                  <th style={{ padding: '6px 8px' }}>الحالة</th>
                  <th style={{ padding: '6px 8px' }}>البيان</th>
                </tr>
              </thead>
              <tbody>
                {allInCycle.map((item, idx) => (
                  <tr
                    key={item.id || idx}
                    style={{
                      background: item.isCurrent ? '#eff6ff' : (idx % 2 === 0 ? '#ffffff' : '#f8fafc'),
                      borderBottom: '1px solid #e2e8f0',
                      fontWeight: item.isCurrent ? 800 : 500
                    }}
                  >
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{item.resolvedDate || '—'}</td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{
                        padding: '2px 7px',
                        borderRadius: '5px',
                        fontSize: '11px',
                        fontWeight: 800,
                        background: item.kind === 'bonus' ? '#dcfce7' : '#fee2e2',
                        color: item.kind === 'bonus' ? '#15803d' : '#b91c1c'
                      }}>
                        {item.kind === 'bonus' ? '🎁 مكافأة' : '🔻 خصم'}
                      </span>
                      {item.isCurrent && (
                        <span style={{ marginRight: '4px', background: '#0284c7', color: '#fff', fontSize: '10px', padding: '1px 5px', borderRadius: '4px' }}>
                          📍 الحالي
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap', fontWeight: 800, color: item.kind === 'bonus' ? '#15803d' : '#b91c1c' }}>
                      {item.display.shortText}
                    </td>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{
                        padding: '2px 7px',
                        borderRadius: '5px',
                        fontSize: '10.5px',
                        fontWeight: 800,
                        background: item.statusMeta.bg,
                        color: item.statusMeta.color,
                        border: `1px solid ${item.statusMeta.border}`
                      }}>
                        {item.statusMeta.label}
                      </span>
                    </td>
                    <td style={{ padding: '6px 8px', maxWidth: '200px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.reason || item.description || ''}>
                      {item.reason || item.description || item.details || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
