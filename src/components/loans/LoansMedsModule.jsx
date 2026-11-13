import React, { useState, useEffect } from 'react';
import { fmt, getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';
import { getActivePayrollMonth, getCycleDateRange } from '../../utils/periodEngine';
import { checkAndAutoSettleExpiredPayrollLoans } from '../../utils/loansEngine';
import { hardDeleteEntityFast } from '../../utils/offlineSync';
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
  const [filterBranch, setFilterBranch] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Form State for Adding New Loan/Meds Debt
  const [targetEmpId, setTargetEmpId] = useState('');
  const [entryType, setEntryType] = useState('loan'); // 'loan' | 'meds'
  const [loanRepayPlan, setLoanRepayPlan] = useState('single'); // 'single' | 'installment'
  const [loanMonthsCount, setLoanMonthsCount] = useState('2');
  const [amount, setAmount] = useState('');
  const [firstInstallmentMonth, setFirstInstallmentMonth] = useState(() => getActivePayrollMonth(state.orgSettings || {}) || new Date().toISOString().slice(0, 7));
  const [notes, setNotes] = useState('');

  // Edit Loan Modal State
  const [editingLoan, setEditingLoan] = useState(null);
  const [editAmount, setEditAmount] = useState('');
  const [editLoanType, setEditLoanType] = useState('monthly');
  const [editMonthsCount, setEditMonthsCount] = useState('2');
  const [editMonthlyDeduction, setEditMonthlyDeduction] = useState('');
  const [editFirstMonth, setEditFirstMonth] = useState('');
  const [editNotes, setEditNotes] = useState('');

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

  const employees = state.employees || [];
  const branches = state.branches || [];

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
        const directLoan = directLoans.find((l) => String(l.id) === String(r.id));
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

        return {
          id: r.id,
          employeeId: r.employeeId,
          employeeName: r.employeeName || (employees.find((e) => e.id === r.employeeId)?.name || 'موظف'),
          employeeCode: r.employeeCode || (employees.find((e) => e.id === r.employeeId)?.code || 'CODE'),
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
      const existing = map.get(idStr);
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
  }, [state.loans, state.requests, employees]);

  const filteredEmployees = employees.filter((emp) => {
    if (!isEmployeeActive(emp)) return false;
    if (filterBranch && emp.branchId !== filterBranch) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const matchName = emp.name?.toLowerCase().includes(q);
      const matchNickname = emp.nickname?.toLowerCase().includes(q);
      const matchCode = emp.code?.includes(q);
      if (!matchName && !matchNickname && !matchCode) return false;
    }
    return true;
  });

  // Calculate overall financial stats
  const totalLoansGiven = loansList
    .filter((l) => l.type === 'loan' || !l.type)
    .reduce((acc, l) => acc + (parseFloat(l.amount) || 0), 0);

  const totalMedsGiven = loansList
    .filter((l) => l.type === 'meds')
    .reduce((acc, l) => acc + (parseFloat(l.amount) || 0), 0);

  const totalRemaining = loansList.reduce((acc, l) => {
    const total = parseFloat(l.amount) || 0;
    const paid = parseFloat(l.paidAmount) || 0;
    return acc + Math.max(0, total - paid);
  }, 0);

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
        firstInstallmentMonth: isInst ? (firstInstallmentMonth || new Date().toISOString().slice(0, 7)) : null,
        startMonth: isInst ? (firstInstallmentMonth || new Date().toISOString().slice(0, 7)) : new Date().toISOString().slice(0, 7),
        status: 'approved',
        adminApproved: true,
        branchApproved: true,
        notes: notes.trim() || (entryType === 'loan' ? 'سلفة مالية مسجلة من الإدارة العليا' : 'مشتريات أدوية آجل'),
        reason: notes.trim() || (entryType === 'loan' ? 'سلفة مالية مسجلة من الإدارة العليا' : 'مشتريات أدوية آجل'),
        date: new Date().toISOString().slice(0, 10),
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

  const handleRecordPayment = async (targetLoanId, payAmountStr, noteStr = '', payType = 'manual_settlement') => {
    const parsedPay = parseFloat(payAmountStr);
    if (!targetLoanId || !parsedPay || parsedPay <= 0) {
      showToast?.('يرجى إدخال مبلغ دفع صحيح أكبر من صفر');
      return;
    }

    const performRecordPayment = async () => {
      const isFullPayoff = payType === 'manual_settlement';
      const payRecord = {
        id: 'pay_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
        date: new Date().toISOString().slice(0, 10),
        amount: parsedPay,
        note: noteStr.trim() || (isFullPayoff ? 'سداد وتسوية مبكرة خارج مسير الرواتب' : 'سداد دفعة سلفة مالية/آجل'),
        type: payType || 'manual_settlement',
        createdAt: new Date().toISOString()
      };

      // Update in state.loans
      let loansArr = [...(state.loans || [])];
      let foundInLoans = false;
      loansArr = loansArr.map((l) => {
        if (String(l.id) === String(targetLoanId) || (l.requestId && String(l.requestId) === String(targetLoanId))) {
          foundInLoans = true;
          const total = parseFloat(l.amount) || 0;
          const history = [...(l.paymentsHistory || []), payRecord];
          const histSum = history.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
          const newPaid = Math.min(total, histSum > 0 ? histSum : ((parseFloat(l.paidAmount) || 0) + parsedPay));
          const isPaid = newPaid >= total;
          return {
            ...l,
            paidAmount: newPaid,
            paymentsHistory: history,
            status: isPaid ? 'paid' : 'partial',
            isPaid: isPaid,
            settledAt: isPaid ? new Date().toISOString() : l.settledAt,
            updatedAt: new Date().toISOString()
          };
        }
        return l;
      });

      // Update in state.requests
      let reqsArr = [...(state.requests || [])];
      let foundInRequests = false;
      reqsArr = reqsArr.map((r) => {
        if (String(r.id) === String(targetLoanId)) {
          foundInRequests = true;
          const total = parseFloat(r.amount) || 0;
          const history = [...(r.paymentsHistory || []), payRecord];
          const histSum = history.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
          const newPaid = Math.min(total, histSum > 0 ? histSum : ((parseFloat(r.paidAmount) || 0) + parsedPay));
          const isPaid = newPaid >= total;
          return {
            ...r,
            paidAmount: newPaid,
            paymentsHistory: history,
            status: isPaid ? 'paid' : 'partial',
            isPaid: isPaid,
            settledAt: isPaid ? new Date().toISOString() : r.settledAt,
            updatedAt: new Date().toISOString()
          };
        }
        return r;
      });

      // If item was an approved request not yet in state.loans, add it to state.loans
      if (!foundInLoans && foundInRequests) {
        const targetReq = reqsArr.find((r) => String(r.id) === String(targetLoanId));
        if (targetReq) {
          const reqTotal = parseFloat(targetReq.amount) || 0;
          const reqPaid = parseFloat(targetReq.paidAmount) || 0;
          const isPaid = reqPaid >= reqTotal;
          loansArr.unshift({
            ...targetReq,
            id: targetReq.id,
            employeeId: targetReq.employeeId,
            amount: reqTotal,
            paidAmount: Math.min(reqTotal, reqPaid),
            paymentsHistory: targetReq.paymentsHistory || [payRecord],
            status: isPaid && reqTotal > 0 ? 'paid' : 'partial',
            isPaid: isPaid,
            settledAt: isPaid ? new Date().toISOString() : undefined,
            updatedAt: new Date().toISOString()
          });
        }
      }

      // If fully paid, clear any active deductions from state.adjustments
      let adjsArr = [...(state.adjustments || [])];
      const checkPaidLoan = loansArr.find((l) => String(l.id) === String(targetLoanId));
      if (checkPaidLoan && checkPaidLoan.status === 'paid') {
        adjsArr = adjsArr.filter((a) => {
          if (!a) return false;
          const aId = String(a.loanId || a.requestId || a.id || '');
          return aId !== String(targetLoanId) && a.id !== `adj_loan_${targetLoanId}`;
        });
      }

      const updatedState = { ...state, loans: loansArr, requests: reqsArr, adjustments: adjsArr };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      showToast?.(`✅ تم تسجيل سداد مبلغ ${parsedPay} ج.م بنجاح وتحديث مديونية الموظف!`);
      setPayingLoanId(null);
      setPayInputAmount('');
      setPayInputNotes('');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: 'تسجيل سداد دفعة سلفة/آجل',
        actionDetails: `المبلغ: ${parsedPay} ج.م`,
        onExecute: performRecordPayment
      });
    } else {
      await performRecordPayment();
    }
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
    setEditingLoan(loan);
    setEditAmount(String(loan.amount || loan.totalAmount || ''));
    setEditLoanType(loan.loanType || (loan.monthsCount > 1 ? 'installment' : 'monthly'));
    setEditMonthsCount(String(loan.monthsCount || 2));
    setEditMonthlyDeduction(String(loan.monthlyDeduction || loan.installmentAmount || ''));
    setEditFirstMonth(loan.firstInstallmentMonth || loan.startMonth || new Date().toISOString().slice(0, 7));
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

    const performSave = async () => {
      const idStr = String(editingLoan.id);
      const reqId = editingLoan.requestId ? String(editingLoan.requestId) : idStr;

      const updateObj = {
        amount: newAmt,
        totalAmount: newAmt,
        loanType: editLoanType,
        isInstallment: isInst,
        monthsCount: mCount,
        installmentsCount: mCount,
        monthlyDeduction: mDed,
        installmentAmount: mDed,
        firstInstallmentMonth: isInst ? editFirstMonth : null,
        startMonth: isInst ? editFirstMonth : (editingLoan.startMonth || new Date().toISOString().slice(0, 7)),
        notes: editNotes.trim(),
        reason: editNotes.trim(),
        updatedAt: new Date().toISOString()
      };

      const updatedLoans = (state.loans || []).map((l) => {
        if (String(l.id) === idStr || String(l.requestId) === idStr || String(l.id) === reqId) {
          return { ...l, ...updateObj };
        }
        return l;
      });

      const updatedRequests = (state.requests || []).map((r) => {
        if (String(r.id) === idStr || String(r.id) === reqId) {
          return { ...r, ...updateObj };
        }
        return r;
      });

      const updatedState = {
        ...state,
        loans: updatedLoans,
        requests: updatedRequests
      };

      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.('✅ تم تحديث بيانات السلفة بنجاح');
      setEditingLoan(null);
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: `تعديل سلفة الموظف (${editingLoan.employeeName || editingLoan.id})`,
        actionDetails: `المبلغ المعدل: ${newAmt} ج.م`,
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
    setConvertFirstMonth(getActivePayrollMonth(state.orgSettings || {}) || new Date().toISOString().slice(0, 7));
    setConvertMonthlyDeduction(String(Math.ceil(rem / 3)));
  };

  // ── Handle Save Convert to Installments ──
  const handleSaveConvertToInstallments = async () => {
    if (!convertingLoan) return;
    const mCount = Math.max(2, parseInt(convertMonthsCount, 10) || 2);
    const rem = Math.max(0, (parseFloat(convertingLoan.amount) || 0) - (parseFloat(convertingLoan.paidAmount) || 0));
    const mDed = parseFloat(convertMonthlyDeduction) || Math.ceil(rem / mCount);

    const performConvert = async () => {
      const idStr = String(convertingLoan.id);
      const reqId = convertingLoan.requestId ? String(convertingLoan.requestId) : idStr;

      const updateObj = {
        loanType: 'installment',
        isInstallment: true,
        monthsCount: mCount,
        installmentsCount: mCount,
        monthlyDeduction: mDed,
        installmentAmount: mDed,
        firstInstallmentMonth: convertFirstMonth,
        startMonth: convertFirstMonth,
        typeLabel: convertingLoan.type === 'meds' ? `أدوية ومشتريات آجل مقسطة (${mCount} شهور)` : `سلفة مقسطة معتمدة (${mCount} شهور)`,
        convertedToInstallmentAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const updatedLoans = (state.loans || []).map((l) => {
        if (String(l.id) === idStr || String(l.requestId) === idStr || String(l.id) === reqId) {
          return { ...l, ...updateObj };
        }
        return l;
      });

      const updatedRequests = (state.requests || []).map((r) => {
        if (String(r.id) === idStr || String(r.id) === reqId) {
          return { ...r, ...updateObj };
        }
        return r;
      });

      const updatedState = {
        ...state,
        loans: updatedLoans,
        requests: updatedRequests
      };

      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.(`✅ تم تحويل السلفة إلى مقسطة على ${mCount} شهور تبدأ من شهر ${convertFirstMonth}`);
      setConvertingLoan(null);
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

  // فحص وتسوية أي دورة منتهية تلقائياً عند فتح شاشة السلف
  useEffect(() => {
    if (!state) return;
    const res = checkAndAutoSettleExpiredPayrollLoans(state);
    if (res.shouldUpdate && setState) {
      setState(res.nextState);
      if (saveState) saveState(res.nextState);
    }
  }, []);

  const handleAutoCloseMonthlyInstallments = async () => {
    const activeMonth = getActivePayrollMonth(state.orgSettings);
    // استخراج الشهر المالي السابق المنتهي
    const [yStr, mStr] = activeMonth.split('-');
    let prevY = parseInt(yStr, 10);
    let prevM = parseInt(mStr, 10) - 1;
    if (prevM < 1) {
      prevM = 12;
      prevY -= 1;
    }
    const prevMonth = `${prevY}-${String(prevM).padStart(2, '0')}`;
    const isPrevSettled = Boolean(state.orgSettings?.payrollLoanSettlements?.[prevMonth]?.settled);
    const targetMonth = !isPrevSettled ? prevMonth : activeMonth;

    const cycleRange = getCycleDateRange(targetMonth, state.orgSettings);
    const { startDate, endDate } = cycleRange;
    const currentMonth = targetMonth;

    const isConfirmed = await showConfirm({
      title: 'تطبيق الخصم التلقائي لأقساط السلف',
      message: `هل ترغب في تطبيق الخصم التلقائي لأقساط السلف لدورة شهر (${currentMonth}) المحددة (${startDate} إلى ${endDate})؟`,
      confirmText: 'تطبيق الخصم التلقائي',
      cancelText: 'إلغاء وتراجع',
      type: 'info',
      icon: '💳'
    });
    if (!isConfirmed) return;

    const performAutoClose = async () => {
      let processedCount = 0;
      let loansArr = [...(state.loans || [])];
      let reqsArr = [...(state.requests || [])];
      const processedMap = new Map();

      const processItem = (item) => {
        const itemIdStr = String(item.id);
        if (processedMap.has(itemIdStr)) {
          return processedMap.get(itemIdStr);
        }

        const total = parseFloat(item.amount || item.totalAmount) || 0;
        const history = item.paymentsHistory || item.payments || item.paidHistory || [];
        const historySum = history.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
        const currentPaid = Math.min(total, history.length > 0 ? historySum : (parseFloat(item.paidAmount) || 0));
        const rem = Math.max(0, total - currentPaid);
        if (rem <= 0) {
          const finishedItem = {
            ...item,
            paidAmount: total,
            status: 'paid'
          };
          processedMap.set(itemIdStr, finishedItem);
          return finishedItem;
        }

        const alreadyPaidThisMonth = history.some((p) => p.month === currentMonth || p.date === endDate || p.note?.includes(currentMonth));
        if (alreadyPaidThisMonth) {
          processedMap.set(itemIdStr, item);
          return item;
        }

        const installmentVal = Math.min(rem, parseFloat(item.monthlyDeduction || item.installmentAmount) || rem);
        const roundedInstallment = Math.round(installmentVal * 100) / 100;
        
        // Deterministic ID preventing duplicate records across mergers
        const autoPayRecord = {
          id: `auto_pay_${currentMonth}_${String(item.id).trim()}`,
          month: currentMonth,
          date: endDate,
          amount: roundedInstallment,
          note: `خصم قسط شهري تلقائي في نهاية فترة الرواتب (${startDate} إلى ${endDate})`,
          type: 'auto_payroll'
        };

        processedCount++;
        const newHistory = [...history, autoPayRecord];
        const newPaid = Math.min(total, Math.round((currentPaid + roundedInstallment) * 100) / 100);
        const updatedItem = {
          ...item,
          paidAmount: newPaid,
          paymentsHistory: newHistory,
          status: newPaid >= total ? 'paid' : 'partial',
          updatedAt: new Date().toISOString()
        };

        processedMap.set(itemIdStr, updatedItem);
        return updatedItem;
      };

      loansArr = loansArr.map(processItem);
      reqsArr = reqsArr.map((r) => {
        const rIdStr = String(r.id);
        if (processedMap.has(rIdStr)) {
          return { ...r, ...processedMap.get(rIdStr) };
        }
        if (r.status === 'approved' || r.adminApproved || r.status === 'partial') {
          return processItem(r);
        }
        return r;
      });

      // Auto-heal existing corrupted records in state where paidAmount > total or paidAmount !== historySum
      loansArr = loansArr.map(l => {
        const t = parseFloat(l.amount || l.totalAmount) || 0;
        const h = l.paymentsHistory || [];
        const hSum = h.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
        const p = Math.min(t, h.length > 0 ? hSum : (parseFloat(l.paidAmount) || 0));
        return {
          ...l,
          paidAmount: p,
          status: p >= t && t > 0 ? 'paid' : (p > 0 ? 'partial' : l.status)
        };
      });

      reqsArr = reqsArr.map(r => {
        if (r.type === 'loan' || r.type === 'advance' || r.type === 'meds' || r.type === 'credit_medicine') {
          const t = parseFloat(r.amount || r.totalAmount) || 0;
          const h = r.paymentsHistory || [];
          const hSum = h.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
          const p = Math.min(t, h.length > 0 ? hSum : (parseFloat(r.paidAmount) || 0));
          return {
            ...r,
            paidAmount: p,
            status: p >= t && t > 0 ? 'paid' : (p > 0 ? 'partial' : r.status)
          };
        }
        return r;
      });

      const updatedState = { ...state, loans: loansArr, requests: reqsArr };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      if (processedCount > 0) {
        showToast?.(`✅ تم خصم وتأكيد سداد الأقساط التلقائية لعدد ${processedCount} سلفة عن دورة ${currentMonth} (${startDate} إلى ${endDate})!`);
      } else {
        showToast?.(`ℹ️ جميع الأقساط لسلف هذه الدورة (${currentMonth}) مخصومة ومسددة بالكامل مسبقاً.`);
      }
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveLoans',
        actionTitle: 'الخصم التلقائي لأقساط السلف',
        actionDetails: `دورة الرواتب: ${cycleRange.label || currentMonth}`,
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

      {/* Top Banner Stat Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', marginBottom: '20px' }}>
        <div style={{ background: 'linear-gradient(135deg, #0d9488, #0f766e)', color: '#fff', padding: '18px', borderRadius: '12px' }}>
          <span style={{ fontSize: '13px', opacity: 0.9 }}>💰 إجمالي السلف الممنوحة للموظفين</span>
          <h3 style={{ margin: '6px 0 0 0', fontSize: '24px', fontWeight: '900' }}>{totalLoansGiven.toLocaleString()} ج.م</h3>
        </div>

        <div style={{ background: 'linear-gradient(135deg, #3b82f6, #1d4ed8)', color: '#fff', padding: '18px', borderRadius: '12px' }}>
          <span style={{ fontSize: '13px', opacity: 0.9 }}>💊 إجمالي الأدوية الآجل المسجلة</span>
          <h3 style={{ margin: '6px 0 0 0', fontSize: '24px', fontWeight: '900' }}>{totalMedsGiven.toLocaleString()} ج.م</h3>
        </div>

        <div style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)', color: '#fff', padding: '18px', borderRadius: '12px' }}>
          <span style={{ fontSize: '13px', opacity: 0.9 }}>⚠️ إجمالي الرصيد المتبقي للتحصيل</span>
          <h3 style={{ margin: '6px 0 0 0', fontSize: '24px', fontWeight: '900' }}>{totalRemaining.toLocaleString()} ج.م</h3>
        </div>
      </div>

      <div style={{ marginBottom: '18px', display: 'flex', justifyContent: 'flex-end' }}>
        <button className="btn btn-start" onClick={handleAutoCloseMonthlyInstallments} style={{ background: '#0f766e', padding: '8px 16px', fontSize: '13.5px' }}>
          ⚡ تطبيق الخصم وسداد الأقساط الشهري التلقائي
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
              <option value="single">💵 دفعة واحدة (مع أقرب مرتب)</option>
              <option value="installment">📅 مقسطة على عدة شهور</option>
            </select>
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

      {/* Filter and Employee Cards */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <h4 style={{ margin: 0, fontSize: '16px' }}>👥 سجل مديونيات الموظفين والسلف المسجلة</h4>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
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
        </div>
      </div>

      <div className="table-responsive">
        <table className="bylaws-table">
          <thead>
            <tr>
              <th>كود الموظف</th>
              <th>اسم الموظف</th>
              <th>الفرع</th>
              <th>إجمالي السلف والأجل</th>
              <th>المبلغ المدفوع</th>
              <th>المتبقي للتحصيل</th>
              <th>الحالة</th>
              <th>التفاصيل والمعاينة</th>
            </tr>
          </thead>
          <tbody>
            {filteredEmployees.length === 0 ? (
              <tr><td colSpan="8" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>لا يوجد موظفين يطابقون خيارات البحث.</td></tr>
            ) : (
              filteredEmployees.map((emp) => {
                const empBranch = branches.find((b) => b.id === emp.branchId);
                const empLoans = loansList.filter((l) => l.employeeId === emp.id);

                const totalEmpDebt = empLoans.reduce((a, l) => a + (parseFloat(l.amount) || 0), 0);
                const totalEmpPaid = empLoans.reduce((a, l) => a + (parseFloat(l.paidAmount) || 0), 0);
                const remaining = Math.max(0, totalEmpDebt - totalEmpPaid);

                return (
                  <tr key={emp.id}>
                    <td style={{ fontWeight: '700' }}>{emp.code}</td>
                    <td style={{ fontWeight: '800' }}>{getEmpDisplayName(emp)}</td>
                    <td>{empBranch?.name || 'المركز الرئيسي'}</td>
                    <td style={{ fontWeight: '800', color: '#0d9488' }}>{totalEmpDebt.toLocaleString()} ج.م</td>
                    <td style={{ color: '#16a34a', fontWeight: '700' }}>{totalEmpPaid.toLocaleString()} ج.م</td>
                    <td style={{ color: remaining > 0 ? '#dc2626' : '#16a34a', fontWeight: '900' }}>{remaining.toLocaleString()} ج.م</td>
                    <td>
                      {totalEmpDebt === 0 ? (
                        <span className="badge">لا توجد سلف</span>
                      ) : remaining === 0 ? (
                        <span className="badge badge-success">🟢 مسدد بالكامل</span>
                      ) : (
                        <span className="badge badge-danger">🔴 متبقي مستحق</span>
                      )}
                    </td>
                    <td>
                      <button
                        className="btn btn-start"
                        style={{ padding: '4px 10px', fontSize: '12px' }}
                        onClick={() => setSelectedEmpModal(emp)}
                      >
                        👁️ عرض كشف السلف والأجل
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Employee Loans & Meds Detail Modal */}
      {selectedEmpModal && (
        <div className="modal-backdrop">
          <div className="modal-content card" style={{ maxWidth: '1150px', width: '96%', padding: '28px', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ margin: 0, color: 'var(--primary)' }}>
                  💳 تفاصيل السلف والأدوية الآجل للموظف: {selectedEmpModal.name}
                </h3>
                <span style={{ fontSize: '13px', color: 'var(--muted)' }}>الكود: {selectedEmpModal.code}</span>
              </div>
              <button className="btn btn-ghost" onClick={() => setSelectedEmpModal(null)}>✕ إغلاق</button>
            </div>

            {/* List of loans for this employee */}
            {loansList.filter((l) => l.employeeId === selectedEmpModal.id).length === 0 ? (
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
                      .filter((l) => l.employeeId === selectedEmpModal.id)
                      .map((l) => {
                        const total = parseFloat(l.amount) || 0;
                        const history = l.paymentsHistory || [];
                        const historySum = history.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
                        const rawPaid = parseFloat(l.paidAmount) || 0;
                        const paid = Math.min(total, history.length > 0 ? historySum : rawPaid);
                        const rem = Math.max(0, total - paid);

                        return (
                          <React.Fragment key={l.id}>
                            <tr style={{ background: payingLoanId === l.id ? 'var(--surface-muted)' : 'transparent' }}>
                              <td>{l.date || '—'}</td>
                              <td>
                                {l.type === 'meds' ? (
                                  <span className="badge badge-warning">💊 أدوية آجل</span>
                                ) : (
                                  <span className="badge badge-primary">💰 سلفة مادية</span>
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
                                        setPayingLoanId(payingLoanId === l.id ? null : l.id);
                                        setPayInputAmount(rem.toString());
                                      }}
                                      title="سداد دفعة نقدية أو تسوية مبكرة للرصيد بالكامل"
                                    >
                                      💵 سداد / تصفية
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
                                  <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                                    <input
                                      type="number"
                                      step="0.01"
                                      max={rem}
                                      placeholder="مبلغ السداد (ج.م)"
                                      value={payInputAmount}
                                      onChange={(e) => setPayInputAmount(e.target.value)}
                                      style={{ width: '140px', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontWeight: 'bold' }}
                                    />
                                    <input
                                      type="text"
                                      placeholder="ملاحظات البيان (مثال: سداد نقدي مبكر للخزينة)..."
                                      value={payInputNotes}
                                      onChange={(e) => setPayInputNotes(e.target.value)}
                                      style={{ flex: 1, minWidth: '160px', padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}
                                    />
                                    <button
                                      type="button"
                                      className="btn btn-start"
                                      style={{ padding: '6px 16px', fontSize: '12.5px', background: '#10b981', border: 'none' }}
                                      onClick={() => handleRecordPayment(l.id, payInputAmount, payInputNotes, 'manual_settlement')}
                                    >
                                      💾 تأكيد السداد وإسقاط المديونية
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-ghost"
                                      style={{ padding: '6px 10px', fontSize: '12px' }}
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
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>📅 موعد أول قسط (شهر بدء الخصم):</label>
                    <input
                      type="month"
                      value={editFirstMonth}
                      onChange={(e) => setEditFirstMonth(e.target.value)}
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

    </div>
  );
}
