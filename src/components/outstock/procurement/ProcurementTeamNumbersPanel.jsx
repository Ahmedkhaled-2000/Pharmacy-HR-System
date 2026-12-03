import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  Plus,
  Trash2,
  Edit2,
  ShieldCheck,
  Clock,
  Send,
  Crown,
  Lock,
  CheckCircle2,
  RefreshCw,
  Compass
} from 'lucide-react';
import {
  outstockGetProcurementWaRecipients,
  outstockSaveProcurementWaRecipient,
  outstockDeleteProcurementWaRecipient,
  outstockSendProcurementWaHelp,
  outstockGetProcurementWaSchedules,
  outstockSaveProcurementWaSchedule,
  outstockDeleteProcurementWaSchedule,
  outstockRunProcurementWaScheduleNow
} from '../../../utils/outstockApiClient';

const SCHEDULE_REPORT_TYPES = [
  { id: 'all_active_orders', label: '📦 كافة الطلبات النشطة (انتظار + تجهيز)' },
  { id: 'pending_only', label: '⏳ طلبات بانتظار القرار فقط' },
  { id: 'in_preparation_only', label: '🚚 الأصناف قيد التجهيز فقط' },
  { id: 'deficiencies_only', label: '⚠️ تقرير الأدوية المتناقصة / النواقص الحرجة' },
  { id: 'individual_branch_items', label: '📋 الأصناف المنفصلة للفروع (دون تجميع)' },
  { id: 'all_statuses_separated', label: '🗂️ التقرير الشامل لكل الحالات (مستقلة)' },
  { id: 'available_and_delivered', label: '✅ كشف الأصناف الموفرة والمسلمة' }
];

const WEEK_DAYS_AR = [
  { id: 6, label: 'السبت' },
  { id: 0, label: 'الأحد' },
  { id: 1, label: 'الإثنين' },
  { id: 2, label: 'الثلاثاء' },
  { id: 3, label: 'الأربعاء' },
  { id: 4, label: 'الخميس' },
  { id: 5, label: 'الجمعة' }
];

const ROLE_LABELS = {
  procurement_manager: '👑 مدير المشتريات',
  procurement_officer: '👤 مسؤول مشتريات',
  cosmetics_officer: '💄 مسؤول مستحضرات التجميل',
  owner_observer: '🛡️ الإدارة العليا / مراقب'
};

const CAT_LABELS = {
  medication: '💊 الأدوية',
  medical_supplies: '🩺 المستلزمات',
  paperwork: '📄 الورقيات',
  cosmetics: '💄 التجميل'
};

export default function ProcurementTeamNumbersPanel({ branches = [], showToast }) {
  const [recipients, setRecipients] = useState([]);
  const [canManage, setCanManage] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  const [form, setForm] = useState({
    id: null,
    label: '',
    phone: '',
    role: 'procurement_officer',
    is_active: true,
    allowed_branches: [],
    allowed_categories: ['medication', 'medical_supplies', 'paperwork'],
    can_receive_realtime_orders: true,
    can_receive_scheduled_reports: true,
    can_receive_deficiencies: true,
    can_decide_via_whatsapp: true,
    can_modify_quantity: true,
    can_request_reports: true,
    pinCode: ''
  });

  // جدولة التقارير المتقدمة
  const [schedules, setSchedules] = useState([]);
  const [runningSchId, setRunningSchId] = useState(null);
  const [schForm, setSchForm] = useState({
    id: null,
    name: 'تقرير دورة المشتريات اليومية',
    report_type: 'all_active_orders',
    dispatch_time: '13:30',
    scheduled_days: [0, 1, 2, 3, 4, 5, 6],
    is_enabled: true,
    output_format: 'both',
    category: 'non_cosmetics',
    branchIds: [],
    splitByStatus: true,
    includeDeficiencies: true,
    includeIndividualBranchList: true,
    includeIndividualExcelSheet: true,
    recipient_ids: []
  });

  const loadAll = useCallback(async () => {
    setIsLoading(true);
    try {
      const [rcpRes, schRes] = await Promise.all([
        outstockGetProcurementWaRecipients(),
        outstockGetProcurementWaSchedules()
      ]);
      if (rcpRes?.success) {
        setRecipients(rcpRes.recipients || []);
        setCanManage(Boolean(rcpRes.canManage));
      }
      if (schRes?.success) {
        setSchedules(schRes.schedules || []);
      }
    } catch { } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const resetForm = () => {
    setForm({
      id: null,
      label: '',
      phone: '',
      role: 'procurement_officer',
      is_active: true,
      allowed_branches: [],
      allowed_categories: ['medication', 'medical_supplies', 'paperwork'],
      can_receive_realtime_orders: true,
      can_receive_scheduled_reports: true,
      can_receive_deficiencies: true,
      can_decide_via_whatsapp: true,
      can_modify_quantity: true,
      can_request_reports: true,
      pinCode: ''
    });
  };

  const handleSaveRecipient = async (e) => {
    e?.preventDefault();
    const cleanDigits = (str) => String(str || '')
      .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
      .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1776 + 48))
      .replace(/\D/g, '');

    const labelTrimmed = String(form.label || '').trim();
    const phoneDigits = cleanDigits(form.phone);

    if (!labelTrimmed || !String(form.phone || '').trim()) {
      showToast?.('⚠️ يرجى إدخال الاسم ورقم الواتساب');
      return;
    }
    if (phoneDigits.length < 10) {
      const labelDigits = cleanDigits(labelTrimmed);
      if (labelDigits.length >= 10) {
        showToast?.('⚠️ يبدو أنك كتبت رقم الهاتف في خانة "الاسم" والاسم في خانة "رقم الواتساب". يرجى عكس الخانتين.');
      } else {
        showToast?.('⚠️ رقم الواتساب غير صالح — يرجى إدخال رقم هاتف مصري/دولي لا يقل عن 10 أرقام (مثال: 01272129532)');
      }
      return;
    }

    setIsSaving(true);
    try {
      const res = await outstockSaveProcurementWaRecipient({
        ...form,
        label: labelTrimmed,
        phone: phoneDigits
      });
      if (res?.success) {
        setRecipients(res.recipients || []);
        resetForm();
        showToast?.(res.message || '✅ تم حفظ الرقم بنجاح');
      } else {
        showToast?.(`⚠️ ${res?.error || 'تعذر حفظ الرقم'}`);
      }
    } catch (err) {
      showToast?.(`⚠️ ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleEditRecipient = (r) => {
    const rRole = r.role || 'procurement_officer';
    const rawCats = Array.isArray(r.allowed_categories) ? r.allowed_categories : ['medication', 'medical_supplies', 'paperwork'];
    const cleanCats = rRole === 'cosmetics_officer'
      ? ['cosmetics']
      : ((rRole === 'procurement_manager' || rRole === 'procurement_officer')
        ? (rawCats.filter((c) => c !== 'cosmetics').length > 0 ? rawCats.filter((c) => c !== 'cosmetics') : ['medication', 'medical_supplies', 'paperwork'])
        : rawCats);
    setForm({
      id: r.id,
      label: r.label || '',
      phone: r.phone || '',
      role: rRole,
      is_active: r.is_active !== false,
      allowed_branches: Array.isArray(r.allowed_branches) ? r.allowed_branches : [],
      allowed_categories: cleanCats,
      can_receive_realtime_orders: r.can_receive_realtime_orders !== false,
      can_receive_scheduled_reports: r.can_receive_scheduled_reports !== false,
      can_receive_deficiencies: r.can_receive_deficiencies !== false,
      can_decide_via_whatsapp: r.can_decide_via_whatsapp !== false,
      can_modify_quantity: r.can_modify_quantity !== false,
      can_request_reports: r.can_request_reports !== false,
      pinCode: ''
    });
  };

  const handleDeleteRecipient = async (id) => {
    if (!window.confirm('هل تريد حذف هذا الرقم من قائمة واتساب المشتريات؟')) return;
    const res = await outstockDeleteProcurementWaRecipient(id);
    if (res?.success) {
      setRecipients(res.recipients || []);
      showToast?.('تم حذف الرقم بنجاح');
    } else {
      showToast?.(`⚠️ ${res?.error || 'تعذر الحذف'}`);
    }
  };

  const handleSendCommandsCard = async (id) => {
    const res = await outstockSendProcurementWaHelp(id);
    if (res?.success) {
      showToast?.(res.message);
    } else {
      showToast?.(`⚠️ ${res?.error || 'تعذر إرسال دليل الأوامر'}`);
    }
  };

  const resetSchForm = () => {
    setSchForm({
      id: null,
      name: 'تقرير دورة المشتريات اليومية',
      report_type: 'all_active_orders',
      dispatch_time: '13:30',
      scheduled_days: [0, 1, 2, 3, 4, 5, 6],
      is_enabled: true,
      output_format: 'both',
      category: 'non_cosmetics',
      branchIds: [],
      splitByStatus: true,
      includeDeficiencies: true,
      includeIndividualBranchList: true,
      includeIndividualExcelSheet: true,
      recipient_ids: []
    });
  };

  const handleSaveSchedule = async (e) => {
    e?.preventDefault();
    const targetIds = schForm.recipient_ids.length > 0
      ? schForm.recipient_ids
      : recipients.filter((r) => r.is_active !== false && r.can_receive_scheduled_reports !== false).map((r) => r.id);

    const res = await outstockSaveProcurementWaSchedule({
      id: schForm.id || undefined,
      name: schForm.name,
      report_type: schForm.report_type,
      dispatch_time: schForm.dispatch_time,
      scheduled_days: schForm.scheduled_days,
      is_enabled: schForm.is_enabled,
      output_format: schForm.output_format,
      filters_json: {
        reportType: schForm.report_type,
        branchIds: schForm.branchIds.length > 0 ? schForm.branchIds : ['all'],
        category: schForm.category || 'all',
        splitByStatus: schForm.splitByStatus,
        includeDeficiencies: schForm.includeDeficiencies,
        includeIndividualBranchList: schForm.includeIndividualBranchList,
        includeIndividualExcelSheet: schForm.includeIndividualExcelSheet
      },
      recipient_ids: targetIds
    });
    if (res?.success) {
      setSchedules(res.schedules || []);
      resetSchForm();
      showToast?.('⏰ تم حفظ الجدولة التلقائية بنجاح');
    } else {
      showToast?.(`⚠️ ${res?.error || 'تعذر حفظ الجدولة'}`);
    }
  };

  const handleEditSchedule = (sch) => {
    const f = sch.filters_json || {};
    setSchForm({
      id: sch.id,
      name: sch.name || '',
      report_type: sch.report_type || f.reportType || 'all_active_orders',
      dispatch_time: sch.dispatch_time || '13:30',
      scheduled_days: Array.isArray(sch.scheduled_days) ? sch.scheduled_days : [0, 1, 2, 3, 4, 5, 6],
      is_enabled: sch.is_enabled !== false,
      output_format: sch.output_format || 'both',
      category: f.category || 'all',
      branchIds: Array.isArray(f.branchIds) && !f.branchIds.includes('all') ? f.branchIds : [],
      splitByStatus: f.splitByStatus !== false,
      includeDeficiencies: Boolean(f.includeDeficiencies),
      includeIndividualBranchList: f.includeIndividualBranchList !== false,
      includeIndividualExcelSheet: f.includeIndividualExcelSheet !== false,
      recipient_ids: Array.isArray(sch.recipient_ids) ? sch.recipient_ids : []
    });
  };

  const handleRunScheduleNow = async (sch) => {
    setRunningSchId(sch.id);
    try {
      const res = await outstockRunProcurementWaScheduleNow(sch.id);
      if (res?.success) showToast?.(res.message || '✅ تم التشغيل الفوري بنجاح');
      else showToast?.(`⚠️ ${res?.error || res?.message || 'تعذر الإرسال'}`);
    } finally {
      setRunningSchId(null);
    }
  };

  const handleToggleSchedule = async (sch) => {
    const res = await outstockSaveProcurementWaSchedule({ ...sch, is_enabled: !sch.is_enabled });
    if (res?.success) {
      setSchedules(res.schedules || []);
      showToast?.(!sch.is_enabled ? '✅ تم تفعيل الجدولة' : '⏸️ تم إيقاف الجدولة');
    }
  };

  const handleDeleteSchedule = async (id) => {
    if (!window.confirm('هل تريد حذف هذه الجدولة؟')) return;
    const res = await outstockDeleteProcurementWaSchedule(id);
    if (res?.success) setSchedules(res.schedules || []);
  };

  const toggleCat = (cat) => {
    setForm((prev) => {
      const cur = prev.allowed_categories || [];
      const next = cur.includes(cat) ? cur.filter((x) => x !== cat) : [...cur, cat];
      return { ...prev, allowed_categories: next.length > 0 ? next : [cat] };
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: canManage ? 'minmax(340px, 410px) 1fr' : '1fr', gap: '16px', alignItems: 'start' }}>
        {/* نموذج إضافة / تعديل رقم (للمالك ومدير المشتريات) */}
        {canManage && (
          <form onSubmit={handleSaveRecipient} autoComplete="off" style={{ background: '#fff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '14px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Plus size={16} color="#0d9488" />
                <span>{form.id ? 'تعديل رقم مشتريات' : 'إضافة رقم مدير / فريق مشتريات'}</span>
              </strong>
              {form.id && (
                <button type="button" onClick={resetForm} style={{ border: 'none', background: '#f1f5f9', padding: '4px 9px', borderRadius: '8px', fontSize: '11px', cursor: 'pointer' }}>
                  إلغاء التعديل
                </button>
              )}
            </div>

            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '800', color: '#334155', display: 'block', marginBottom: '4px' }}>
                الاسم / الصفة الوظيفية:
              </label>
              <input
                type="text"
                name="proc_wa_display_label"
                autoComplete="off"
                placeholder="مثال: د. أحمد - مدير المشتريات"
                value={form.label}
                onChange={(e) => setForm((p) => ({ ...p, label: e.target.value }))}
                className="outstock-form-input"
                style={{ minHeight: '36px', fontSize: '12.5px', width: '100%' }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <div>
                <label style={{ fontSize: '11.5px', fontWeight: '800', color: '#334155', display: 'block', marginBottom: '4px' }}>
                  رقم الواتساب:
                </label>
                <input
                  type="tel"
                  name="proc_wa_phone_number"
                  autoComplete="off"
                  placeholder="01xxxxxxxxx"
                  value={form.phone}
                  onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
                  className="outstock-form-input"
                  dir="ltr"
                  style={{ minHeight: '36px', fontSize: '12.5px', textAlign: 'right', width: '100%' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', fontWeight: '800', color: '#334155', display: 'block', marginBottom: '4px' }}>
                  الدور الوظيفي:
                </label>
                <select
                  value={form.role}
                  onChange={(e) => {
                    const nextRole = e.target.value;
                    setForm((p) => {
                      let nextCats = p.allowed_categories;
                      if (nextRole === 'cosmetics_officer') {
                        nextCats = ['cosmetics'];
                      } else if (nextRole === 'procurement_manager' || nextRole === 'procurement_officer') {
                        nextCats = (p.allowed_categories || []).filter((c) => c !== 'cosmetics');
                        if (nextCats.length === 0) nextCats = ['medication', 'medical_supplies', 'paperwork'];
                      }
                      return { ...p, role: nextRole, allowed_categories: nextCats };
                    });
                  }}
                  className="outstock-form-select"
                  style={{ minHeight: '36px', fontSize: '12px', fontWeight: '700', width: '100%' }}
                >
                  <option value="procurement_manager">👑 مدير المشتريات</option>
                  <option value="procurement_officer">👤 مسؤول مشتريات</option>
                  <option value="cosmetics_officer">💄 مسؤول تجميل فقط</option>
                  <option value="owner_observer">🛡️ مراقب إداري</option>
                </select>
              </div>
            </div>

            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                التصنيفات المصرح بها:
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                {Object.entries(CAT_LABELS).map(([k, lbl]) => {
                  const isProcIsolated = (form.role === 'procurement_manager' || form.role === 'procurement_officer') && k === 'cosmetics';
                  const isCosmIsolated = form.role === 'cosmetics_officer' && k !== 'cosmetics';
                  const isDisabled = form.role === 'cosmetics_officer' || isProcIsolated;
                  const active = !isProcIsolated && !isCosmIsolated && form.allowed_categories.includes(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      disabled={isDisabled}
                      title={isProcIsolated ? 'مستحضرات التجميل معزولة لمسؤول مستحضرات التجميل فقط' : undefined}
                      onClick={() => toggleCat(k)}
                      style={{
                        padding: '4px 9px', borderRadius: '8px', fontSize: '11px', fontWeight: '700',
                        cursor: isDisabled ? 'not-allowed' : 'pointer',
                        opacity: isProcIsolated || isCosmIsolated ? 0.45 : 1,
                        border: `1px solid ${active ? '#0d9488' : '#cbd5e1'}`,
                        background: active ? '#ecfdf5' : '#f8fafc',
                        color: active ? '#065f46' : '#64748b'
                      }}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                نطاق الفروع (فارغ = كل الفروع):
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', maxHeight: '85px', overflowY: 'auto', padding: '5px', background: '#f8fafc', borderRadius: '8px' }}>
                {branches.map((b) => {
                  const sel = form.allowed_branches.includes(b.id);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setForm((p) => ({
                        ...p,
                        allowed_branches: sel ? p.allowed_branches.filter((x) => x !== b.id) : [...p.allowed_branches, b.id]
                      }))}
                      style={{
                        padding: '3px 8px', borderRadius: '7px', fontSize: '11px', cursor: 'pointer',
                        border: `1px solid ${sel ? '#0284c7' : '#cbd5e1'}`,
                        background: sel ? '#e0f2fe' : '#fff',
                        color: sel ? '#0369a1' : '#475569'
                      }}
                    >
                      {b.name}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', fontSize: '11.5px', fontWeight: '700', color: '#334155', background: '#f8fafc', padding: '8px', borderRadius: '10px' }}>
              <label style={{ display: 'flex', gap: '5px', alignItems: 'center' }}><input type="checkbox" checked={form.can_receive_realtime_orders} onChange={(e) => setForm((p) => ({ ...p, can_receive_realtime_orders: e.target.checked }))} /> إشعارات الطلبات الفورية</label>
              <label style={{ display: 'flex', gap: '5px', alignItems: 'center' }}><input type="checkbox" checked={form.can_receive_scheduled_reports} onChange={(e) => setForm((p) => ({ ...p, can_receive_scheduled_reports: e.target.checked }))} /> تقارير الإكسل المجدولة</label>
              <label style={{ display: 'flex', gap: '5px', alignItems: 'center' }}><input type="checkbox" checked={form.can_decide_via_whatsapp} onChange={(e) => setForm((p) => ({ ...p, can_decide_via_whatsapp: e.target.checked }))} /> اتخاذ قرار عبر الواتساب/الرابط</label>
              <label style={{ display: 'flex', gap: '5px', alignItems: 'center' }}><input type="checkbox" checked={form.can_modify_quantity} onChange={(e) => setForm((p) => ({ ...p, can_modify_quantity: e.target.checked }))} /> تعديل الكميات</label>
              <label style={{ display: 'flex', gap: '5px', alignItems: 'center' }}><input type="checkbox" checked={form.can_request_reports} onChange={(e) => setForm((p) => ({ ...p, can_request_reports: e.target.checked }))} /> طلب تقارير بأوامر البوت</label>
              <label style={{ display: 'flex', gap: '5px', alignItems: 'center' }}><input type="checkbox" checked={form.is_active} onChange={(e) => setForm((p) => ({ ...p, is_active: e.target.checked }))} /> الرقم مفعل</label>
            </div>

            <div>
              <label style={{ fontSize: '11.5px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '4px' }}>
                رمز PIN اختياري لحماية الرابط السريع:
              </label>
              <input
                type="text"
                inputMode="numeric"
                name="proc_wa_optional_pin"
                autoComplete="off"
                placeholder="اتركه فارغاً بدون PIN (أو أدخل أرقاماً فقط)"
                value={form.pinCode}
                onChange={(e) => setForm((p) => ({ ...p, pinCode: e.target.value }))}
                className="outstock-form-input"
                style={{ minHeight: '34px', fontSize: '12px', width: '100%', WebkitTextSecurity: 'disc' }}
              />
            </div>

            <button type="submit" disabled={isSaving} className="outstock-btn outstock-btn-whatsapp" style={{ padding: '10px', fontWeight: '900', fontSize: '13px' }}>
              <ShieldCheck size={15} />
              <span>{isSaving ? 'جاري الحفظ...' : (form.id ? 'حفظ التعديلات' : 'إضافة الرقم للقائمة المعتمدة')}</span>
            </button>
          </form>
        )}

        {/* قائمة الأرقام المسجلة */}
        <div style={{ background: '#fff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: '14px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Users size={16} color="#0d9488" />
              <span>أرقام مدير وفريق المشتريات المسجلة ({recipients.length})</span>
            </strong>
            <button type="button" onClick={loadAll} className="outstock-btn outstock-btn-secondary" style={{ padding: '5px 10px', fontSize: '11.5px' }}>
              <RefreshCw size={13} className={isLoading ? 'outstock-spin' : ''} />
              <span>تحديث</span>
            </button>
          </div>

          {!canManage && (
            <div style={{ fontSize: '12px', color: '#475569', background: '#f8fafc', padding: '8px 12px', borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Lock size={14} />
              <span>إضافة وتعديل أرقام المشتريات متاح لحساب المالك ومدير المشتريات فقط.</span>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '430px', overflowY: 'auto' }}>
            {recipients.map((r) => (
              <div key={r.id} style={{ border: '1.5px solid #e2e8f0', borderRadius: '12px', padding: '12px', background: r.is_active ? '#fff' : '#f8fafc', opacity: r.is_active ? 1 : 0.7 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div>
                    <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{r.label}</strong>
                    <span style={{ marginRight: '8px', fontSize: '11px', fontWeight: '800', padding: '2px 8px', borderRadius: '99px', background: '#eff6ff', color: '#1d4ed8' }}>
                      {ROLE_LABELS[r.role] || r.role}
                    </span>
                    {r.whatsapp_lid && (
                      <span style={{ marginRight: '6px', fontSize: '10.5px', fontWeight: '700', padding: '2px 7px', borderRadius: '99px', background: '#ecfdf5', color: '#065f46' }}>
                        ✓ مربوط @lid
                      </span>
                    )}
                  </div>
                  <span dir="ltr" style={{ fontWeight: '800', fontSize: '13px', color: '#0f766e' }}>{r.phone}</span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '7px', fontSize: '11px' }}>
                  {(r.allowed_categories || []).map((c) => (
                    <span key={c} style={{ background: '#f1f5f9', padding: '2px 7px', borderRadius: '6px', color: '#334155', fontWeight: '700' }}>
                      {CAT_LABELS[c] || c}
                    </span>
                  ))}
                  {r.can_decide_via_whatsapp && <span style={{ background: '#dcfce7', color: '#166534', padding: '2px 7px', borderRadius: '6px', fontWeight: '700' }}>⚡ قرار واتساب</span>}
                  {r.can_request_reports && <span style={{ background: '#e0f2fe', color: '#075985', padding: '2px 7px', borderRadius: '6px', fontWeight: '700' }}>📊 سحب تقارير</span>}
                  {r.has_pin && <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 7px', borderRadius: '6px', fontWeight: '700' }}>🔒 محمي بـ PIN</span>}
                </div>

                <div style={{ display: 'flex', gap: '6px', marginTop: '8px', flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => handleSendCommandsCard(r.id)} className="outstock-btn outstock-btn-secondary" style={{ padding: '5px 10px', fontSize: '11.5px', color: '#0f766e' }}>
                    <Compass size={13} />
                    <span>إرسال قائمة الأوامر (اوامر المشتريات)</span>
                  </button>
                  {canManage && (
                    <>
                      <button type="button" onClick={() => handleEditRecipient(r)} className="outstock-btn outstock-btn-secondary" style={{ padding: '5px 10px', fontSize: '11.5px' }}>
                        <Edit2 size={13} />
                        <span>تعديل</span>
                      </button>
                      <button type="button" onClick={() => handleDeleteRecipient(r.id)} className="outstock-btn outstock-btn-secondary" style={{ padding: '5px 10px', fontSize: '11.5px', color: '#dc2626' }}>
                        <Trash2 size={13} />
                        <span>حذف</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* قسم جدولة التقارير الآلية المتقدمة */}
      <div style={{ background: '#fff', border: '1.5px solid #cbd5e1', borderRadius: '16px', padding: '16px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
          <strong style={{ fontSize: '14.5px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Clock size={17} color="#0284c7" />
            <span>جدولة إرسال تقارير الأدوية والطلبات والإكسل تلقائياً (بتوقيت القاهرة)</span>
          </strong>
          {schForm.id && (
            <button type="button" onClick={resetSchForm} style={{ border: 'none', background: '#f1f5f9', padding: '4px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: '700', cursor: 'pointer' }}>
              إلغاء تعديل الجدولة
            </button>
          )}
        </div>

        {canManage && (
          <form onSubmit={handleSaveSchedule} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '14px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '8px' }}>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>اسم الجدولة:</label>
                <input
                  type="text"
                  value={schForm.name}
                  onChange={(e) => setSchForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="مثال: تقرير أدوية الظهيرة"
                  className="outstock-form-input"
                  style={{ width: '100%', minHeight: '36px', fontSize: '12.5px' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>نوع التقرير المرسل:</label>
                <select
                  value={schForm.report_type}
                  onChange={(e) => setSchForm((p) => ({ ...p, report_type: e.target.value }))}
                  className="outstock-form-select"
                  style={{ width: '100%', minHeight: '36px', fontSize: '12px', fontWeight: '700' }}
                >
                  {SCHEDULE_REPORT_TYPES.map((rt) => (
                    <option key={rt.id} value={rt.id}>{rt.label}</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>التصنيف:</label>
                <select
                  value={schForm.category}
                  onChange={(e) => setSchForm((p) => ({ ...p, category: e.target.value }))}
                  className="outstock-form-select"
                  style={{ width: '100%', minHeight: '36px', fontSize: '12px', fontWeight: '700' }}
                >
                  <option value="non_cosmetics">📦 كافة الأصناف (بدون التجميل)</option>
                  <option value="medication">💊 الأدوية فقط</option>
                  <option value="medical_supplies">🩺 المستلزمات الطبية</option>
                  <option value="paperwork">📄 الورقيات</option>
                  <option value="cosmetics">💄 مستحضرات التجميل (لمسؤول التجميل فقط)</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>وقت الإرسال اليومي:</label>
                <input
                  type="time"
                  value={schForm.dispatch_time}
                  onChange={(e) => setSchForm((p) => ({ ...p, dispatch_time: e.target.value }))}
                  className="outstock-form-input"
                  style={{ width: '100%', minHeight: '36px', fontSize: '12.5px' }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '3px' }}>صيغة الإرسال:</label>
                <select
                  value={schForm.output_format}
                  onChange={(e) => setSchForm((p) => ({ ...p, output_format: e.target.value }))}
                  className="outstock-form-select"
                  style={{ width: '100%', minHeight: '36px', fontSize: '12px', fontWeight: '700' }}
                >
                  <option value="both">⚡ نص + شيت إكسل</option>
                  <option value="excel">📊 شيت إكسل فقط</option>
                  <option value="text">💬 رسالة نصية فقط</option>
                </select>
              </div>
            </div>

            {/* أيام الأسبوع */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
              <span style={{ fontSize: '11.5px', fontWeight: '800', color: '#475569' }}>أيام الإرسال:</span>
              {WEEK_DAYS_AR.map((d) => {
                const active = schForm.scheduled_days.includes(d.id);
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => setSchForm((p) => {
                      const next = active ? p.scheduled_days.filter((x) => x !== d.id) : [...p.scheduled_days, d.id];
                      return { ...p, scheduled_days: next.length > 0 ? next : [d.id] };
                    })}
                    style={{
                      padding: '4px 9px', borderRadius: '8px', fontSize: '11px', fontWeight: '800', cursor: 'pointer',
                      border: `1px solid ${active ? '#0284c7' : '#cbd5e1'}`,
                      background: active ? '#e0f2fe' : '#fff',
                      color: active ? '#0369a1' : '#64748b'
                    }}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>

            {/* خيارات الجدولة والمستلمين */}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '11.5px', fontWeight: '700', color: '#334155' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                <input type="checkbox" checked={schForm.is_enabled} onChange={(e) => setSchForm((p) => ({ ...p, is_enabled: e.target.checked }))} />
                <span>الجدولة مفعّلة</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                <input type="checkbox" checked={schForm.includeIndividualBranchList} onChange={(e) => setSchForm((p) => ({ ...p, includeIndividualBranchList: e.target.checked }))} />
                <span>تضمين رسالة الأصناف المنفصلة (دون تجميع)</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                <input type="checkbox" checked={schForm.includeIndividualExcelSheet} onChange={(e) => setSchForm((p) => ({ ...p, includeIndividualExcelSheet: e.target.checked }))} />
                <span>تضمين ورقة الأصناف المنفصلة بالـ Excel</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                <input type="checkbox" checked={schForm.includeDeficiencies} onChange={(e) => setSchForm((p) => ({ ...p, includeDeficiencies: e.target.checked }))} />
                <span>تضمين النواقص المتناقصة</span>
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <span style={{ fontSize: '11px', color: '#64748b' }}>
                المستلمون: {schForm.recipient_ids.length > 0 ? `${schForm.recipient_ids.length} محددين` : 'كافة الأرقام المفعّلة للتقارير المجدولة تلقائياً'}
              </span>
              <button type="submit" className="outstock-btn outstock-btn-whatsapp" style={{ padding: '8px 16px', fontSize: '12.5px', fontWeight: '900' }}>
                <Plus size={14} />
                <span>{schForm.id ? 'حفظ تعديلات الجدولة' : 'إضافة وحفظ الجدولة'}</span>
              </button>
            </div>
          </form>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {schedules.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '16px', color: '#64748b', fontSize: '12px', background: '#f8fafc', borderRadius: '10px' }}>
              لا توجد جداول إرسال آلي مضافة بعد. أضف جدولة من النموذج أعلاه.
            </div>
          ) : schedules.map((sch) => {
            const rtMeta = SCHEDULE_REPORT_TYPES.find((x) => x.id === (sch.report_type || sch.filters_json?.reportType));
            const formatLbl = sch.output_format === 'both' ? 'نص + إكسل' : (sch.output_format === 'excel' ? 'إكسل فقط' : 'نص فقط');
            return (
              <div key={sch.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', padding: '10px 12px', borderRadius: '11px', background: sch.is_enabled ? '#f0fdfa' : '#f8fafc', border: `1px solid ${sch.is_enabled ? '#99f6e4' : '#e2e8f0'}`, fontSize: '12px' }}>
                <div>
                  <strong style={{ color: '#0f172a' }}>{sch.name}</strong>
                  <span style={{ marginRight: '8px', background: '#eff6ff', color: '#1d4ed8', padding: '2px 8px', borderRadius: '99px', fontSize: '11px', fontWeight: '700' }}>
                    {rtMeta?.label || '📦 الطلبات النشطة'}
                  </span>
                  <div style={{ marginTop: '4px', color: '#475569', fontSize: '11.5px' }}>
                    ⏰ الساعة <strong dir="ltr">{sch.dispatch_time}</strong> | 📤 {formatLbl}
                    {sch.last_run_date && <span style={{ color: '#0f766e', marginRight: '8px' }}>| آخر تشغيل: {sch.last_run_date} ({sch.last_status || ''})</span>}
                  </div>
                </div>
                {canManage && (
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      disabled={runningSchId === sch.id}
                      onClick={() => handleRunScheduleNow(sch)}
                      className="outstock-btn outstock-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: '11px', color: '#0284c7', fontWeight: '800' }}
                    >
                      <Send size={12} />
                      <span>{runningSchId === sch.id ? 'جاري...' : 'تشغيل الآن'}</span>
                    </button>
                    <button type="button" onClick={() => handleEditSchedule(sch)} className="outstock-btn outstock-btn-secondary" style={{ padding: '5px 9px', fontSize: '11px' }}>
                      تعديل
                    </button>
                    <button type="button" onClick={() => handleToggleSchedule(sch)} className="outstock-btn outstock-btn-secondary" style={{ padding: '5px 9px', fontSize: '11px', fontWeight: '800', color: sch.is_enabled ? '#15803d' : '#dc2626' }}>
                      {sch.is_enabled ? '✓ مفعّل' : '⏸️ موقوف'}
                    </button>
                    <button type="button" onClick={() => handleDeleteSchedule(sch.id)} className="outstock-btn outstock-btn-secondary" style={{ padding: '5px 9px', fontSize: '11px', color: '#dc2626' }}>
                      حذف
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
