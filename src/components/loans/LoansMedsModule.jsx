import React, { useState, useEffect, useMemo } from 'react';
import { fmt, getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';
import { getActivePayrollMonth, getCycleDateRange, getPayrollMonthForDate, isPayrollMonthFrozen } from '../../utils/periodEngine';
import { getRealTodayStr } from '../../utils/timeEngine';
import {
  checkAndAutoSettleExpiredPayrollLoans,
  inspectLoansSettlementPreview,
  applySelectedLoanSettlements,
  isCycleEnded,
  isCycleFrozen,
  isAutoPayrollPayment,
  normalizeLoanSchedule,
  applyLoanDeferral,
  applyLoanScheduleUpdate,
  previewManualPaymentAllocation,
  applyManualPaymentToSchedule,
  archiveSettledLoansAcrossCollections
} from '../../utils/loansEngine';
import { apiDeferLoan, apiUpdateLoanSchedule, apiRecordLoanPayment, apiArchiveSettledLoans } from '../../utils/apiClient';
import { buildExecutiveLoansDirectory, classifyLoanBucket, computeLoanItemMetrics } from '../../utils/loansDirectoryViewModel';
import LoanAutoSettlementModal from './LoanAutoSettlementModal';
import LoanDeferralModal from './LoanDeferralModal';
import LoanOverpaymentChoiceModal, { LoanPaymentCyclePreviewCard } from './LoanOverpaymentChoicePanel';
import LoanEmployeeCardGrid from './LoanEmployeeCardGrid';
import LoanTypeSplitBoard from './LoanTypeSplitBoard';
import { hardDeleteEntityFast, saveStateLocally } from '../../utils/offlineSync';
import { useUI } from '../../context/UIContext';

export default function LoansMedsModule({
  state,
  setState,
  saveState,
  showToast,
  executeWithOwnerGuard
}) {
  const { showConfirm } = useUI();
  const [selectedEmpModal, setSelectedEmpModal] = useState(null);
  const [activeTab, setActiveTab] = useState('directory'); // 'directory' | 'monthly' | 'installment' | 'meds' | 'archive'
  const [directoryViewMode, setDirectoryViewMode] = useState('cards'); // 'cards' | 'table'
  const [filterBranch, setFilterBranch] = useState('');
  const [filterStatus, setFilterStatus] = useState('all'); // 'all' | 'active' | 'partial' | 'unpaid' | 'monthly' | 'installment' | 'meds' | 'paid'
  const [modalStatusFilter, setModalStatusFilter] = useState('all');
  const [modalTypeFilter, setModalTypeFilter] = useState('all'); // 'all' | 'monthly' | 'installment' | 'meds'
  const [archivingTargetId, setArchivingTargetId] = useState(null);
  const isArchivingEmployee = (empId) => {
    if (!archivingTargetId) return false;
    if (typeof archivingTargetId === 'object') {
      return Boolean(empId && archivingTargetId.employeeId && String(archivingTargetId.employeeId) === String(empId));
    }
    return String(archivingTargetId) === String(empId);
  };
  const isArchivingLoan = (loanId) => {
    if (!archivingTargetId) return false;
    if (typeof archivingTargetId === 'object') {
      return Boolean(loanId && Array.isArray(archivingTargetId.loanIds) && archivingTargetId.loanIds.includes(String(loanId)));
    }
    return String(archivingTargetId) === String(loanId);
  };
  const [searchQuery, setSearchQuery] = useState('');
  const [autoSettleModalOpen, setAutoSettleModalOpen] = useState(false);
  const [autoSettlePreview, setAutoSettlePreview] = useState(null);
  const [isApplyingAutoSettle, setIsApplyingAutoSettle] = useState(false);

  // Form State for Adding New Loan/Meds Debt
  const [targetEmpId, setTargetEmpId] = useState('');
  const [entryType, setEntryType] = useState('loan'); // 'loan' | 'meds'
  const [loanRepayPlan, setLoanRepayPlan] = useState('single'); // 'single' | 'installment'
  const [loanMonthsCount, setLoanMonthsCount] = useState('2');
  const [loanDate, setLoanDate] = useState(() => getRealTodayStr());
  const [amount, setAmount] = useState('');
  const [firstInstallmentMonth, setFirstInstallmentMonth] = useState(() => {
    const today = getRealTodayStr();
    return getPayrollMonthForDate(today, state.orgSettings || {}) || getActivePayrollMonth(state.orgSettings || {}) || today.slice(0, 7);
  });
  const [notes, setNotes] = useState('');

  // Edit Loan Modal State
  const [editingLoan, setEditingLoan] = useState(null);
  const [editDate, setEditDate] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [editLoanType, setEditLoanType] = useState('monthly');
  const [editMonthsCount, setEditMonthsCount] = useState('2');
  const [editMonthlyDeduction, setEditMonthlyDeduction] = useState('');
  const [editFirstMonth, setEditFirstMonth] = useState('');
  const [editDueMonthCustomized, setEditDueMonthCustomized] = useState(false);
  const [editNotes, setEditNotes] = useState('');

  // Deferral & Overpayment Modal State
  const [deferringLoan, setDeferringLoan] = useState(null);
  const [isDeferSubmitting, setIsDeferSubmitting] = useState(false);
  const [payTargetMonth, setPayTargetMonth] = useState('');
  const [overpayChoiceModalData, setOverpayChoiceModalData] = useState(null);
  const [overpaySelectedMode, setOverpaySelectedMode] = useState('fifo');
  const [isPaySubmitting, setIsPaySubmitting] = useState(false);

  // Convert to Installments Modal State
  const [convertingLoan, setConvertingLoan] = useState(null);
  const [convertMonthsCount, setConvertMonthsCount] = useState('3');
  const [convertFirstMonth, setConvertFirstMonth] = useState(() => getActivePayrollMonth(state.orgSettings || {}) || new Date().toISOString().slice(0, 7));
  const [convertMonthlyDeduction, setConvertMonthlyDeduction] = useState('');

  // Loan Rules & Thresholds State
  const orgSettings = state.orgSettings || {};
  const [ruleStartDay, setRuleStartDay] = useState(orgSettings.loanRequestStartDay || 1);
  const [ruleEndDay, setRuleEndDay] = useState(orgSettings.loanRequestEndDay || 10);
  const [ruleMaxMonthlyPercent, setRuleMaxMonthlyPercent] = useState(orgSettings.maxMonthlyLoanSalaryPercent || 50);
  const [ruleMaxInstallmentMultiplier, setRuleMaxInstallmentMultiplier] = useState(
    orgSettings.maxInstallmentLoanSalaryMultiplier !== undefined ? orgSettings.maxInstallmentLoanSalaryMultiplier : 2
  );
  // Credit Medicine Installments Settings
  const [ruleAllowCreditMedicineInstallments, setRuleAllowCreditMedicineInstallments] = useState(
    orgSettings.allowCreditMedicineInstallments !== false
  );
  const [ruleCreditMedicineInstallmentMinAmount, setRuleCreditMedicineInstallmentMinAmount] = useState(
    orgSettings.creditMedicineInstallmentMinAmount !== undefined ? orgSettings.creditMedicineInstallmentMinAmount : 500
  );
  const [ruleCreditMedicineMaxInstallments, setRuleCreditMedicineMaxInstallments] = useState(
    orgSettings.creditMedicineMaxInstallments !== undefined ? orgSettings.creditMedicineMaxInstallments : 6
  );

  useEffect(() => {
    if (state.orgSettings) {
      if (state.orgSettings.loanRequestStartDay !== undefined) setRuleStartDay(state.orgSettings.loanRequestStartDay);
      if (state.orgSettings.loanRequestEndDay !== undefined) setRuleEndDay(state.orgSettings.loanRequestEndDay);
      if (state.orgSettings.maxMonthlyLoanSalaryPercent !== undefined) setRuleMaxMonthlyPercent(state.orgSettings.maxMonthlyLoanSalaryPercent);
      if (state.orgSettings.maxInstallmentLoanSalaryMultiplier !== undefined) setRuleMaxInstallmentMultiplier(state.orgSettings.maxInstallmentLoanSalaryMultiplier);
      if (state.orgSettings.allowCreditMedicineInstallments !== undefined) setRuleAllowCreditMedicineInstallments(state.orgSettings.allowCreditMedicineInstallments);
      if (state.orgSettings.creditMedicineInstallmentMinAmount !== undefined) setRuleCreditMedicineInstallmentMinAmount(state.orgSettings.creditMedicineInstallmentMinAmount);
      if (state.orgSettings.creditMedicineMaxInstallments !== undefined) setRuleCreditMedicineMaxInstallments(state.orgSettings.creditMedicineMaxInstallments);
    }
  }, [state.orgSettings]);

  const handleSaveLoanSettings = async () => {
    const performSaveLoanSettings = async () => {
      const updatedSettings = {
        ...(state.orgSettings || {}),
        loanRequestStartDay: parseInt(ruleStartDay) || 1,
        loanRequestEndDay: parseInt(ruleEndDay) || 10,
        maxMonthlyLoanSalaryPercent: parseFloat(ruleMaxMonthlyPercent) || 50,
        maxInstallmentLoanSalaryMultiplier: parseFloat(ruleMaxInstallmentMultiplier) || 2,
        allowCreditMedicineInstallments: Boolean(ruleAllowCreditMedicineInstallments),
        creditMedicineInstallmentMinAmount: parseFloat(ruleCreditMedicineInstallmentMinAmount) || 500,
        creditMedicineMaxInstallments: parseInt(ruleCreditMedicineMaxInstallments, 10) || 6
      };
      const updatedState = { ...state, orgSettings: updatedSettings };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.('✅ تم حفظ ضوابط وشروط السلف وتقسيط الأدوية للموظفين وتطبيقها فوراً!');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditCutoffRules',
        actionTitle: 'تعديل ضوابط ومواعيد السلف وتقسيط الأدوية',
        actionDetails: `النافذة: من يوم ${ruleStartDay} إلى ${ruleEndDay} - تقسيط الأدوية: ${ruleAllowCreditMedicineInstallments ? 'مفعل' : 'معطل'}`,
        onExecute: performSaveLoanSettings
      });
    } else {
      await performSaveLoanSettings();
    }
  };

  const employees = useMemo(() => state.employees || [], [state.employees]);
  const branches = useMemo(() => state.branches || [], [state.branches]);

  const loansList = React.useMemo(() => {
    const deletedSet = new Set((state._deletedIds || []).map(String));
    const directLoans = (state.loans || []).filter((l) => {
      if (!l) return false;
      const lId = String(l.id || '');
      const rawLId = lId.replace(/^(loan_|req_|medreq_)/, '');
      if (deletedSet.has(lId) || (rawLId && deletedSet.has(rawLId))) return false;
      if (l.status === 'rejected' || l.status === 'cancelled' || l.isCancelled) return false;
      return true;
    });

    const allLoanRequests = (state.requests || [])
      .filter((r) => {
        if (!r) return false;
        const rId = String(r.id || '');
        const rawRId = rId.replace(/^(loan_|req_|medreq_)/, '');
        if (deletedSet.has(rId) || (rawRId && deletedSet.has(rawRId))) return false;
        if (r.status === 'cancelled' || r.isCancelled || r.status === 'rejected') return false;

        const isLoanOrMeds = r.type === 'loan' || r.type === 'advance' || r.type === 'meds' || r.type === 'credit_medicine';
        if (!isLoanOrMeds) return false;

        return r.status === 'approved' || r.status === 'partial' || r.status === 'paid' || (r.adminApproved && r.status !== 'cancelled' && !r.isCancelled);
      })
      .map((r) => {
        const directLoan = directLoans.find((l) => String(l.id) === String(r.id) || (l.requestId && String(l.requestId) === String(r.id)));
        const history = (directLoan?.paymentsHistory && directLoan.paymentsHistory.length > 0)
          ? directLoan.paymentsHistory
          : (r.paymentsHistory || r.payments || r.paidHistory || []);
        const totalAmount = parseFloat(r.amount || r.totalAmount || directLoan?.amount) || 0;
        const historySum = history.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
        const rawPaid = directLoan?.paidAmount !== undefined
          ? Math.max(parseFloat(directLoan.paidAmount) || 0, parseFloat(r.paidAmount) || 0)
          : (parseFloat(r.paidAmount) || 0);
        const paidAmount = totalAmount > 0 
          ? Math.min(totalAmount, history.length > 0 ? historySum : rawPaid) 
          : (history.length > 0 ? historySum : rawPaid);

        const isMeds = r.type === 'meds' || r.type === 'credit_medicine';
        const empRecord = employees.find((e) => String(e.id) === String(r.employeeId));

        return {
          id: r.id,
          employeeId: r.employeeId,
          employeeName: r.employeeName || (empRecord?.name || 'موظف'),
          employeeCode: r.employeeCode || (empRecord?.code || 'CODE'),
          branchId: r.branchId || directLoan?.branchId || (empRecord?.branchId || ''),
          type: isMeds ? 'meds' : 'loan',
          loanType: r.loanType || 'monthly',
          typeLabel: isMeds
            ? (r.status === 'approved' ? (r.loanType === 'installment' ? 'أدوية آجل مقسطة معتمدة' : 'أدوية ومشتريات آجل معتمدة') : 'طلب أدوية آجل')
            : (r.status === 'approved' ? (r.loanType === 'installment' ? 'سلفة مقسطة معتمدة' : 'سلفة مالية معتمدة') : 'طلب سلفة مالية'),
          amount: parseFloat(r.amount || r.totalAmount) || 0,
          paidAmount: parseFloat(paidAmount) || 0,
          paymentsHistory: history,
          medsItems: r.medicines || r.medsItems || r.items || r.medsDetails || [],
          medicines: r.medicines || r.medsItems || r.items || r.medsDetails || [],
          monthsCount: parseInt(r.monthsCount || r.installmentsCount, 10) || 1,
          monthlyDeduction: r.monthlyDeduction || r.installmentAmount || null,
          dueMonth: r.dueMonth || r.firstInstallmentMonth || r.startMonth || null,
          firstInstallmentMonth: r.firstInstallmentMonth || r.startMonth || null,
          startMonth: r.startMonth || r.dueMonth || r.firstInstallmentMonth || null,
          installmentSchedule: Array.isArray(r.installmentSchedule) ? r.installmentSchedule : null,
          deferralsLog: Array.isArray(r.deferralsLog) ? r.deferralsLog : [],
          scheduleUpdatedAt: r.scheduleUpdatedAt || null,
          decisionRevision: directLoan?.decisionRevision ?? r.decisionRevision ?? 0,
          adminArchivedFromList: Boolean(directLoan?.adminArchivedFromList ?? r.adminArchivedFromList),
          adminArchivedAt: directLoan?.adminArchivedAt || r.adminArchivedAt || null,
          adminArchivedBy: directLoan?.adminArchivedBy || r.adminArchivedBy || null,
          adminArchiveReason: directLoan?.adminArchiveReason || r.adminArchiveReason || '',
          adminUnarchivedAt: directLoan?.adminUnarchivedAt || r.adminUnarchivedAt || null,
          adminUnarchivedBy: directLoan?.adminUnarchivedBy || r.adminUnarchivedBy || null,
          status: r.status || 'approved',
          notes: r.reason || r.details || r.notes || (isMeds ? 'طلب أدوية آجل' : 'طلب سلفة مالية'),
          date: r.date || (r.createdAt ? r.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
          createdAt: r.createdAt || new Date().toISOString()
        };
      });

    const map = new Map();
    allLoanRequests.forEach((item) => {
      map.set(String(item.id), item);
    });
    directLoans.forEach((l) => {
      if (l.status === 'rejected' || l.status === 'cancelled' || l.status === 'pending' || l.status === 'pending_admin') return;
      const idStr = String(l.id);
      const reqIdStr = l.requestId ? String(l.requestId) : null;
      const existing = map.get(idStr) || (reqIdStr ? map.get(reqIdStr) : null);
      if (reqIdStr && map.has(reqIdStr) && reqIdStr !== idStr) {
        map.delete(reqIdStr);
      }
      const history = (l.paymentsHistory && l.paymentsHistory.length > 0) ? l.paymentsHistory : (existing?.paymentsHistory || []);
      const historySum = history.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
      const total = parseFloat(l.amount || existing?.amount) || 0;
      const rawPaid = Math.max(parseFloat(l.paidAmount) || 0, parseFloat(existing?.paidAmount) || 0);
      const paid = total > 0 
        ? Math.min(total, history.length > 0 ? historySum : rawPaid)
        : (history.length > 0 ? historySum : rawPaid);

      map.set(idStr, {
        ...(existing || {}),
        ...l,
        branchId: l.branchId || existing?.branchId || (employees.find((e) => String(e.id) === String(l.employeeId))?.branchId || ''),
        adminArchivedFromList: l.adminArchivedFromList !== undefined ? Boolean(l.adminArchivedFromList) : Boolean(existing?.adminArchivedFromList),
        adminArchivedAt: l.adminArchivedAt || existing?.adminArchivedAt || null,
        adminArchivedBy: l.adminArchivedBy || existing?.adminArchivedBy || null,
        adminArchiveReason: l.adminArchiveReason || existing?.adminArchiveReason || '',
        adminUnarchivedAt: l.adminUnarchivedAt || existing?.adminUnarchivedAt || null,
        adminUnarchivedBy: l.adminUnarchivedBy || existing?.adminUnarchivedBy || null,
        paidAmount: paid,
        paymentsHistory: history,
        status: paid >= total && total > 0 ? 'paid' : (paid > 0 ? 'partial' : (l.status || existing?.status || 'approved'))
      });
    });
    return Array.from(map.values()).sort((a, b) => {
      const getT = (r) => {
        if (!r) return 0;
        if (r.createdAt) { const t = new Date(r.createdAt).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.timestamp) { const t = new Date(r.timestamp).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.updatedAt) { const t = new Date(r.updatedAt).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.id) {
          const parts = String(r.id).split('_');
          for (const p of parts) {
            const num = parseInt(p, 10);
            if (!isNaN(num) && num > 1000000000000) return num;
          }
        }
        if (r.startDate) { const t = new Date(r.startDate).getTime(); if (!isNaN(t) && t > 0) return t; }
        if (r.date) { const t = new Date(r.date).getTime(); if (!isNaN(t) && t > 0) return t; }
        return 0;
      };
      return getT(b) - getT(a);
    });
  }, [state.loans, state.requests, state._deletedIds, employees]);

  const computedLoanCycleMonth = useMemo(() => {
    const effDate = loanDate || getRealTodayStr();
    return getPayrollMonthForDate(effDate, state.orgSettings || {});
  }, [loanDate, state.orgSettings]);

  const computedLoanCycleRange = useMemo(() => {
    return getCycleDateRange(computedLoanCycleMonth, state.orgSettings || {});
  }, [computedLoanCycleMonth, state.orgSettings]);

  const isComputedCycleFrozen = useMemo(() => {
    return isPayrollMonthFrozen(computedLoanCycleMonth, state.orgSettings || {});
  }, [computedLoanCycleMonth, state.orgSettings]);

  const isComputedCycleSettled = Boolean(state.orgSettings?.payrollLoanSettlements?.[computedLoanCycleMonth]?.settled);
  const isComputedCycleEnded = useMemo(() => {
    return isCycleEnded(computedLoanCycleMonth, state.orgSettings || {});
  }, [computedLoanCycleMonth, state.orgSettings]);

  const liveSettlementPreview = useMemo(() => {
    return inspectLoansSettlementPreview(state || {});
  }, [state]);

  const handleLoanDateChange = (newDateVal) => {
    setLoanDate(newDateVal);
    if (newDateVal) {
      const targetCycleMonth = getPayrollMonthForDate(newDateVal, state.orgSettings || {});
      if (targetCycleMonth) {
        setFirstInstallmentMonth(targetCycleMonth);
      }
    }
  };

  // بناء الدليل التنفيذي المفصل (إخفاء الموظفين بدون سلف + التصنيف الثلاثي + الأرشيف)
  const executiveDirectory = useMemo(() => {
    return buildExecutiveLoansDirectory({
      employees,
      loansList,
      branches,
      filterBranch,
      filterStatus,
      searchQuery,
      orgSettings: state.orgSettings || {},
      deletedIds: state._deletedIds || []
    });
  }, [employees, loansList, branches, filterBranch, filterStatus, searchQuery, state.orgSettings, state._deletedIds]);

  const {
    visibleEmployees,
    archivedEmployees,
    monthlyCards,
    installmentCards,
    medsCards,
    bucketStats,
    statusFilterCounts
  } = executiveDirectory;

  const handleAddEntry = async (e) => {
    e.preventDefault();
    const parsed = parseFloat(amount);
    if (!targetEmpId || !parsed || parsed <= 0) {
      showToast?.('يرجى اختيار الموظف وإدخال المبلغ بشكل صحيح');
      return;
    }

    const empObj = employees.find((e) => e.id === targetEmpId);
    const isInst = loanRepayPlan === 'installment';
    const months = isInst ? Math.max(2, parseInt(loanMonthsCount, 10) || 2) : 1;
    const monthlyDeduction = isInst ? Math.round((parsed / months) * 100) / 100 : parsed;
    const entryId = `loan_${Date.now()}`;
    const effectiveDate = loanDate || getRealTodayStr();
    const effectivePayrollMonth = getPayrollMonthForDate(effectiveDate, state.orgSettings || {}) || effectiveDate.slice(0, 7);
    const effectiveStartMonth = isInst ? (firstInstallmentMonth || effectivePayrollMonth) : effectivePayrollMonth;

    const performAddEntry = async () => {
      const newLoan = {
        id: entryId,
        employeeId: targetEmpId,
        employeeName: empObj?.name || '',
        employeeCode: empObj?.code || '',
        branchId: empObj?.branchId || '',
        type: entryType,
        loanType: isInst ? 'installment' : 'monthly',
        typeLabel: entryType === 'loan' ? (isInst ? `سلفة مقسطة معتمدة (${months} شهور)` : 'سلفة مالية معتمدة') : (isInst ? `أدوية ومشتريات آجل مقسطة (${months} شهور)` : 'أدوية ومشتريات آجل معتمدة'),
        amount: parsed,
        paidAmount: 0,
        monthsCount: months,
        installmentsCount: months,
        monthlyDeduction: monthlyDeduction,
        installmentAmount: monthlyDeduction,
        dueMonth: effectiveStartMonth,
        firstInstallmentMonth: isInst ? effectiveStartMonth : null,
        startMonth: effectiveStartMonth,
        status: 'approved',
        adminApproved: true,
        branchApproved: true,
        notes: notes.trim() || (entryType === 'loan' ? 'سلفة مالية مسجلة من الإدارة العليا' : 'مشتريات أدوية آجل'),
        reason: notes.trim() || (entryType === 'loan' ? 'سلفة مالية مسجلة من الإدارة العليا' : 'مشتريات أدوية آجل'),
        date: effectiveDate,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        paymentsHistory: []
      };

      const updatedLoans = [newLoan, ...(state.loans || [])];
      const updatedRequests = [newLoan, ...(state.requests || [])];
      const updatedState = { ...state, loans: updatedLoans, requests: updatedRequests };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      showToast?.(`✅ تم تسجيل واعتماد ${entryType === 'loan' ? 'السلفة' : 'الأدوية الآجل'} للموظف ${empObj?.name} بنجاح!`);
      setAmount('');
      setNotes('');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: entryType === 'loan' ? 'صرف وتسجيل سلفة مالية' : 'صرف وتسجيل أدوية آجل',
        actionDetails: `الموظف: ${empObj?.name} - المبلغ: ${parsed} ج.م`,
        onExecute: performAddEntry
      });
    } else {
      await performAddEntry();
    }
  };

  // Form State for Payment Modal
  const [payingLoanId, setPayingLoanId] = useState(null);
  const [payInputAmount, setPayInputAmount] = useState('');
  const [payInputNotes, setPayInputNotes] = useState('');
  const [expandedPaymentsLoanId, setExpandedPaymentsLoanId] = useState(null);

  const syncMutatedLoanIntoState = async (updatedLoan, { revertedIds = [], restoredIds = [], persistWithSaveState = false } = {}) => {
    const idStr = String(updatedLoan.id);
    const reqIdStr = updatedLoan.requestId ? String(updatedLoan.requestId) : idStr;

    let loansArr = [...(state.loans || [])];
    let foundInLoans = false;
    loansArr = loansArr.map((l) => {
      if (l && (String(l.id) === idStr || String(l.requestId) === idStr || String(l.id) === reqIdStr)) {
        foundInLoans = true;
        return { ...l, ...updatedLoan, id: l.id };
      }
      return l;
    });
    if (!foundInLoans) loansArr.unshift(updatedLoan);

    const reqsArr = (state.requests || []).map((r) => {
      if (r && (String(r.id) === idStr || String(r.id) === reqIdStr)) {
        return { ...r, ...updatedLoan, id: r.id };
      }
      return r;
    });

    let adjsArr = [...(state.adjustments || [])];
    if (updatedLoan.status === 'paid') {
      adjsArr = adjsArr.filter((a) => {
        if (!a) return false;
        const aId = String(a.loanId || a.requestId || a.id || '');
        return aId !== idStr && aId !== reqIdStr && a.id !== `adj_loan_${idStr}`;
      });
    }

    const delSet = new Set((state._deletedIds || []).map(String));
    revertedIds.forEach((rid) => rid && delSet.add(String(rid)));
    restoredIds.forEach((rid) => rid && delSet.delete(String(rid)));

    const updatedState = {
      ...state,
      loans: loansArr,
      requests: reqsArr,
      adjustments: adjsArr,
      _deletedIds: Array.from(delSet).slice(-25000)
    };
    if (setState) setState(updatedState);
    saveStateLocally(updatedState).catch(() => {});
    if (persistWithSaveState && saveState) await saveState(updatedState);
    return updatedState;
  };

  const handleConfirmDeferLoan = async ({ loan, fromMonth, toMonth, shiftRemaining, reason }) => {
    if (!loan) return;
    const performDefer = async () => {
      setIsDeferSubmitting(true);
      try {
        try {
          const srv = await apiDeferLoan({
            loanId: loan.id,
            requestId: loan.requestId || null,
            fromMonth,
            toMonth,
            shiftRemaining,
            reason
          });
          if (srv?.success && srv?.loan) {
            await syncMutatedLoanIntoState(srv.loan, {
              revertedIds: srv.revertedAutoPaymentId ? [srv.revertedAutoPaymentId] : []
            });
            showToast?.(`✅ تم تأجيل استحقاق السلفة من (${fromMonth}) إلى (${toMonth}) بنجاح!`);
            setDeferringLoan(null);
            return;
          }
        } catch (apiErr) {
          if (apiErr?.status && apiErr.status >= 400 && apiErr.status < 500) {
            showToast?.(`⚠️ ${apiErr.message || 'تعذر تنفيذ التأجيل'}`);
            return;
          }
        }
        const localRes = applyLoanDeferral(loan, {
          fromMonth,
          toMonth,
          shiftRemaining,
          reason,
          orgSettings: state.orgSettings || {}
        });
        await syncMutatedLoanIntoState(localRes.updatedLoan, {
          revertedIds: localRes.revertedAutoPaymentId ? [localRes.revertedAutoPaymentId] : [],
          restoredIds: localRes.settledNewMonthPayment?.id ? [localRes.settledNewMonthPayment.id] : [],
          persistWithSaveState: true
        });
        showToast?.(`✅ تم تأجيل استحقاق السلفة من (${fromMonth}) إلى (${toMonth}) (حفظ محلي ومزامنة)!`);
        setDeferringLoan(null);
      } catch (err) {
        showToast?.(`⚠️ ${err?.message || 'حدث خطأ أثناء التأجيل'}`);
      } finally {
        setIsDeferSubmitting(false);
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: `تأجيل استحقاق سلفة (${loan.employeeName || loan.id})`,
        actionDetails: `من شهر ${fromMonth} إلى شهر ${toMonth}`,
        onExecute: performDefer
      });
    } else {
      await performDefer();
    }
  };

  const handleRecordPayment = async (targetLoanId, payAmountStr, noteStr = '', explicitAllocationMode = null) => {
    const parsedPay = parseFloat(payAmountStr);
    if (!targetLoanId || !parsedPay || parsedPay <= 0) {
      showToast?.('يرجى إدخال مبلغ دفع صحيح أكبر من صفر');
      return;
    }

    const targetLoan = loansList.find((l) => String(l.id) === String(targetLoanId) || String(l.requestId) === String(targetLoanId));
    if (!targetLoan) {
      showToast?.('لم يتم العثور على السلفة');
      return;
    }

    const preview = previewManualPaymentAllocation(targetLoan, {
      amount: parsedPay,
      targetMonth: payTargetMonth || null,
      orgSettings: state.orgSettings || {}
    });

    if (preview.isOverpayment && !preview.isFullPayoff && !explicitAllocationMode) {
      setOverpaySelectedMode('fifo');
      setOverpayChoiceModalData({
        loan: targetLoan,
        preview,
        amountStr: String(parsedPay),
        noteStr,
        targetMonth: preview.targetMonth
      });
      return;
    }

    const chosenMode = explicitAllocationMode || 'fifo';

    const performRecordPayment = async () => {
      setIsPaySubmitting(true);
      try {
        try {
          const srv = await apiRecordLoanPayment({
            loanId: targetLoan.id,
            requestId: targetLoan.requestId || null,
            amount: parsedPay,
            targetMonth: preview.targetMonth,
            allocationMode: chosenMode,
            date: getRealTodayStr(),
            note: noteStr.trim() || (preview.isFullPayoff ? 'سداد وتسوية مبكرة خارج مسير الرواتب' : 'سداد دفعة سلفة مالية/آجل')
          });
          if (srv?.success && srv?.loan) {
            await syncMutatedLoanIntoState(srv.loan);
            showToast?.(`✅ تم تسجيل سداد مبلغ ${parsedPay} ج.م لدورة ${preview.targetMonth} وتحديث جدول الأقساط!`);
            setOverpayChoiceModalData(null);
            setPayingLoanId(null);
            setPayInputAmount('');
            setPayInputNotes('');
            return;
          }
        } catch (apiErr) {
          if (apiErr?.status && apiErr.status >= 400 && apiErr.status < 500) {
            showToast?.(`⚠️ ${apiErr.message || 'تعذر تسجيل السداد'}`);
            return;
          }
        }

        const localRes = applyManualPaymentToSchedule(targetLoan, {
          amount: parsedPay,
          targetMonth: preview.targetMonth,
          allocationMode: chosenMode,
          date: getRealTodayStr(),
          note: noteStr.trim() || (preview.isFullPayoff ? 'سداد وتسوية مبكرة خارج مسير الرواتب' : 'سداد دفعة سلفة مالية/آجل'),
          orgSettings: state.orgSettings || {}
        });
        await syncMutatedLoanIntoState(localRes.updatedLoan, { persistWithSaveState: true });
        showToast?.(`✅ تم تسجيل سداد مبلغ ${parsedPay} ج.م بنجاح وتحديث مديونية الموظف!`);
        setOverpayChoiceModalData(null);
        setPayingLoanId(null);
        setPayInputAmount('');
        setPayInputNotes('');
      } catch (err) {
        showToast?.(`⚠️ ${err?.message || 'حدث خطأ أثناء تسجيل السداد'}`);
      } finally {
        setIsPaySubmitting(false);
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: 'تسجيل سداد دفعة سلفة/آجل',
        actionDetails: `المبلغ: ${parsedPay} ج.م (دورة ${preview.targetMonth})`,
        onExecute: performRecordPayment
      });
    } else {
      await performRecordPayment();
    }
  };

  // ── أرشفة / استعادة السلف المسددة بالكامل من القائمة التنفيذية ──
  const handleArchiveSettledLoans = async ({ employee = null, loanIds = null, archived = true, reason = '' } = {}) => {
    const employeeId = employee?.id || null;
    const targetName = employee ? getEmpDisplayName(employee) : 'الموظف';
    const normalizedLoanIds = Array.isArray(loanIds) && loanIds.length > 0 ? loanIds.map((id) => String(id)) : [];
    const targetState = (employeeId || normalizedLoanIds.length > 0)
      ? { employeeId: employeeId ? String(employeeId) : null, loanIds: normalizedLoanIds }
      : 'busy';

    const isConfirmed = await showConfirm({
      title: archived ? 'إزالة السلف المسددة من القائمة' : 'استعادة السلف للقائمة التنفيذية',
      message: archived
        ? `هل تريد إزالة السلف المسددة بالكامل للموظف (${targetName}) من الدليل التنفيذي ونقلها إلى الأرشيف؟\nلن يتم حذف أي سجل مالي، وستظل الدفعات ظاهرة في مسير الرواتب وبوابة الموظف ويمكن استعادتها في أي وقت.`
        : `هل تريد استعادة السلف المؤرشفة للموظف (${targetName}) لتظهر مجدداً في الدليل التنفيذي؟`,
      confirmText: archived ? 'نعم، إزالة للأرشيف' : 'نعم، استعادة للقائمة',
      cancelText: 'تراجع',
      type: archived ? 'warning' : 'info',
      icon: archived ? '🧹' : '↩️'
    });
    if (!isConfirmed) return;

    const performArchive = async () => {
      setArchivingTargetId(targetState);
      const actorName = state.currentUser?.name || state.loggedUser?.name || 'الإدارة العليا';
      const defaultReason = archived ? 'إزالة السلف المسددة من الدليل التنفيذي' : 'استعادة السلف إلى الدليل التنفيذي';
      const finalReason = reason || defaultReason;
      try {
        try {
          const srv = await apiArchiveSettledLoans({
            employeeId,
            loanIds: Array.isArray(loanIds) && loanIds.length > 0 ? loanIds : undefined,
            archived,
            actorName,
            reason: finalReason
          });
          if (srv?.success) {
            const localSynced = archiveSettledLoansAcrossCollections(state, {
              employeeId,
              loanIds,
              archived,
              actorName,
              reason: finalReason,
              nowIso: srv.updated_at || new Date().toISOString()
            });
            const srvById = new Map((srv.loans || []).filter(Boolean).map((l) => [String(l.id), l]));
            const nextState = {
              ...state,
              loans: localSynced.updatedLoans.map((l) => (l && srvById.has(String(l.id)) ? { ...l, ...srvById.get(String(l.id)), id: l.id } : l)),
              requests: localSynced.updatedRequests.map((r) => (r && srvById.has(String(r.id)) ? { ...r, ...srvById.get(String(r.id)), id: r.id } : r))
            };
            if (setState) setState(nextState);
            saveStateLocally(nextState).catch(() => {});
            showToast?.(
              archived
                ? `✅ تم نقل السلف المسددة للموظف (${targetName}) إلى الأرشيف بنجاح!`
                : `✅ تم استعادة السلف للموظف (${targetName}) إلى الدليل التنفيذي!`
            );
            return;
          }
        } catch (apiErr) {
          if (apiErr?.status && apiErr.status >= 400 && apiErr.status < 500) {
            showToast?.(`⚠️ ${apiErr.message || 'تعذر تنفيذ الأرشفة: تأكد من تمام سداد جميع السلف المحددة'}`);
            return;
          }
        }

        const localRes = archiveSettledLoansAcrossCollections(state, {
          employeeId,
          loanIds,
          archived,
          actorName,
          reason: finalReason
        });
        const nextState = {
          ...state,
          loans: localRes.updatedLoans,
          requests: localRes.updatedRequests
        };
        if (setState) setState(nextState);
        saveStateLocally(nextState).catch(() => {});
        if (saveState) await saveState(nextState);
        showToast?.(
          archived
            ? `✅ تم نقل السلف المسددة للموظف (${targetName}) إلى الأرشيف (حفظ محلي ومزامنة)!`
            : `✅ تم استعادة السلف للموظف (${targetName}) إلى الدليل التنفيذي!`
        );
      } catch (err) {
        showToast?.(`⚠️ ${err?.message || 'حدث خطأ أثناء تحديث أرشيف السلف'}`);
      } finally {
        setArchivingTargetId(null);
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: archived ? `إزالة السلف المسددة (${targetName})` : `استعادة سلف مؤرشفة (${targetName})`,
        actionDetails: archived ? 'نقل السلف المسددة بالكامل من القائمة التنفيذية إلى الأرشيف' : 'إعادة إظهار السلف في القائمة التنفيذية',
        onExecute: performArchive
      });
    } else {
      await performArchive();
    }
  };

  const handleOpenEmployeeModal = (emp, typeFilter = 'all') => {
    if (!emp) return;
    setModalStatusFilter('all');
    setModalTypeFilter(typeFilter || 'all');
    setPayingLoanId(null);
    setSelectedEmpModal(emp);
  };

  const handlePayLoanFromCard = (loan) => {
    if (!loan) return;
    const empObj = loan.employee || employees.find((e) => String(e.id) === String(loan.employeeId)) || {
      id: loan.employeeId,
      name: loan.employeeName || 'موظف',
      code: loan.employeeCode || ''
    };
    const m = loan._metrics || computeLoanItemMetrics(loan, state.orgSettings || {}, { deletedIds: state._deletedIds || [] });
    const firstUnpaid = (m.schedule || []).find((e) => e.status !== 'paid');
    const suggestedPay = firstUnpaid ? Math.max(0, firstUnpaid.amount - (firstUnpaid.paidAmount || 0)) : m.remaining;
    setModalStatusFilter('all');
    setModalTypeFilter('all');
    setSelectedEmpModal(empObj);
    setPayingLoanId(loan.id);
    setPayTargetMonth(firstUnpaid?.dueMonth || m.nextDueMonth || '');
    setPayInputAmount(String(suggestedPay > 0 ? suggestedPay : m.remaining));
    setPayInputNotes('');
  };

  // ── Handle Delete Loan ──
  const handleDeleteLoan = async (loanId) => {
    if (!loanId) return;
    const loan = loansList.find((l) => String(l.id) === String(loanId));
    const isConfirmed = await showConfirm({
      title: 'حذف السلفة نهائياً',
      message: `هل أنت متأكد من حذف هذه السلفة نهائياً للموظف (${loan?.employeeName || 'الموظف'})؟\nسيتم إلغاء السلفة وكافة استقطاعاتها المستقبلية فوراً وحذفها نهائياً من قاعدة البيانات.`,
      confirmText: 'نعم، احذف السلفة نهائياً',
      cancelText: 'إلغاء وتراجع',
      type: 'danger',
      icon: '🗑️'
    });
    if (!isConfirmed) return;

    const performDelete = async () => {
      const idStr = String(loanId);
      const rawId = idStr.replace(/^(loan_|req_|medreq_)/, '');
      const reqId = loan?.requestId ? String(loan.requestId) : idStr;
      const rawReqId = reqId.replace(/^(loan_|req_|medreq_)/, '');

      const matchesTarget = (item) => {
        if (!item) return false;
        const itemId = String(item.id || '');
        const itemReqId = String(item.requestId || '');
        const itemLoanId = String(item.loanId || '');
        const rawItemId = itemId.replace(/^(loan_|req_|medreq_|adj_loan_)/, '');
        return itemId === idStr ||
               itemId === reqId ||
               rawItemId === rawId ||
               (rawReqId && rawItemId === rawReqId) ||
               itemReqId === idStr ||
               itemReqId === reqId ||
               itemLoanId === idStr ||
               itemLoanId === reqId;
      };

      const updatedLoans = (state.loans || []).filter((l) => !matchesTarget(l));
      const updatedRequests = (state.requests || []).filter((r) => !matchesTarget(r));
      const updatedAdjustments = (state.adjustments || []).filter((a) => !matchesTarget(a) && a.id !== `adj_loan_${idStr}`);

      const targetDeletedIds = [
        idStr,
        rawId,
        reqId,
        rawReqId,
        `loan_${idStr}`,
        `loan_${rawId}`,
        `req_${idStr}`,
        `req_${rawId}`,
        `adj_loan_${idStr}`,
        `adj_loan_${rawId}`
      ].filter(Boolean);

      const updatedDeletedIds = Array.from(new Set([...(state._deletedIds || []), ...targetDeletedIds])).slice(-25000);

      const updatedState = {
        ...state,
        loans: updatedLoans,
        requests: updatedRequests,
        adjustments: updatedAdjustments,
        _deletedIds: updatedDeletedIds
      };

      // 1. الحذف النهائي البات للسيرفر وقاعدة البيانات وقاعدة البيانات المحلية
      try {
        await hardDeleteEntityFast('loan', idStr);
        if (reqId && reqId !== idStr) {
          await hardDeleteEntityFast('request', reqId);
        }
      } catch (err) {
        console.warn('[LoansMedsModule] hardDelete warning:', err);
      }

      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.('✅ تم حذف السلفة نهائياً وإلغاء كافة استقطاعاتها');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: `حذف سلفة الموظف (${loan?.employeeName || loanId})`,
        actionDetails: `المبلغ: ${loan?.amount} ج.م`,
        onExecute: performDelete
      });
    } else {
      await performDelete();
    }
  };

  // ── Handle Open Edit Loan ──
  const handleOpenEditLoan = (loan) => {
    const baseDate = loan.date || (loan.createdAt ? String(loan.createdAt).slice(0, 10) : getRealTodayStr());
    const dateDerivedMonth = getPayrollMonthForDate(baseDate, state.orgSettings || {});
    const resolvedDueMonth = loan.dueMonth || loan.firstInstallmentMonth || loan.startMonth || dateDerivedMonth;
    setEditingLoan(loan);
    setEditDate(baseDate);
    setEditAmount(String(loan.amount || loan.totalAmount || ''));
    setEditLoanType(loan.loanType || (loan.monthsCount > 1 ? 'installment' : 'monthly'));
    setEditMonthsCount(String(loan.monthsCount || 2));
    setEditMonthlyDeduction(String(loan.monthlyDeduction || loan.installmentAmount || ''));
    setEditFirstMonth(resolvedDueMonth);
    setEditDueMonthCustomized(Boolean(resolvedDueMonth && dateDerivedMonth && resolvedDueMonth !== dateDerivedMonth));
    setEditNotes(loan.notes || loan.reason || '');
  };

  // ── Handle Save Edited Loan ──
  const handleSaveEditedLoan = async () => {
    if (!editingLoan) return;
    const newAmt = parseFloat(editAmount);
    if (!newAmt || newAmt <= 0) {
      showToast?.('يرجى إدخال مبلغ صحيح أكبر من صفر');
      return;
    }
    const isInst = editLoanType === 'installment';
    const mCount = isInst ? Math.max(1, parseInt(editMonthsCount, 10) || 1) : 1;
    const mDed = isInst ? (parseFloat(editMonthlyDeduction) || Math.ceil(newAmt / mCount)) : newAmt;
    const effectiveEditDate = editDate || editingLoan.date || getRealTodayStr();
    const editCycleMonth = getPayrollMonthForDate(effectiveEditDate, state.orgSettings || {});
    const targetDueMonth = editFirstMonth || editCycleMonth;

    if (isCycleFrozen(targetDueMonth, state.orgSettings || {})) {
      showToast?.(`🔒 دورة شهر (${targetDueMonth}) مجمدة بالفعل ولا يمكن جدولة السلفة عليها.`);
      return;
    }

    const performSave = async () => {
      const updatesPayload = {
        date: effectiveEditDate,
        amount: newAmt,
        loanType: editLoanType,
        monthsCount: mCount,
        monthlyDeduction: mDed,
        dueMonth: targetDueMonth,
        firstInstallmentMonth: isInst ? targetDueMonth : null,
        notes: editNotes.trim()
      };

      try {
        try {
          const srv = await apiUpdateLoanSchedule({
            loanId: editingLoan.id,
            requestId: editingLoan.requestId || null,
            updates: updatesPayload
          });
          if (srv?.success && srv?.loan) {
            await syncMutatedLoanIntoState(srv.loan, {
              revertedIds: srv.revertedAutoPaymentIds || []
            });
            showToast?.('✅ تم تحديث بيانات السلفة وجدول استحقاقها بنجاح');
            setEditingLoan(null);
            return;
          }
        } catch (apiErr) {
          if (apiErr?.status && apiErr.status >= 400 && apiErr.status < 500) {
            showToast?.(`⚠️ ${apiErr.message || 'تعذر حفظ التعديلات'}`);
            return;
          }
        }

        const localRes = applyLoanScheduleUpdate(editingLoan, {
          ...updatesPayload,
          orgSettings: state.orgSettings || {}
        });
        await syncMutatedLoanIntoState(localRes.updatedLoan, {
          revertedIds: localRes.revertedAutoPaymentIds || [],
          persistWithSaveState: true
        });
        showToast?.('✅ تم تحديث بيانات السلفة بنجاح');
        setEditingLoan(null);
      } catch (err) {
        showToast?.(`⚠️ ${err?.message || 'حدث خطأ أثناء تعديل السلفة'}`);
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: `تعديل سلفة الموظف (${editingLoan.employeeName || editingLoan.id})`,
        actionDetails: `المبلغ المعدل: ${newAmt} ج.م — استحقاق: ${targetDueMonth}`,
        onExecute: performSave
      });
    } else {
      await performSave();
    }
  };

  // ── Handle Open Convert Loan ──
  const handleOpenConvertLoan = (loan) => {
    setConvertingLoan(loan);
    const rem = Math.max(0, (parseFloat(loan.amount) || 0) - (parseFloat(loan.paidAmount) || 0));
    setConvertMonthsCount('3');
    setConvertFirstMonth(loan.dueMonth || loan.startMonth || getActivePayrollMonth(state.orgSettings || {}) || new Date().toISOString().slice(0, 7));
    setConvertMonthlyDeduction(String(Math.ceil(rem / 3)));
  };

  // ── Handle Save Convert to Installments ──
  const handleSaveConvertToInstallments = async () => {
    if (!convertingLoan) return;
    const mCount = Math.max(2, parseInt(convertMonthsCount, 10) || 2);
    const rem = Math.max(0, (parseFloat(convertingLoan.amount) || 0) - (parseFloat(convertingLoan.paidAmount) || 0));
    const mDed = parseFloat(convertMonthlyDeduction) || Math.ceil(rem / mCount);

    if (isCycleFrozen(convertFirstMonth, state.orgSettings || {})) {
      showToast?.(`🔒 دورة شهر (${convertFirstMonth}) مجمدة بالفعل ولا يمكن بدء الأقساط عليها.`);
      return;
    }

    const performConvert = async () => {
      const updatesPayload = {
        loanType: 'installment',
        monthsCount: mCount,
        monthlyDeduction: mDed,
        dueMonth: convertFirstMonth,
        firstInstallmentMonth: convertFirstMonth
      };

      try {
        try {
          const srv = await apiUpdateLoanSchedule({
            loanId: convertingLoan.id,
            requestId: convertingLoan.requestId || null,
            updates: updatesPayload
          });
          if (srv?.success && srv?.loan) {
            await syncMutatedLoanIntoState(srv.loan, {
              revertedIds: srv.revertedAutoPaymentIds || []
            });
            showToast?.(`✅ تم تحويل السلفة إلى مقسطة على ${mCount} شهور تبدأ من شهر ${convertFirstMonth}`);
            setConvertingLoan(null);
            return;
          }
        } catch (apiErr) {
          if (apiErr?.status && apiErr.status >= 400 && apiErr.status < 500) {
            showToast?.(`⚠️ ${apiErr.message || 'تعذر التحويل لمقسطة'}`);
            return;
          }
        }

        const localRes = applyLoanScheduleUpdate(convertingLoan, {
          ...updatesPayload,
          orgSettings: state.orgSettings || {}
        });
        await syncMutatedLoanIntoState(localRes.updatedLoan, {
          revertedIds: localRes.revertedAutoPaymentIds || [],
          persistWithSaveState: true
        });
        showToast?.(`✅ تم تحويل السلفة إلى مقسطة على ${mCount} شهور تبدأ من شهر ${convertFirstMonth}`);
        setConvertingLoan(null);
      } catch (err) {
        showToast?.(`⚠️ ${err?.message || 'حدث خطأ أثناء التحويل لمقسطة'}`);
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: `تحويل سلفة الموظف (${convertingLoan.employeeName || convertingLoan.id}) إلى مقسطة`,
        actionDetails: `عدد الشهور: ${mCount} - القسط: ${mDed} ج.م`,
        onExecute: performConvert
      });
    } else {
      await performConvert();
    }
  };

  // فحص وتسوية أي دورة منتهية تلقائياً عند فتح شاشة السلف (يُحظر تجاوز قفل المالك lockApproveLoans)
  useEffect(() => {
    if (!state) return;
    if (state.ownerSecuritySettings?.locks?.lockApproveLoans) return;
    const res = checkAndAutoSettleExpiredPayrollLoans(state);
    if (res.shouldUpdate && setState) {
      setState(res.nextState);
      if (saveState) saveState(res.nextState);
    }
  }, []);

  const handleAutoCloseMonthlyInstallments = () => {
    const preview = inspectLoansSettlementPreview(state);
    setAutoSettlePreview(preview);
    setAutoSettleModalOpen(true);
  };

  const handleConfirmAutoSettlement = async (selectedEntries = []) => {
    if (!Array.isArray(selectedEntries) || selectedEntries.length === 0) {
      showToast?.('يرجى تحديد سلفة أو قسط واحد على الأقل من الدورات المنتهية للتطبيق.');
      return;
    }

    const performAutoClose = async () => {
      setIsApplyingAutoSettle(true);
      try {
        const res = applySelectedLoanSettlements(state, selectedEntries);
        if (res.blockedUnendedMonths?.length > 0 && res.settledCount === 0) {
          showToast?.(`🔒 لا يمكن إغلاق أو تسوية الدورة (${res.blockedUnendedMonths.join(', ')}) قبل انتهاء تاريخها.`);
          return;
        }

        if (res.settledCount > 0) {
          if (setState) setState(res.nextState);
          if (saveState) await saveState(res.nextState);
          showToast?.(
            `✅ تم خصم وتأكيد سداد ${res.settledCount} سلفة/قسط بإجمالي ${fmt(res.totalAmountCollected)} ج.م للدورات (${res.settledMonths.join('، ')})!`
          );
        } else {
          showToast?.('ℹ️ جميع الأقساط المحددة مسددة وموثقة مسبقاً.');
        }

        setAutoSettleModalOpen(false);
        setAutoSettlePreview(null);
      } finally {
        setIsApplyingAutoSettle(false);
      }
    };

    const monthsLabel = Array.from(new Set(selectedEntries.map((e) => e.monthStr))).join('، ');
    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: 'الخصم التلقائي لأقساط السلف المنتهية / بأثر رجعي',
        actionDetails: `عدد البنود: ${selectedEntries.length} • الدورات: ${monthsLabel}`,
        onExecute: performAutoClose
      });
    } else {
      await performAutoClose();
    }
  };

  return (
    <div className="bylaws-card" style={{ fontFamily: "'Tajawal', sans-serif" }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--text)' }}>
            💳 إدارة السلف والأدوية الآجل للموظفين
          </h2>
          <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '14px' }}>
            متابعة إجمالي المبالغ الممنوحة كسلف وأدوية آجل ورصيد المتبقي وحالات السداد
          </p>
        </div>
      </div>

      {/* Top Banner Stat Cards (4 Sharp Executive Buckets) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(215px, 1fr))', gap: '14px', marginBottom: '20px' }}>
        <div style={{ background: 'linear-gradient(135deg, #0d9488, #0f766e)', color: '#fff', padding: '16px 18px', borderRadius: '12px' }}>
          <span style={{ fontSize: '12.5px', opacity: 0.92 }}>💵 إجمالي السلف الشهرية</span>
          <h3 style={{ margin: '5px 0 4px 0', fontSize: '23px', fontWeight: '900' }}>{fmt(bucketStats.monthly.total)} ج.م</h3>
          <div style={{ fontSize: '11.5px', opacity: 0.9 }}>
            متبقي: <strong>{fmt(bucketStats.monthly.remaining)} ج.م</strong> • {bucketStats.monthly.count} سلفة
          </div>
        </div>

        <div style={{ background: 'linear-gradient(135deg, #2563eb, #1d4ed8)', color: '#fff', padding: '16px 18px', borderRadius: '12px' }}>
          <span style={{ fontSize: '12.5px', opacity: 0.92 }}>📅 إجمالي السلف المقسطة</span>
          <h3 style={{ margin: '5px 0 4px 0', fontSize: '23px', fontWeight: '900' }}>{fmt(bucketStats.installment.total)} ج.م</h3>
          <div style={{ fontSize: '11.5px', opacity: 0.9 }}>
            متبقي: <strong>{fmt(bucketStats.installment.remaining)} ج.م</strong> • قسط شهري: {fmt(bucketStats.installment.monthlyInstallmentSum)} ج.م
          </div>
        </div>

        <div style={{ background: 'linear-gradient(135deg, #d97706, #b45309)', color: '#fff', padding: '16px 18px', borderRadius: '12px' }}>
          <span style={{ fontSize: '12.5px', opacity: 0.92 }}>💊 إجمالي الأدوية الآجل</span>
          <h3 style={{ margin: '5px 0 4px 0', fontSize: '23px', fontWeight: '900' }}>{fmt(bucketStats.meds.total)} ج.م</h3>
          <div style={{ fontSize: '11.5px', opacity: 0.9 }}>
            متبقي: <strong>{fmt(bucketStats.meds.remaining)} ج.م</strong> • {bucketStats.meds.count} طلب
          </div>
        </div>

        <div style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)', color: '#fff', padding: '16px 18px', borderRadius: '12px' }}>
          <span style={{ fontSize: '12.5px', opacity: 0.92 }}>⚠️ إجمالي المتبقي للتحصيل</span>
          <h3 style={{ margin: '5px 0 4px 0', fontSize: '23px', fontWeight: '900' }}>{fmt(bucketStats.overall.remaining)} ج.م</h3>
          <div style={{ fontSize: '11.5px', opacity: 0.9 }}>
            مدفوع: <strong>{fmt(bucketStats.overall.paid)} ج.م</strong> من {fmt(bucketStats.overall.total)} ج.م
          </div>
        </div>
      </div>

      <div style={{ marginBottom: '18px', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        {liveSettlementPreview.retroactiveItems?.length > 0 && (
          <span className="badge badge-warning" style={{ fontSize: '12px', padding: '6px 10px' }}>
            🕒 {liveSettlementPreview.retroactiveItems.length} سلفة بأثر رجعي على دورة منتهية جاهزة للتسوية
          </span>
        )}
        <button className="btn btn-start" onClick={handleAutoCloseMonthlyInstallments} style={{ background: '#0f766e', padding: '8px 16px', fontSize: '13.5px', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <span>⚡ تطبيق الخصم وسداد الأقساط الشهري التلقائي</span>
          {liveSettlementPreview.totalSettleableCount > 0 && (
            <span style={{ background: '#f59e0b', color: '#fff', borderRadius: '999px', padding: '1px 8px', fontSize: '11.5px', fontWeight: '800' }}>
              {liveSettlementPreview.totalSettleableCount}
            </span>
          )}
        </button>
      </div>

      {/* ── Loan Application Rules & Thresholds ── */}
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '20px', borderRadius: '14px', marginBottom: '24px', boxShadow: '0 2px 10px rgba(0,0,0,0.03)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h4 style={{ margin: 0, fontFamily: 'Cairo', color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '15px' }}>
              💳 ضوابط وشروط تقديم السلف للموظفين
            </h4>
            <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: '13px' }}>
              تحديد نافذة التقديم الشهرية، والنسبة القصوى للسلف الشهرية، ومضاعف الراتب المسموح به للسلف المقسطة.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-start"
            style={{ padding: '8px 20px', fontSize: '13.5px' }}
            onClick={handleSaveLoanSettings}
          >
            💾 حفظ وتطبيق الضوابط
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '14px' }}>
          <div className="field">
            <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>📅 بداية فترة السلف الشهرية (يوم)</label>
            <input
              type="number"
              min="1"
              max="31"
              value={ruleStartDay}
              onChange={(e) => setRuleStartDay(e.target.value)}
              placeholder="1"
            />
            <small style={{ color: 'var(--muted)', fontSize: '11px' }}>يوم الشهر الذي يفتح فيه باب التقديم</small>
          </div>

          <div className="field">
            <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>📅 نهاية فترة السلف الشهرية (يوم)</label>
            <input
              type="number"
              min="1"
              max="31"
              value={ruleEndDay}
              onChange={(e) => setRuleEndDay(e.target.value)}
              placeholder="10"
            />
            <small style={{ color: 'var(--muted)', fontSize: '11px' }}>يوم الشهر الذي يغلق بعده التقديم</small>
          </div>

          <div className="field">
            <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>📊 نسبة السلفة الشهرية (% من الراتب)</label>
            <input
              type="number"
              min="1"
              max="100"
              value={ruleMaxMonthlyPercent}
              onChange={(e) => setRuleMaxMonthlyPercent(e.target.value)}
              placeholder="50"
            />
            <small style={{ color: 'var(--muted)', fontSize: '11px' }}>نسبة من الراتب الشهري</small>
          </div>

          <div className="field">
            <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>💰 أقصى سلفة مقسطة (أضعاف الراتب)</label>
            <input
              type="number"
              min="1"
              max="20"
              step="0.5"
              value={ruleMaxInstallmentMultiplier}
              onChange={(e) => setRuleMaxInstallmentMultiplier(e.target.value)}
              placeholder="2"
            />
            <small style={{ color: 'var(--muted)', fontSize: '11px' }}>أضعاف الراتب الكامل (مثال: 2)</small>
          </div>

          <div className="field">
            <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>💊 تفعيل تقسيط الأدوية الآجل</label>
            <select
              value={ruleAllowCreditMedicineInstallments ? 'true' : 'false'}
              onChange={(e) => setRuleAllowCreditMedicineInstallments(e.target.value === 'true')}
            >
              <option value="true">🟢 مفعل (السماح للموظف بالتقسيط عند حد معين)</option>
              <option value="false">🔴 معطل (الخصم دفعة واحدة فقط)</option>
            </select>
            <small style={{ color: 'var(--muted)', fontSize: '11px' }}>إمكانية تقسيط مشتريات الأدوية</small>
          </div>

          <div className="field">
            <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>🏷️ الحد الأدنى لمبلغ تقسيط الدواء (ج.م)</label>
            <input
              type="number"
              min="1"
              value={ruleCreditMedicineInstallmentMinAmount}
              onChange={(e) => setRuleCreditMedicineInstallmentMinAmount(e.target.value)}
              placeholder="500"
              disabled={!ruleAllowCreditMedicineInstallments}
            />
            <small style={{ color: 'var(--muted)', fontSize: '11px' }}>تفعيل التقسيط إذا بلغ الطلب هذا المبلغ فأكثر</small>
          </div>

          <div className="field">
            <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>📅 أقصى عدد شهور لتقسيط الدواء</label>
            <input
              type="number"
              min="2"
              max="36"
              value={ruleCreditMedicineMaxInstallments}
              onChange={(e) => setRuleCreditMedicineMaxInstallments(e.target.value)}
              placeholder="6"
              disabled={!ruleAllowCreditMedicineInstallments}
            />
            <small style={{ color: 'var(--muted)', fontSize: '11px' }}>الحد الأقصى للأقساط الشهرية للأدوية</small>
          </div>
        </div>
      </div>

      {/* Add New Loan / Meds Entry */}
      <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '20px', borderRadius: '14px', marginBottom: '24px' }}>
        <h4 style={{ margin: '0 0 14px 0', fontFamily: 'Cairo', color: 'var(--primary-dark)' }}>
          ➕ إدراج سلفة أو مشتريات أدوية آجل لموظف
        </h4>
        <form onSubmit={handleAddEntry} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '14px', alignItems: 'end' }}>
          <div className="field">
            <label>اختر الموظف</label>
            <select value={targetEmpId} onChange={(e) => setTargetEmpId(e.target.value)} required>
              <option value="">-- اختر الموظف --</option>
              {employees.filter(isEmployeeActive).map((e) => (
                <option key={e.id} value={e.id}>{getEmpDisplayName(e)} ({e.code})</option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>نوع المديونية</label>
            <select value={entryType} onChange={(e) => setEntryType(e.target.value)} required>
              <option value="loan">💰 سلفة شخصية مادية</option>
              <option value="meds">💊 أدوية / مشتريات آجل</option>
            </select>
          </div>

          <div className="field">
            <label>نظام الخصم والسداد</label>
            <select value={loanRepayPlan} onChange={(e) => setLoanRepayPlan(e.target.value)}>
              <option value="single">💵 دفعة واحدة (مع مرتب دورة التاريخ)</option>
              <option value="installment">📅 مقسطة على عدة شهور</option>
            </select>
          </div>

          <div className="field">
            <label>📅 تاريخ عمل السلفة / المديونية</label>
            <input
              type="date"
              value={loanDate}
              onChange={(e) => handleLoanDateChange(e.target.value)}
              required
            />
            <small
              style={{
                color: (isComputedCycleFrozen || isComputedCycleSettled || isComputedCycleEnded) ? '#b45309' : '#0f766e',
                fontWeight: 'bold',
                fontSize: '11px',
                display: 'block',
                marginTop: '4px'
              }}
            >
              📌 تتبع دورة شهر {computedLoanCycleMonth} ({computedLoanCycleRange.startDate} ➔ {computedLoanCycleRange.endDate})
              {isComputedCycleFrozen ? ' 🔒 (دورة مجمدة)' : (isComputedCycleSettled ? ' ⚡ (تمت تسويتها)' : '')}
              {isComputedCycleEnded && (
                <span style={{ display: 'block', color: '#92400e', marginTop: '2px' }}>
                  🕒 تاريخ بأثر رجعي لدورة منتهية — يمكنك تسويتها بعد الإضافة من زر "تطبيق الخصم وسداد الأقساط الشهري التلقائي"
                </span>
              )}
            </small>
          </div>

          {loanRepayPlan === 'installment' && (
            <>
              <div className="field">
                <label>عدد شهور التقسيط</label>
                <input
                  type="number"
                  min="2"
                  max="36"
                  placeholder="أدخل عدد الشهور (مثال: 3)..."
                  value={loanMonthsCount}
                  onChange={(e) => setLoanMonthsCount(e.target.value)}
                  required
                />
                {parseFloat(amount) > 0 && parseInt(loanMonthsCount, 10) > 1 && (
                  <small style={{ color: 'var(--primary)', fontWeight: 'bold', display: 'block', marginTop: '4px' }}>
                    💡 القسط: {fmt(Math.round((parseFloat(amount) / parseInt(loanMonthsCount, 10)) * 100) / 100)} ج.م / شهر
                  </small>
                )}
              </div>

              <div className="field">
                <label>📅 موعد أول قسط (شهر بدء الخصم)</label>
                <input
                  type="month"
                  value={firstInstallmentMonth}
                  onChange={(e) => setFirstInstallmentMonth(e.target.value)}
                  required
                />
                <small style={{ color: 'var(--muted)', fontSize: '11px' }}>الشهر المالي لبدء استقطاع الأقساط من الراتب</small>
              </div>
            </>
          )}

          <div className="field">
            <label>المبلغ الإجمالي (ج.م)</label>
            <input type="number" min="1" placeholder="أدخل المبلغ..." value={amount} onChange={(e) => setAmount(e.target.value)} required />
          </div>

          <div className="field">
            <label>ملاحظات البيان والسبب</label>
            <input type="text" placeholder="سبب السلفة أو أصناف الأدوية..." value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>

          <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
            <button type="submit" className="btn btn-start" style={{ padding: '8px 20px', fontSize: '14px' }}>
              💾 تسجيل واعتماد المديونية فوراً
            </button>
          </div>
        </form>
      </div>

      {/* 5 Segmented Tabs & Executive Directory Filter Bar */}
      <div
        role="tablist"
        aria-label="أقسام دليل السلف والأدوية الآجل"
        style={{
          display: 'flex',
          gap: '8px',
          flexWrap: 'wrap',
          marginBottom: '14px',
          padding: '6px',
          background: 'var(--surface-muted, #f8fafc)',
          border: '1px solid var(--border, #e2e8f0)',
          borderRadius: '12px'
        }}
      >
        {[
          { key: 'directory', label: `👥 الموظفون ذوو السلف (${visibleEmployees.length})`, activeColor: '#0d9488' },
          { key: 'monthly', label: `💵 السلف الشهرية (${monthlyCards.length})`, activeColor: '#0f766e' },
          { key: 'installment', label: `📅 السلف المقسطة (${installmentCards.length})`, activeColor: '#2563eb' },
          { key: 'meds', label: `💊 الأدوية الآجل (${medsCards.length})`, activeColor: '#d97706' },
          { key: 'archive', label: `📁 الأرشيف (${archivedEmployees.length})`, activeColor: '#475569' }
        ].map((tab) => {
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              className="loans-exec-tab"
              onClick={() => setActiveTab(tab.key)}
              style={{
                padding: '8px 14px',
                borderRadius: '9px',
                border: isActive ? `1.5px solid ${tab.activeColor}` : '1px solid transparent',
                background: isActive ? 'var(--surface, #ffffff)' : 'transparent',
                color: isActive ? tab.activeColor : 'var(--muted, #475569)',
                fontWeight: isActive ? '800' : '700',
                fontSize: '13px',
                cursor: 'pointer',
                boxShadow: isActive ? '0 1px 4px rgba(15, 23, 42, 0.08)' : 'none'
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Filter and View Controls */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <h4 style={{ margin: 0, fontSize: '16px', fontFamily: 'Cairo, sans-serif' }}>
          {activeTab === 'directory' && '👥 دليل الموظفين ذوي المديونيات (يُخفي الموظفين بدون سلف تلقائياً)'}
          {activeTab === 'monthly' && '💵 لوحة السلف الشهرية (خصم دورة واحدة)'}
          {activeTab === 'installment' && '📅 لوحة السلف المقسطة على عدة شهور'}
          {activeTab === 'meds' && '💊 لوحة الأدوية والمشتريات الآجل'}
          {activeTab === 'archive' && '📁 أرشيف السلف المسددة المُزالة من القائمة'}
        </h4>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="text"
            placeholder="🔍 بحث باسم الموظف أو الكود..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
          />
          <select value={filterBranch} onChange={(e) => setFilterBranch(e.target.value)} style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}>
            <option value="">-- جميع الفروع --</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
          {activeTab !== 'archive' && (
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              aria-label="فلتر نوع حالة السلف"
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: filterStatus !== 'all' ? '1.5px solid #0d9488' : '1px solid var(--border)',
                background: filterStatus !== 'all' ? '#f0fdfa' : 'var(--surface)',
                fontWeight: filterStatus !== 'all' ? 'bold' : 'normal',
                color: 'var(--text)'
              }}
            >
              <option value="all">📋 جميع المديونيات ({statusFilterCounts.all})</option>
              <option value="active">🔴 متبقي مستحق / نشطة ({statusFilterCounts.active})</option>
              <option value="partial">🟡 سداد جزئي ({statusFilterCounts.partial})</option>
              <option value="unpaid">⏳ لم يبدأ السداد بعد ({statusFilterCounts.unpaid})</option>
              <option value="monthly">💵 لديهم سلف شهرية ({statusFilterCounts.monthly})</option>
              <option value="installment">📅 لديهم سلف مقسطة ({statusFilterCounts.installment})</option>
              <option value="meds">💊 لديهم أدوية آجل ({statusFilterCounts.meds})</option>
              <option value="paid">🟢 مسددة بالكامل ({statusFilterCounts.paid})</option>
            </select>
          )}
          {activeTab === 'directory' && (
            <div style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden', background: 'var(--surface)' }}>
              <button
                type="button"
                className="loans-exec-focusable"
                onClick={() => setDirectoryViewMode('cards')}
                style={{
                  padding: '6px 10px',
                  fontSize: '12px',
                  fontWeight: directoryViewMode === 'cards' ? '800' : '600',
                  background: directoryViewMode === 'cards' ? '#f0fdfa' : 'transparent',
                  color: directoryViewMode === 'cards' ? '#0f766e' : 'var(--muted)',
                  border: 'none',
                  cursor: 'pointer'
                }}
              >
                🗂️ بطاقات
              </button>
              <button
                type="button"
                className="loans-exec-focusable"
                onClick={() => setDirectoryViewMode('table')}
                style={{
                  padding: '6px 10px',
                  fontSize: '12px',
                  fontWeight: directoryViewMode === 'table' ? '800' : '600',
                  background: directoryViewMode === 'table' ? '#f0fdfa' : 'transparent',
                  color: directoryViewMode === 'table' ? '#0f766e' : 'var(--muted)',
                  border: 'none',
                  borderInlineStart: '1px solid var(--border)',
                  cursor: 'pointer'
                }}
              >
                📋 جدول
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Active Tab Content */}
      {activeTab === 'directory' && (
        <LoanEmployeeCardGrid
          visibleEmployees={visibleEmployees}
          viewMode={directoryViewMode}
          onOpenEmployeeModal={handleOpenEmployeeModal}
          onArchiveSettledEmployee={(emp, activeLoans) =>
            handleArchiveSettledLoans({
              employee: emp,
              loanIds: (activeLoans || []).map((l) => l.id),
              archived: true
            })
          }
          archivingEmployeeId={archivingTargetId}
        />
      )}

      {activeTab === 'monthly' && (
        <LoanTypeSplitBoard
          bucketType="monthly"
          cards={monthlyCards}
          onPayLoan={handlePayLoanFromCard}
          onDeferLoan={(loan) => setDeferringLoan(loan)}
          onConvertLoan={handleOpenConvertLoan}
          onEditLoan={handleOpenEditLoan}
          onDeleteLoan={handleDeleteLoan}
          onArchiveLoan={(loan) =>
            handleArchiveSettledLoans({
              employee: loan.employee || { id: loan.employeeId, name: loan.employeeName, code: loan.employeeCode },
              loanIds: [loan.id],
              archived: true
            })
          }
          onOpenEmployeeModal={handleOpenEmployeeModal}
          archivingLoanId={archivingTargetId}
        />
      )}

      {activeTab === 'installment' && (
        <LoanTypeSplitBoard
          bucketType="installment"
          cards={installmentCards}
          onPayLoan={handlePayLoanFromCard}
          onDeferLoan={(loan) => setDeferringLoan(loan)}
          onConvertLoan={handleOpenConvertLoan}
          onEditLoan={handleOpenEditLoan}
          onDeleteLoan={handleDeleteLoan}
          onArchiveLoan={(loan) =>
            handleArchiveSettledLoans({
              employee: loan.employee || { id: loan.employeeId, name: loan.employeeName, code: loan.employeeCode },
              loanIds: [loan.id],
              archived: true
            })
          }
          onOpenEmployeeModal={handleOpenEmployeeModal}
          archivingLoanId={archivingTargetId}
        />
      )}

      {activeTab === 'meds' && (
        <LoanTypeSplitBoard
          bucketType="meds"
          cards={medsCards}
          onPayLoan={handlePayLoanFromCard}
          onDeferLoan={(loan) => setDeferringLoan(loan)}
          onConvertLoan={handleOpenConvertLoan}
          onEditLoan={handleOpenEditLoan}
          onDeleteLoan={handleDeleteLoan}
          onArchiveLoan={(loan) =>
            handleArchiveSettledLoans({
              employee: loan.employee || { id: loan.employeeId, name: loan.employeeName, code: loan.employeeCode },
              loanIds: [loan.id],
              archived: true
            })
          }
          onOpenEmployeeModal={handleOpenEmployeeModal}
          archivingLoanId={archivingTargetId}
        />
      )}

      {activeTab === 'archive' && (
        archivedEmployees.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: '36px 20px',
              background: 'var(--surface-muted, #f8fafc)',
              border: '1px dashed var(--border, #cbd5e1)',
              borderRadius: '14px',
              color: 'var(--muted, #64748b)',
              fontSize: '14px'
            }}
          >
            📁 لا توجد سلف مسددة مؤرشفة حالياً. عند إزالة سلفة مسددة بالكامل من القائمة التنفيذية ستظهر هنا بأمان مع الاحتفاظ بسجلها المالي.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '16px' }}>
            {archivedEmployees.map((empEntry) => {
              const emp = empEntry.employee || empEntry;
              const isRestoring = isArchivingEmployee(emp.id);
              const latestArch = empEntry.archivedLoans?.[0] || {};
              return (
                <article
                  key={emp.id}
                  className="loans-exec-card"
                  style={{
                    background: 'var(--surface, #ffffff)',
                    border: '1px solid var(--border, #e2e8f0)',
                    borderTop: '4px solid #64748b',
                    borderRadius: '14px',
                    padding: '16px 18px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: '10px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                    <div>
                      <h5 style={{ margin: 0, fontFamily: 'Cairo, sans-serif', fontSize: '15px', fontWeight: '800' }}>
                        {getEmpDisplayName(emp)} {emp.code ? <span style={{ color: 'var(--muted)', fontSize: '12px' }}>#{emp.code}</span> : null}
                      </h5>
                      <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '2px' }}>
                        🏢 {empEntry.branchName || 'المركز الرئيسي'}
                      </div>
                    </div>
                    <span className="badge badge-success" style={{ fontSize: '11px' }}>
                      📁 مؤرشف ({empEntry.archivedCount})
                    </span>
                  </div>

                  <div style={{ background: 'var(--surface-muted, #f8fafc)', borderRadius: '9px', padding: '9px 12px', fontSize: '12.5px', border: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>إجمالي السجلات المسددة:</span>
                      <strong style={{ color: '#16a34a' }}>{fmt(empEntry.archivedTotalPaid)} ج.م</strong>
                    </div>
                    {latestArch.adminArchivedAt && (
                      <div style={{ fontSize: '11px', color: 'var(--muted)', marginTop: '4px' }}>
                        تاريخ الإزالة: {String(latestArch.adminArchivedAt).slice(0, 10)}
                        {latestArch.adminArchivedBy ? ` • بواسطة: ${latestArch.adminArchivedBy}` : ''}
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', paddingTop: '6px', borderTop: '1px solid var(--border)' }}>
                    <button
                      type="button"
                      className="btn btn-ghost loans-exec-focusable"
                      style={{ flex: 1, padding: '6px 10px', fontSize: '12px', border: '1px solid var(--border)' }}
                      onClick={() => handleOpenEmployeeModal(emp, 'all')}
                    >
                      👁️ عرض الكشف
                    </button>
                    <button
                      type="button"
                      className="btn btn-start loans-exec-focusable"
                      disabled={isRestoring}
                      style={{ padding: '6px 12px', fontSize: '12px', background: '#0f766e', border: 'none' }}
                      onClick={() =>
                        handleArchiveSettledLoans({
                          employee: emp,
                          loanIds: (empEntry.archivedLoans || []).map((l) => l.id),
                          archived: false
                        })
                      }
                    >
                      {isRestoring ? 'جاري الاستعادة...' : '↩️ استعادة للقائمة'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )
      )}

      {/* Employee Loans & Meds Detail Modal */}
      {selectedEmpModal && (
        <div className="modal-backdrop">
          <div className="modal-content card" style={{ maxWidth: '1150px', width: '96%', padding: '28px', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
              <div>
                <h3 style={{ margin: 0, color: 'var(--primary)' }}>
                  💳 تفاصيل السلف والأدوية الآجل للموظف: {selectedEmpModal.name}
                </h3>
                <span style={{ fontSize: '13px', color: 'var(--muted)' }}>الكود: {selectedEmpModal.code}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <select
                  value={modalTypeFilter}
                  onChange={(e) => setModalTypeFilter(e.target.value)}
                  aria-label="فلتر تصنيف السلف في النافذة"
                  style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '12.5px' }}
                >
                  <option value="all">🗂️ كل الأنواع</option>
                  <option value="monthly">💵 سلف شهرية</option>
                  <option value="installment">📅 سلف مقسطة</option>
                  <option value="meds">💊 أدوية آجل</option>
                </select>
                <select
                  value={modalStatusFilter}
                  onChange={(e) => setModalStatusFilter(e.target.value)}
                  style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '12.5px' }}
                >
                  <option value="all">📋 كل سلف الموظف</option>
                  <option value="active">🔴 متبقي مستحق</option>
                  <option value="partial">🟡 سداد جزئي</option>
                  <option value="unpaid">⏳ غير مسددة</option>
                  <option value="paid">🟢 مسددة بالكامل</option>
                </select>
                <button className="btn btn-ghost" onClick={() => setSelectedEmpModal(null)}>✕ إغلاق</button>
              </div>
            </div>

            {/* List of loans for this employee */}
            {loansList.filter((l) => String(l.employeeId) === String(selectedEmpModal.id)).length === 0 ? (
              <div style={{ textAlign: 'center', padding: '30px', background: 'var(--surface-muted)', borderRadius: '10px', color: 'var(--muted)' }}>
                لا توجد أي سلف أو أدوية آجل مسجلة لهذا الموظف.
              </div>
            ) : (
              <div className="table-responsive">
                <table className="bylaws-table" style={{ fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: 'var(--surface-muted)' }}>
                      <th>التاريخ</th>
                      <th>النوع</th>
                      <th>المبلغ الكلي</th>
                      <th>المدفوع</th>
                      <th>المتبقي</th>
                      <th>البيان والملاحظات</th>
                      <th>تسديد جزء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loansList
                      .filter((l) => {
                        if (String(l.employeeId) !== String(selectedEmpModal.id)) return false;
                        if (modalTypeFilter !== 'all' && classifyLoanBucket(l) !== modalTypeFilter) return false;
                        if (modalStatusFilter === 'all') return true;
                        const mFilter = computeLoanItemMetrics(l, state.orgSettings || {}, { deletedIds: state._deletedIds || [] });
                        const p = mFilter.paid;
                        const r = mFilter.remaining;
                        if (modalStatusFilter === 'active') return r > 0.01;
                        if (modalStatusFilter === 'partial') return r > 0.01 && p > 0.005;
                        if (modalStatusFilter === 'unpaid') return r > 0.01 && p <= 0.005;
                        if (modalStatusFilter === 'paid') return r <= 0.01;
                        return true;
                      })
                      .map((l) => {
                        const total = parseFloat(l.amount) || 0;
                        const revertedSet = new Set((Array.isArray(l.deferralsLog) ? l.deferralsLog : []).map((d) => d?.revertedAutoPaymentId).filter(Boolean).map(String));
                        const delSet = new Set((state._deletedIds || []).map(String));
                        const history = (l.paymentsHistory || []).filter((p) => p && (!p.id || (!revertedSet.has(String(p.id)) && !delSet.has(String(p.id)))));
                        const normScheduleInfo = normalizeLoanSchedule({ ...l, paymentsHistory: history }, state.orgSettings || {});
                        const paid = Math.min(total, normScheduleInfo.totalPaid || 0);
                        const rem = Math.max(0, total - paid);
                        const { schedule: loanSchedule, dueMonth: loanCycle } = normScheduleInfo;
                        const nextScheduledEntry = loanSchedule.find((e) => e.status !== 'paid') || loanSchedule[loanSchedule.length - 1];
                        const effectiveDueMonth = nextScheduledEntry?.dueMonth || loanCycle;
                        const deferrals = Array.isArray(l.deferralsLog) ? l.deferralsLog : [];
                        const lastDeferral = deferrals.length > 0 ? deferrals[deferrals.length - 1] : null;
                        const hasDeferrableEntry = loanSchedule.some((e) => {
                          if (!e?.dueMonth || isCycleFrozen(e.dueMonth, state.orgSettings || {})) return false;
                          if (e.status !== 'paid') return true;
                          return history.some((p) => isAutoPayrollPayment(p, e.dueMonth, state.orgSettings || {}));
                        });
                        const inlinePayPreview = payingLoanId === l.id
                          ? previewManualPaymentAllocation(l, {
                              amount: parseFloat(payInputAmount) || 0,
                              targetMonth: payTargetMonth || null,
                              orgSettings: state.orgSettings || {}
                            })
                          : null;

                        return (
                          <React.Fragment key={l.id}>
                            <tr style={{ background: payingLoanId === l.id ? 'var(--surface-muted)' : 'transparent' }}>
                              <td>
                                <div>{l.date || '—'}</div>
                                {effectiveDueMonth && (
                                  <small style={{ color: '#0f766e', fontSize: '11px', fontWeight: 'bold', display: 'block', marginTop: '2px' }}>
                                    📅 {l.loanType === 'installment' || loanSchedule.length > 1
                                      ? `استحقاق (${nextScheduledEntry?.installmentNumber || 1}/${loanSchedule.length}): ${effectiveDueMonth}`
                                      : `استحقاق دورة: ${effectiveDueMonth}`}
                                  </small>
                                )}
                                {lastDeferral && (
                                  <small style={{ color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '4px', padding: '1px 5px', fontSize: '10.5px', fontWeight: 'bold', display: 'inline-block', marginTop: '3px' }}>
                                    ⏳ مؤجل من {lastDeferral.fromMonth} ← {lastDeferral.toMonth}
                                  </small>
                                )}
                                {loanSchedule.length > 1 && (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px', marginTop: '4px' }}>
                                    {loanSchedule.map((sc) => (
                                      <span
                                        key={sc.installmentNumber}
                                        title={`قسط ${sc.installmentNumber}: شهر ${sc.dueMonth} (${fmt(sc.amount)} ج.م)`}
                                        style={{
                                          fontSize: '10px',
                                          padding: '1px 4px',
                                          borderRadius: '4px',
                                          fontWeight: 'bold',
                                          background: sc.status === 'paid' ? '#dcfce7' : (sc.deferredFrom ? '#fef3c7' : '#f1f5f9'),
                                          color: sc.status === 'paid' ? '#166534' : (sc.deferredFrom ? '#92400e' : '#334155'),
                                          border: '1px solid rgba(0,0,0,0.08)'
                                        }}
                                      >
                                        {sc.dueMonth.slice(5)}{sc.status === 'paid' ? '✅' : (sc.deferredFrom ? '⏸️' : '⏳')}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td>
                                {(() => {
                                  const bucket = classifyLoanBucket(l);
                                  if (bucket === 'meds') {
                                    return <span className="badge badge-warning">💊 أدوية آجل{l.loanType === 'installment' ? ' (مقسط)' : ''}</span>;
                                  }
                                  if (bucket === 'installment') {
                                    return <span className="badge badge-primary" style={{ background: '#eff6ff', color: '#1d4ed8', borderColor: '#bfdbfe' }}>📅 سلفة مقسطة</span>;
                                  }
                                  return <span className="badge badge-primary">💵 سلفة شهرية</span>;
                                })()}
                                {l.adminArchivedFromList && (
                                  <div style={{ marginTop: '4px' }}>
                                    <span className="badge" style={{ fontSize: '10px', background: '#f1f5f9', color: '#475569' }}>📁 مؤرشف من القائمة</span>
                                  </div>
                                )}
                              </td>
                              <td style={{ fontWeight: '800' }}>{fmt(total)} ج.م</td>
                              <td style={{ color: 'var(--success)', fontWeight: 'bold' }}>{fmt(paid)} ج.م</td>
                              <td style={{ color: rem > 0 ? 'var(--danger)' : 'var(--success)', fontWeight: '900' }}>{fmt(rem)} ج.م</td>
                              <td style={{ fontSize: '12px' }}>
                                <div>{l.notes || l.reason || '—'}</div>
                                {(l.medsItems || l.medicines || []).length > 0 && (
                                  <div style={{ marginTop: '6px', background: 'var(--surface)', padding: '6px', borderRadius: '6px', border: '1px solid var(--border)' }}>
                                    <div style={{ fontWeight: 'bold', color: 'var(--primary)', fontSize: '11px', marginBottom: '4px' }}>💊 تفاصيل الأصناف والأدوية:</div>
                                    {(l.medsItems || l.medicines).map((item, idx) => (
                                      <div key={idx} style={{ fontSize: '11px', display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                                        <span>• {item.name || item.title} (كمية: {item.qty || 1})</span>
                                        <strong style={{ color: 'var(--primary)' }}>{fmt((parseFloat(item.price) || 0) * (parseFloat(item.qty) || 1))} ج.م</strong>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td>
                                <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', alignItems: 'center' }}>
                                  {rem > 0 && (
                                    <button
                                      type="button"
                                      className="btn btn-start"
                                      style={{ padding: '3px 8px', fontSize: '11px', background: '#10b981', color: '#fff', border: 'none', borderRadius: '5px', fontWeight: 'bold' }}
                                      onClick={() => {
                                        const isClosing = payingLoanId === l.id;
                                        setPayingLoanId(isClosing ? null : l.id);
                                        if (!isClosing) {
                                          const firstUnpaid = loanSchedule.find((e) => e.status !== 'paid');
                                          const suggestedPay = firstUnpaid ? Math.max(0, firstUnpaid.amount - (firstUnpaid.paidAmount || 0)) : rem;
                                          setPayTargetMonth(firstUnpaid?.dueMonth || effectiveDueMonth || '');
                                          setPayInputAmount(String(suggestedPay > 0 ? suggestedPay : rem));
                                          setPayInputNotes('');
                                        }
                                      }}
                                      title="سداد دفعة نقدية أو تسوية مبكرة للرصيد بالكامل"
                                    >
                                      💵 سداد / تصفية
                                    </button>
                                  )}
                                  {hasDeferrableEntry && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost"
                                      style={{ padding: '3px 8px', fontSize: '11px', color: '#b45309', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '5px', fontWeight: 'bold' }}
                                      onClick={() => setDeferringLoan(l)}
                                      title="تأجيل استحقاق السلفة لشهر آخر مع ترحيل باقي الشهور"
                                    >
                                      ⏳ تأجيل / ترحيل
                                    </button>
                                  )}
                                  {rem > 0 && l.loanType !== 'installment' && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost"
                                      style={{ padding: '3px 8px', fontSize: '11px', color: '#0284c7', background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '5px', fontWeight: 'bold' }}
                                      onClick={() => handleOpenConvertLoan(l)}
                                      title="تحويل هذه السلفة الشهرية إلى سلفة مقسطة على عدة شهور"
                                    >
                                      🔄 تحويل لمقسطة
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn btn-ghost"
                                    style={{ padding: '3px 8px', fontSize: '11px', color: '#4b5563', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '5px' }}
                                    onClick={() => handleOpenEditLoan(l)}
                                    title="تعديل بيانات السلفة أو الأقساط"
                                  >
                                    ✏️ تعديل
                                  </button>
                                  {rem <= 0.01 && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost"
                                      disabled={isArchivingLoan(l.id)}
                                      style={{
                                        padding: '3px 8px',
                                        fontSize: '11px',
                                        color: l.adminArchivedFromList ? '#0f766e' : '#92400e',
                                        background: l.adminArchivedFromList ? '#f0fdfa' : '#fef3c7',
                                        border: l.adminArchivedFromList ? '1px solid #99f6e4' : '1px solid #fcd34d',
                                        borderRadius: '5px',
                                        fontWeight: 'bold'
                                      }}
                                      onClick={() =>
                                        handleArchiveSettledLoans({
                                          employee: selectedEmpModal,
                                          loanIds: [l.id],
                                          archived: !l.adminArchivedFromList
                                        })
                                      }
                                      title={l.adminArchivedFromList ? 'استعادة السلفة للقائمة التنفيذية' : 'إزالة السلفة المسددة من القائمة للأرشيف'}
                                    >
                                      {isArchivingLoan(l.id)
                                        ? (l.adminArchivedFromList ? 'جاري الاستعادة...' : 'جاري الإزالة...')
                                        : (l.adminArchivedFromList ? '↩️ استعادة' : '🧹 إزالة')}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn btn-ghost"
                                    style={{ padding: '3px 8px', fontSize: '11px', color: '#dc2626', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '5px' }}
                                    onClick={() => handleDeleteLoan(l.id)}
                                    title="حذف هذه السلفة نهائياً وإلغاء استقطاعاتها"
                                  >
                                    🗑️ حذف
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost"
                                    style={{ padding: '3px 8px', fontSize: '11px', color: 'var(--primary)', fontWeight: 'bold', border: '1px solid var(--border)', borderRadius: '5px' }}
                                    onClick={() => setExpandedPaymentsLoanId(expandedPaymentsLoanId === l.id ? null : l.id)}
                                    title="عرض سجل الدفعات المسددة"
                                  >
                                    📜 ({history.length})
                                  </button>
                                </div>
                              </td>
                            </tr>

                            {/* Inline Payment Form */}
                            {payingLoanId === l.id && (
                              <tr>
                                <td colSpan="7" style={{ background: 'var(--surface-muted)', padding: '14px 16px', border: '2px solid #10b981', borderRadius: '8px' }}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                                    <div style={{ fontWeight: 'bold', color: '#047857', fontSize: '13px' }}>
                                      💵 سداد جزء أو كامل مبلغ السلفة بخلاف ميعاد الاستحقاق (الرصيد المتبقي: <strong>{fmt(rem)} ج.م</strong>)
                                    </div>
                                    <button
                                      type="button"
                                      className="btn btn-start"
                                      style={{ padding: '4px 12px', fontSize: '11.5px', background: '#047857', color: '#fff', border: 'none', borderRadius: '6px' }}
                                      onClick={() => setPayInputAmount(rem.toString())}
                                    >
                                      ⚡ سداد كامل المتبقي ({fmt(rem)} ج.م)
                                    </button>
                                  </div>
                                  <LoanPaymentCyclePreviewCard
                                    schedule={loanSchedule}
                                    targetMonth={payTargetMonth}
                                    onChangeTargetMonth={(m) => setPayTargetMonth(m)}
                                    preview={inlinePayPreview}
                                  />
                                  {inlinePayPreview?.isOverpayment && !inlinePayPreview?.isFullPayoff && (
                                    <div style={{ marginBottom: '10px', padding: '8px 12px', borderRadius: '8px', background: '#fffbeb', border: '1.5px solid #f59e0b', color: '#92400e', fontSize: '12px', fontWeight: 'bold' }}>
                                      ⚡ المبلغ المدخل ({fmt(parseFloat(payInputAmount) || 0)} ج.م) أكبر من قسط الدورة ({fmt(inlinePayPreview.currentMonthDue)} ج.م) — عند الضغط على «تأكيد السداد» ستظهر لك نافذة اختيار خصم الزيادة من الشهر التالي ({inlinePayPreview.fifoPreview?.nextInstallmentMonth || '—'}) أو من نهاية مدة السلفة ({inlinePayPreview.lastInstallmentBefore?.dueMonth || '—'}).
                                    </div>
                                  )}
                                  <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                      <label htmlFor={`pay-amt-${l.id}`} style={{ fontSize: '11.5px', fontWeight: 'bold', color: '#047857' }}>
                                        💵 مبلغ السداد الفعلي (ج.م):
                                      </label>
                                      <input
                                        id={`pay-amt-${l.id}`}
                                        type="number"
                                        step="0.01"
                                        min="0.01"
                                        max={rem}
                                        placeholder="أدخل المبلغ المدفوع"
                                        value={payInputAmount}
                                        onChange={(e) => setPayInputAmount(e.target.value)}
                                        style={{ width: '170px', padding: '7px 11px', borderRadius: '7px', border: '2px solid #10b981', background: '#f0fdf4', color: '#065f46', fontWeight: 'bold', fontSize: '14px' }}
                                      />
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: '180px' }}>
                                      <label htmlFor={`pay-note-${l.id}`} style={{ fontSize: '11.5px', fontWeight: 'bold', color: '#475569' }}>
                                        📝 ملاحظات البيان (اختياري):
                                      </label>
                                      <input
                                        id={`pay-note-${l.id}`}
                                        type="text"
                                        placeholder="مثال: سداد نقدي مبكر للخزينة (لا تكتب المبلغ هنا)..."
                                        value={payInputNotes}
                                        onChange={(e) => setPayInputNotes(e.target.value)}
                                        style={{ width: '100%', padding: '7px 11px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: '12.5px' }}
                                      />
                                    </div>
                                    <button
                                      type="button"
                                      className="btn btn-start"
                                      style={{ padding: '8px 16px', fontSize: '12.5px', background: '#10b981', border: 'none' }}
                                      disabled={isPaySubmitting}
                                      onClick={() => handleRecordPayment(l.id, payInputAmount, payInputNotes)}
                                    >
                                      {isPaySubmitting ? 'جاري التسجيل...' : '💾 تأكيد السداد وإسقاط المديونية'}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-ghost"
                                      style={{ padding: '8px 12px', fontSize: '12px' }}
                                      onClick={() => setPayingLoanId(null)}
                                    >
                                      إلغاء
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )}

                            {/* Payment History Breakdown Table */}
                            {expandedPaymentsLoanId === l.id && (
                              <tr>
                                <td colSpan="7" style={{ background: 'var(--surface-muted)', padding: '12px 16px', border: '1px solid var(--border)' }}>
                                  <div style={{ fontWeight: 'bold', color: 'var(--primary)', marginBottom: '6px', fontSize: '12.5px' }}>
                                    📜 سجل الدفعات المسددة لهذه السلفة ({history.length} دفعة):
                                  </div>
                                  {history.length === 0 ? (
                                    <span style={{ fontSize: '12px', color: 'var(--muted)' }}>لم يتم تسجيل أي دفعات مسددة لهذه السلفة بعد.</span>
                                  ) : (
                                    <table style={{ width: '100%', fontSize: '11.5px', background: 'var(--surface)', borderCollapse: 'collapse', textAlign: 'center', border: '1px solid var(--border)' }}>
                                      <thead>
                                        <tr style={{ background: 'var(--surface-muted)', color: 'var(--text)' }}>
                                          <th style={{ padding: '4px', border: '1px solid var(--border)' }}>#</th>
                                          <th style={{ padding: '4px', border: '1px solid var(--border)' }}>تاريخ الدفعة</th>
                                          <th style={{ padding: '4px', border: '1px solid var(--border)' }}>المبلغ المسدد</th>
                                          <th style={{ padding: '4px', border: '1px solid var(--border)' }}>نوع الدفعة والبيان</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {history.map((p, pIdx) => (
                                          <tr key={p.id || pIdx}>
                                            <td style={{ padding: '4px', border: '1px solid var(--border)' }}>{pIdx + 1}</td>
                                            <td style={{ padding: '4px', border: '1px solid var(--border)', fontWeight: 'bold' }}>{p.date}</td>
                                            <td style={{ padding: '4px', border: '1px solid var(--border)', color: 'var(--success)', fontWeight: 'bold' }}>+{p.amount} ج.م</td>
                                            <td style={{ padding: '4px', border: '1px solid var(--border)' }}>{p.note || (p.type === 'auto_payroll' ? 'خصم شهري آلي مع تقفيل الرواتب' : 'سداد مباشر')}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  )}
                                  {deferrals.length > 0 && (
                                    <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px dashed var(--border)' }}>
                                      <div style={{ fontWeight: 'bold', color: '#b45309', marginBottom: '4px', fontSize: '12px' }}>
                                        ⏳ سجل حركات التأجيل والترحيل ({deferrals.length}):
                                      </div>
                                      {deferrals.map((d, dIdx) => (
                                        <div key={d.id || dIdx} style={{ fontSize: '11.5px', color: '#92400e', background: '#fffbeb', padding: '4px 8px', borderRadius: '5px', marginBottom: '3px', border: '1px solid #fde68a' }}>
                                          • من <strong>{d.fromMonth}</strong> ← إلى <strong>{d.toMonth}</strong>
                                          {d.shiftRemaining ? ' (مع ترحيل باقي الأقساط)' : ''}
                                          {d.reason ? ` — ${d.reason}` : ''}
                                          {d.revertedAutoPaymentId ? ' [تم استرداد خصم آلي سابق]' : ''}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Edit Loan Modal ── */}
      {editingLoan && (
        <div className="modal-backdrop">
          <div className="modal-content card" style={{ maxWidth: '580px', width: '92%', padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border)', paddingBottom: '10px' }}>
              <h3 style={{ margin: 0, color: 'var(--primary)', fontSize: '17px' }}>
                ✏️ تعديل بيانات السلفة للموظف: {editingLoan.employeeName}
              </h3>
              <button className="btn btn-ghost" onClick={() => setEditingLoan(null)}>✕</button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>📅 تاريخ عمل السلفة:</label>
                <input
                  type="date"
                  value={editDate}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditDate(val);
                    if (val && !editDueMonthCustomized) {
                      setEditFirstMonth(getPayrollMonthForDate(val, state.orgSettings || {}));
                    }
                  }}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                />
                {editDate && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px', gap: '8px', flexWrap: 'wrap' }}>
                    <small style={{ color: '#0f766e', fontWeight: 'bold' }}>
                      📌 تاريخ السلفة يتبع دورة شهر {getPayrollMonthForDate(editDate, state.orgSettings || {})}
                    </small>
                    {editDueMonthCustomized && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: '2px 8px', fontSize: '11px', color: '#0f766e' }}
                        onClick={() => {
                          setEditFirstMonth(getPayrollMonthForDate(editDate, state.orgSettings || {}));
                          setEditDueMonthCustomized(false);
                        }}
                      >
                        ربط بشهر التاريخ
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>
                  {editLoanType === 'installment' ? '📅 موعد أول قسط (شهر بدء الخصم):' : '📅 شهر استحقاق السلفة (دورة الخصم من الراتب):'}
                </label>
                <input
                  type="month"
                  value={editFirstMonth}
                  onChange={(e) => {
                    setEditFirstMonth(e.target.value);
                    setEditDueMonthCustomized(true);
                  }}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid var(--primary)', fontWeight: 'bold' }}
                />
                {editFirstMonth && isCycleFrozen(editFirstMonth, state.orgSettings || {}) && (
                  <small style={{ color: '#dc2626', fontWeight: 'bold', display: 'block', marginTop: '4px' }}>
                    🔒 دورة شهر ({editFirstMonth}) مجمدة ولا يمكن جدولة السلفة عليها.
                  </small>
                )}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>المبلغ الإجمالي (ج.م):</label>
                <input
                  type="number"
                  min="1"
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>نظام السداد:</label>
                <select
                  value={editLoanType}
                  onChange={(e) => setEditLoanType(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                >
                  <option value="monthly">💵 دفعة واحدة (شهرية)</option>
                  <option value="installment">📅 مقسطة على عدة شهور</option>
                </select>
              </div>

              {editLoanType === 'installment' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>عدد شهور التقسيط:</label>
                    <input
                      type="number"
                      min="1"
                      max="36"
                      value={editMonthsCount}
                      onChange={(e) => {
                        setEditMonthsCount(e.target.value);
                        const c = parseInt(e.target.value, 10);
                        const a = parseFloat(editAmount);
                        if (c > 0 && a > 0) {
                          setEditMonthlyDeduction(String(Math.ceil(a / c)));
                        }
                      }}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>القسط الشهري (ج.م):</label>
                    <input
                      type="number"
                      min="1"
                      value={editMonthlyDeduction}
                      onChange={(e) => setEditMonthlyDeduction(e.target.value)}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                    />
                  </div>
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>البيان والملاحظات:</label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '10px' }}>
                <button className="btn btn-ghost" onClick={() => setEditingLoan(null)}>إلغاء</button>
                <button className="btn btn-start" onClick={handleSaveEditedLoan}>💾 حفظ التعديلات</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Convert to Installments Modal ── */}
      {convertingLoan && (
        <div className="modal-backdrop">
          <div className="modal-content card" style={{ maxWidth: '540px', width: '92%', padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border)', paddingBottom: '10px' }}>
              <h3 style={{ margin: 0, color: '#0284c7', fontSize: '17px' }}>
                🔄 تحويل السلفة الشهرية إلى سلفة مقسطة
              </h3>
              <button className="btn btn-ghost" onClick={() => setConvertingLoan(null)}>✕</button>
            </div>

            <div style={{ background: '#f0f9ff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #bae6fd', marginBottom: '14px', fontSize: '13px' }}>
              <div>الموظف: <strong>{convertingLoan.employeeName}</strong></div>
              <div>المبلغ المتبقي للتقسيط: <strong style={{ color: '#0369a1' }}>{fmt(Math.max(0, (parseFloat(convertingLoan.amount) || 0) - (parseFloat(convertingLoan.paidAmount) || 0)))} ج.م</strong></div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>عدد شهور التقسيط:</label>
                  <input
                    type="number"
                    min="2"
                    max="36"
                    value={convertMonthsCount}
                    onChange={(e) => {
                      setConvertMonthsCount(e.target.value);
                      const c = parseInt(e.target.value, 10);
                      const rem = Math.max(0, (parseFloat(convertingLoan.amount) || 0) - (parseFloat(convertingLoan.paidAmount) || 0));
                      if (c > 0 && rem > 0) {
                        setConvertMonthlyDeduction(String(Math.ceil(rem / c)));
                      }
                    }}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>القسط الشهري (ج.م):</label>
                  <input
                    type="number"
                    min="1"
                    value={convertMonthlyDeduction}
                    onChange={(e) => setConvertMonthlyDeduction(e.target.value)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>📅 موعد أول قسط (شهر بدء الخصم من الراتب):</label>
                <input
                  type="month"
                  value={convertFirstMonth}
                  onChange={(e) => setConvertFirstMonth(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                />
                <small style={{ color: 'var(--muted)', fontSize: '11px' }}>يمكنك تحديد شهر تالٍ لمنح الموظف فترة سماح قبل بدء استقطاع الأقساط</small>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button className="btn btn-ghost" onClick={() => setConvertingLoan(null)}>إلغاء</button>
                <button className="btn btn-start" style={{ background: '#0284c7', border: 'none' }} onClick={handleSaveConvertToInstallments}>
                  🔄 تأكيد التحويل لمقسطة
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {deferringLoan && (
        <LoanDeferralModal
          loan={deferringLoan}
          orgSettings={state.orgSettings || {}}
          activePayrollMonth={getActivePayrollMonth(state.orgSettings || {})}
          isSubmitting={isDeferSubmitting}
          onConfirmDefer={handleConfirmDeferLoan}
          onClose={() => setDeferringLoan(null)}
        />
      )}

      {overpayChoiceModalData && (
        <LoanOverpaymentChoiceModal
          loan={overpayChoiceModalData.loan}
          preview={overpayChoiceModalData.preview}
          selectedMode={overpaySelectedMode}
          onSelectMode={setOverpaySelectedMode}
          isSubmitting={isPaySubmitting}
          onConfirm={(chosenMode) => handleRecordPayment(
            overpayChoiceModalData.loan.id,
            overpayChoiceModalData.amountStr,
            overpayChoiceModalData.noteStr,
            chosenMode
          )}
          onClose={() => setOverpayChoiceModalData(null)}
        />
      )}

      <LoanAutoSettlementModal
        isOpen={autoSettleModalOpen}
        previewData={autoSettlePreview}
        onClose={() => {
          if (!isApplyingAutoSettle) {
            setAutoSettleModalOpen(false);
            setAutoSettlePreview(null);
          }
        }}
        onConfirmApply={handleConfirmAutoSettlement}
        isSubmitting={isApplyingAutoSettle}
      />

    </div>
  );
}
