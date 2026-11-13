import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { getRealTodayStr, fmt } from '../../utils/formatters';
import {
  formatSecondmentPeriodText,
  calculateEmployeeBaseHourlyRate,
  detectSecondmentScheduleConflicts
} from '../../utils/secondmentEngine';
import { calcRawDurationMinutes } from '../../utils/workHoursEngine';
import { calculateRatesAndSalaries } from '../../utils/branchMatcher';
import { mergeSecondments } from '../../utils/stateMerger';
import { saveStateLocally } from '../../utils/offlineSync';
import { triggerDirectPrint, generateSecondmentDecisionHTML } from '../../utils/printHelper';
import { getResolvedWhatsAppServerUrl } from '../../utils/systemUrlHelper';
import QRCode from 'qrcode';

const WEEKDAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];

export default function SecondmentsModule({
  state,
  setState,
  saveState,
  showToast,
  executeWithOwnerGuard
}) {
  const [filterStatus, setFilterStatus] = useState('ALL'); // ALL, ACTIVE, OPEN_ENDED, EXPIRED, TRANSFERRED
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('');
  const [activeMainTab, setActiveMainTab] = useState('records'); // 'records' | 'clearing'
  const [clearingMonth, setClearingMonth] = useState(getRealTodayStr().slice(0, 7));
  const [clearingBranchFilter, setClearingBranchFilter] = useState('');

  // WhatsApp Modal State
  const [isWhatsAppModalOpen, setIsWhatsAppModalOpen] = useState(false);
  const [whatsAppModalSec, setWhatsAppModalSec] = useState(null);
  const [waRecipientType, setWaRecipientType] = useState('employee'); // 'employee' | 'home_branch' | 'target_branch' | 'custom'
  const [waRecipientPhone, setWaRecipientPhone] = useState('');
  const [waMessageText, setWaMessageText] = useState('');
  const [waIncludePdf, setWaIncludePdf] = useState(true);
  const [isSendingWa, setIsSendingWa] = useState(false);
  const [waSendResult, setWaSendResult] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');

  const waServerUrl = useMemo(() => getResolvedWhatsAppServerUrl(state), [state]);

  // Modals state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [editingSecondment, setEditingSecondment] = useState(null);
  const [recallTargetSec, setRecallTargetSec] = useState(null);
  const [extendTargetSec, setExtendTargetSec] = useState(null);
  const [deleteTargetSec, setDeleteTargetSec] = useState(null);
  const [transferTargetSec, setTransferTargetSec] = useState(null);
  const [scheduleEditTargetSec, setScheduleEditTargetSec] = useState(null);
  const [scheduleEditForm, setScheduleEditForm] = useState(null);
  const [settlementData, setSettlementData] = useState(null);
  const [isLoadingSettlement, setIsLoadingSettlement] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [allowConflictOverride, setAllowConflictOverride] = useState(false);

  // Form State for New / Edit Secondment
  const [formData, setFormData] = useState({
    employeeId: '',
    targetBranchId: '',
    assignmentType: 'temporary', // 'temporary' | 'open_ended' | 'permanent_transfer'
    startDate: getRealTodayStr(),
    endDate: '',
    scheduleType: 'variable', // 'variable' | 'fixed'
    scheduleMode: 'quick', // 'quick' | 'detailed'
    shiftStart: '09:00',
    shiftEnd: '17:00',
    shiftHours: 8,
    restDays: ['الجمعة'],
    weeklySchedule: {
      'السبت': { start: '09:00', end: '17:00', hours: 8, isOff: false },
      'الأحد': { start: '09:00', end: '17:00', hours: 8, isOff: false },
      'الاثنين': { start: '09:00', end: '17:00', hours: 8, isOff: false },
      'الثلاثاء': { start: '09:00', end: '17:00', hours: 8, isOff: false },
      'الأربعاء': { start: '09:00', end: '17:00', hours: 8, isOff: false },
      'الخميس': { start: '09:00', end: '17:00', hours: 8, isOff: false },
      'الجمعة': { start: '', end: '', hours: 0, isOff: true }
    },
    rateMode: 'default', // 'default' | 'custom'
    hourlyRate: '',
    secondmentAllowance: '',
    allowanceType: 'monthly',
    reason: '',
    notes: '',
    autoDispatchBiometrics: true,
    handoverWindowHours: 0
  });

  // Transfer Settlement Form State
  const [transferFormData, setTransferFormData] = useState({
    effectiveDate: getRealTodayStr(),
    newSalary: '',
    newHourlyRate: '',
    notes: ''
  });

  const employees = useMemo(() => state.employees || [], [state.employees]);
  const branches = useMemo(() => state.branches || [], [state.branches]);
  const secondments = useMemo(() => state.secondments || [], [state.secondments]);
  const todayStr = getRealTodayStr();

  // مساعد حل اسم الفرع الفعلي للموظف بدقة لمنع ظهور اسم "الرئيسي" الخاطئ
  const resolveEmpBranchName = useCallback((emp) => {
    if (!emp) return 'غير محدد';
    const b = (branches || []).find((br) => String(br.id) === String(emp.branchId));
    if (b && b.name) return b.name;
    if (emp.branchName && emp.branchName !== 'الرئيسي' && emp.branchName !== 'الفرع الرئيسي') {
      return emp.branchName;
    }
    return b?.name || emp.branchName || 'غير محدد';
  }, [branches]);

  // مزامنة مبدئية لسجلات الانتداب والنقل من السيرفر عند فتح الصفحة لضمان دقة وفورية البيانات
  useEffect(() => {
    let isMounted = true;
    fetch('/api/secondments')
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (!isMounted || !res?.success || !Array.isArray(res.secondments)) return;
        setState((prev) => {
          const merged = mergeSecondments(prev.secondments || [], res.secondments);
          return { ...prev, secondments: merged };
        });
      })
      .catch(() => { });
    return () => {
      isMounted = false;
    };
  }, [setState]);

  // Statistics
  const stats = useMemo(() => {
    let active = 0;
    let expiringSoon = 0;
    let openEnded = 0;
    let transferred = 0;

    const threeDaysLater = new Date();
    threeDaysLater.setDate(threeDaysLater.getDate() + 3);
    const threeDaysLaterStr = threeDaysLater.toISOString().slice(0, 10);

    secondments.forEach((s) => {
      if (!s || s.status === 'CANCELLED') return;
      if (s.status === 'TRANSFERRED' || s.status === 'SCHEDULED' || s.assignmentType === 'permanent_transfer') {
        transferred++;
      } else if (s.status === 'ACTIVE') {
        active++;
        if (s.assignmentType === 'open_ended' || !s.endDate) {
          openEnded++;
        } else if (s.endDate >= todayStr && s.endDate <= threeDaysLaterStr) {
          expiringSoon++;
        }
      }
    });

    return { total: secondments.filter(s => s && s.status !== 'CANCELLED').length, active, expiringSoon, openEnded, transferred };
  }, [secondments, todayStr]);

  // Filtered List
  const filteredSecondments = useMemo(() => {
    return secondments.filter((sec) => {
      if (!sec || sec.status === 'CANCELLED') return false;

      // Status Filter
      if (filterStatus === 'ACTIVE' && (sec.status !== 'ACTIVE' || sec.assignmentType === 'permanent_transfer')) return false;
      if (filterStatus === 'OPEN_ENDED' && (sec.status !== 'ACTIVE' || sec.assignmentType !== 'open_ended')) return false;
      if (filterStatus === 'EXPIRED' && sec.status !== 'EXPIRED' && sec.status !== 'RECALLED') return false;
      if (filterStatus === 'TRANSFERRED' && sec.status !== 'TRANSFERRED' && sec.status !== 'SCHEDULED' && sec.assignmentType !== 'permanent_transfer') return false;

      // Branch Filter
      if (selectedBranchFilter) {
        const matchHome = String(sec.homeBranchId) === String(selectedBranchFilter);
        const matchTarget = String(sec.targetBranchId) === String(selectedBranchFilter);
        if (!matchHome && !matchTarget) return false;
      }

      // Search Filter
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchName = (sec.employeeName || '').toLowerCase().includes(q);
        const matchCode = (sec.employeeCode || '').toLowerCase().includes(q);
        const matchReason = (sec.reason || '').toLowerCase().includes(q);
        const matchTargetB = (sec.targetBranchName || '').toLowerCase().includes(q);
        if (!matchName && !matchCode && !matchReason && !matchTargetB) return false;
      }

      return true;
    }).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }, [secondments, filterStatus, selectedBranchFilter, searchQuery]);

  const selectedEmpForForm = useMemo(() => {
    return employees.find((e) => String(e.id) === String(formData.employeeId));
  }, [employees, formData.employeeId]);

  const calculatedEmpBaseRate = useMemo(() => {
    return calculateEmployeeBaseHourlyRate(selectedEmpForForm);
  }, [selectedEmpForForm]);

  // محاكاة الأجر القياسي المعتمد بالصيدليات (سعر الساعة الشهري vs اليومي)
  const wageSimulation = useMemo(() => {
    const rawRate = parseFloat(formData.hourlyRate) || 0;
    const hours = parseFloat(formData.shiftHours) || 8;
    const days = 26;
    if (!rawRate) return null;
    const calc = calculateRatesAndSalaries({
      salaryInput: rawRate,
      workHoursPerDay: hours,
      workDaysPerMonth: days
    });
    return {
      inputRate: rawRate,
      isMonthlyStandard: rawRate >= 150,
      monthlySalary: calc.monthlySalary,
      dailyRate: calc.dailyRate,
      effectiveHourlyRate: calc.hourlyRate
    };
  }, [formData.hourlyRate, formData.shiftHours]);

  // فحص تضارب مواعيد العمل مع الفرع الأساسي
  const scheduleConflicts = useMemo(() => {
    if (!formData.employeeId || formData.scheduleType !== 'fixed') {
      return { hasConflict: false, conflicts: [], conflictCount: 0 };
    }
    const emp = employees.find(e => String(e.id) === String(formData.employeeId));
    if (!emp) return { hasConflict: false, conflicts: [], conflictCount: 0 };
    const generated = generateFixedSchedule(formData);
    return detectSecondmentScheduleConflicts({
      employee: emp,
      targetBranchId: formData.targetBranchId,
      proposedSchedule: generated,
      state
    });
  }, [formData.employeeId, formData.targetBranchId, formData.scheduleType, formData.scheduleMode, formData.shiftStart, formData.shiftEnd, formData.shiftHours, formData.weeklySchedule, formData.restDays, employees, state]);

  // ── Handlers & Schedule Helpers ──

  const extractWeeklyFromSchedule = (existingSchedule) => {
    const weekly = {};
    const rest = [];
    WEEKDAYS.forEach((day) => {
      const item = existingSchedule?.[day];
      if (item) {
        const isOff = !!item.isOff || item.type === 'off';
        weekly[day] = {
          start: item.start || '09:00',
          end: item.end || '17:00',
          hours: item.hours !== undefined ? item.hours : 8,
          isOff
        };
        if (isOff) rest.push(day);
      } else {
        const isOff = day === 'الجمعة';
        weekly[day] = {
          start: '09:00',
          end: '17:00',
          hours: 8,
          isOff
        };
        if (isOff) rest.push(day);
      }
    });
    return { weekly, rest };
  };

  const handleOpenCreateModal = (presetEmp = null) => {
    setEditingSecondment(null);
    const { weekly, rest } = extractWeeklyFromSchedule(null);
    setFormData({
      employeeId: presetEmp ? String(presetEmp.id) : (employees[0]?.id ? String(employees[0].id) : ''),
      targetBranchId: '',
      assignmentType: 'temporary',
      startDate: getRealTodayStr(),
      endDate: '',
      scheduleType: 'variable',
      scheduleMode: 'quick',
      shiftStart: '09:00',
      shiftEnd: '17:00',
      shiftHours: 8,
      restDays: rest,
      weeklySchedule: weekly,
      rateMode: 'default',
      hourlyRate: '',
      secondmentAllowance: '',
      allowanceType: 'monthly',
      reason: '',
      notes: '',
      autoDispatchBiometrics: true,
      handoverWindowHours: 0
    });
    setIsCreateModalOpen(true);
  };

  const handleOpenEditModal = (sec) => {
    setEditingSecondment(sec);
    const hasCustomRate = sec.hourlyRate && parseFloat(sec.hourlyRate) > 0;
    const { weekly, rest } = extractWeeklyFromSchedule(sec.schedule);
    const firstActiveDay = Object.values(weekly).find(d => !d.isOff) || { start: '09:00', end: '17:00', hours: 8 };

    setFormData({
      employeeId: String(sec.employeeId),
      targetBranchId: String(sec.targetBranchId),
      assignmentType: sec.assignmentType || 'temporary',
      startDate: sec.startDate ? String(sec.startDate).slice(0, 10) : getRealTodayStr(),
      endDate: sec.endDate ? String(sec.endDate).slice(0, 10) : '',
      scheduleType: sec.scheduleType || 'variable',
      scheduleMode: sec.schedule && Object.keys(sec.schedule).length > 0 ? 'detailed' : 'quick',
      shiftStart: firstActiveDay.start || '09:00',
      shiftEnd: firstActiveDay.end || '17:00',
      shiftHours: firstActiveDay.hours || 8,
      restDays: rest.length > 0 ? rest : ['الجمعة'],
      weeklySchedule: weekly,
      rateMode: hasCustomRate ? 'custom' : 'default',
      hourlyRate: hasCustomRate ? String(sec.hourlyRate) : '',
      secondmentAllowance: sec.secondmentAllowance ? String(sec.secondmentAllowance) : '',
      allowanceType: sec.allowanceType || 'monthly',
      reason: sec.reason || '',
      notes: sec.notes || '',
      autoDispatchBiometrics: sec.biometricSynced !== false,
      handoverWindowHours: sec.handoverWindowHours || sec.handover_window_hours || 0
    });
    setIsCreateModalOpen(true);
  };

  const handleOpenScheduleEditModal = (sec) => {
    const { weekly, rest } = extractWeeklyFromSchedule(sec.schedule);
    const firstActiveDay = Object.values(weekly).find(d => !d.isOff) || { start: '09:00', end: '17:00', hours: 8 };
    setScheduleEditTargetSec(sec);
    setScheduleEditForm({
      scheduleMode: sec.schedule && Object.keys(sec.schedule).length > 0 ? 'detailed' : 'quick',
      shiftStart: firstActiveDay.start || '09:00',
      shiftEnd: firstActiveDay.end || '17:00',
      shiftHours: firstActiveDay.hours || 8,
      restDays: rest.length > 0 ? rest : ['الجمعة'],
      weeklySchedule: weekly
    });
  };

  const handleSaveScheduleEdit = async (e) => {
    e?.preventDefault();
    if (!scheduleEditTargetSec || !scheduleEditForm) return;
    setIsSubmitting(true);
    try {
      const generated = generateFixedSchedule({
        ...scheduleEditForm,
        startDate: scheduleEditTargetSec.startDate,
        endDate: scheduleEditTargetSec.endDate,
        targetBranchId: scheduleEditTargetSec.targetBranchId
      });

      const res = await fetch(`/api/secondments/${scheduleEditTargetSec.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduleType: 'fixed',
          schedule: generated
        })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'فشل تحديث جدول المواعيد');
      }

      setState((prev) => ({
        ...prev,
        secondments: (prev.secondments || []).map((s) => {
          if (String(s.id) === String(scheduleEditTargetSec.id)) {
            return {
              ...s,
              scheduleType: 'fixed',
              schedule: generated,
              updatedAt: new Date().toISOString()
            };
          }
          return s;
        })
      }));

      showToast?.('تم حفظ وتحديث جدول مواعيد الانتداب بنجاح');
      setScheduleEditTargetSec(null);
      setScheduleEditForm(null);
    } catch (err) {
      showToast?.('حدث خطأ أثناء حفظ الجدول: ' + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCreateOrUpdateSubmit = async (e) => {
    e?.preventDefault();
    if (!formData.employeeId) {
      showToast?.('يرجى اختيار الموظف أولاً');
      return;
    }
    if (!formData.targetBranchId) {
      showToast?.('يرجى اختيار الفرع المنتدب إليه');
      return;
    }

    const emp = employees.find((x) => String(x.id) === String(formData.employeeId));
    if (!emp) {
      showToast?.('الموظف غير موجود');
      return;
    }

    if (!editingSecondment && String(emp.branchId) === String(formData.targetBranchId)) {
      showToast?.('الموظف مسجل بالفعل في هذا الفرع كفرع أساسي');
      return;
    }

    if (formData.assignmentType === 'temporary' && !formData.endDate) {
      showToast?.('يرجى تحديد تاريخ انتهاء الانتداب أو اختياره كـ "فترة مفتوحة"');
      return;
    }

    if (formData.endDate && formData.endDate < formData.startDate) {
      showToast?.('تاريخ الانتهاء لا يمكن أن يسبق تاريخ البدء');
      return;
    }

    if (scheduleConflicts.hasConflict && !allowConflictOverride) {
      showToast?.('يرجى مراجعة تضارب المواعيد مع الفرع الأساسي أو تأكيد الإقرار الإداري للمتابعة');
      return;
    }

    setIsSubmitting(true);
    try {
      const targetB = branches.find((b) => String(b.id) === String(formData.targetBranchId));
      const rawRate = formData.rateMode === 'custom' ? (parseFloat(formData.hourlyRate) || 0) : 0;
      let effectiveHourlyRate = rawRate;
      if (rawRate >= 150) {
        const calc = calculateRatesAndSalaries({
          salaryInput: rawRate,
          workHoursPerDay: parseFloat(formData.shiftHours) || 8,
          workDaysPerMonth: 26
        });
        effectiveHourlyRate = calc.hourlyRate;
      }

      const isImmediate = !formData.startDate || formData.startDate <= todayStr;
      const handoverHours = formData.assignmentType === 'permanent_transfer' ? (parseInt(formData.handoverWindowHours) || 0) : 0;
      const initialStatus = formData.assignmentType === 'permanent_transfer'
        ? (isImmediate ? 'TRANSFERRED' : 'SCHEDULED')
        : 'ACTIVE';

      const payload = {
        employeeId: emp.id,
        homeBranchId: emp.branchId,
        targetBranchId: formData.targetBranchId,
        assignmentType: formData.assignmentType,
        startDate: formData.startDate,
        endDate: formData.assignmentType === 'open_ended' ? null : (formData.endDate || null),
        scheduleType: formData.scheduleType,
        schedule: formData.scheduleType === 'fixed' ? generateFixedSchedule(formData) : null,
        monthlyHourlyRate: rawRate,
        hourlyRate: effectiveHourlyRate,
        secondmentAllowance: formData.assignmentType === 'permanent_transfer' ? 0 : (parseFloat(formData.secondmentAllowance) || 0),
        allowanceType: formData.allowanceType,
        handoverWindowHours: handoverHours,
        reason: formData.reason,
        notes: formData.notes,
        autoDispatchBiometrics: formData.autoDispatchBiometrics
      };

      let res;
      if (editingSecondment) {
        res = await fetch(`/api/secondments/${editingSecondment.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).catch(() => null);
      } else {
        res = await fetch('/api/secondments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).catch(() => null);
      }

      let serverResult = null;
      if (res && res.ok) {
        serverResult = await res.json().catch(() => null);
      }

      // تحديث الحالة المحلية التفاعلية فورياً من السيرفر (Zero Rebound - دون حفظ مزدوج)
      const secId = serverResult?.secondment?.id || editingSecondment?.id || `sec_${Date.now()}_${emp.id}`;
      const homeB = branches.find((b) => String(b.id) === String(emp.branchId));

      const updatedSecItem = serverResult?.secondment || {
        id: secId,
        employeeId: emp.id,
        employeeCode: emp.code,
        employeeName: emp.name,
        homeBranchId: emp.branchId,
        homeBranchName: homeB?.name || emp.branchName || 'الفرع الأساسي',
        targetBranchId: formData.targetBranchId,
        targetBranchName: targetB?.name || 'الفرع المنتدب إليه',
        assignmentType: formData.assignmentType,
        startDate: formData.startDate,
        endDate: formData.assignmentType === 'open_ended' ? null : (formData.endDate || null),
        scheduleType: formData.scheduleType,
        schedule: formData.scheduleType === 'fixed' ? generateFixedSchedule(formData) : null,
        monthlyHourlyRate: rawRate,
        hourlyRate: effectiveHourlyRate,
        secondmentAllowance: formData.assignmentType === 'permanent_transfer' ? 0 : (parseFloat(formData.secondmentAllowance) || 0),
        allowanceType: formData.allowanceType,
        handoverWindowHours: handoverHours,
        reason: formData.reason,
        notes: formData.notes,
        status: initialStatus,
        biometricSynced: formData.autoDispatchBiometrics,
        createdAt: editingSecondment?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      let nextStateToSave = null;
      setState((prev) => {
        const curSecs = prev.secondments || [];
        const filtered = curSecs.filter((s) => String(s.id) !== String(secId));

        // إذا كان نقلاً نهائياً نافذاً فوراً، تحديث الموظف وأرشفة الفرع السابق فورياً بالواجهة
        // أما إذا كان نقلاً مجدولاً لتاريخ مستقبلي، يبقى الموظف على فرعه الحالي حتى حلول التاريخ
        let updatedEmployees = prev.employees || [];
        if (formData.assignmentType === 'permanent_transfer' && isImmediate) {
          updatedEmployees = (prev.employees || []).map((empItem) => {
            if (String(empItem.id) === String(emp.id)) {
              const oldBranchId = String(empItem.branchId || '');
              const oldBName = homeB?.name || empItem.branchName || 'الفرع السابق';
              const archiveRecord = {
                id: `arch_${oldBranchId}_${Date.now()}`,
                branchId: oldBranchId,
                branchName: oldBName,
                transferredAt: new Date().toISOString(),
                effectiveDate: formData.startDate,
                salary: empItem.salary,
                hourlyRate: empItem.hourlyRate,
                role: empItem.jobTitle || 'موظف',
                reason: formData.reason || 'نقل نهائي معتمد بين الفروع'
              };
              const nextArchived = Array.isArray(empItem.archivedBranchesDetails)
                ? [archiveRecord, ...empItem.archivedBranchesDetails.filter(ab => String(ab.branchId) !== oldBranchId)]
                : [archiveRecord];

              return {
                ...empItem,
                branchId: formData.targetBranchId,
                branchName: targetB?.name || 'الفرع الجديد',
                previousBranchId: oldBranchId,
                previousBranchName: oldBName,
                archivedBranchesDetails: nextArchived,
                branchesDetails: Array.isArray(empItem.branchesDetails)
                  ? empItem.branchesDetails.filter(bd => String(bd.branchId) !== oldBranchId)
                  : [],
                transferredAt: new Date().toISOString()
              };
            }
            return empItem;
          });
        }

        // 🌟 مزامنة ذرية لجدول الانتداب الثابت في rosters لمنع أي ارتداد محلي
        const curRosters = (prev.rosters || []).filter(r => r && r.secondmentId !== secId && r.id !== `roster_sec_${secId}`);
        let nextRosters = curRosters;
        if (updatedSecItem.scheduleType === 'fixed' && updatedSecItem.schedule && updatedSecItem.status === 'ACTIVE') {
          const secRoster = {
            id: `roster_sec_${secId}`,
            employeeId: updatedSecItem.employeeId,
            employeeCode: updatedSecItem.employeeCode,
            branchId: updatedSecItem.targetBranchId,
            branchName: updatedSecItem.targetBranchName,
            month: updatedSecItem.startDate ? updatedSecItem.startDate.slice(0, 7) : new Date().toISOString().slice(0, 7),
            schedule: updatedSecItem.schedule,
            status: 'approved',
            adminApproved: true,
            branchApproved: true,
            isApproved: true,
            isSecondment: true,
            secondmentId: secId,
            secondmentType: 'fixed',
            source: 'secondment_fixed_schedule',
            updatedAt: new Date().toISOString()
          };
          nextRosters = [secRoster, ...curRosters];
        }

        const nextState = {
          ...prev,
          employees: updatedEmployees,
          secondments: [updatedSecItem, ...filtered],
          rosters: nextRosters
        };
        nextStateToSave = nextState;
        saveStateLocally(nextState).catch(() => { });
        return nextState;
      });

      if (saveState && nextStateToSave) {
        saveState(nextStateToSave, {
          entityType: 'secondments',
          entityId: secId,
          data: updatedSecItem,
          action: editingSecondment ? 'update' : 'create'
        }).catch(() => { });
      }

      if (formData.assignmentType === 'permanent_transfer') {
        if (isImmediate) {
          showToast?.(`تم نقل الموظف ${emp.name} نهائياً إلى ${targetB?.name || 'الفرع'} بنجاح`);
        } else {
          showToast?.(`تمت جدولة قرار النقل النهائي للزميل ${emp.name} إلى ${targetB?.name || 'الفرع'} ليُنفذ آلياً بتاريخ ${formData.startDate}`);
        }
      } else {
        showToast?.(
          editingSecondment
            ? `تم تحديث بيانات الانتداب بنجاح`
            : `تم تسجيل انتداب الموظف إلى ${targetB?.name || 'الفرع'} وإرسال البصمة للجهاز بنجاح`
        );
      }
      setIsCreateModalOpen(false);
      setEditingSecondment(null);
    } catch (err) {
      console.error(err);
      showToast?.('حدث خطأ أثناء حفظ الانتداب: ' + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // استدعاء مبكر / إنهاء الانتداب
  const handleRecallConfirm = async (recallReason) => {
    if (!recallTargetSec) return;
    setIsSubmitting(true);
    try {
      const res = await fetch('/api/secondments/recall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secondmentId: recallTargetSec.id, recallReason })
      }).catch(() => null);

      if (res && !res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'فشل الاستدعاء من السيرفر');
      }

      let recallNextState = null;
      let recalledDoc = null;
      setState((prev) => {
        const nextSecs = (prev.secondments || []).map((s) => {
          if (String(s.id) === String(recallTargetSec.id)) {
            recalledDoc = {
              ...s,
              status: 'RECALLED',
              recalledAt: new Date().toISOString(),
              recallReason: recallReason || 'استدعاء إداري مبكر'
            };
            return recalledDoc;
          }
          return s;
        });
        const nextState = { ...prev, secondments: nextSecs };
        recallNextState = nextState;
        saveStateLocally(nextState).catch(() => { });
        return nextState;
      });

      if (saveState && recallNextState && recalledDoc) {
        saveState(recallNextState, {
          entityType: 'secondments',
          entityId: recallTargetSec.id,
          data: recalledDoc,
          action: 'update'
        }).catch(() => { });
      }

      showToast?.(`تم استدعاء الموظف بنجاح وإرسال أمر إيقاف البصمة لجهاز الفرع المستضيف`);
      setRecallTargetSec(null);
    } catch (e) {
      showToast?.('فشل استدعاء الموظف: ' + e.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // تمديد فترة الانتداب
  const handleExtendConfirm = async (newEndDate, extendReason) => {
    if (!extendTargetSec || !newEndDate) return;
    setIsSubmitting(true);
    try {
      const res = await fetch('/api/secondments/extend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secondmentId: extendTargetSec.id, newEndDate, extendReason })
      }).catch(() => null);

      if (res && !res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'فشل تمديد الانتداب من السيرفر');
      }

      let extendNextState = null;
      let extendedDoc = null;
      setState((prev) => {
        const nextSecs = (prev.secondments || []).map((s) => {
          if (String(s.id) === String(extendTargetSec.id)) {
            extendedDoc = {
              ...s,
              endDate: newEndDate,
              assignmentType: 'temporary',
              status: 'ACTIVE',
              notes: (s.notes ? s.notes + ' | ' : '') + `تم التمديد حتى ${newEndDate} (${extendReason || 'قرار إداري'})`,
              updatedAt: new Date().toISOString()
            };
            return extendedDoc;
          }
          return s;
        });
        const nextState = { ...prev, secondments: nextSecs };
        extendNextState = nextState;
        saveStateLocally(nextState).catch(() => { });
        return nextState;
      });

      if (saveState && extendNextState && extendedDoc) {
        saveState(extendNextState, {
          entityType: 'secondments',
          entityId: extendTargetSec.id,
          data: extendedDoc,
          action: 'update'
        }).catch(() => { });
      }

      showToast?.(`تم تمديد الانتداب بنجاح حتى ${newEndDate}`);
      setExtendTargetSec(null);
    } catch (e) {
      showToast?.('فشل تمديد الانتداب: ' + e.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // حذف الانتداب الآمن (Soft Delete)
  const handleDeleteConfirm = async () => {
    if (!deleteTargetSec) return;
    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/secondments/${deleteTargetSec.id}`, {
        method: 'DELETE'
      }).catch(() => null);

      if (res && !res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'فشل حذف الانتداب من السيرفر');
      }

      let deleteNextState = null;
      setState((prev) => {
        const nextState = {
          ...prev,
          secondments: (prev.secondments || []).filter((s) => String(s.id) !== String(deleteTargetSec.id)),
          rosters: (prev.rosters || []).filter((r) => r && r.secondmentId !== deleteTargetSec.id)
        };
        deleteNextState = nextState;
        saveStateLocally(nextState).catch(() => { });
        return nextState;
      });

      if (saveState && deleteNextState) {
        saveState(deleteNextState, {
          entityType: 'secondments',
          entityId: deleteTargetSec.id,
          action: 'delete'
        }).catch(() => { });
      }

      showToast?.('تم حذف سجل الانتداب وسحب البصمة من جهاز الفرع بنجاح');
      setDeleteTargetSec(null);
    } catch (e) {
      showToast?.('فشل حذف الانتداب: ' + e.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // فتح نافذة مراجعة وتصفية الحساب عند النقل النهائي
  const handleOpenTransferModal = async (sec) => {
    setTransferTargetSec(sec);
    setIsLoadingSettlement(true);
    setSettlementData(null);
    setTransferFormData({
      effectiveDate: getRealTodayStr(),
      newSalary: '',
      newHourlyRate: '',
      notes: ''
    });

    try {
      const res = await fetch(`/api/secondments/${sec.id}/settlement-review`);
      if (res && res.ok) {
        const data = await res.json();
        if (data.success && data.settlement) {
          setSettlementData(data.settlement);
          setTransferFormData((prev) => ({
            ...prev,
            newSalary: String(data.settlement.currentSalary || '')
          }));
        }
      }
    } catch (err) {
      console.warn('Settlement review fetch fallback:', err);
    } finally {
      setIsLoadingSettlement(false);
    }
  };

  // تأكيد النقل النهائي وترحيل الحساب
  const handleTransferSubmit = async (e) => {
    e?.preventDefault();
    if (!transferTargetSec) return;

    setIsSubmitting(true);
    try {
      const payload = {
        secondmentId: transferTargetSec.id,
        employeeId: transferTargetSec.employeeId,
        targetBranchId: transferTargetSec.targetBranchId,
        effectiveDate: transferFormData.effectiveDate,
        newSalary: transferFormData.newSalary ? parseFloat(transferFormData.newSalary) : undefined,
        newHourlyRate: transferFormData.newHourlyRate ? parseFloat(transferFormData.newHourlyRate) : undefined,
        notes: transferFormData.notes
      };

      const res = await fetch('/api/secondments/transfer-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'فشل تأكيد النقل على السيرفر');
      }

      const resData = await res.json();

      // تحديث الحالة المحلية التفاعلية
      setState((prev) => {
        const updatedEmployees = (prev.employees || []).map((emp) => {
          if (String(emp.id) === String(transferTargetSec.employeeId)) {
            const oldBranchId = String(transferTargetSec.homeBranchId || emp.branchId || '');
            const oldBName = transferTargetSec.homeBranchName || emp.branchName || 'الفرع السابق';
            const archiveRecord = {
              id: `arch_${oldBranchId}_${Date.now()}`,
              branchId: oldBranchId,
              branchName: oldBName,
              transferredAt: new Date().toISOString(),
              effectiveDate: transferFormData.effectiveDate,
              salary: emp.salary,
              hourlyRate: emp.hourlyRate,
              role: emp.jobTitle || 'موظف',
              reason: transferFormData.notes || 'نقل نهائي معتمد بين الفروع'
            };
            const nextArchived = Array.isArray(emp.archivedBranchesDetails)
              ? [archiveRecord, ...emp.archivedBranchesDetails.filter(ab => String(ab.branchId) !== oldBranchId)]
              : [archiveRecord];

            return {
              ...emp,
              branchId: transferTargetSec.targetBranchId,
              branchName: transferTargetSec.targetBranchName,
              previousBranchId: oldBranchId,
              previousBranchName: oldBName,
              archivedBranchesDetails: nextArchived,
              branchesDetails: Array.isArray(emp.branchesDetails)
                ? emp.branchesDetails.filter(bd => String(bd.branchId) !== oldBranchId)
                : [],
              salary: payload.newSalary !== undefined ? payload.newSalary : emp.salary,
              hourlyRate: payload.newHourlyRate !== undefined ? payload.newHourlyRate : emp.hourlyRate,
              transferredAt: new Date().toISOString()
            };
          }
          return emp;
        });

        const updatedSecondments = (prev.secondments || []).map((s) => {
          if (String(s.id) === String(transferTargetSec.id)) {
            return {
              ...s,
              status: 'TRANSFERRED',
              assignmentType: 'permanent_transfer',
              updatedAt: new Date().toISOString()
            };
          }
          return s;
        });

        return {
          ...prev,
          employees: updatedEmployees,
          secondments: updatedSecondments
        };
      });

      showToast?.(resData.message || 'تم النقل النهائي وترحيل الحساب وإيقاف البصمة بالفرع السابق بنجاح');
      setTransferTargetSec(null);
    } catch (err) {
      showToast?.('فشل تنفيذ النقل النهائي: ' + err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // طباعة قرار الانتداب الرسمي بالهوية الملكية والديناميكية الكاملة
  const handlePrintDecision = (sec) => {
    if (!sec) return;
    const emp = (employees || []).find((e) => String(e.id) === String(sec.employeeId));
    const html = generateSecondmentDecisionHTML({ secondment: sec, employee: emp, state });
    triggerDirectPrint(html, `قرار إداري - ${sec.employeeName || 'انتداب موظف'} - ${sec.targetBranchName || ''}`, 'portrait');
  };

  // فتح نافذة إرسال القرار ومستند الـ PDF عبر الواتساب
  const handleOpenWhatsAppModal = async (sec) => {
    if (!sec) return;
    const emp = (employees || []).find((e) => String(e.id) === String(sec.employeeId));

    const defaultPhone = emp?.phone || emp?.phoneNumber || emp?.mobile || sec.employeePhone || '';
    setWhatsAppModalSec(sec);
    setWaRecipientType('employee');
    setWaRecipientPhone(defaultPhone);
    setWaIncludePdf(true);
    setWaSendResult(null);

    const isPerm = sec.assignmentType === 'permanent_transfer' || sec.status === 'TRANSFERRED';
    const orgTitle = state?.orgSettings?.companyName || state?.orgSettings?.orgName || 'مجموعة الصيدليات';
    const periodText = isPerm ? `نقلكم النهائي إلى فرع (${sec.targetBranchName}) اعتباراً من ${sec.startDate}` : `انتدابكم للعمل بفرع (${sec.targetBranchName}) من ${sec.startDate}${sec.endDate ? ` حتى ${sec.endDate}` : ''}`;

    const defaultMsg = `السيد الزميل العزيز: *${sec.employeeName}* 🌸\n` +
      `تحية طيبة وبعد،،\n\n` +
      `يسر إدارة الموارد البشرية بمجموعة *${orgTitle}* إحاطتكم بصدور القرار الإداري المعتمد بشأن *${periodText}*.\n\n` +
      `📄 مرفق لسيادتكم طيه نسخة PDF رسمية ومعتمدة متضمنة جدول الورديات ومواعيد العمل والضوابط التشغيلية.\n\n` +
      `نسأل الله لكم دوام التوفيق والتميز المهني المستمر. 🌿`;

    setWaMessageText(defaultMsg);

    // توليد رمز QR رقمي للتحقق من صحة القرار
    try {
      const qrPayload = JSON.stringify({
        id: sec.id,
        emp: sec.employeeName,
        code: sec.employeeCode,
        from: sec.homeBranchName,
        to: sec.targetBranchName,
        type: sec.assignmentType,
        start: sec.startDate,
        end: sec.endDate || 'open',
        verified: true
      });
      const qrUrl = await QRCode.toDataURL(qrPayload, { width: 140, margin: 1, color: { dark: '#0f766e', light: '#ffffff' } });
      setQrDataUrl(qrUrl);
    } catch {
      setQrDataUrl('');
    }

    setIsWhatsAppModalOpen(true);
  };

  // تغيير المستلم في نافذة الواتساب
  const handleSelectWaRecipient = (type) => {
    setWaRecipientType(type);
    if (!whatsAppModalSec) return;
    const emp = (employees || []).find((e) => String(e.id) === String(whatsAppModalSec.employeeId));
    const homeB = (branches || []).find((b) => String(b.id) === String(whatsAppModalSec.homeBranchId || emp?.branchId));
    const targetB = (branches || []).find((b) => String(b.id) === String(whatsAppModalSec.targetBranchId));

    if (type === 'employee') {
      setWaRecipientPhone(emp?.phone || emp?.phoneNumber || emp?.mobile || whatsAppModalSec.employeePhone || '');
    } else if (type === 'home_branch') {
      setWaRecipientPhone(homeB?.whatsapp_phone || homeB?.phone || '');
    } else if (type === 'target_branch') {
      setWaRecipientPhone(targetB?.whatsapp_phone || targetB?.phone || '');
    } else if (type === 'custom') {
      setWaRecipientPhone('');
    }
  };

  // إرسال القرار والـ PDF عبر خادم الواتساب
  const handleSendWhatsAppDecision = async () => {
    if (!whatsAppModalSec || !waRecipientPhone) {
      showToast?.('يرجى تحديد أو إدخال رقم هاتف المستلم');
      return;
    }

    setIsSendingWa(true);
    setWaSendResult({ status: 'sending', msg: 'جاري توليد ملف الـ PDF وإرساله عبر خادم WhatsApp...' });

    try {
      const emp = (employees || []).find((e) => String(e.id) === String(whatsAppModalSec.employeeId));
      let pdfHtml = null;
      if (waIncludePdf) {
        pdfHtml = generateSecondmentDecisionHTML({
          secondment: whatsAppModalSec,
          employee: emp,
          state,
          options: { qrDataUrl }
        });
      }

      const payload = {
        phone: waRecipientPhone,
        message: waMessageText,
        pdfHtml,
        fileName: `قرار_إداري_${(emp?.code || whatsAppModalSec.employeeCode || 'EMP')}_${whatsAppModalSec.startDate || '2026'}.pdf`,
        recipientType: waRecipientType
      };

      // محاولة 1: عبر مسار السيرفر المخصص للانتدابات
      let res = await fetch(`/api/secondments/${whatsAppModalSec.id}/send-whatsapp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).catch(() => null);

      // محاولة 2: عبر waServerUrl المباشر
      if (!res || !res.ok) {
        res = await fetch(`${waServerUrl}/api/send-message`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'bypass-tunnel-reminder': 'true' },
          body: JSON.stringify(payload)
        }).catch(() => null);
      }

      if (res && res.ok) {
        await res.json().catch(() => ({}));
        setWaSendResult({
          status: 'success',
          msg: `✅ تم إرسال القرار الإداري بنجاح إلى الرقم (+${waRecipientPhone}) ${waIncludePdf ? 'مرفقاً بملف PDF رسمي' : 'كنص مباشر'}.`
        });
        showToast?.('✅ تم إرسال القرار الإداري ومستند الـ PDF عبر الواتساب بنجاح');
      } else {
        const errJson = res ? await res.json().catch(() => ({})) : {};
        throw new Error(errJson.error || 'تعذر الإرسال عبر خادم الواتساب');
      }
    } catch (err) {
      console.error('WhatsApp send error:', err);
      setWaSendResult({
        status: 'error',
        msg: `❌ تعذر الإرسال عبر الخادم: ${err.message}. يمكنك استخدام زر "فتح في WhatsApp Web" بالأسفل كبديل مباشر.`
      });
      showToast?.(`تعذر الإرسال: ${err.message}`);
    } finally {
      setIsSendingWa(false);
    }
  };

  // فتح WhatsApp Web كبديل مباشر
  const handleOpenWhatsAppWebDirect = () => {
    if (!waRecipientPhone) {
      showToast?.('يرجى إدخال رقم الهاتف أولاً');
      return;
    }
    let p = waRecipientPhone.replace(/\D/g, '');
    if (p.startsWith('01') && p.length === 11) p = '2' + p;
    else if (p.startsWith('1') && p.length === 10) p = '20' + p;
    const url = `https://api.whatsapp.com/send?phone=${p}&text=${encodeURIComponent(waMessageText)}`;
    window.open(url, '_blank');
  };

  // طباعة إشعار تصفية وإخلاء طرف إداري للنقل النهائي
  const handlePrintTransferSlip = (data) => {
    if (!data) return;
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      showToast?.('يرجى السماح بالنوافذ المنبثقة لطباعة الإشعار');
      return;
    }

    const html = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ar">
      <head>
        <meta charset="utf-8">
        <title>إشعار تصفية ونقل موظف دائم بين الفروع</title>
        <style>
          body { font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif; padding: 40px; color: #0f172a; line-height: 1.8; background: #fff; }
          .header { text-align: center; border-bottom: 2px solid #9333ea; padding-bottom: 15px; margin-bottom: 25px; }
          .header h1 { margin: 0; color: #7e22ce; font-size: 22px; font-weight: 800; }
          .header p { margin: 4px 0 0; color: #64748b; font-size: 13px; }
          .box { background: #faf5ff; border: 1px solid #e9d5ff; border-radius: 10px; padding: 20px; margin-bottom: 20px; }
          .table { width: 100%; border-collapse: collapse; margin-top: 15px; }
          .table th, .table td { border: 1px solid #cbd5e1; padding: 8px 12px; font-size: 13.5px; }
          .table th { background: #f1f5f9; text-align: right; }
          .signatures { display: flex; justify-content: space-between; margin-top: 50px; }
          .signature-box { text-align: center; font-weight: bold; font-size: 13px; }
          @media print { .no-print { display: none; } }
        </style>
      </head>
      <body>
        <div class="header">
          <h1>مجموعة صيدليات الإدارة الطبية</h1>
          <p>إشعار تصفية أرصدة ونقل موظف دائم بين الفروع (Rollover Settlement)</p>
        </div>

        <div class="box">
          <div style="font-size: 16px; font-weight: bold; color: #581c87; margin-bottom: 10px;">📋 بيانات النقل والموظف:</div>
          <div><strong>اسم الموظف:</strong> ${data.employeeName} (كود: ${data.employeeCode || '—'}) - وظيفة: ${data.jobTitle || 'موظف'}</div>
          <div><strong>من فرع:</strong> ${data.oldBranchName} ➔ <strong>إلى فرع:</strong> ${data.targetBranchName}</div>
          <div><strong>تاريخ سريان النقل:</strong> ${transferFormData.effectiveDate || todayStr}</div>
        </div>

        <table class="table">
          <thead>
            <tr>
              <th>البند المحاسبي</th>
              <th>البيان المحسوب</th>
              <th>ملاحظات التسوية</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>ساعات العمل المنفذة بالفرع السابق</td>
              <td><strong>${data.totalOldBranchHours} ساعة</strong> (${data.oldBranchShiftsCount} شفت)</td>
              <td>شهر: ${data.currentMonth}</td>
            </tr>
            <tr>
              <td>الراتب المستحق عن ساعات الفرع السابق</td>
              <td><strong>${data.accruedOldBranchPay} ج.م</strong></td>
              <td>مُرحل لكشف الراتب الشهري الموحد</td>
            </tr>
            <tr>
              <td>إجمالي السلف والخصومات القائمة</td>
              <td>${data.totalLoans + data.totalDeductions} ج.م</td>
              <td>تُرّحل تلقائياً لحساب الموظف بالفرع الجديد</td>
            </tr>
            <tr>
              <td>رصيد الإجازات السنوية المستحق</td>
              <td>${data.annualLeaveBalance} يوم</td>
              <td>يُنقل كاملاً للفرع الجديد</td>
            </tr>
          </tbody>
        </table>

        <div style="margin-top: 25px; padding: 12px; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; font-size: 13px; color: #065f46;">
          ✅ <strong>حالة البصمة والأنظمة:</strong> تم إلغاء وتعطيل بصمة الموظف على أجهزة بصمة الفرع السابق (${data.oldBranchName})، وتأكيد تفعيل البصمة على جهاز الفرع الجديد (${data.targetBranchName}).
        </div>

        <div class="signatures">
          <div class="signature-box">مدير الفرع المنقول منه<br><br>.........................</div>
          <div class="signature-box">مدير الفرع المنقول إليه<br><br>.........................</div>
          <div class="signature-box">توقيع واستلام الموظف<br><br>.........................</div>
          <div class="signature-box">اعتماد الموارد البشرية<br><br>.........................</div>
        </div>

        <div class="no-print" style="text-align: center; margin-top: 35px;">
          <button onclick="window.print()" style="padding: 10px 22px; background: #7e22ce; color: #fff; border: none; border-radius: 6px; font-weight: bold; cursor: pointer;">🖨️ طباعة الإشعار الآن</button>
        </div>
      </body>
      </html>
    `;

    printWindow.document.write(html);
    printWindow.document.close();
  };

  // دالة مساعدة متقدمة لتوليد جدول الوردية الثابتة وأيام الأسبوع للانتداب
  function generateFixedSchedule(data) {
    const schedule = {};
    const weekly = data.weeklySchedule || {};
    const defaultStart = data.shiftStart || '09:00';
    const defaultEnd = data.shiftEnd || '17:00';
    const defaultHours = parseFloat(data.shiftHours) || 8;
    const restDaysSet = new Set(data.restDays || ['الجمعة']);

    // 1. توليد مفاتيح أيام الأسبوع السبعة المعتمدة
    WEEKDAYS.forEach((day) => {
      if (data.scheduleMode === 'detailed' && weekly[day]) {
        const isOff = !!weekly[day].isOff;
        schedule[day] = {
          type: isOff ? 'off' : 'shift',
          isOff,
          start: isOff ? '' : (weekly[day].start || defaultStart),
          end: isOff ? '' : (weekly[day].end || defaultEnd),
          hours: isOff ? 0 : (parseFloat(weekly[day].hours) || defaultHours),
          branchId: data.targetBranchId,
          label: isOff ? 'راحة أسبوعية' : 'وردية انتداب'
        };
      } else {
        const isOff = restDaysSet.has(day);
        schedule[day] = {
          type: isOff ? 'off' : 'shift',
          isOff,
          start: isOff ? '' : defaultStart,
          end: isOff ? '' : defaultEnd,
          hours: isOff ? 0 : defaultHours,
          branchId: data.targetBranchId,
          label: isOff ? 'راحة أسبوعية' : 'وردية انتداب'
        };
      }
    });

    // 2. توليد مفاتيح التواريخ الفعلية لفترة الانتداب
    if (data.startDate) {
      const start = new Date(data.startDate);
      const end = data.endDate ? new Date(data.endDate) : new Date(start.getTime() + 90 * 86400000);
      const maxDays = Math.min(180, Math.max(1, Math.round((end - start) / (1000 * 3600 * 24)) + 1));
      const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

      for (let i = 0; i < maxDays; i++) {
        const cur = new Date(start);
        cur.setDate(cur.getDate() + i);
        const curStr = cur.toISOString().slice(0, 10);
        const arDayName = AR_DAYS[cur.getDay()];
        const dayConfig = schedule[arDayName];
        if (dayConfig) {
          schedule[curStr] = {
            ...dayConfig,
            branchId: data.targetBranchId
          };
        }
      }
    }
    return schedule;
  }

  // طباعة سند مقاصة وتسوية مالية بين الفروع (المقترح 3)
  const handlePrintClearingSlip = (pair) => {
    if (!pair) return;
    const orgTitle = state?.orgSettings?.companyName || state?.orgSettings?.orgName || 'مجموعة الصيدليات';
    const issueDate = new Date().toLocaleDateString('ar-EG');
    const monthLabel = clearingMonth;

    const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>سند مقاصة وتسوية تكاليف انتداب - ${pair.targetBranchName} و ${pair.homeBranchName}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif; background: #fff; color: #0f172a; padding: 15px; direction: rtl; line-height: 1.6; }
    .container { border: 2px solid #0f766e; border-radius: 10px; padding: 20px; }
    .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0f766e; padding-bottom: 12px; margin-bottom: 15px; }
    .title-box { text-align: center; background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 8px 14px; margin-bottom: 15px; }
    .title-box h2 { color: #065f46; font-size: 16px; margin: 0; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; margin-top: 10px; }
    th { background: #f1f5f9; color: #334155; padding: 6px; border: 1px solid #cbd5e1; text-align: center; font-weight: 800; }
    td { padding: 6px; border: 1px solid #cbd5e1; text-align: center; }
    .summary-box { background: #f8fafc; border: 1.5px solid #0f766e; border-radius: 8px; padding: 12px; margin-top: 15px; display: flex; justify-content: space-between; align-items: center; }
    .signatures { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 15px; margin-top: 25px; text-align: center; font-size: 11.5px; }
    .sig-line { border-bottom: 1px solid #94a3b8; width: 75%; margin: 25px auto 0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div>
        <h1 style="color: #0f766e; font-size: 18px; margin: 0;">${orgTitle}</h1>
        <div style="font-size: 11px; color: #64748b;">الإدارة المالية | حسابات الفروع والمقاصة التبادلية</div>
      </div>
      <div style="text-align: left; font-size: 11px; color: #475569;">
        <div>رقم السند: <strong>CLR-SET-${monthLabel.replace('-', '')}-${pair.targetBranchId}</strong></div>
        <div>تاريخ الإصدار: <strong>${issueDate}</strong></div>
        <div>دورة المقاصة: <strong>شهر ${monthLabel}</strong></div>
      </div>
    </div>

    <div class="title-box">
      <h2>سند مقاصة وتسوية تكاليف انتداب وتشغيل متبادل بين الفروع</h2>
      <p style="font-size: 11px; color: #047857; margin-top: 2px;">
        الفرع المُستضيف (المدين بالتكلفة): <strong>${pair.targetBranchName}</strong> ⟵ الفرع المعير (الدائن بالتكلفة): <strong>${pair.homeBranchName}</strong>
      </p>
    </div>

    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>اسم الموظف المنتدب</th>
          <th>الكود</th>
          <th>عدد الورديات</th>
          <th>الساعات المنجزة</th>
          <th>سعر الساعة المعتمد</th>
          <th>الأجر المستحق (ج.م)</th>
          <th>بدل الانتداب (ج.م)</th>
          <th>صافي المستحق (ج.م)</th>
        </tr>
      </thead>
      <tbody>
        ${pair.employees.map((e, idx) => `
          <tr>
            <td>${idx + 1}</td>
            <td style="font-weight: 700; text-align: right;">${e.employeeName}</td>
            <td>${e.employeeCode || '—'}</td>
            <td>${e.shiftsCount}</td>
            <td style="font-weight: 700; color: #0284c7;">${e.hours} س</td>
            <td>${fmt(e.hourlyRate)} ج.م</td>
            <td>${fmt(e.baseEarnings)} ج.م</td>
            <td>${fmt(e.allowance)} ج.م</td>
            <td style="font-weight: 800; color: #065f46;">${fmt(e.netPay)} ج.م</td>
          </tr>
        `).join('')}
        <tr style="background: #f0fdf4; font-weight: 800;">
          <td colspan="4" style="text-align: center;">الإجمالي العام</td>
          <td style="color: #0284c7;">${pair.totalHours} س</td>
          <td>—</td>
          <td>${fmt(pair.totalBaseEarnings)} ج.م</td>
          <td>${fmt(pair.totalAllowances)} ج.م</td>
          <td style="color: #065f46; font-size: 13px;">${fmt(pair.netClearingAmount)} ج.م</td>
        </tr>
      </tbody>
    </table>

    <div class="summary-box">
      <div>
        <div style="font-size: 11px; color: #64748b;">القرار المحاسبي المعتمد:</div>
        <div style="font-weight: 800; color: #0f172a; font-size: 12.5px;">
          يتم خصم مبلغ قدره <strong>(${fmt(pair.netClearingAmount)} ج.م)</strong> من ميزانية فرع (${pair.targetBranchName}) وإضافته لحساب فرع (${pair.homeBranchName}).
        </div>
      </div>
      <div style="text-align: center; background: #ffffff; border: 1px solid #cbd5e1; padding: 6px 14px; border-radius: 6px;">
        <div style="font-size: 10px; color: #64748b;">إجمالي الساعات</div>
        <div style="font-size: 15px; font-weight: 900; color: #0f766e;">${pair.totalHours} ساعة</div>
      </div>
    </div>

    <div class="signatures">
      <div>
        <div style="font-weight: 800; color: #334155;">مدير فرع (${pair.targetBranchName})</div>
        <div style="font-size: 10px; color: #64748b;">المستضيف (المتحمل للتكلفة)</div>
        <div class="sig-line"></div>
      </div>
      <div>
        <div style="font-weight: 800; color: #334155;">مدير فرع (${pair.homeBranchName})</div>
        <div style="font-size: 10px; color: #64748b;">المعير (المستحق للتسوية)</div>
        <div class="sig-line"></div>
      </div>
      <div>
        <div style="font-weight: 800; color: #0f766e;">اعتماد الإدارة المالية العامة</div>
        <div style="font-size: 10px; color: #64748b;">المراجعة والترحيل المحاسبي</div>
        <div class="sig-line"></div>
      </div>
    </div>
  </div>
</body>
</html>`;

    triggerDirectPrint(html, `سند مقاصة انتدابات - ${pair.targetBranchName} و ${pair.homeBranchName} - شهر ${monthLabel}`, 'portrait');
  };

  // 🌟 حساب مقاصة التكاليف المالية بين الفروع (Inter-Branch Cost Clearing)
  const clearingData = useMemo(() => {
    const shifts = state.shifts || [];
    const month = clearingMonth;
    const branchFilter = clearingBranchFilter;

    const pairsMap = new Map();

    secondments.forEach((sec) => {
      if (!sec || !sec.targetBranchId) return;
      if (branchFilter && String(sec.targetBranchId) !== String(branchFilter) && String(sec.homeBranchId) !== String(branchFilter)) {
        return;
      }

      const emp = (employees || []).find((e) => String(e.id) === String(sec.employeeId));
      if (!emp) return;

      const homeBId = String(sec.homeBranchId || emp.branchId || '');
      const targetBId = String(sec.targetBranchId || '');
      if (!homeBId || !targetBId || homeBId === targetBId) return;

      const pairKey = `${targetBId}->${homeBId}`;
      if (!pairsMap.has(pairKey)) {
        const hName = sec.homeBranchName || (branches || []).find(b => String(b.id) === homeBId)?.name || 'الفرع المعير';
        const tName = sec.targetBranchName || (branches || []).find(b => String(b.id) === targetBId)?.name || 'الفرع المستضيف';
        pairsMap.set(pairKey, {
          pairKey,
          targetBranchId: targetBId,
          targetBranchName: tName,
          homeBranchId: homeBId,
          homeBranchName: hName,
          totalHours: 0,
          totalBaseEarnings: 0,
          totalAllowances: 0,
          netClearingAmount: 0,
          shiftsCount: 0,
          employeesMap: new Map()
        });
      }

      const pair = pairsMap.get(pairKey);

      // احتساب الشفتات الفعلية المنفذة في الفرع المستضيف خلال الشهر
      const empShifts = shifts.filter((s) => {
        if (!s || !s.date || !s.date.startsWith(month)) return false;
        const matchEmp = String(s.employeeId) === String(sec.employeeId) || (emp.code && String(s.employeeCode) === String(emp.code));
        if (!matchEmp) return false;
        if (String(s.branchId) !== targetBId) return false;
        if (sec.startDate && s.date < sec.startDate) return false;
        if (sec.endDate && s.date > sec.endDate) return false;
        return true;
      });

      const hoursWorked = empShifts.reduce((acc, s) => acc + (parseFloat(s.hours || s.actualWorkedHours || s.regularHours) || 0), 0);
      const roundedHours = Math.round(hoursWorked * 100) / 100;

      // أجر الساعة الفعلي المعتمد
      const rawRate = parseFloat(sec.hourlyRate) || 0;
      const rawMonthly = parseFloat(sec.monthlyHourlyRate) || (rawRate >= 150 ? rawRate : 0);
      const effHourly = (rawMonthly >= 150 || rawRate >= 150) ? (rawMonthly || rawRate) / 26 : (rawRate || (emp.hourlyRate || 0));

      const baseEarn = Math.round(roundedHours * effHourly * 100) / 100;
      const allow = parseFloat(sec.secondmentAllowance) || 0;
      const totalEarn = Math.round((baseEarn + allow) * 100) / 100;

      pair.totalHours = Math.round((pair.totalHours + roundedHours) * 100) / 100;
      pair.totalBaseEarnings = Math.round((pair.totalBaseEarnings + baseEarn) * 100) / 100;
      pair.totalAllowances = Math.round((pair.totalAllowances + allow) * 100) / 100;
      pair.netClearingAmount = Math.round((pair.netClearingAmount + totalEarn) * 100) / 100;
      pair.shiftsCount += empShifts.length;

      pair.employeesMap.set(String(emp.id), {
        employeeId: emp.id,
        employeeName: emp.name || sec.employeeName,
        employeeCode: emp.code || sec.employeeCode,
        hours: roundedHours,
        hourlyRate: Math.round(effHourly * 100) / 100,
        baseEarnings: baseEarn,
        allowance: allow,
        netPay: totalEarn,
        shiftsCount: empShifts.length
      });
    });

    const pairsList = Array.from(pairsMap.values()).map(p => ({
      ...p,
      employees: Array.from(p.employeesMap.values())
    }));

    const grandTotalHours = pairsList.reduce((acc, p) => acc + p.totalHours, 0);
    const grandTotalClearing = pairsList.reduce((acc, p) => acc + p.netClearingAmount, 0);

    return {
      pairs: pairsList,
      grandTotalHours: Math.round(grandTotalHours * 100) / 100,
      grandTotalClearing: Math.round(grandTotalClearing * 100) / 100,
      pairsCount: pairsList.length
    };
  }, [secondments, state.shifts, employees, branches, clearingMonth, clearingBranchFilter]);

  return (
    <div className="secondments-module-container fade-in" style={{ padding: '24px', width: '100%', boxSizing: 'border-box', background: '#f8fafc', minHeight: '100vh', color: '#0f172a' }}>

      {/* ── Top Header & Hero (Pure Light 100%) ── */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '15px',
        background: '#ffffff',
        padding: '24px 28px',
        borderRadius: '16px',
        border: '1px solid #e2e8f0',
        boxShadow: '0 4px 16px -2px rgba(0, 0, 0, 0.05)',
        marginBottom: '25px'
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '28px', background: '#e0f2fe', width: '46px', height: '46px', borderRadius: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>🔀</span>
            <h1 style={{ margin: 0, fontSize: '22px', fontWeight: '800', color: '#0f172a' }}>
              إدارة الانتدابات والنقل بين الفروع
            </h1>
            <span style={{
              background: '#ecfdf5',
              color: '#059669',
              border: '1px solid #a7f3d0',
              padding: '4px 12px',
              borderRadius: '20px',
              fontSize: '12px',
              fontWeight: '700',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px'
            }}>
              <span>⚡</span>
              <span>مزامنة بيومترية تلقائية (IoT ADMS)</span>
            </span>
          </div>
          <p style={{ margin: '8px 0 0', color: '#64748b', fontSize: '13.5px', lineHeight: '1.6' }}>
            إعارة وانتداب الموظفين مؤقتاً أو مفتوحاً، وتحديد نظام الدوام والأجر، والدوام التبادلي (Roaming)، وتوليد البصمة بالأجهزة آلياً وحساب الساعات الفعلية بدقة.
          </p>
        </div>

        <button
          onClick={() => handleOpenCreateModal()}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: 'linear-gradient(135deg, #0284c7, #0369a1)',
            color: '#fff',
            border: 'none',
            padding: '12px 24px',
            borderRadius: '10px',
            fontSize: '14px',
            fontWeight: '700',
            cursor: 'pointer',
            boxShadow: '0 4px 14px rgba(2, 132, 199, 0.3)',
            transition: 'all 0.2s ease'
          }}
          onMouseEnter={(e) => e.currentTarget.style.transform = 'translateY(-2px)'}
          onMouseLeave={(e) => e.currentTarget.style.transform = 'translateY(0)'}
        >
          <span style={{ fontSize: '16px' }}>➕</span>
          <span>قرار انتداب / نقل موظف</span>
        </button>
      </div>

      {/* ── Statistics Cards Bar (Pure Light 100%) ── */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
        gap: '16px',
        marginBottom: '25px'
      }}>
        {/* Card 1: Active */}
        <div style={{
          background: '#ffffff',
          padding: '18px 20px',
          borderRadius: '14px',
          border: '1px solid #a7f3d0',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.04)',
          display: 'flex',
          alignItems: 'center',
          gap: '14px'
        }}>
          <div style={{
            width: '46px',
            height: '46px',
            borderRadius: '12px',
            background: '#ecfdf5',
            color: '#10b981',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '22px'
          }}>🟢</div>
          <div>
            <div style={{ fontSize: '22px', fontWeight: '800', color: '#065f46' }}>{stats.active}</div>
            <div style={{ fontSize: '12.5px', color: '#64748b', fontWeight: '600' }}>انتداب نشط حالياً</div>
          </div>
        </div>

        {/* Card 2: Expiring Soon */}
        <div style={{
          background: '#ffffff',
          padding: '18px 20px',
          borderRadius: '14px',
          border: '1px solid #fde68a',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.04)',
          display: 'flex',
          alignItems: 'center',
          gap: '14px'
        }}>
          <div style={{
            width: '46px',
            height: '46px',
            borderRadius: '12px',
            background: '#fffbeb',
            color: '#f59e0b',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '22px'
          }}>⏳</div>
          <div>
            <div style={{ fontSize: '22px', fontWeight: '800', color: '#92400e' }}>{stats.expiringSoon}</div>
            <div style={{ fontSize: '12.5px', color: '#64748b', fontWeight: '600' }}>تنتهي خلال 72 ساعة</div>
          </div>
        </div>

        {/* Card 3: Open Ended */}
        <div style={{
          background: '#ffffff',
          padding: '18px 20px',
          borderRadius: '14px',
          border: '1px solid #bfdbfe',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.04)',
          display: 'flex',
          alignItems: 'center',
          gap: '14px'
        }}>
          <div style={{
            width: '46px',
            height: '46px',
            borderRadius: '12px',
            background: '#eff6ff',
            color: '#3b82f6',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '22px'
          }}>♾️</div>
          <div>
            <div style={{ fontSize: '22px', fontWeight: '800', color: '#1e40af' }}>{stats.openEnded}</div>
            <div style={{ fontSize: '12.5px', color: '#64748b', fontWeight: '600' }}>انتداب مفتوح المدة</div>
          </div>
        </div>

        {/* Card 4: Transferred */}
        <div style={{
          background: '#ffffff',
          padding: '18px 20px',
          borderRadius: '14px',
          border: '1px solid #e9d5ff',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.04)',
          display: 'flex',
          alignItems: 'center',
          gap: '14px'
        }}>
          <div style={{
            width: '46px',
            height: '46px',
            borderRadius: '12px',
            background: '#faf5ff',
            color: '#a855f7',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '22px'
          }}>🏢</div>
          <div>
            <div style={{ fontSize: '22px', fontWeight: '800', color: '#6b21a8' }}>{stats.transferred}</div>
            <div style={{ fontSize: '12.5px', color: '#64748b', fontWeight: '600' }}>نقل دائم للفروع</div>
          </div>
        </div>
      </div>

      {/* ── Main Navigation Tabs (Records vs Clearing Ledger) ── */}
      <div style={{
        display: 'flex',
        gap: '10px',
        borderBottom: '2px solid #e2e8f0',
        marginBottom: '20px',
        paddingBottom: '2px'
      }}>
        <button
          type="button"
          onClick={() => setActiveMainTab('records')}
          style={{
            padding: '10px 20px',
            borderRadius: '10px 10px 0 0',
            border: 'none',
            borderBottom: activeMainTab === 'records' ? '3px solid #0284c7' : '3px solid transparent',
            background: activeMainTab === 'records' ? '#ffffff' : 'transparent',
            color: activeMainTab === 'records' ? '#0284c7' : '#64748b',
            fontWeight: activeMainTab === 'records' ? '800' : '600',
            fontSize: '14.5px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            transition: 'all 0.15s ease'
          }}
        >
          <span>📋</span>
          <span>سجل وقرارات الانتدابات والنقل</span>
          <span style={{
            background: activeMainTab === 'records' ? '#e0f2fe' : '#f1f5f9',
            color: activeMainTab === 'records' ? '#0369a1' : '#64748b',
            padding: '2px 8px',
            borderRadius: '12px',
            fontSize: '12px',
            fontWeight: '700'
          }}>
            {stats.total}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveMainTab('clearing')}
          style={{
            padding: '10px 20px',
            borderRadius: '10px 10px 0 0',
            border: 'none',
            borderBottom: activeMainTab === 'clearing' ? '3px solid #0f766e' : '3px solid transparent',
            background: activeMainTab === 'clearing' ? '#ffffff' : 'transparent',
            color: activeMainTab === 'clearing' ? '#0f766e' : '#64748b',
            fontWeight: activeMainTab === 'clearing' ? '800' : '600',
            fontSize: '14.5px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            transition: 'all 0.15s ease'
          }}
        >
          <span>📊</span>
          <span>مقاصة وتكاليف الانتدابات بين الفروع (Clearing Ledger)</span>
          <span style={{
            background: activeMainTab === 'clearing' ? '#ccfbf1' : '#f1f5f9',
            color: activeMainTab === 'clearing' ? '#0f766e' : '#64748b',
            padding: '2px 8px',
            borderRadius: '12px',
            fontSize: '12px',
            fontWeight: '700'
          }}>
            {clearingData.pairsCount} مسار نشط
          </span>
        </button>
      </div>

      {activeMainTab === 'records' ? (
        <>
          {/* ── Filters & Search Toolbar (Pure Light 100%) ── */}
          <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '12px',
        background: '#ffffff',
        padding: '14px 20px',
        borderRadius: '14px',
        border: '1px solid #e2e8f0',
        boxShadow: '0 2px 6px rgba(0, 0, 0, 0.03)',
        marginBottom: '20px'
      }}>
        {/* Status Tabs */}
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {[
            { id: 'ALL', label: `الكل (${stats.total})` },
            { id: 'ACTIVE', label: `النشطة (${stats.active})` },
            { id: 'OPEN_ENDED', label: `المفتوحة (${stats.openEnded})` },
            { id: 'TRANSFERRED', label: `النقل الدائم (${stats.transferred})` },
            { id: 'EXPIRED', label: 'المنتهية والمستدعاة' }
          ].map((tab) => {
            const isSelected = filterStatus === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setFilterStatus(tab.id)}
                style={{
                  background: isSelected ? '#0284c7' : '#f1f5f9',
                  color: isSelected ? '#ffffff' : '#475569',
                  border: isSelected ? '1px solid #0284c7' : '1px solid #e2e8f0',
                  borderRadius: '8px',
                  padding: '7px 14px',
                  fontSize: '13px',
                  fontWeight: isSelected ? '700' : '600',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Search & Branch Select */}
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            value={selectedBranchFilter}
            onChange={(e) => setSelectedBranchFilter(e.target.value)}
            style={{
              background: '#ffffff',
              color: '#0f172a',
              border: '1px solid #cbd5e1',
              borderRadius: '8px',
              padding: '8px 14px',
              fontSize: '13px',
              fontWeight: '600',
              outline: 'none',
              cursor: 'pointer'
            }}
          >
            <option value="">جميع الفروع (المُعارة والمُستضيفة)</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>

          <input
            type="text"
            placeholder="🔍 بحث باسم الموظف أو الكود..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{
              background: '#ffffff',
              color: '#0f172a',
              border: '1px solid #cbd5e1',
              borderRadius: '8px',
              padding: '8px 14px',
              fontSize: '13px',
              minWidth: '220px',
              outline: 'none'
            }}
          />
        </div>
      </div>

      {/* ── Secondments List / Data Table (Pure Light 100%) ── */}
      {filteredSecondments.length === 0 ? (
        <div style={{
          textAlign: 'center',
          padding: '60px 20px',
          background: '#ffffff',
          borderRadius: '16px',
          border: '1px dashed #cbd5e1',
          color: '#64748b'
        }}>
          <span style={{ fontSize: '42px', display: 'block', marginBottom: '12px' }}>📭</span>
          <h3 style={{ margin: '0 0 6px', color: '#1e293b', fontSize: '17px', fontWeight: '800' }}>لا توجد سجلات انتداب مطابقة للفلتر المحدد</h3>
          <p style={{ margin: 0, fontSize: '13px' }}>يمكنك إنشاء أول قرار انتداب بالضغط على زر "قرار انتداب / نقل موظف" أعلاه</p>
        </div>
      ) : (
        <div style={{
          background: '#ffffff',
          borderRadius: '16px',
          border: '1px solid #e2e8f0',
          boxShadow: '0 4px 16px -2px rgba(0, 0, 0, 0.04)',
          overflow: 'hidden'
        }}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right', fontSize: '13px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', color: '#475569', borderBottom: '1px solid #e2e8f0', fontWeight: '800' }}>
                  <th style={{ padding: '15px 16px' }}>الموظف</th>
                  <th style={{ padding: '15px 16px' }}>مسار الانتداب</th>
                  <th style={{ padding: '15px 16px' }}>الفترة الزمنية</th>
                  <th style={{ padding: '15px 16px' }}>نظام الدوام والأجور</th>
                  <th style={{ padding: '15px 16px' }}>الحالة</th>
                  <th style={{ padding: '15px 16px' }}>البصمة الحيوية</th>
                  <th style={{ padding: '15px 16px', textAlign: 'center' }}>الإجراءات</th>
                </tr>
              </thead>
              <tbody>
                {filteredSecondments.map((sec) => {
                  const emp = employees.find((e) => String(e.id) === String(sec.employeeId));
                  const isSecActive = sec.status === 'ACTIVE';
                  const isPermTransfer = sec.status === 'TRANSFERRED' || sec.assignmentType === 'permanent_transfer';
                  const isExpired = sec.status === 'EXPIRED';
                  const isRecalled = sec.status === 'RECALLED';

                  // فحص اقتراب الانتهاء خلال 72 ساعة
                  const isExpiringWithin72h = isSecActive && sec.endDate && (
                    () => {
                      const diff = (new Date(sec.endDate) - new Date(todayStr)) / (1000 * 3600 * 24);
                      return diff >= 0 && diff <= 3;
                    }
                  )();

                  return (
                    <tr
                      key={sec.id}
                      style={{
                        borderBottom: '1px solid #f1f5f9',
                        transition: 'background 0.15s ease'
                      }}
                      onMouseEnter={(e) => e.currentTarget.style.background = '#f8fafc'}
                      onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}
                    >
                      {/* Employee Column */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <div style={{
                            width: '38px',
                            height: '38px',
                            borderRadius: '10px',
                            background: '#e0f2fe',
                            color: '#0369a1',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontWeight: '800',
                            fontSize: '14px',
                            flexShrink: 0
                          }}>
                            {(sec.employeeName || 'م').charAt(0)}
                          </div>
                          <div>
                            <div style={{ fontWeight: '800', color: '#0f172a', fontSize: '13.5px' }}>{sec.employeeName}</div>
                            <div style={{ fontSize: '11.5px', color: '#64748b' }}>
                              كود: <strong>{sec.employeeCode || emp?.code || '—'}</strong> {emp?.jobTitle ? `| ${emp.jobTitle}` : ''}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Path Column */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ color: '#475569', fontWeight: '600' }}>{sec.homeBranchName}</span>
                          <span style={{ color: '#0284c7' }}>➔</span>
                          <span style={{ fontWeight: '800', color: '#0284c7' }}>{sec.targetBranchName}</span>
                        </div>
                        {sec.reason && (
                          <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '3px' }}>
                            سبب: {sec.reason}
                          </div>
                        )}
                      </td>

                      {/* Period Column */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ color: '#1e293b', fontWeight: '700' }}>
                          {formatSecondmentPeriodText(sec)}
                        </div>
                        {isSecActive && sec.endDate && (
                          <div style={{
                            fontSize: '11px',
                            fontWeight: '700',
                            marginTop: '3px',
                            color: isExpiringWithin72h ? '#b45309' : '#059669',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            {isExpiringWithin72h && <span>⚠️</span>}
                            <span>متبقي: {Math.max(0, Math.ceil((new Date(sec.endDate) - new Date(todayStr)) / (1000 * 3600 * 24)))} يوم</span>
                          </div>
                        )}
                      </td>

                      {/* Schedule & Pay Column */}
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                          {sec.scheduleType === 'variable' ? (
                            <span style={{
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              border: '1px solid #bfdbfe',
                              padding: '2px 8px',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: '700'
                            }}>
                              ⏱️ ساعات فعلية
                            </span>
                          ) : (
                            <span style={{
                              background: '#f5f3ff',
                              color: '#6d28d9',
                              border: '1px solid #ddd6fe',
                              padding: '2px 8px',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: '700'
                            }}>
                              📅 جدول محدد
                            </span>
                          )}

                          {sec.hourlyRate > 0 ? (
                            <span style={{
                              background: '#ecfdf5',
                              color: '#047857',
                              border: '1px solid #a7f3d0',
                              padding: '2px 8px',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: '700'
                            }}>
                              💰 {sec.hourlyRate} ج.م/ساعة
                            </span>
                          ) : (
                            <span style={{
                              background: '#f8fafc',
                              color: '#64748b',
                              border: '1px solid #e2e8f0',
                              padding: '2px 8px',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: '600'
                            }}>
                              الأجر الأساسي
                            </span>
                          )}
                        </div>

                        {sec.secondmentAllowance > 0 && (
                          <div style={{ fontSize: '11.5px', color: '#059669', fontWeight: '700', marginTop: '4px' }}>
                            + بدل انتداب: {sec.secondmentAllowance} ج.م ({sec.allowanceType === 'monthly' ? 'شهري' : 'مقطوع'})
                          </div>
                        )}
                      </td>

                      {/* Status Column */}
                      <td style={{ padding: '14px 16px' }}>
                        {isSecActive && (
                          <span style={{
                            background: '#ecfdf5',
                            color: '#059669',
                            border: '1px solid #a7f3d0',
                            padding: '4px 10px',
                            borderRadius: '12px',
                            fontSize: '11.5px',
                            fontWeight: '800',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            <span>🟢</span>
                            <span>نشط</span>
                          </span>
                        )}
                        {isPermTransfer && (
                          <span style={{
                            background: sec.status === 'SCHEDULED' ? '#fffbeb' : '#faf5ff',
                            color: sec.status === 'SCHEDULED' ? '#b45309' : '#7e22ce',
                            border: sec.status === 'SCHEDULED' ? '1px solid #fde68a' : '1px solid #e9d5ff',
                            padding: '4px 10px',
                            borderRadius: '12px',
                            fontSize: '11.5px',
                            fontWeight: '800',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            <span>{sec.status === 'SCHEDULED' ? '⏳' : '🏢'}</span>
                            <span>{sec.status === 'SCHEDULED' ? `نقل مجدول (${sec.startDate})` : 'نقل دائم'}</span>
                          </span>
                        )}
                        {isExpired && (
                          <span style={{
                            background: '#f1f5f9',
                            color: '#64748b',
                            border: '1px solid #cbd5e1',
                            padding: '4px 10px',
                            borderRadius: '12px',
                            fontSize: '11.5px',
                            fontWeight: '700'
                          }}>
                            ⚪ منتهي المدة
                          </span>
                        )}
                        {isRecalled && (
                          <span style={{
                            background: '#fef2f2',
                            color: '#b91c1c',
                            border: '1px solid #fecaca',
                            padding: '4px 10px',
                            borderRadius: '12px',
                            fontSize: '11.5px',
                            fontWeight: '700'
                          }}>
                            🔴 تم الاستدعاء
                          </span>
                        )}
                      </td>

                      {/* Biometric Status */}
                      <td style={{ padding: '14px 16px' }}>
                        {sec.status === 'SCHEDULED' ? (
                          <span style={{ color: '#b45309', fontSize: '12px', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <span>⏳</span>
                            <span>مجدول للتنفيذ</span>
                          </span>
                        ) : isSecActive || isPermTransfer ? (
                          <span style={{ color: '#059669', fontSize: '12px', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <span>✓</span>
                            <span>فعال بالجهاز</span>
                          </span>
                        ) : (
                          <span style={{ color: '#94a3b8', fontSize: '12px', fontWeight: '600' }}>
                            معطل
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                        <div style={{ display: 'flex', gap: '5px', justifyContent: 'center', flexWrap: 'wrap' }}>
                          {/* Print Decision */}
                          <button
                            title="طباعة القرار الإداري الرسمي"
                            onClick={() => handlePrintDecision(sec)}
                            style={{
                              background: '#f1f5f9',
                              color: '#334155',
                              border: '1px solid #cbd5e1',
                              borderRadius: '6px',
                              padding: '6px 8px',
                              cursor: 'pointer',
                              fontSize: '12px'
                            }}
                          >
                            🖨️
                          </button>

                          {/* WhatsApp Decision Button */}
                          <button
                            title="إرسال القرار ومستند الـ PDF عبر الواتساب"
                            onClick={() => handleOpenWhatsAppModal(sec)}
                            style={{
                              background: '#ecfdf5',
                              color: '#059669',
                              border: '1px solid #a7f3d0',
                              borderRadius: '6px',
                              padding: '5px 8px',
                              cursor: 'pointer',
                              fontSize: '12px',
                              fontWeight: '700'
                            }}
                          >
                            📲 واتساب
                          </button>

                          {/* Edit Button */}
                          <button
                            title="تعديل بيانات الانتداب"
                            onClick={() => handleOpenEditModal(sec)}
                            style={{
                              background: '#f8fafc',
                              color: '#0284c7',
                              border: '1px solid #bae6fd',
                              borderRadius: '6px',
                              padding: '5px 8px',
                              cursor: 'pointer',
                              fontSize: '12px',
                              fontWeight: '600'
                            }}
                          >
                            ✏️ تعديل
                          </button>

                          {/* Schedule Edit Button */}
                          <button
                            title="تعديل جدول مواعيد ورديات الانتداب وأيام الراحة"
                            onClick={() => handleOpenScheduleEditModal(sec)}
                            style={{
                              background: '#eff6ff',
                              color: '#1d4ed8',
                              border: '1px solid #bfdbfe',
                              borderRadius: '6px',
                              padding: '5px 8px',
                              cursor: 'pointer',
                              fontSize: '12px',
                              fontWeight: '700'
                            }}
                          >
                            🗓️ جدول المواعيد
                          </button>

                          {isSecActive && (
                            <>
                              {/* Extend Button */}
                              <button
                                title="تمديد فترة الانتداب"
                                onClick={() => setExtendTargetSec(sec)}
                                style={{
                                  background: '#eff6ff',
                                  color: '#0284c7',
                                  border: '1px solid #bfdbfe',
                                  borderRadius: '6px',
                                  padding: '5px 8px',
                                  cursor: 'pointer',
                                  fontSize: '12px',
                                  fontWeight: '700'
                                }}
                              >
                                🔄 تمديد
                              </button>

                              {/* Transfer Permanent Button (Proposal 5: 1-Click Atomic Rollover & Handshake) */}
                              <button
                                title="نقل نهائي للفرع مع مراجعة الحساب وتصفية المستحقات ونقل البصمة"
                                onClick={() => handleOpenTransferModal(sec)}
                                style={{
                                  background: '#faf5ff',
                                  color: '#7e22ce',
                                  border: '1px solid #e9d5ff',
                                  borderRadius: '6px',
                                  padding: '5px 8px',
                                  cursor: 'pointer',
                                  fontSize: '12px',
                                  fontWeight: '700'
                                }}
                              >
                                🚀 نقل نهائي وتصفية
                              </button>

                              {/* Recall Button */}
                              <button
                                title="استدعاء فوري وإنهاء الانتداب مع إيقاف البصمة بالجهاز"
                                onClick={() => setRecallTargetSec(sec)}
                                style={{
                                  background: '#fef2f2',
                                  color: '#dc2626',
                                  border: '1px solid #fecaca',
                                  borderRadius: '6px',
                                  padding: '5px 8px',
                                  cursor: 'pointer',
                                  fontSize: '12px',
                                  fontWeight: '700'
                                }}
                              >
                                🛑 إنهاء
                              </button>
                            </>
                          )}

                          {/* Delete Button (Owner Protected) */}
                          <button
                            title="حذف سجل الانتداب وسحب البصمة"
                            onClick={() => {
                              if (executeWithOwnerGuard) {
                                executeWithOwnerGuard(() => setDeleteTargetSec(sec));
                              } else {
                                setDeleteTargetSec(sec);
                              }
                            }}
                            style={{
                              background: '#f8fafc',
                              color: '#94a3b8',
                              border: '1px solid #e2e8f0',
                              borderRadius: '6px',
                              padding: '5px 8px',
                              cursor: 'pointer',
                              fontSize: '12px'
                            }}
                          >
                            🗑️
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
        </>
      ) : (
        /* ── Inter-Branch Cost Ledger & Clearing House (Proposal 3) ── */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Clearing Filters & Actions */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '15px',
            background: '#ffffff',
            padding: '16px 22px',
            borderRadius: '14px',
            border: '1px solid #cbd5e1',
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.03)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <label style={{ fontSize: '13px', fontWeight: '700', color: '#334155' }}>
                  📅 شهر المقاصة:
                </label>
                <input
                  type="month"
                  value={clearingMonth}
                  onChange={(e) => setClearingMonth(e.target.value)}
                  style={{
                    background: '#ffffff',
                    color: '#0f172a',
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '7px 12px',
                    fontSize: '13px',
                    fontWeight: '700',
                    outline: 'none'
                  }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <label style={{ fontSize: '13px', fontWeight: '700', color: '#334155' }}>
                  🏢 تصفية حسب الفرع:
                </label>
                <select
                  value={clearingBranchFilter}
                  onChange={(e) => setClearingBranchFilter(e.target.value)}
                  style={{
                    background: '#ffffff',
                    color: '#0f172a',
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '7px 12px',
                    fontSize: '13px',
                    fontWeight: '600',
                    outline: 'none',
                    cursor: 'pointer'
                  }}
                >
                  <option value="">جميع الفروع (كافة المسارات)</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Clearing KPI Badges */}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{
                background: '#f0fdf4',
                border: '1px solid #86efac',
                padding: '6px 14px',
                borderRadius: '10px',
                fontSize: '13px',
                color: '#166534',
                fontWeight: '700'
              }}>
                ⏱️ إجمالي الساعات: <strong>{clearingData.grandTotalHours} ساعة</strong>
              </div>
              <div style={{
                background: '#ecfdf5',
                border: '1px solid #6ee7b7',
                padding: '6px 14px',
                borderRadius: '10px',
                fontSize: '13px',
                color: '#065f46',
                fontWeight: '800'
              }}>
                💰 إجمالي مبالغ المقاصة: <strong>{fmt(clearingData.grandTotalClearing)} ج.م</strong>
              </div>
            </div>
          </div>

          {/* Clearing Pairs List */}
          {clearingData.pairs.length === 0 ? (
            <div style={{
              textAlign: 'center',
              padding: '60px 20px',
              background: '#ffffff',
              borderRadius: '16px',
              border: '1px dashed #cbd5e1',
              color: '#64748b'
            }}>
              <span style={{ fontSize: '42px', display: 'block', marginBottom: '12px' }}>📊</span>
              <h3 style={{ margin: '0 0 6px', color: '#1e293b', fontSize: '17px', fontWeight: '800' }}>
                لا توجد ساعات عمل أو انتدابات مسجلة بين الفروع لشهر ({clearingMonth})
              </h3>
              <p style={{ margin: 0, fontSize: '13px' }}>
                تأكد من وجود شفتات مسجلة وموثقة للموظفين المنتدبين في الفرع المستضيف خلال هذا الشهر.
              </p>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '20px' }}>
              {clearingData.pairs.map((pair) => (
                <div
                  key={pair.pairKey}
                  style={{
                    background: '#ffffff',
                    borderRadius: '16px',
                    border: '1px solid #e2e8f0',
                    boxShadow: '0 4px 16px -2px rgba(0, 0, 0, 0.04)',
                    overflow: 'hidden'
                  }}
                >
                  {/* Pair Header Banner */}
                  <div style={{
                    padding: '16px 22px',
                    background: 'linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%)',
                    borderBottom: '1px solid #e2e8f0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '12px'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <span style={{ fontSize: '22px' }}>🔄</span>
                      <div>
                        <div style={{ fontSize: '15px', fontWeight: '800', color: '#0f172a' }}>
                          مسار المقاصة: <span style={{ color: '#0369a1' }}>{pair.homeBranchName}</span> (الفرع المعير) ➔ <span style={{ color: '#0f766e' }}>{pair.targetBranchName}</span> (الفرع المستضيف المدين)
                        </div>
                        <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                          عدد الموظفين: <strong>{pair.employees.length}</strong> | إجمالي الشفتات: <strong>{pair.shiftsCount}</strong> | الساعات: <strong>{pair.totalHours} ساعة</strong>
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <div style={{
                        background: '#ffffff',
                        border: '1.5px solid #0f766e',
                        padding: '6px 14px',
                        borderRadius: '10px',
                        fontSize: '13.5px',
                        color: '#0f766e',
                        fontWeight: '800'
                      }}>
                        صافي المطالبة: {fmt(pair.netClearingAmount)} ج.م
                      </div>

                      <button
                        type="button"
                        onClick={() => handlePrintClearingSlip(pair)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '6px',
                          background: '#0f766e',
                          color: '#ffffff',
                          border: 'none',
                          padding: '8px 16px',
                          borderRadius: '8px',
                          fontSize: '12.5px',
                          fontWeight: '700',
                          cursor: 'pointer',
                          boxShadow: '0 2px 8px rgba(15, 118, 110, 0.25)'
                        }}
                      >
                        <span>🖨️</span>
                        <span>طباعة سند المقاصة والتسوية A4</span>
                      </button>
                    </div>
                  </div>

                  {/* Employees Table in this Pair */}
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px', textAlign: 'right' }}>
                      <thead>
                        <tr style={{ background: '#f8fafc', color: '#475569', borderBottom: '1px solid #e2e8f0' }}>
                          <th style={{ padding: '10px 16px', fontWeight: '700' }}>الموظف المنتدب</th>
                          <th style={{ padding: '10px 16px', fontWeight: '700' }}>كود الموظف</th>
                          <th style={{ padding: '10px 16px', fontWeight: '700' }}>الشفتات الفعلية</th>
                          <th style={{ padding: '10px 16px', fontWeight: '700' }}>الساعات المنفذة</th>
                          <th style={{ padding: '10px 16px', fontWeight: '700' }}>أجر الساعة الفعلي (/26)</th>
                          <th style={{ padding: '10px 16px', fontWeight: '700' }}>الأجر الأساسي</th>
                          <th style={{ padding: '10px 16px', fontWeight: '700' }}>بدل الانتداب</th>
                          <th style={{ padding: '10px 16px', fontWeight: '700' }}>صافي المستحق</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pair.employees.map((empItem, idx) => (
                          <tr
                            key={empItem.employeeId || idx}
                            style={{ borderBottom: '1px solid #f1f5f9' }}
                          >
                            <td style={{ padding: '10px 16px', fontWeight: '700', color: '#0f172a' }}>
                              {empItem.employeeName}
                            </td>
                            <td style={{ padding: '10px 16px', color: '#64748b' }}>
                              {empItem.employeeCode || '—'}
                            </td>
                            <td style={{ padding: '10px 16px', color: '#334155' }}>
                              {empItem.shiftsCount} شفت
                            </td>
                            <td style={{ padding: '10px 16px', fontWeight: '700', color: '#0284c7' }}>
                              {empItem.hours} ساعة
                            </td>
                            <td style={{ padding: '10px 16px', color: '#0f766e', fontWeight: '600' }}>
                              {fmt(empItem.hourlyRate)} ج.م/س
                            </td>
                            <td style={{ padding: '10px 16px', color: '#334155' }}>
                              {fmt(empItem.baseEarnings)} ج.م
                            </td>
                            <td style={{ padding: '10px 16px', color: empItem.allowance > 0 ? '#059669' : '#94a3b8' }}>
                              {empItem.allowance > 0 ? `+${fmt(empItem.allowance)} ج.م` : '—'}
                            </td>
                            <td style={{ padding: '10px 16px', fontWeight: '800', color: '#065f46' }}>
                              {fmt(empItem.netPay)} ج.م
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Modal: Create / Edit Secondment (Pure Light 100%) ── */}
      {isCreateModalOpen && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.5)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '680px',
            maxHeight: '90vh',
            overflowY: 'auto',
            padding: '26px',
            boxShadow: '0 20px 40px -4px rgba(0, 0, 0, 0.15)',
            color: '#0f172a'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', borderBottom: '1px solid #f1f5f9', paddingBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>🔀</span>
                <h2 style={{ margin: 0, fontSize: '18px', fontWeight: '800', color: '#0f172a' }}>
                  {editingSecondment ? 'تعديل قرار الانتداب' : (formData.assignmentType === 'permanent_transfer' ? 'قرار نقل موظف نهائي' : 'قرار انتداب موظف لفرع آخر')}
                </h2>
              </div>
              <button
                onClick={() => setIsCreateModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: '#64748b', fontSize: '22px', cursor: 'pointer' }}
              >✕</button>
            </div>

            <form onSubmit={handleCreateOrUpdateSubmit}>
              {/* Type Selector (Tabs) */}
              <div style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr 1fr',
                gap: '8px',
                background: '#f1f5f9',
                padding: '5px',
                borderRadius: '10px',
                marginBottom: '20px'
              }}>
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, assignmentType: 'temporary' })}
                  style={{
                    background: formData.assignmentType === 'temporary' ? '#0284c7' : 'transparent',
                    color: formData.assignmentType === 'temporary' ? '#fff' : '#475569',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '9px',
                    fontSize: '12.5px',
                    fontWeight: '700',
                    cursor: 'pointer'
                  }}
                >
                  ⏱️ انتداب محدد المدة
                </button>
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, assignmentType: 'open_ended', endDate: '' })}
                  style={{
                    background: formData.assignmentType === 'open_ended' ? '#0284c7' : 'transparent',
                    color: formData.assignmentType === 'open_ended' ? '#fff' : '#475569',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '9px',
                    fontSize: '12.5px',
                    fontWeight: '700',
                    cursor: 'pointer'
                  }}
                >
                  ♾️ انتداب مفتوح المدة
                </button>
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, assignmentType: 'permanent_transfer', endDate: '', secondmentAllowance: '' })}
                  style={{
                    background: formData.assignmentType === 'permanent_transfer' ? '#7e22ce' : 'transparent',
                    color: formData.assignmentType === 'permanent_transfer' ? '#fff' : '#475569',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '9px',
                    fontSize: '12.5px',
                    fontWeight: '700',
                    cursor: 'pointer'
                  }}
                >
                  🏢 نقل دائم ونهائي
                </button>
              </div>

              {/* Employee & Target Branch Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px', marginBottom: '15px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    الموظف المراد انتدابه / نقله *
                  </label>
                  <select
                    value={formData.employeeId}
                    disabled={!!editingSecondment}
                    onChange={(e) => {
                      const empId = e.target.value;
                      const selectedEmp = employees.find((x) => String(x.id) === String(empId));
                      const shouldResetTarget = selectedEmp && String(selectedEmp.branchId) === String(formData.targetBranchId);
                      setFormData({
                        ...formData,
                        employeeId: empId,
                        targetBranchId: shouldResetTarget ? '' : formData.targetBranchId
                      });
                    }}
                    required
                    style={{
                      width: '100%',
                      background: editingSecondment ? '#f1f5f9' : '#ffffff',
                      color: '#0f172a',
                      border: '1px solid #cbd5e1',
                      borderRadius: '8px',
                      padding: '9px 12px',
                      fontSize: '13px',
                      outline: 'none',
                      cursor: editingSecondment ? 'not-allowed' : 'pointer'
                    }}
                  >
                    <option value="">-- اختر الموظف --</option>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name} (كود: {e.code || '—'}) - فرع: {resolveEmpBranchName(e)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    {formData.assignmentType === 'permanent_transfer' ? 'الفرع المنقول إليه (الجديد) *' : 'الفرع المنتدب إليه (المُستضيف) *'}
                  </label>
                  <select
                    value={formData.targetBranchId}
                    onChange={(e) => setFormData({ ...formData, targetBranchId: e.target.value })}
                    required
                    style={{
                      width: '100%',
                      background: '#ffffff',
                      color: '#0f172a',
                      border: '1px solid #cbd5e1',
                      borderRadius: '8px',
                      padding: '9px 12px',
                      fontSize: '13px',
                      outline: 'none',
                      cursor: 'pointer'
                    }}
                  >
                    <option value="">-- اختر الفرع --</option>
                    {(branches || [])
                      .filter((b) => {
                        const selectedEmp = employees.find((x) => String(x.id) === String(formData.employeeId));
                        if (!selectedEmp) return true;
                        return String(b.id) !== String(selectedEmp.branchId);
                      })
                      .map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                  </select>
                </div>
              </div>

              {/* Dates Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: formData.assignmentType === 'temporary' ? '1fr 1fr' : '1fr', gap: '15px', marginBottom: '15px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', color: formData.assignmentType === 'permanent_transfer' ? '#7e22ce' : '#334155', marginBottom: '6px' }}>
                    {formData.assignmentType === 'permanent_transfer' ? '📅 تاريخ نفاذ النقل الرسمي والمكاني *' : 'تاريخ بدء الانتداب / النقل *'}
                  </label>
                  <input
                    type="date"
                    value={formData.startDate}
                    onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
                    required
                    style={{
                      width: '100%',
                      background: '#ffffff',
                      color: '#0f172a',
                      border: formData.assignmentType === 'permanent_transfer' ? '1px solid #c084fc' : '1px solid #cbd5e1',
                      borderRadius: '8px',
                      padding: '9px 12px',
                      fontSize: '13px',
                      outline: 'none',
                      boxSizing: 'border-box'
                    }}
                  />
                  {formData.assignmentType === 'permanent_transfer' && formData.startDate && formData.startDate > todayStr && (
                    <div style={{ fontSize: '11px', color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '5px 8px', marginTop: '6px' }}>
                      ⏳ <strong>قرار نقل مجدول:</strong> سيبقى الموظف على فرعه الحالي حتى حلول تاريخ ({formData.startDate})، حيث سينفذ النظام النقل التلقائي وتوجيه البصمة لجهاز الفرع الجديد.
                    </div>
                  )}
                </div>

                {formData.assignmentType === 'temporary' && (
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                      تاريخ انتهاء الانتداب *
                    </label>
                    <input
                      type="date"
                      value={formData.endDate}
                      min={formData.startDate}
                      onChange={(e) => setFormData({ ...formData, endDate: e.target.value })}
                      required
                      style={{
                        width: '100%',
                        background: '#ffffff',
                        color: '#0f172a',
                        border: '1px solid #cbd5e1',
                        borderRadius: '8px',
                        padding: '9px 12px',
                        fontSize: '13px',
                        outline: 'none',
                        boxSizing: 'border-box'
                      }}
                    />
                  </div>
                )}
              </div>

              {/* Schedule Type Selection */}
              {formData.assignmentType !== 'permanent_transfer' && (
                <div style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: '12px',
                  padding: '16px',
                  marginBottom: '16px'
                }}>
                  <div style={{ fontSize: '13px', fontWeight: '800', color: '#0369a1', marginBottom: '10px' }}>
                    ⚙️ سياسة الجداول والورديات بالفرع المنتدب إليه:
                  </div>

                  <div style={{ display: 'flex', gap: '20px', marginBottom: '12px', flexWrap: 'wrap' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', color: '#1e293b' }}>
                      <input
                        type="radio"
                        name="scheduleType"
                        value="variable"
                        checked={formData.scheduleType === 'variable'}
                        onChange={() => setFormData({ ...formData, scheduleType: 'variable' })}
                      />
                      <span><strong>بدون جدول (مواعيد متغيرة):</strong> حساب الراتب بالساعات الفعلية المنفذة</span>
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', color: '#1e293b' }}>
                      <input
                        type="radio"
                        name="scheduleType"
                        value="fixed"
                        checked={formData.scheduleType === 'fixed'}
                        onChange={() => setFormData({ ...formData, scheduleType: 'fixed' })}
                      />
                      <span><strong>جدول ورديات محدد:</strong> إلزام بمواعيد شفت محددة</span>
                    </label>
                  </div>

                  {formData.scheduleType === 'fixed' && (
                    <div style={{ paddingTop: '12px', borderTop: '1px dashed #cbd5e1' }}>
                      {/* Mode Toggle */}
                      <div style={{ display: 'flex', gap: '10px', marginBottom: '14px' }}>
                        <button
                          type="button"
                          onClick={() => setFormData({ ...formData, scheduleMode: 'quick' })}
                          style={{
                            flex: 1,
                            padding: '6px 12px',
                            borderRadius: '6px',
                            border: formData.scheduleMode === 'quick' ? '2px solid #0284c7' : '1px solid #cbd5e1',
                            background: formData.scheduleMode === 'quick' ? '#f0f9ff' : '#ffffff',
                            color: formData.scheduleMode === 'quick' ? '#0369a1' : '#64748b',
                            fontWeight: '700',
                            fontSize: '12px',
                            cursor: 'pointer'
                          }}
                        >
                          ⚡ وردية موحدة وأيام راحة
                        </button>
                        <button
                          type="button"
                          onClick={() => setFormData({ ...formData, scheduleMode: 'detailed' })}
                          style={{
                            flex: 1,
                            padding: '6px 12px',
                            borderRadius: '6px',
                            border: formData.scheduleMode === 'detailed' ? '2px solid #0284c7' : '1px solid #cbd5e1',
                            background: formData.scheduleMode === 'detailed' ? '#f0f9ff' : '#ffffff',
                            color: formData.scheduleMode === 'detailed' ? '#0369a1' : '#64748b',
                            fontWeight: '700',
                            fontSize: '12px',
                            cursor: 'pointer'
                          }}
                        >
                          🗓️ جدول أسبوعي تفصيلي (7 أيام)
                        </button>
                      </div>

                      {formData.scheduleMode === 'quick' ? (
                        <>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', marginBottom: '12px' }}>
                            <div>
                              <label style={{ fontSize: '11.5px', color: '#64748b', display: 'block', marginBottom: '4px' }}>وقت بدء الوردية</label>
                              <input
                                type="time"
                                value={formData.shiftStart}
                                onChange={(e) => {
                                  const newStart = e.target.value;
                                  const durationMins = calcRawDurationMinutes(newStart, formData.shiftEnd);
                                  const computedHours = durationMins > 0 ? Math.round((durationMins / 60) * 100) / 100 : formData.shiftHours;
                                  setFormData({ ...formData, shiftStart: newStart, shiftHours: computedHours });
                                }}
                                style={{ width: '100%', background: '#ffffff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px 8px', fontSize: '12px' }}
                              />
                            </div>
                            <div>
                              <label style={{ fontSize: '11.5px', color: '#64748b', display: 'block', marginBottom: '4px' }}>وقت انتهاء الوردية</label>
                              <input
                                type="time"
                                value={formData.shiftEnd}
                                onChange={(e) => {
                                  const newEnd = e.target.value;
                                  const durationMins = calcRawDurationMinutes(formData.shiftStart, newEnd);
                                  const computedHours = durationMins > 0 ? Math.round((durationMins / 60) * 100) / 100 : formData.shiftHours;
                                  setFormData({ ...formData, shiftEnd: newEnd, shiftHours: computedHours });
                                }}
                                style={{ width: '100%', background: '#ffffff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px 8px', fontSize: '12px' }}
                              />
                            </div>
                            <div>
                              <label style={{ fontSize: '11.5px', color: '#64748b', display: 'block', marginBottom: '4px' }}>ساعات العمل (تلقائي)</label>
                              <input
                                type="number"
                                step="0.5"
                                value={formData.shiftHours}
                                onChange={(e) => setFormData({ ...formData, shiftHours: e.target.value })}
                                style={{ width: '100%', background: '#f8fafc', color: '#0284c7', fontWeight: 'bold', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '6px 8px', fontSize: '12px' }}
                              />
                            </div>
                          </div>

                          <div>
                            <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '6px' }}>أيام الراحة الأسبوعية (OFF):</label>
                            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                              {WEEKDAYS.map((day) => {
                                const isChecked = (formData.restDays || []).includes(day);
                                return (
                                  <label key={day} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: isChecked ? '#b45309' : '#334155', background: isChecked ? '#fef3c7' : '#fff', padding: '4px 8px', borderRadius: '6px', border: isChecked ? '1px solid #fcd34d' : '1px solid #e2e8f0', cursor: 'pointer' }}>
                                    <input
                                      type="checkbox"
                                      checked={isChecked}
                                      onChange={(e) => {
                                        const cur = new Set(formData.restDays || []);
                                        if (e.target.checked) cur.add(day);
                                        else cur.delete(day);
                                        setFormData({ ...formData, restDays: Array.from(cur) });
                                      }}
                                    />
                                    <span>{day}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        </>
                      ) : (
                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                            <span style={{ fontSize: '12px', fontWeight: '700', color: '#475569' }}>مواعيد كل يوم من أيام الأسبوع:</span>
                            <button
                              type="button"
                              onClick={() => {
                                const sat = formData.weeklySchedule?.['السبت'] || { start: formData.shiftStart, end: formData.shiftEnd, hours: formData.shiftHours, isOff: false };
                                const updated = { ...(formData.weeklySchedule || {}) };
                                WEEKDAYS.forEach((d) => {
                                  if (d !== 'الجمعة') {
                                    updated[d] = { ...sat, isOff: false };
                                  }
                                });
                                setFormData({ ...formData, weeklySchedule: updated });
                              }}
                              style={{ background: '#f0fdf4', color: '#16a34a', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '3px 8px', fontSize: '11px', fontWeight: '700', cursor: 'pointer' }}
                            >
                              ⚡ نسخ موعد السبت لباقي أيام العمل
                            </button>
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '200px', overflowY: 'auto', paddingRight: '4px' }}>
                            {WEEKDAYS.map((day) => {
                              const dConfig = formData.weeklySchedule?.[day] || { start: '09:00', end: '17:00', hours: 8, isOff: day === 'الجمعة' };
                              return (
                                <div key={day} style={{ display: 'grid', gridTemplateColumns: '70px 75px 1fr 1fr 60px', gap: '8px', alignItems: 'center', background: dConfig.isOff ? '#f8fafc' : '#ffffff', padding: '6px 10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                                  <span style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>{day}</span>
                                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: dConfig.isOff ? '#b45309' : '#64748b', cursor: 'pointer' }}>
                                    <input
                                      type="checkbox"
                                      checked={!!dConfig.isOff}
                                      onChange={(e) => {
                                        const updated = { ...(formData.weeklySchedule || {}) };
                                        updated[day] = { ...dConfig, isOff: e.target.checked };
                                        setFormData({ ...formData, weeklySchedule: updated });
                                      }}
                                    />
                                    <span>راحة</span>
                                  </label>
                                  <input
                                    type="time"
                                    disabled={dConfig.isOff}
                                    value={dConfig.start || '09:00'}
                                    onChange={(e) => {
                                      const newStart = e.target.value;
                                      const durMins = calcRawDurationMinutes(newStart, dConfig.end || '17:00');
                                      const computedH = durMins > 0 ? Math.round((durMins / 60) * 100) / 100 : (dConfig.hours || 8);
                                      const updated = { ...(formData.weeklySchedule || {}) };
                                      updated[day] = { ...dConfig, start: newStart, hours: computedH };
                                      setFormData({ ...formData, weeklySchedule: updated });
                                    }}
                                    style={{ fontSize: '11px', padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: '4px', opacity: dConfig.isOff ? 0.4 : 1 }}
                                  />
                                  <input
                                    type="time"
                                    disabled={dConfig.isOff}
                                    value={dConfig.end || '17:00'}
                                    onChange={(e) => {
                                      const newEnd = e.target.value;
                                      const durMins = calcRawDurationMinutes(dConfig.start || '09:00', newEnd);
                                      const computedH = durMins > 0 ? Math.round((durMins / 60) * 100) / 100 : (dConfig.hours || 8);
                                      const updated = { ...(formData.weeklySchedule || {}) };
                                      updated[day] = { ...dConfig, end: newEnd, hours: computedH };
                                      setFormData({ ...formData, weeklySchedule: updated });
                                    }}
                                    style={{ fontSize: '11px', padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: '4px', opacity: dConfig.isOff ? 0.4 : 1 }}
                                  />
                                  <input
                                    type="number"
                                    step="0.5"
                                    disabled={dConfig.isOff}
                                    value={dConfig.hours !== undefined ? dConfig.hours : 8}
                                    placeholder="ساعات"
                                    onChange={(e) => {
                                      const updated = { ...(formData.weeklySchedule || {}) };
                                      updated[day] = { ...dConfig, hours: e.target.value };
                                      setFormData({ ...formData, weeklySchedule: updated });
                                    }}
                                    style={{ fontSize: '11px', padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: '4px', opacity: dConfig.isOff ? 0.4 : 1, width: '100%', boxSizing: 'border-box' }}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* تنبيه تضارب مواعيد العمل مع الفرع الأساسي إن وجد */}
                      {formData.scheduleType === 'fixed' && scheduleConflicts.hasConflict && (
                        <div style={{
                          marginTop: '12px',
                          background: '#fffbeb',
                          border: '1px solid #fde68a',
                          borderRadius: '10px',
                          padding: '12px 14px',
                          boxShadow: '0 2px 6px rgba(245, 158, 11, 0.08)'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#b45309', fontWeight: '800', fontSize: '13px', marginBottom: '6px' }}>
                            <span style={{ fontSize: '16px' }}>⚠️</span>
                            <span>تنبيه: تم رصد تضارب في مواعيد العمل مع الفرع الأساسي ({scheduleConflicts.conflictCount} تداخل)</span>
                          </div>
                          <p style={{ margin: '0 0 8px', fontSize: '12px', color: '#92400e', lineHeight: '1.5' }}>
                            يوجد تداخل زمني بين مواعيد عمل الموظف بفرعه الأساسي ({scheduleConflicts.conflicts[0]?.homeBranchName}) ومواعيد الانتداب المقترحة:
                          </p>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', maxHeight: '110px', overflowY: 'auto', marginBottom: '10px' }}>
                            {scheduleConflicts.conflicts.map((c, idx) => (
                              <div key={idx} style={{ fontSize: '11.5px', background: '#fef3c7', padding: '5px 8px', borderRadius: '6px', color: '#78350f', border: '1px solid #fcd34d' }}>
                                <strong>• {c.dayOrDate}:</strong> دوام الفرع الأساسي ({c.homeShift.start} ➔ {c.homeShift.end}) ⚡ دوام الانتداب ({c.targetShift.start} ➔ {c.targetShift.end})
                              </div>
                            ))}
                          </div>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#0f172a', fontWeight: '700', cursor: 'pointer', background: '#ffffff', padding: '6px 10px', borderRadius: '6px', border: '1px solid #fde68a' }}>
                            <input
                              type="checkbox"
                              checked={allowConflictOverride}
                              onChange={(e) => setAllowConflictOverride(e.target.checked)}
                            />
                            <span>أؤكد وجود تداخل في المواعيد وأوافق على الدوام التبادلي / الاستثناء الإداري للموظف</span>
                          </label>
                        </div>
                      )}

                      <div style={{ marginTop: '10px', fontSize: '11.5px', color: '#0369a1', background: '#e0f2fe', padding: '6px 10px', borderRadius: '6px', border: '1px solid #bae6fd' }}>
                        ⚖️ <strong>لائحة التأخيرات:</strong> سيتم احتساب التأخيرات والانصراف المبكر على الموظف طوال فترة الانتداب بدقة وفقاً لهذا الجدول المعتمد.
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Financial & Hourly Rate Selection (الابتكار المطلوب بدقة وفق معيار الصيدليات) */}
              <div style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '12px',
                padding: '16px',
                marginBottom: '16px'
              }}>
                <div style={{ fontSize: '13px', fontWeight: '800', color: '#0f172a', marginBottom: '10px' }}>
                  💰 سياسة الأجور وسعر الساعة بالفرع المنتدب إليه (نظام أجور الصيدليات):
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px', marginBottom: '12px' }}>
                  <label style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '10px',
                    padding: '12px',
                    borderRadius: '8px',
                    border: formData.rateMode === 'default' ? '2px solid #0284c7' : '1px solid #e2e8f0',
                    background: formData.rateMode === 'default' ? '#f0f9ff' : '#ffffff',
                    cursor: 'pointer'
                  }}>
                    <input
                      type="radio"
                      name="rateMode"
                      value="default"
                      checked={formData.rateMode === 'default'}
                      onChange={() => setFormData({ ...formData, rateMode: 'default' })}
                      style={{ marginTop: '3px' }}
                    />
                    <div>
                      <strong style={{ fontSize: '13px', color: '#0f172a', display: 'block' }}>البقاء على أجر الساعة الحالي</strong>
                      <span style={{ fontSize: '12px', color: '#0369a1', fontWeight: '700' }}>
                        الأجر المحسوب: {calculatedEmpBaseRate} ج.م / ساعة
                      </span>
                    </div>
                  </label>

                  <label style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '10px',
                    padding: '12px',
                    borderRadius: '8px',
                    border: formData.rateMode === 'custom' ? '2px solid #0284c7' : '1px solid #e2e8f0',
                    background: formData.rateMode === 'custom' ? '#f0f9ff' : '#ffffff',
                    cursor: 'pointer'
                  }}>
                    <input
                      type="radio"
                      name="rateMode"
                      value="custom"
                      checked={formData.rateMode === 'custom'}
                      onChange={() => setFormData({ ...formData, rateMode: 'custom' })}
                      style={{ marginTop: '3px' }}
                    />
                    <div style={{ width: '100%' }}>
                      <strong style={{ fontSize: '13px', color: '#0f172a', display: 'block', marginBottom: '4px' }}>تحديد سعر ساعة خاص بالفرع</strong>
                      {formData.rateMode === 'custom' ? (
                        <div>
                          <label style={{ fontSize: '11px', color: '#64748b', display: 'block', marginBottom: '2px' }}>
                            سعر الساعة الشهري المعتمد بالفرع (ج.م) [معيار الصيدليات]:
                          </label>
                          <input
                            type="number"
                            step="10"
                            placeholder="مثال: 600 أو 650 ج.م"
                            value={formData.hourlyRate}
                            onChange={(e) => setFormData({ ...formData, hourlyRate: e.target.value })}
                            required={formData.rateMode === 'custom'}
                            style={{
                              width: '100%',
                              background: '#ffffff',
                              color: '#0f172a',
                              border: '1px solid #0284c7',
                              borderRadius: '6px',
                              padding: '6px 10px',
                              fontSize: '12.5px',
                              boxSizing: 'border-box'
                            }}
                          />
                        </div>
                      ) : (
                        <span style={{ fontSize: '11.5px', color: '#64748b' }}>إدخال سعر ساعة مخصص (معيار الصيدليات)</span>
                      )}
                    </div>
                  </label>
                </div>

                {/* محاكاة الأجر القياسي التفاعلية لمعيار الصيدليات */}
                {formData.rateMode === 'custom' && wageSimulation && (
                  <div style={{
                    background: '#eff6ff',
                    border: '1px solid #bfdbfe',
                    borderRadius: '8px',
                    padding: '10px 14px',
                    marginBottom: '12px',
                    fontSize: '12px',
                    color: '#1e40af'
                  }}>
                    <div style={{ fontWeight: '800', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>📊</span>
                      <span>تطبيق معادلة نظام الأجور المعتمدة بالصيدليات:</span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '8px' }}>
                      <div style={{ background: '#ffffff', padding: '6px 8px', borderRadius: '6px', border: '1px solid #dbeafe' }}>
                        <div style={{ color: '#64748b', fontSize: '11px' }}>سعر الساعة الشهري:</div>
                        <div style={{ fontWeight: '800', color: '#0369a1' }}>{wageSimulation.inputRate} ج.م</div>
                      </div>
                      <div style={{ background: '#ffffff', padding: '6px 8px', borderRadius: '6px', border: '1px solid #dbeafe' }}>
                        <div style={{ color: '#64748b', fontSize: '11px' }}>الراتب الشهري المقابل:</div>
                        <div style={{ fontWeight: '800', color: '#0f172a' }}>{fmt(wageSimulation.monthlySalary)} ج.م</div>
                      </div>
                      <div style={{ background: '#ffffff', padding: '6px 8px', borderRadius: '6px', border: '1px solid #dbeafe' }}>
                        <div style={{ color: '#64748b', fontSize: '11px' }}>أجر اليوم (26 يوم):</div>
                        <div style={{ fontWeight: '800', color: '#0f172a' }}>{fmt(wageSimulation.dailyRate)} ج.م</div>
                      </div>
                      <div style={{ background: '#ecfdf5', padding: '6px 8px', borderRadius: '6px', border: '1px solid #a7f3d0' }}>
                        <div style={{ color: '#065f46', fontSize: '11px' }}>أجر الساعة الفعلي بالمسير:</div>
                        <div style={{ fontWeight: '800', color: '#059669' }}>{fmt(wageSimulation.effectiveHourlyRate)} ج.م/ساعة</div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Secondment Allowance (مخفي تماماً عند النقل الدائم) */}
                {formData.assignmentType !== 'permanent_transfer' ? (
                  <div>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: '700', color: '#334155', marginBottom: '5px' }}>
                      بدل انتداب إضافي (ج.م) [اختياري]:
                    </label>
                    <input
                      type="number"
                      placeholder="0.00"
                      value={formData.secondmentAllowance}
                      onChange={(e) => setFormData({ ...formData, secondmentAllowance: e.target.value })}
                      style={{
                        width: '100%',
                        background: '#ffffff',
                        color: '#0f172a',
                        border: '1px solid #cbd5e1',
                        borderRadius: '8px',
                        padding: '8px 12px',
                        fontSize: '13px',
                        outline: 'none',
                        boxSizing: 'border-box'
                      }}
                    />
                  </div>
                ) : (
                  <div style={{
                    background: '#faf5ff',
                    border: '1px solid #e9d5ff',
                    borderRadius: '8px',
                    padding: '12px',
                    marginTop: '4px'
                  }}>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: '700', color: '#7e22ce', marginBottom: '5px' }}>
                      🤝 فترة تسليم العهدة والعمل المشتركة (Handover Window):
                    </label>
                    <select
                      value={formData.handoverWindowHours ?? 0}
                      onChange={(e) => setFormData({ ...formData, handoverWindowHours: parseInt(e.target.value) || 0 })}
                      style={{
                        width: '100%',
                        background: '#ffffff',
                        color: '#0f172a',
                        border: '1px solid #c084fc',
                        borderRadius: '6px',
                        padding: '7px 10px',
                        fontSize: '12.5px',
                        outline: 'none'
                      }}
                    >
                      <option value={0}>⚡ إيقاف فوري بالفرع السابق ونقل تام لجهاز الفرع الجديد</option>
                      <option value={24}>⏳ سماح 24 ساعة (بصمة مشتركة لتسليم العهدة قبل الإيقاف)</option>
                      <option value={48}>⏳ سماح 48 ساعة (يومين لتسليم الأعمال والتسوية)</option>
                    </select>
                    <div style={{ fontSize: '11px', color: '#6b21a8', marginTop: '4px' }}>
                      تتيح للموظف إثبات البصمة بالفرعين معاً خلال فترة التسليم قبل إلغاء التفعيل التلقائي من الفرع السابق.
                    </div>
                  </div>
                )}
              </div>

              {/* Reason & Notes */}
              <div style={{ marginBottom: '15px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                  سبب الانتداب / النقل:
                </label>
                <input
                  type="text"
                  placeholder="مثال: سد عجز صيدلي، افتتاح فرع، تغطية إجازات سنوية..."
                  value={formData.reason}
                  onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
                  style={{
                    width: '100%',
                    background: '#ffffff',
                    color: '#0f172a',
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '9px 12px',
                    fontSize: '13px',
                    outline: 'none',
                    boxSizing: 'border-box'
                  }}
                />
              </div>

              {/* Biometric Push Toggle */}
              <div style={{
                background: '#ecfdf5',
                border: '1px solid #a7f3d0',
                borderRadius: '10px',
                padding: '12px 14px',
                marginBottom: '22px',
                display: 'flex',
                alignItems: 'center',
                gap: '10px'
              }}>
                <input
                  type="checkbox"
                  id="biometricToggle"
                  checked={formData.autoDispatchBiometrics}
                  onChange={(e) => setFormData({ ...formData, autoDispatchBiometrics: e.target.checked })}
                  style={{ width: '18px', height: '18px', cursor: 'pointer' }}
                />
                <label htmlFor="biometricToggle" style={{ fontSize: '13px', color: '#065f46', cursor: 'pointer', fontWeight: '600' }}>
                  <strong>تزامن البصمة الحيوية الفوري:</strong> إرسال بيانات وقوالب بصمة الموظف تلقائياً لجهاز البصمة بالفرع المستهدف مع إتاحة الدوام التبادلي (Roaming).
                </label>
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  style={{
                    background: '#f1f5f9',
                    color: '#475569',
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '10px 20px',
                    fontSize: '13px',
                    fontWeight: '700',
                    cursor: 'pointer'
                  }}
                >
                  إلغاء
                </button>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  style={{
                    background: formData.assignmentType === 'permanent_transfer'
                      ? 'linear-gradient(135deg, #7e22ce, #6b21a8)'
                      : 'linear-gradient(135deg, #0284c7, #0369a1)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '10px 24px',
                    fontSize: '13px',
                    fontWeight: '700',
                    cursor: isSubmitting ? 'not-allowed' : 'pointer',
                    boxShadow: '0 4px 14px rgba(2, 132, 199, 0.3)'
                  }}
                >
                  {isSubmitting ? 'جاري الحفظ والتزامن...' : (editingSecondment ? 'حفظ التعديلات' : (formData.assignmentType === 'permanent_transfer' ? 'تأكيد النقل النهائي' : 'اعتماد قرار الانتداب'))}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Permanent Transfer Settlement Review (Pure Light 100%) ── */}
      {transferTargetSec && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.5)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div style={{
            background: '#ffffff',
            border: '1px solid #e9d5ff',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '680px',
            maxHeight: '90vh',
            overflowY: 'auto',
            padding: '26px',
            boxShadow: '0 20px 40px -4px rgba(126, 34, 206, 0.15)',
            color: '#0f172a'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', borderBottom: '1px solid #f3e8ff', paddingBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>🏢</span>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: '800', color: '#6b21a8' }}>
                  مراجعة حساب وتصفية الموظف قبل النقل النهائي
                </h3>
              </div>
              <button
                onClick={() => setTransferTargetSec(null)}
                style={{ background: 'transparent', border: 'none', color: '#64748b', fontSize: '22px', cursor: 'pointer' }}
              >✕</button>
            </div>

            {isLoadingSettlement ? (
              <div style={{ textAlign: 'center', padding: '40px', color: '#6b21a8' }}>
                <span style={{ fontSize: '28px', display: 'block', marginBottom: '10px' }}>⏳</span>
                <span>جاري استخراج وتدقيق حسابات الموظف بالفرع القديم...</span>
              </div>
            ) : (
              <form onSubmit={handleTransferSubmit}>
                {/* Employee Dossier Box */}
                <div style={{ background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: '12px', padding: '16px', marginBottom: '18px' }}>
                  <div style={{ fontSize: '14px', fontWeight: '800', color: '#581c87', marginBottom: '6px' }}>
                    {transferTargetSec.employeeName} (كود: {transferTargetSec.employeeCode || '—'})
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#475569' }}>
                    <span>الفرع السابق: <strong>{transferTargetSec.homeBranchName}</strong></span>
                    <span>➔</span>
                    <span style={{ color: '#7e22ce' }}>الفرع المنقول إليه: <strong>{transferTargetSec.targetBranchName}</strong></span>
                  </div>
                </div>

                {/* Settlement Table Breakdown */}
                {settlementData && (
                  <div style={{ marginBottom: '18px' }}>
                    <div style={{ fontSize: '13px', fontWeight: '800', color: '#334155', marginBottom: '8px' }}>
                      📊 ملخص استحقاقات الشهر الجاري بالفرع القديم ({settlementData.currentMonth}):
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', fontSize: '12.5px' }}>
                      <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        <span style={{ color: '#64748b' }}>الساعات المنفذة:</span>
                        <strong style={{ display: 'block', fontSize: '15px', color: '#0f172a', marginTop: '2px' }}>
                          {settlementData.totalOldBranchHours} س ({settlementData.oldBranchShiftsCount} شفت)
                        </strong>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        <span style={{ color: '#64748b' }}>المستحقات المقدرة:</span>
                        <strong style={{ display: 'block', fontSize: '15px', color: '#059669', marginTop: '2px' }}>
                          {settlementData.accruedOldBranchPay} ج.م
                        </strong>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        <span style={{ color: '#64748b' }}>السلف والخصومات:</span>
                        <strong style={{ display: 'block', fontSize: '15px', color: '#dc2626', marginTop: '2px' }}>
                          {settlementData.totalLoans + settlementData.totalDeductions} ج.م
                        </strong>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        <span style={{ color: '#64748b' }}>رصيد الإجازات:</span>
                        <strong style={{ display: 'block', fontSize: '15px', color: '#0284c7', marginTop: '2px' }}>
                          {settlementData.annualLeaveBalance} يوم
                        </strong>
                      </div>
                    </div>
                  </div>
                )}

                {/* Rollover Mechanism Notice */}
                <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '12px 14px', fontSize: '12.5px', color: '#065f46', marginBottom: '18px' }}>
                  📌 <strong>الآلية المعتمدة (الترحيل المالي الموحد):</strong> سيتم ترحيل ساعات ومستحقات الفرع السابق تلقائياً إلى كشف الراتب الشهري الموحد لضمان عدم ازدواجية الصرف، مع حفظ كامل سجلات وشفتات الفرع السابق بالأرشيف.
                </div>

                {/* Effective Date & Compensation */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px', marginBottom: '18px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', color: '#334155', marginBottom: '5px' }}>
                      تاريخ سريان النقل النهائي *
                    </label>
                    <input
                      type="date"
                      value={transferFormData.effectiveDate}
                      onChange={(e) => setTransferFormData({ ...transferFormData, effectiveDate: e.target.value })}
                      required
                      style={{ width: '100%', background: '#fff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '8px 12px', fontSize: '13px' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: '700', color: '#334155', marginBottom: '5px' }}>
                      تعديل الراتب الأساسي بالفرع الجديد (ج.م) [اختياري]:
                    </label>
                    <input
                      type="number"
                      placeholder="اترك فارغاً للإبقاء على الراتب الحالي"
                      value={transferFormData.newSalary}
                      onChange={(e) => setTransferFormData({ ...transferFormData, newSalary: e.target.value })}
                      style={{ width: '100%', background: '#fff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '8px 12px', fontSize: '13px' }}
                    />
                  </div>
                </div>

                {/* Action Buttons */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '20px', borderTop: '1px solid #f1f5f9', paddingTop: '16px' }}>
                  <button
                    type="button"
                    onClick={() => handlePrintTransferSlip(settlementData)}
                    disabled={!settlementData}
                    style={{
                      background: '#f8fafc',
                      color: '#475569',
                      border: '1px solid #cbd5e1',
                      borderRadius: '8px',
                      padding: '9px 16px',
                      fontSize: '12.5px',
                      fontWeight: '700',
                      cursor: 'pointer'
                    }}
                  >
                    🖨️ طباعة إشعار التصفية
                  </button>

                  <div style={{ display: 'flex', gap: '10px' }}>
                    <button
                      type="button"
                      onClick={() => setTransferTargetSec(null)}
                      style={{ background: '#f1f5f9', color: '#475569', border: 'none', borderRadius: '8px', padding: '9px 18px', cursor: 'pointer', fontWeight: '700', fontSize: '13px' }}
                    >
                      إلغاء
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      style={{
                        background: 'linear-gradient(135deg, #7e22ce, #6b21a8)',
                        color: '#fff',
                        border: 'none',
                        borderRadius: '8px',
                        padding: '9px 22px',
                        fontWeight: '800',
                        fontSize: '13px',
                        cursor: isSubmitting ? 'not-allowed' : 'pointer',
                        boxShadow: '0 4px 14px rgba(126, 34, 206, 0.3)'
                      }}
                    >
                      {isSubmitting ? 'جاري النقل...' : 'تأكيد النقل وإيقاف بصمة الفرع السابق 🛑'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ── Modal: Recall Employee Early (Pure Light 100%) ── */}
      {recallTargetSec && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.5)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div style={{
            background: '#ffffff',
            border: '1px solid #fecaca',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '500px',
            padding: '25px',
            color: '#0f172a',
            boxShadow: '0 20px 40px rgba(220, 38, 38, 0.15)'
          }}>
            <h3 style={{ margin: '0 0 10px', color: '#dc2626', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '17px', fontWeight: '800' }}>
              <span>🛑</span>
              <span>استدعاء فوري وإنهاء الانتداب</span>
            </h3>
            <p style={{ margin: '0 0 15px', color: '#475569', fontSize: '13.5px', lineHeight: '1.6' }}>
              هل أنت متأكد من إنهاء انتداب الموظف <strong>{recallTargetSec.employeeName}</strong> وعودته كلياً إلى فرعه الأساسي (<strong>{recallTargetSec.homeBranchName}</strong>)؟
              <br />
              <span style={{ color: '#b45309', fontWeight: '700' }}>⚠️ سيتم إرسال أمر فوري لجهاز بصمة الفرع المستضيف لإلغاء وتعطيل البصمة مع بقائها نشطة في الفرع الأساسي.</span>
            </p>

            <div style={{ marginBottom: '18px' }}>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: '700', color: '#334155', marginBottom: '5px' }}>سبب الاستدعاء المبكر:</label>
              <input
                id="recallReasonInput"
                type="text"
                placeholder="انتهاء المهمة، حاجة الفرع الأساسي..."
                defaultValue="انتهاء مهمة الانتداب والعودة للفرع الأساسي"
                style={{ width: '100%', background: '#fff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '9px 12px', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                onClick={() => setRecallTargetSec(null)}
                style={{ background: '#f1f5f9', color: '#475569', border: 'none', borderRadius: '8px', padding: '9px 18px', cursor: 'pointer', fontWeight: '700' }}
              >
                تراجع
              </button>
              <button
                disabled={isSubmitting}
                onClick={() => {
                  const val = document.getElementById('recallReasonInput')?.value;
                  handleRecallConfirm(val);
                }}
                style={{ background: '#dc2626', color: '#fff', border: 'none', borderRadius: '8px', padding: '9px 20px', fontWeight: '800', cursor: isSubmitting ? 'not-allowed' : 'pointer' }}
              >
                {isSubmitting ? 'جاري الاستدعاء...' : 'تأكيد الاستدعاء وإيقاف البصمة'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Extend Secondment (Pure Light 100%) ── */}
      {extendTargetSec && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.5)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div style={{
            background: '#ffffff',
            border: '1px solid #bfdbfe',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '500px',
            padding: '25px',
            color: '#0f172a',
            boxShadow: '0 20px 40px rgba(2, 132, 199, 0.15)'
          }}>
            <h3 style={{ margin: '0 0 10px', color: '#0284c7', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '17px', fontWeight: '800' }}>
              <span>🔄</span>
              <span>تمديد فترة الانتداب</span>
            </h3>
            <p style={{ margin: '0 0 15px', color: '#475569', fontSize: '13.5px' }}>
              تمديد انتداب الموظف <strong>{extendTargetSec.employeeName}</strong> لدى فرع <strong>{extendTargetSec.targetBranchName}</strong>
            </p>

            <div style={{ marginBottom: '14px' }}>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: '700', color: '#334155', marginBottom: '5px' }}>تاريخ الانتهاء الجديد *</label>
              <input
                id="extendNewEndDate"
                type="date"
                defaultValue={extendTargetSec.endDate || todayStr}
                min={extendTargetSec.startDate || todayStr}
                style={{ width: '100%', background: '#fff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '9px 12px', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ marginBottom: '18px' }}>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: '700', color: '#334155', marginBottom: '5px' }}>سبب التمديد:</label>
              <input
                id="extendReasonInput"
                type="text"
                placeholder="استمرار حاجة العمل بالفرع..."
                defaultValue="استمرار حاجة العمل بالفرع المستضيف"
                style={{ width: '100%', background: '#fff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '9px 12px', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                onClick={() => setExtendTargetSec(null)}
                style={{ background: '#f1f5f9', color: '#475569', border: 'none', borderRadius: '8px', padding: '9px 18px', cursor: 'pointer', fontWeight: '700' }}
              >
                إلغاء
              </button>
              <button
                disabled={isSubmitting}
                onClick={() => {
                  const d = document.getElementById('extendNewEndDate')?.value;
                  const r = document.getElementById('extendReasonInput')?.value;
                  handleExtendConfirm(d, r);
                }}
                style={{ background: '#0284c7', color: '#fff', border: 'none', borderRadius: '8px', padding: '9px 20px', fontWeight: '800', cursor: isSubmitting ? 'not-allowed' : 'pointer' }}
              >
                {isSubmitting ? 'جاري التمديد...' : 'حفظ التمديد'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Delete Secondment (Pure Light 100%) ── */}
      {deleteTargetSec && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.5)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div style={{
            background: '#ffffff',
            border: '1px solid #fecaca',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '460px',
            padding: '25px',
            color: '#0f172a',
            boxShadow: '0 20px 40px rgba(0, 0, 0, 0.1)'
          }}>
            <h3 style={{ margin: '0 0 10px', color: '#dc2626', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '17px', fontWeight: '800' }}>
              <span>🗑️</span>
              <span>حذف سجل الانتداب</span>
            </h3>
            <p style={{ margin: '0 0 18px', color: '#475569', fontSize: '13.5px', lineHeight: '1.6' }}>
              هل أنت متأكد من حذف قرار انتداب الموظف <strong>{deleteTargetSec.employeeName}</strong> إلى <strong>{deleteTargetSec.targetBranchName}</strong>؟
              <br />
              <span style={{ color: '#b45309', fontWeight: '700' }}>سيتم إرسال أمر فوري لإلغاء وتعطيل بصمته من جهاز الفرع المستهدف.</span>
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                onClick={() => setDeleteTargetSec(null)}
                style={{ background: '#f1f5f9', color: '#475569', border: 'none', borderRadius: '8px', padding: '9px 18px', cursor: 'pointer', fontWeight: '700' }}
              >
                إلغاء
              </button>
              <button
                disabled={isSubmitting}
                onClick={handleDeleteConfirm}
                style={{ background: '#dc2626', color: '#fff', border: 'none', borderRadius: '8px', padding: '9px 20px', fontWeight: '800', cursor: isSubmitting ? 'not-allowed' : 'pointer' }}
              >
                {isSubmitting ? 'جاري الحذف...' : 'تأكيد الحذف'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Edit Secondment Shift Schedule (Pure Light 100%) ── */}
      {scheduleEditTargetSec && scheduleEditForm && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.5)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div style={{
            background: '#ffffff',
            border: '1px solid #bfdbfe',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '620px',
            maxHeight: '90vh',
            overflowY: 'auto',
            padding: '26px',
            color: '#0f172a',
            boxShadow: '0 20px 40px -4px rgba(2, 132, 199, 0.15)'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px' }}>🗓️</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '17px', fontWeight: '800', color: '#0369a1' }}>
                    جدول مواعيد ورديات الانتداب
                  </h3>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                    الموظف: <strong>{scheduleEditTargetSec.employeeName}</strong> (كود: {scheduleEditTargetSec.employeeCode || '—'}) | الفرع المستضيف: <strong>{scheduleEditTargetSec.targetBranchName}</strong>
                  </div>
                </div>
              </div>
              <button
                onClick={() => { setScheduleEditTargetSec(null); setScheduleEditForm(null); }}
                style={{ background: 'transparent', border: 'none', color: '#64748b', fontSize: '22px', cursor: 'pointer' }}
              >✕</button>
            </div>

            <form onSubmit={handleSaveScheduleEdit}>
              {/* Mode Toggle */}
              <div style={{ display: 'flex', gap: '10px', marginBottom: '16px' }}>
                <button
                  type="button"
                  onClick={() => setScheduleEditForm({ ...scheduleEditForm, scheduleMode: 'quick' })}
                  style={{
                    flex: 1,
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: scheduleEditForm.scheduleMode === 'quick' ? '2px solid #0284c7' : '1px solid #cbd5e1',
                    background: scheduleEditForm.scheduleMode === 'quick' ? '#f0f9ff' : '#ffffff',
                    color: scheduleEditForm.scheduleMode === 'quick' ? '#0369a1' : '#64748b',
                    fontWeight: '700',
                    fontSize: '12.5px',
                    cursor: 'pointer'
                  }}
                >
                  ⚡ وردية موحدة وأيام راحة أسبوعية
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleEditForm({ ...scheduleEditForm, scheduleMode: 'detailed' })}
                  style={{
                    flex: 1,
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: scheduleEditForm.scheduleMode === 'detailed' ? '2px solid #0284c7' : '1px solid #cbd5e1',
                    background: scheduleEditForm.scheduleMode === 'detailed' ? '#f0f9ff' : '#ffffff',
                    color: scheduleEditForm.scheduleMode === 'detailed' ? '#0369a1' : '#64748b',
                    fontWeight: '700',
                    fontSize: '12.5px',
                    cursor: 'pointer'
                  }}
                >
                  🗓️ جدول أسبوعي تفصيلي (7 أيام)
                </button>
              </div>

              {scheduleEditForm.scheduleMode === 'quick' ? (
                <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0', marginBottom: '16px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', marginBottom: '16px' }}>
                    <div>
                      <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>وقت بدء الوردية</label>
                      <input
                        type="time"
                        value={scheduleEditForm.shiftStart}
                        onChange={(e) => {
                          const newStart = e.target.value;
                          const durMins = calcRawDurationMinutes(newStart, scheduleEditForm.shiftEnd);
                          const computedHours = durMins > 0 ? Math.round((durMins / 60) * 100) / 100 : scheduleEditForm.shiftHours;
                          setScheduleEditForm({ ...scheduleEditForm, shiftStart: newStart, shiftHours: computedHours });
                        }}
                        style={{ width: '100%', background: '#ffffff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '8px 10px', fontSize: '13px' }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>وقت انتهاء الوردية</label>
                      <input
                        type="time"
                        value={scheduleEditForm.shiftEnd}
                        onChange={(e) => {
                          const newEnd = e.target.value;
                          const durMins = calcRawDurationMinutes(scheduleEditForm.shiftStart, newEnd);
                          const computedHours = durMins > 0 ? Math.round((durMins / 60) * 100) / 100 : scheduleEditForm.shiftHours;
                          setScheduleEditForm({ ...scheduleEditForm, shiftEnd: newEnd, shiftHours: computedHours });
                        }}
                        style={{ width: '100%', background: '#ffffff', color: '#0f172a', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '8px 10px', fontSize: '13px' }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>ساعات العمل (تلقائي)</label>
                      <input
                        type="number"
                        step="0.5"
                        value={scheduleEditForm.shiftHours}
                        onChange={(e) => setScheduleEditForm({ ...scheduleEditForm, shiftHours: e.target.value })}
                        style={{ width: '100%', background: '#f8fafc', color: '#0284c7', fontWeight: 'bold', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '8px 10px', fontSize: '13px' }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ fontSize: '12.5px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '8px' }}>
                      أيام الراحة الأسبوعية (OFF):
                    </label>
                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                      {WEEKDAYS.map((day) => {
                        const isChecked = (scheduleEditForm.restDays || []).includes(day);
                        return (
                          <label key={day} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12.5px', color: isChecked ? '#b45309' : '#334155', background: isChecked ? '#fef3c7' : '#ffffff', padding: '6px 10px', borderRadius: '8px', border: isChecked ? '1px solid #fcd34d' : '1px solid #cbd5e1', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                const cur = new Set(scheduleEditForm.restDays || []);
                                if (e.target.checked) cur.add(day);
                                else cur.delete(day);
                                setScheduleEditForm({ ...scheduleEditForm, restDays: Array.from(cur) });
                              }}
                            />
                            <span>{day}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0', marginBottom: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <span style={{ fontSize: '12.5px', fontWeight: '700', color: '#334155' }}>تحديد مواعيد كل يوم على حدة:</span>
                    <button
                      type="button"
                      onClick={() => {
                        const sat = scheduleEditForm.weeklySchedule?.['السبت'] || { start: scheduleEditForm.shiftStart, end: scheduleEditForm.shiftEnd, hours: scheduleEditForm.shiftHours, isOff: false };
                        const updated = { ...(scheduleEditForm.weeklySchedule || {}) };
                        WEEKDAYS.forEach((d) => {
                          if (d !== 'الجمعة') {
                            updated[d] = { ...sat, isOff: false };
                          }
                        });
                        setScheduleEditForm({ ...scheduleEditForm, weeklySchedule: updated });
                      }}
                      style={{ background: '#f0fdf4', color: '#16a34a', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '4px 10px', fontSize: '11.5px', fontWeight: '700', cursor: 'pointer' }}
                    >
                      ⚡ نسخ موعد السبت لباقي أيام العمل
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '250px', overflowY: 'auto' }}>
                    {WEEKDAYS.map((day) => {
                      const dConfig = scheduleEditForm.weeklySchedule?.[day] || { start: '09:00', end: '17:00', hours: 8, isOff: day === 'الجمعة' };
                      return (
                        <div key={day} style={{ display: 'grid', gridTemplateColumns: '80px 80px 1fr 1fr 65px', gap: '10px', alignItems: 'center', background: dConfig.isOff ? '#f1f5f9' : '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                          <span style={{ fontSize: '12.5px', fontWeight: '700', color: '#1e293b' }}>{day}</span>
                          <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: dConfig.isOff ? '#b45309' : '#64748b', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={!!dConfig.isOff}
                              onChange={(e) => {
                                const updated = { ...(scheduleEditForm.weeklySchedule || {}) };
                                updated[day] = { ...dConfig, isOff: e.target.checked };
                                setScheduleEditForm({ ...scheduleEditForm, weeklySchedule: updated });
                              }}
                            />
                            <span>راحة</span>
                          </label>
                          <input
                            type="time"
                            disabled={dConfig.isOff}
                            value={dConfig.start || '09:00'}
                            onChange={(e) => {
                              const newStart = e.target.value;
                              const durMins = calcRawDurationMinutes(newStart, dConfig.end || '17:00');
                              const computedH = durMins > 0 ? Math.round((durMins / 60) * 100) / 100 : (dConfig.hours || 8);
                              const updated = { ...(scheduleEditForm.weeklySchedule || {}) };
                              updated[day] = { ...dConfig, start: newStart, hours: computedH };
                              setScheduleEditForm({ ...scheduleEditForm, weeklySchedule: updated });
                            }}
                            style={{ fontSize: '12px', padding: '5px 8px', border: '1px solid #cbd5e1', borderRadius: '6px', opacity: dConfig.isOff ? 0.35 : 1 }}
                          />
                          <input
                            type="time"
                            disabled={dConfig.isOff}
                            value={dConfig.end || '17:00'}
                            onChange={(e) => {
                              const newEnd = e.target.value;
                              const durMins = calcRawDurationMinutes(dConfig.start || '09:00', newEnd);
                              const computedH = durMins > 0 ? Math.round((durMins / 60) * 100) / 100 : (dConfig.hours || 8);
                              const updated = { ...(scheduleEditForm.weeklySchedule || {}) };
                              updated[day] = { ...dConfig, end: newEnd, hours: computedH };
                              setScheduleEditForm({ ...scheduleEditForm, weeklySchedule: updated });
                            }}
                            style={{ fontSize: '12px', padding: '5px 8px', border: '1px solid #cbd5e1', borderRadius: '6px', opacity: dConfig.isOff ? 0.35 : 1 }}
                          />
                          <input
                            type="number"
                            step="0.5"
                            disabled={dConfig.isOff}
                            value={dConfig.hours !== undefined ? dConfig.hours : 8}
                            placeholder="ساعات"
                            onChange={(e) => {
                              const updated = { ...(scheduleEditForm.weeklySchedule || {}) };
                              updated[day] = { ...dConfig, hours: e.target.value };
                              setScheduleEditForm({ ...scheduleEditForm, weeklySchedule: updated });
                            }}
                            style={{ fontSize: '12px', padding: '5px 8px', border: '1px solid #cbd5e1', borderRadius: '6px', opacity: dConfig.isOff ? 0.35 : 1 }}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Informative Alert */}
              <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '10px 14px', fontSize: '12px', color: '#065f46', marginBottom: '18px' }}>
                ⚖️ <strong>الربط الآلي مع نظام التأخيرات:</strong> سيتم اعتماد هذا الجدول فوراً لحساب التأخير والانصراف المبكر للموظف طوال فترة انتدابه بالفرع.
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => { setScheduleEditTargetSec(null); setScheduleEditForm(null); }}
                  style={{ background: '#f1f5f9', color: '#475569', border: 'none', borderRadius: '8px', padding: '9px 18px', cursor: 'pointer', fontWeight: '700' }}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  style={{
                    background: 'linear-gradient(135deg, #0284c7, #0369a1)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '9px 22px',
                    fontWeight: '800',
                    fontSize: '13px',
                    cursor: isSubmitting ? 'not-allowed' : 'pointer',
                    boxShadow: '0 4px 14px rgba(2, 132, 199, 0.3)'
                  }}
                >
                  {isSubmitting ? 'جاري الحفظ...' : '💾 حفظ واعتماد جدول المواعيد'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Send Decision via WhatsApp (Pure Light 100%) ── */}
      {isWhatsAppModalOpen && whatsAppModalSec && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.5)',
          backdropFilter: 'blur(5px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000,
          padding: '20px'
        }}>
          <div style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '560px',
            maxHeight: '92vh',
            overflowY: 'auto',
            padding: '24px',
            boxShadow: '0 20px 40px -4px rgba(0, 0, 0, 0.15)',
            color: '#0f172a'
          }}>
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '24px', background: '#ecfdf5', width: '40px', height: '40px', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>📲</span>
                <div>
                  <h2 style={{ margin: 0, fontSize: '17px', fontWeight: '800', color: '#0f172a' }}>
                    إرسال القرار الإداري عبر WhatsApp
                  </h2>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                    {whatsAppModalSec.employeeName} ({whatsAppModalSec.homeBranchName} ➔ {whatsAppModalSec.targetBranchName})
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsWhatsAppModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: '#64748b', fontSize: '20px', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            {/* Recipient Selector */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: '700', color: '#334155', marginBottom: '8px' }}>
                🎯 جهة الاستلام المستهدفة:
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px' }}>
                {[
                  { id: 'employee', label: `الموظف (${whatsAppModalSec.employeeName})`, icon: '👤' },
                  { id: 'target_branch', label: `مدير الفرع المستضيف (${whatsAppModalSec.targetBranchName})`, icon: '🏢' },
                  { id: 'home_branch', label: `مدير الفرع الأساسي (${whatsAppModalSec.homeBranchName})`, icon: '🏠' },
                  { id: 'custom', label: 'رقم هاتف آخر (مخصص)', icon: '✏️' }
                ].map((rec) => {
                  const isSel = waRecipientType === rec.id;
                  return (
                    <button
                      key={rec.id}
                      type="button"
                      onClick={() => handleSelectWaRecipient(rec.id)}
                      style={{
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: isSel ? '1.5px solid #059669' : '1px solid #e2e8f0',
                        background: isSel ? '#ecfdf5' : '#f8fafc',
                        color: isSel ? '#065f46' : '#475569',
                        fontSize: '12px',
                        fontWeight: isSel ? '700' : '600',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        textAlign: 'right'
                      }}
                    >
                      <span>{rec.icon}</span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rec.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Recipient Phone Input */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                📞 رقم هاتف المستلم (مع كود الدولة مثل 201xxxxxxxxx أو 01xxxxxxxxx):
              </label>
              <input
                type="text"
                dir="ltr"
                placeholder="2010xxxxxxxx"
                value={waRecipientPhone}
                onChange={(e) => setWaRecipientPhone(e.target.value)}
                style={{
                  width: '100%',
                  background: '#ffffff',
                  color: '#0f172a',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  padding: '9px 12px',
                  fontSize: '13px',
                  fontWeight: '700',
                  boxSizing: 'border-box'
                }}
              />
            </div>

            {/* Checkbox: Attach PDF */}
            <div style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '12px',
              marginBottom: '16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px'
            }}>
              <div>
                <strong style={{ fontSize: '13px', color: '#0f172a', display: 'block' }}>
                  📄 إرفاق مستند القرار الإداري الرسمي PDF
                </strong>
                <span style={{ fontSize: '11.5px', color: '#64748b' }}>
                  توليد ملف PDF عالي الجودة بهوية الصيدليات مع جدول الورديات والأختام والباركود.
                </span>
              </div>
              <input
                type="checkbox"
                checked={waIncludePdf}
                onChange={(e) => setWaIncludePdf(e.target.checked)}
                style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#059669' }}
              />
            </div>

            {/* Message Body */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '12.5px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                ✉️ نص الرسالة المرفقة بالواتساب:
              </label>
              <textarea
                rows={5}
                value={waMessageText}
                onChange={(e) => setWaMessageText(e.target.value)}
                style={{
                  width: '100%',
                  background: '#ffffff',
                  color: '#0f172a',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  padding: '9px 12px',
                  fontSize: '12.5px',
                  lineHeight: '1.5',
                  boxSizing: 'border-box',
                  resize: 'vertical'
                }}
              />
            </div>

            {/* Status Alert */}
            {waSendResult && (
              <div style={{
                background: waSendResult.status === 'success' ? '#ecfdf5' : (waSendResult.status === 'sending' ? '#eff6ff' : '#fef2f2'),
                border: `1px solid ${waSendResult.status === 'success' ? '#a7f3d0' : (waSendResult.status === 'sending' ? '#bfdbfe' : '#fecaca')}`,
                borderRadius: '8px',
                padding: '10px 14px',
                fontSize: '12.5px',
                color: waSendResult.status === 'success' ? '#065f46' : (waSendResult.status === 'sending' ? '#1e40af' : '#991b1b'),
                marginBottom: '16px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}>
                <span>{waSendResult.status === 'success' ? '✅' : (waSendResult.status === 'sending' ? '⏳' : '⚠️')}</span>
                <span>{waSendResult.msg}</span>
              </div>
            )}

            {/* Modal Actions */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', paddingTop: '10px', borderTop: '1px solid #f1f5f9' }}>
              <button
                type="button"
                onClick={handleOpenWhatsAppWebDirect}
                style={{
                  background: '#f8fafc',
                  color: '#0284c7',
                  border: '1px solid #bae6fd',
                  borderRadius: '8px',
                  padding: '8px 14px',
                  fontSize: '12.5px',
                  fontWeight: '700',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <span>🌐</span>
                <span>فتح WhatsApp Web</span>
              </button>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => setIsWhatsAppModalOpen(false)}
                  style={{
                    background: '#f1f5f9',
                    color: '#475569',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '8px 16px',
                    fontSize: '12.5px',
                    fontWeight: '700',
                    cursor: 'pointer'
                  }}
                >
                  إلغاء
                </button>

                <button
                  type="button"
                  disabled={isSendingWa}
                  onClick={handleSendWhatsAppDecision}
                  style={{
                    background: 'linear-gradient(135deg, #059669, #047857)',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '8px 20px',
                    fontSize: '13px',
                    fontWeight: '800',
                    cursor: isSendingWa ? 'not-allowed' : 'pointer',
                    boxShadow: '0 4px 12px rgba(5, 150, 105, 0.3)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <span>{isSendingWa ? '⏳' : '🚀'}</span>
                  <span>{isSendingWa ? 'جاري الإرسال...' : 'إرسال عبر WhatsApp'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
