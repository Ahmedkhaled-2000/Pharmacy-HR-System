import React, { useState, useMemo } from 'react';
import {
  DEFAULT_DISCIPLINARY_CATEGORIES,
  getEmployeeDailyRate,
  calculateViolationCounter,
  getEmployeeDisciplinarySummary,
  resolveDisciplinaryCategory,
  getBranchIdentifiers,
  isEmployeeInBranch,
  isBranchManagerEmployee
} from '../../utils/disciplinaryPenaltyEngine';
import { computeLatenessFinancialAmount, isApprovedPermissionForDate } from '../../utils/latePenaltyEngine';
import { getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';
import { useUI } from '../../context/UIContext';
import DisciplinaryViolationModal from './DisciplinaryViolationModal';
import { notifyAdminOnNewRequest, notifyOnPenaltyApplied } from '../../utils/gmailService';
import { apiSubmitRequestDecision } from '../../utils/apiClient';
import { nextDecisionRevision, buildWaivedIncidentFields, buildWaivedShiftFields } from '../../utils/penaltyDecisionHelpers';

export function formatCategoryResetPeriod(cat) {
  if (!cat) return '—';
  if (cat.resetType === 'cycle' || cat.resetMonths === 'cycle' || cat.resetMonths === -1) {
    return 'مع كل دورة شهرية (دورة الرواتب)';
  }
  if (cat.resetType === 'none' || cat.resetMonths === 0 || cat.resetMonths === '0') {
    return 'لا تصفير (تراكمي دائم)';
  }
  const m = parseInt(cat.resetMonths, 10) || 12;
  return `${m} شهر من آخر مخالفة`;
}

export default function DisciplinaryPenaltiesTab({
  state,
  setState,
  saveState,
  showToast,
  userRole = 'admin',
  currentEmpId = null,
  currentBranch = null,
  currentBranchId = null,
  branchEmployees = null,
  filterFn = null,
  monthPicker = null,
  customFrom = '',
  customTo = '',
  executeWithOwnerGuard
}) {
  const { showConfirm } = useUI();
  const isEmployee = userRole === 'employee' || Boolean(currentEmpId);
  const isBranch = userRole === 'branch' || (Boolean(currentBranchId || currentBranch) && !isEmployee && userRole !== 'admin' && userRole !== 'owner') || (typeof localStorage !== 'undefined' && localStorage.getItem('app_auth_role') === 'branch');
  const isAdmin = (userRole === 'admin' || userRole === 'owner') && !isEmployee && !isBranch;

  const allEmployeesList = (state?.employees || []).filter((e) => e && e.id);
  const branches = (state?.branches || []).filter((b) => b && b.id);
  const policy = (Array.isArray(state?.disciplinaryPolicy) && state.disciplinaryPolicy.length > 0)
    ? state.disciplinaryPolicy.filter(Boolean)
    : DEFAULT_DISCIPLINARY_CATEGORIES;

  // Active Sub-Tab
  const [subTab, setSubTab] = useState('dashboard'); // 'dashboard' | 'matrix' | 'counters' | 'records' | 'report'

  // Modal State
  const [showViolationModal, setShowViolationModal] = useState(false);
  const [targetEmpForModal, setTargetEmpForModal] = useState(null);

  // Cancellation Modal State
  const [cancellingPenalty, setCancellingPenalty] = useState(null);
  const [cancellationReason, setCancellationReason] = useState('');

  // Audit Detail Modal State
  const [inspectedPenalty, setInspectedPenalty] = useState(null);

  // Objection Modal State for Employee
  const [objectionTargetPen, setObjectionTargetPen] = useState(null);
  const [objectionReason, setObjectionReason] = useState('');

  // Objection Reply Modal for Admin
  const [adminRejectReplyPen, setAdminRejectReplyPen] = useState(null);
  const [adminRejectReplyText, setAdminRejectReplyText] = useState('');

  // Filters State for Records
  const [searchQuery, setSearchQuery] = useState('');
  const [filterBranch, setFilterBranch] = useState(currentBranchId ? String(currentBranchId) : '');
  const [filterStatus, setFilterStatus] = useState('all'); // 'all' | 'pending_admin' | 'approved' | 'rejected' | 'cancelled'
  const [filterCategory, setFilterCategory] = useState('all');
  const [reportMonth, setReportMonth] = useState(monthPicker || new Date().toISOString().slice(0, 7));

  // Expanded employee in counters tab
  const [expandedEmpId, setExpandedEmpId] = useState(isEmployee && currentEmpId ? currentEmpId : null);

  // Category Editing State
  const [editingCategory, setEditingCategory] = useState(null);
  const [catFormData, setCatFormData] = useState(null);
  const [newRuleInput, setNewRuleInput] = useState('');

  // 1. Scoped Employees List according to User Role
  const employees = useMemo(() => {
    const allActive = allEmployeesList.filter(isEmployeeActive);
    if (isEmployee && currentEmpId) {
      return allActive.filter((e) => String(e.id) === String(currentEmpId));
    }
    if (isBranch) {
      const bObj = currentBranch || (branches || []).find((b) => 
        b && (
          (currentBranchId && String(b.id) === String(currentBranchId)) ||
          (currentBranchId && String(b.code) === String(currentBranchId)) ||
          (currentBranchId && String(b.branchCode) === String(currentBranchId))
        )
      );
      const branchIds = getBranchIdentifiers(bObj, branches);

      // If branch could not be identified, but branchEmployees list was passed, filter it for active non-managers
      if (branchIds.ids.size === 0 && branchIds.codes.size === 0 && branchIds.names.size === 0) {
        if (Array.isArray(branchEmployees) && branchEmployees.length > 0) {
          return branchEmployees.filter((e) => isEmployeeActive(e) && !isBranchManagerEmployee(e, bObj));
        }
        return [];
      }

      // Source list to check: if branchEmployees was passed, verify each employee; otherwise use allActive
      const sourceList = (Array.isArray(branchEmployees) && branchEmployees.length > 0)
        ? branchEmployees
        : allActive;

      return sourceList.filter((emp) => {
        if (!isEmployeeActive(emp)) return false;
        // Strictly exclude branch manager
        if (isBranchManagerEmployee(emp, branchIds.branch || bObj)) return false;
        // Strictly ensure employee belongs to THIS branch
        return isEmployeeInBranch(emp, branchIds);
      });
    }
    return allActive;
  }, [allEmployeesList, isEmployee, currentEmpId, isBranch, currentBranchId, currentBranch, branchEmployees, branches]);

  // Set of employee IDs within current user's scope
  const scopedEmpIds = useMemo(() => {
    return new Set(employees.filter((e) => e && e.id).map((e) => String(e.id)));
  }, [employees]);

  // 2. Extract Disciplinary Penalties Scoped strictly by Role (Requests + Late Incidents + Adjustments)
  const allDisciplinaryPenalties = useMemo(() => {
    const list = [];
    const seenIds = new Set();
    const seenLateKeys = new Set();
    const deletedIdsSet = new Set((state._deletedIds || []).map(String));
    const penaltiesClearedAt = state._penaltiesClearedAt ? new Date(state._penaltiesClearedAt).getTime() : 0;

    const isIdDeleted = (id, isExplicitApproved = false) => {
      if (isExplicitApproved) return false;
      if (!id) return false;
      const sId = String(id);
      if (deletedIdsSet.has(sId)) return true;
      const clean = sId.replace(/^(req_|adj_|late_inc_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_req_|adj_disc_|adj_pen_|pen_)/, '');
      if (deletedIdsSet.has(clean) || deletedIdsSet.has(`req_${clean}`) || deletedIdsSet.has(`adj_${clean}`) || deletedIdsSet.has(`late_inc_${clean}`)) {
        return true;
      }
      return false;
    };

    // 1. Requests (Disciplinary Penalties, Direct Penalties, Violations, Deductions)
    (state.requests || []).forEach((r) => {
      if (!r) return;
      const idStr = String(r.id);
      const isExplicitApproved = (r.adminApproved === true || r.status === 'approved') && !r.isCancelled && (parseFloat(r.amount) > 0 || parseFloat(r.penaltyAmount) > 0);
      if (isIdDeleted(r.id, isExplicitApproved)) return;
      if (penaltiesClearedAt && r.createdAt && new Date(r.createdAt).getTime() <= penaltiesClearedAt) return;
      if (
        r.type === 'disciplinary_penalty' ||
        r.subType === 'disciplinary_penalty' ||
        r.type === 'penalty' ||
        r.type === 'deduction' ||
        r.subType === 'penalty' ||
        r.type === 'early_exit' ||
        r.subType === 'lateness' ||
        r.ruleTitle
      ) {
        if (isEmployee && currentEmpId && String(r.employeeId) !== String(currentEmpId)) return;
        if (isBranch && currentBranchId && String(r.branchId) !== String(currentBranchId) && !scopedEmpIds.has(String(r.employeeId))) return;

        const cleanId = idStr.replace(/^req_/, '');
        seenIds.add(idStr);
        seenIds.add(cleanId);
        seenIds.add(`req_${cleanId}`);
        seenIds.add(`late_inc_${cleanId.replace(/^late_inc_/, '')}`);
        seenIds.add(`req_late_inc_${cleanId.replace(/^late_inc_/, '')}`);

        const isLateReq = r.subType === 'lateness' || r.type === 'late_penalty' || idStr.startsWith('req_late_inc_');
        if (isLateReq && !isExplicitApproved && (isApprovedPermissionForDate(r.employeeId, r.date, state) || r.status === 'approved_permission_exempt')) {
          return;
        }
        if (isLateReq && r.employeeId && r.date) {
          const reqBranchKey = r.branchId ? `_${r.branchId}` : '';
          seenLateKeys.add(`${r.employeeId}_${r.date}${reqBranchKey}`);
        }

        const emp = allEmployeesList.find((e) => e && String(e.id) === String(r.employeeId));
        const bObj = (state.branches || []).find((b) => b && String(b.id) === String(r.branchId || emp?.branchId));

        let amount = parseFloat(r.amount) || 0;
        if (!amount && (r.impactType || r.impactVal)) {
          if (r.impactType === 'deduction_days') {
            const dailyRate = getEmployeeDailyRate(emp, r.branchId);
            amount = Math.round(dailyRate * (parseFloat(r.impactVal) || 1) * 100) / 100;
          } else if (r.impactType === 'fixed_amount') {
            amount = parseFloat(r.impactVal) || 0;
          }
        }

        const defaultCat = policy?.[0] || DEFAULT_DISCIPLINARY_CATEGORIES[0];
        const cat = resolveDisciplinaryCategory(r, policy) || defaultCat;
        const rawTitle = r.ruleTitle || r.actionTitle || (r.subType === 'lateness' ? `تأخير عن الشيفت (${r.latenessMinutes || ''} د)` : r.reason) || 'مخالفة لائحية';
        const cleanTitle = String(rawTitle).replace(/^CAT_ADMIN_PENALTY\s*/i, '').replace(/^late_[a-z0-9_]+\s*/i, '');

        const isFromAdmin = r.createdRole === 'admin' || r.createdBy === 'admin' || r.isAdminCreated || r.createdRole === 'owner';
        const isFromBranch = r.createdRole === 'branch' || r.createdRole === 'branch_manager' || r.submittedByBranchManager || r.source === 'branch_manager' || r.sourceType === 'branch_submission';
        const isFromSystem = r.source === 'late_penalty_engine' || r.source === 'system' || r.subType === 'lateness' || String(r.id).startsWith('req_late_inc_');

        let createdRole = 'system';
        let createdByName = 'النظام التلقائي (بصمة الحضور)';

        if (isFromAdmin) {
          createdRole = 'admin';
          createdByName = 'الإدارة العليا';
        } else if (isFromBranch) {
          createdRole = 'branch';
          createdByName = 'طلب مدير الفرع';
        } else if (isFromSystem) {
          createdRole = 'system';
          createdByName = 'النظام التلقائي (بصمة الحضور)';
        } else if (r.createdByName) {
          createdRole = r.createdRole || 'branch';
          createdByName = r.createdByName;
        }

        list.push({
          id: r.id,
          employeeId: r.employeeId,
          employeeName: r.employeeName || emp?.name || 'موظف',
          employeeCode: r.employeeCode || emp?.code || '—',
          branchId: r.branchId || emp?.branchId,
          branchName: bObj?.name || 'الفرع الرئيسي',
          categoryId: cat?.id || defaultCat.id,
          categoryCode: cat?.code || defaultCat.code,
          categoryName: cat?.name || defaultCat.name,
          ruleTitle: cleanTitle,
          actionTitle: r.actionTitle || (r.deductionDays ? `خصم ${r.deductionDays} يوم` : 'تنبيه موثق'),
          occurrenceNumber: r.occurrenceNumber || 1,
          deductionDays: r.deductionDays || (r.impactType === 'deduction_days' ? (parseFloat(r.impactVal) || 0) : 0),
          amount: amount,
          date: r.date || (r.createdAt ? r.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
          createdAt: r.createdAt || new Date().toISOString(),
          reason: (r.reason || r.ruleTitle || r.details || 'مخالفة لائحية').replace(/^CAT_ADMIN_PENALTY\s*/i, ''),
          status: r.status || (r.adminApproved ? 'approved' : 'pending_admin'),
          adminApproved: r.adminApproved || r.status === 'approved',
          objection: r.objection || null,
          createdRole,
          createdByName,
          submittedByBranchManager: r.submittedByBranchManager,
          sourceType: isFromSystem ? 'late_incident' : 'request'
        });
      }
    });

    // 2. Late Incidents (وقائع التأخير اللائحي التلقائية)
    (state.lateIncidents || []).forEach((inc) => {
      if (!inc) return;
      const isExplicitApprovedInc = (inc.adminApproved === true || inc.status === 'approved') && !inc.isCancelled && (parseFloat(inc.penaltyAmount) > 0 || (inc.deductionMinutes || 0) > 0);
      if (isIdDeleted(inc.id, isExplicitApprovedInc)) return;
      if (penaltiesClearedAt && (inc.createdAt || inc.date) && new Date(inc.createdAt || inc.date).getTime() <= penaltiesClearedAt) return;
      if (
        !isExplicitApprovedInc && (
          inc.status === 'cancelled' ||
          inc.isCancelled ||
          inc.objection?.status === 'approved' ||
          inc.status === 'approved_permission_exempt' ||
          inc.actionType === 'grace' ||
          isApprovedPermissionForDate(inc.employeeId, inc.date, state)
        )
      ) return;
      if (isEmployee && currentEmpId && String(inc.employeeId) !== String(currentEmpId)) return;
      if (isBranch && currentBranchId && String(inc.branchId) !== String(currentBranchId) && !scopedEmpIds.has(String(inc.employeeId))) return;

      const incIdStr = String(inc.id);
      const cleanIncId = incIdStr.replace(/^late_inc_/, '');
      const lateBranchKey = inc.branchId ? `_${inc.branchId}` : '';
      if (
        seenIds.has(incIdStr) ||
        seenIds.has(cleanIncId) ||
        seenIds.has(`req_${incIdStr}`) ||
        seenIds.has(`req_late_inc_${cleanIncId}`) ||
        (inc.employeeId && inc.date && seenLateKeys.has(`${inc.employeeId}_${inc.date}${lateBranchKey}`))
      ) {
        return;
      }
      seenIds.add(incIdStr);
      seenIds.add(`req_${incIdStr}`);
      if (inc.employeeId && inc.date) seenLateKeys.add(`${inc.employeeId}_${inc.date}${lateBranchKey}`);

      const emp = allEmployeesList.find((e) => e && String(e.id) === String(inc.employeeId));
      const bObj = (state.branches || []).find((b) => b && String(b.id) === String(inc.branchId || emp?.branchId));
      const dayAmt = computeLatenessFinancialAmount(inc.deductionMinutes || 0, emp, inc.branchId);
      const incAmount = dayAmt > 0 ? dayAmt : (parseFloat(inc.penaltyAmount) || 0);

      const defaultCat = policy?.[0] || DEFAULT_DISCIPLINARY_CATEGORIES[0];
      const cat = resolveDisciplinaryCategory({ sourceType: 'late_incident', ...inc }, policy) || defaultCat;
      const isFromAdmin = inc.isAdminCreated || inc.createdBy === 'admin' || inc.creatorRole === 'admin' || inc.creatorRole === 'owner';
      const createdRole = isFromAdmin ? 'admin' : 'system';
      const createdByName = isFromAdmin ? 'الإدارة العليا (بصمة يدوية)' : 'النظام التلقائي (بصمة الحضور)';

      list.push({
        id: inc.id,
        employeeId: inc.employeeId,
        employeeName: inc.employeeName || emp?.name || 'موظف',
        employeeCode: inc.employeeCode || emp?.code || '—',
        branchId: inc.branchId || emp?.branchId,
        branchName: inc.branchName || bObj?.name || 'الفرع الرئيسي',
        categoryId: cat?.id || defaultCat.id,
        categoryCode: cat?.code || defaultCat.code,
        categoryName: cat?.name || defaultCat.name,
        ruleTitle: `تأخير عن موعد الوردية (${inc.lateMinutes || 0} دقيقة) - ${inc.tierName || 'لائحة التأخير'}`,
        actionTitle: inc.actionLabel || `خصم ${inc.deductionMinutes || 0} دقيقة`,
        occurrenceNumber: inc.occurrenceNumber || 1,
        deductionMinutes: inc.deductionMinutes || 0,
        deductionDays: (inc.deductionMinutes || 0) / 480,
        amount: incAmount,
        date: inc.date || (inc.createdAt ? inc.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
        createdAt: inc.createdAt || inc.date,
        reason: `حضور الساعة ${inc.actualPunchInTime || '—'} بدلاً من ${inc.scheduledStartTime || '—'} (تأخير ${inc.lateMinutes || 0} دقيقة)`,
        status: inc.status === 'overridden' ? 'overridden' : (inc.status || 'approved'),
        adminApproved: true,
        objection: inc.objection || null,
        createdRole,
        createdByName,
        sourceType: 'late_incident',
        rawIncident: inc
      });
    });

    // 3. Adjustments (الخصومات والجزاءات الإدارية المباشرة - مع استبعاد السلف والأدوية والأقساط)
    (state.adjustments || []).forEach((a) => {
      if (!a) return;
      if (isIdDeleted(a.id) || isIdDeleted(a.requestId)) return;
      if (penaltiesClearedAt && (a.createdAt || a.date) && new Date(a.createdAt || a.date).getTime() <= penaltiesClearedAt) return;
      if (a.type !== 'penalty' && a.type !== 'deduction') return;
      
      const reasonLower = (a.reason || a.description || a.details || '').toLowerCase();
      if (
        a.isLoan ||
        a.loanId ||
        a.type === 'loan' ||
        a.type === 'loan_installment' ||
        a.type === 'meds' ||
        reasonLower.includes('سلفة') ||
        reasonLower.includes('سلفه') ||
        reasonLower.includes('قسط') ||
        reasonLower.includes('أدوية') ||
        reasonLower.includes('ادوية')
      ) {
        return;
      }

      if (isEmployee && currentEmpId && String(a.employeeId) !== String(currentEmpId)) return;
      if (isBranch && currentBranchId && String(a.branchId) !== String(currentBranchId) && !scopedEmpIds.has(String(a.employeeId))) return;

      const isLinked = Array.from(seenIds).some(
        (id) => a.id === `adj_pen_${id}` || a.id === `adj_disc_${id}` || a.id === id || a.id === `adj_${id}` || a.requestId === id
      );
      if (isLinked) return;

      const emp = allEmployeesList.find((e) => e && String(e.id) === String(a.employeeId));
      const bObj = (state.branches || []).find((b) => b && String(b.id) === String(a.branchId || emp?.branchId));
      const defaultCat = policy?.[0] || DEFAULT_DISCIPLINARY_CATEGORIES[0];
      const cat = resolveDisciplinaryCategory(a, policy) || defaultCat;

      const rawTitle = a.reason || a.description || 'خصم إداري مباشر';
      const cleanTitle = String(rawTitle).replace(/^CAT_ADMIN_PENALTY\s*/i, '').replace(/^late_[a-z0-9_]+\s*/i, '');

      const isFromBranch = a.creatorRole === 'branch' || a.createdBy === 'branch';
      const createdRole = isFromBranch ? 'branch' : 'admin';
      const createdByName = isFromBranch ? 'طلب مدير الفرع' : 'الإدارة العليا (تسوية مالية)';

      list.push({
        id: a.id,
        employeeId: a.employeeId,
        employeeName: a.employeeName || emp?.name || 'موظف',
        employeeCode: a.employeeCode || emp?.code || '—',
        branchId: a.branchId || emp?.branchId,
        branchName: bObj?.name || 'الفرع الرئيسي',
        categoryId: cat?.id || defaultCat.id,
        categoryCode: cat?.code || defaultCat.code,
        categoryName: cat?.name || defaultCat.name,
        ruleTitle: cleanTitle,
        actionTitle: 'خصم مالي مباشر',
        occurrenceNumber: 1,
        amount: parseFloat(a.amount) || 0,
        date: a.date || (a.createdAt ? a.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
        createdAt: a.createdAt || a.date,
        reason: cleanTitle,
        status: 'approved',
        adminApproved: true,
        objection: a.objection || null,
        createdRole,
        createdByName,
        sourceType: 'adjustment'
      });
    });

    return list.sort((a, b) => (b.date || b.createdAt || '').localeCompare(a.date || a.createdAt || ''));
  }, [state.requests, state.lateIncidents, state.adjustments, state.branches, isEmployee, currentEmpId, isBranch, currentBranchId, scopedEmpIds, allEmployeesList, policy, state._deletedIds, state._penaltiesClearedAt]);

  // 3. Filtered penalties for records and reports
  const filteredPenalties = useMemo(() => {
    return allDisciplinaryPenalties.filter((p) => {
      // Branch filter (Admin only)
      if (isAdmin && filterBranch && String(p.branchId) !== String(filterBranch)) {
        return false;
      }

      // Status filter
      if (filterStatus !== 'all') {
        if (filterStatus === 'pending_admin' && p.status !== 'pending_admin' && p.status !== 'pending') return false;
        if (filterStatus === 'approved' && p.status !== 'approved' && !p.adminApproved) return false;
        if (filterStatus === 'rejected' && p.status !== 'rejected') return false;
        if (filterStatus === 'cancelled' && p.status !== 'cancelled' && !p.isCancelled) return false;
        if (filterStatus === 'objection' && !p.objection) return false;
      }

      // Category filter
      if (filterCategory !== 'all' && p.categoryId !== filterCategory && p.categoryCode !== filterCategory) {
        return false;
      }

      // Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const emp = allEmployeesList.find((e) => e && String(e.id) === String(p.employeeId));
        const matchName = (p.employeeName || emp?.name || '').toLowerCase().includes(q);
        const matchNickname = (emp?.nickname || '').toLowerCase().includes(q);
        const matchCode = (p.employeeCode || emp?.code || '').toLowerCase().includes(q);
        const matchRule = (p.ruleTitle || '').toLowerCase().includes(q);
        const matchReason = (p.reason || '').toLowerCase().includes(q);
        const matchAction = (p.actionTitle || '').toLowerCase().includes(q);
        if (!matchName && !matchNickname && !matchCode && !matchRule && !matchReason && !matchAction) return false;
      }

      return true;
    });
  }, [allDisciplinaryPenalties, isAdmin, filterBranch, filterStatus, filterCategory, searchQuery, allEmployeesList]);

  // Analytics Metrics
  const currentMonthStr = monthPicker || new Date().toISOString().slice(0, 7);
  const currentMonthPenalties = useMemo(() => {
    return allDisciplinaryPenalties.filter((p) => (p.date || p.createdAt || '').startsWith(currentMonthStr));
  }, [allDisciplinaryPenalties, currentMonthStr]);

  const approvedMonthPenalties = currentMonthPenalties.filter((p) => p.status === 'approved' || p.adminApproved);
  const totalMonthDeductionAmount = approvedMonthPenalties.reduce((sum, p) => sum + (parseFloat(p.amount) || 0), 0);
  const pendingApprovalsCount = allDisciplinaryPenalties.filter((p) => (p.status === 'pending_admin' || p.status === 'pending') || (p.objection && p.objection.status === 'pending')).length;

  // Employees with 3+ violations in any category
  const criticalEmployees = useMemo(() => {
    const list = [];
    employees.forEach((emp) => {
      const summary = getEmployeeDisciplinarySummary(emp.id, allDisciplinaryPenalties, policy);
      const highCategories = Object.values(summary).filter((c) => c.activeCount >= 3);
      if (highCategories.length > 0) {
        list.push({
          emp,
          highCategories,
          totalCount: Object.values(summary).reduce((a, b) => a + b.activeCount, 0)
        });
      }
    });
    return list;
  }, [employees, allDisciplinaryPenalties, policy]);

  const renderPenaltyCreatorBadge = (pen) => {
    if (!pen) return null;
    const role = pen.createdRole;
    const name = pen.createdByName;

    if (role === 'admin' || name?.includes('الإدارة العليا')) {
      return (
        <span
          style={{
            background: '#f5f3ff',
            color: '#6d28d9',
            border: '1px solid #ddd6fe',
            padding: '3px 8px',
            borderRadius: '6px',
            fontSize: '11.5px',
            fontWeight: '800',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            whiteSpace: 'nowrap'
          }}
        >
          <span>👑</span>
          <span>{name || 'الإدارة العليا'}</span>
        </span>
      );
    }

    if (role === 'branch' || role === 'branch_manager' || name?.includes('مدير الفرع')) {
      return (
        <span
          style={{
            background: '#fffbeb',
            color: '#b45309',
            border: '1px solid #fde68a',
            padding: '3px 8px',
            borderRadius: '6px',
            fontSize: '11.5px',
            fontWeight: '800',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            whiteSpace: 'nowrap'
          }}
        >
          <span>👤</span>
          <span>{name || 'طلب مدير الفرع'}</span>
        </span>
      );
    }

    return (
      <span
        style={{
          background: '#f0f9ff',
          color: '#0369a1',
          border: '1px solid #bae6fd',
          padding: '3px 8px',
          borderRadius: '6px',
          fontSize: '11.5px',
          fontWeight: '800',
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          whiteSpace: 'nowrap'
        }}
      >
        <span>⚙️</span>
        <span>{name || 'النظام التلقائي (بصمة الحضور)'}</span>
      </span>
    );
  };

  // ── Actions ──
  const handleApprovePenalty = async (pen) => {
    if (isBranch || !isAdmin) {
      showToast?.('⛔ اعتماد الجزاءات التأديبية وتنفيذ خصمها من صلاحيات الإدارة العليا فقط');
      return;
    }
    const actorRole = isBranch ? 'branch' : (userRole === 'owner' ? 'owner' : 'admin');
    const reqId = pen.id;
    const emp = allEmployeesList.find((e) => e && String(e.id) === String(pen.employeeId));
    const amount = parseFloat(pen.amount) || 0;
    const dailyRate = pen.dailyRate || getEmployeeDailyRate(emp, pen.branchId);

    const performApprove = async () => {
      const nowIso = new Date().toISOString();
      const prevReqRef = (state.requests || []).find((r) => r && r.id === reqId);
      const nextRev = nextDecisionRevision(pen, prevReqRef);
      let approvedReqObj = null;
      // Update Request
      const updatedRequests = (state.requests || []).map((r) => {
        if (r.id === reqId) {
          approvedReqObj = {
            ...r,
            status: 'approved',
            isCancelled: false,
            waived: false,
            isReactivated: Boolean(r.isCancelled || r.waived || r.status === 'cancelled'),
            ...(r.isCancelled || r.waived || r.status === 'cancelled' ? { reactivatedAt: nowIso } : {}),
            cancelledAt: null,
            cancelledBy: null,
            waivedAt: null,
            cancellationReason: '',
            adminApproved: true,
            approvedAt: nowIso,
            approvedBy: actorRole === 'owner' ? 'المالك' : 'الإدارة العليا',
            decisionRevision: nextRev,
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso,
            auditLog: [
              ...(r.auditLog || []),
              {
                action: 'approved',
                by: actorRole === 'owner' ? 'المالك' : 'الإدارة العليا',
                role: actorRole,
                timestamp: nowIso,
                note: 'تم اعتماد وتطبيق الجزاء التأديبي من الإدارة العليا'
              }
            ]
          };
          return approvedReqObj;
        }
        return r;
      });

      // Create Adjustment entry if financial deduction (deduped)
      let updatedAdjustments = state.adjustments || [];
      let addedAdjObj = null;
      if (amount > 0) {
        const adjDesc = `خصم جزاء تأديبي: ${pen.categoryCode || ''} - ${pen.ruleTitle || ''} (المرة ${pen.occurrenceNumber || 1})`;
        const hasExistingAdj = updatedAdjustments.some(
          (a) => a && (a.requestId === reqId || a.id === `adj_disc_${reqId}` || a.id === `adj_pen_${reqId}`)
        );
        if (!hasExistingAdj) {
          addedAdjObj = {
            id: `adj_disc_${reqId}`,
            requestId: reqId,
            employeeId: pen.employeeId,
            employeeName: pen.employeeName,
            branchId: pen.branchId,
            type: 'deduction',
            subType: 'disciplinary_penalty',
            amount: amount,
            deductionDays: pen.deductionDays || 0,
            dailyRate: dailyRate,
            description: adjDesc,
            notes: adjDesc,
            reason: adjDesc,
            date: pen.date || nowIso.slice(0, 10),
            createdAt: nowIso
          };
          updatedAdjustments = [addedAdjObj, ...updatedAdjustments];
        }
      }

      // Update Employee Status if Suspension or Dismissal
      let updatedEmployees = state.employees || [];
      const isSevereSuspension = 
        pen.actionTitle === 'إيقاف مؤقت عن العمل لحين انتهاء التحقيق' ||
        pen.actionTitle === 'إحالة فورية للتحقيق والشئون القانونية' ||
        pen.actionTitle?.includes('إيقاف مؤقت') ||
        pen.actionTitle?.includes('تحقيق');

      if (isSevereSuspension) {
        const suspReason = pen.overrideReason?.trim() || pen.details?.trim() || pen.reason || pen.ruleTitle || 'إيقاف مؤقت عن العمل لحين انتهاء التحقيق';
        updatedEmployees = updatedEmployees.map((e) => {
          if (String(e.id) === String(pen.employeeId)) {
            return {
              ...e,
              biometricSuspended: true,
              punchDisabled: true,
              accountSuspended: true,
              status: e.status === 'تم الاستقالة' ? 'تم الاستقالة' : 'معلق',
              suspensionReason: suspReason,
              suspendedAt: nowIso,
              suspendedBy: 'الإدارة العليا',
              updatedAt: nowIso
            };
          }
          return e;
        });
      }

      if (pen.actionTitle === 'إنهاء خدمة / فصل تأديبي') {
        const termReason = pen.overrideReason?.trim() || pen.details?.trim() || pen.reason || pen.ruleTitle || 'إنهاء خدمة / فصل تأديبي';
        updatedEmployees = updatedEmployees.map((e) => {
          if (String(e.id) === String(pen.employeeId)) {
            return {
              ...e,
              status: 'تم الاستقالة',
              is_active: false,
              isTerminated: true,
              terminationReason: termReason,
              terminatedAt: nowIso,
              biometricSuspended: true,
              suspensionReason: 'تم إنهاء خدمة الموظف (فصل تأديبي)',
              updatedAt: nowIso
            };
          }
          return e;
        });
      }

      const updatedState = {
        ...state,
        requests: updatedRequests,
        adjustments: updatedAdjustments,
        employees: updatedEmployees
      };

      if (setState) setState(updatedState);
      if (saveState) {
        await saveState(updatedState, { entityType: 'requests', entityId: reqId, immediate: true, keepalive: true }, {
          requests: updatedRequests,
          adjustments: updatedAdjustments,
          employees: updatedEmployees
        }, { immediate: true, keepalive: true });
      }
      await apiSubmitRequestDecision({
        requestId: reqId,
        decision: 'approve',
        newStatus: 'approved',
        role: actorRole,
        actorRole: actorRole,
        request: approvedReqObj || pen,
        adjustments: addedAdjObj ? [addedAdjObj] : undefined,
        employees: updatedEmployees !== state.employees ? updatedEmployees.filter(e => e && String(e.id) === String(pen.employeeId)) : undefined
      }, { keepalive: true }).catch(() => {});
      showToast?.('✅ تم اعتماد وتطبيق الجزاء التأديبي وتحديث حالة الموظف بنجاح');

      const empObj = (state.employees || []).find((e) => String(e.id) === String(pen.employeeId));
      notifyOnPenaltyApplied?.({
        state: updatedState,
        emp: empObj,
        penalty: {
          ...pen,
          amount: amount,
          actionTitle: pen.actionTitle || 'جزاء تأديبي معتمد',
          reason: pen.ruleTitle || pen.reason || pen.details || 'مخالفة تأديبية لائحية'
        },
        branchName: pen.branchName || empObj?.branchName,
        source: 'disciplinary'
      })?.catch?.(() => {});
    };

    if (executeWithOwnerGuard) {
      let lockKey = 'lockDirectBonusDeduction';
      let actionTitle = 'اعتماد وتطبيق جزاء تأديبي';
      if (pen.actionTitle === 'إنهاء خدمة / فصل تأديبي') {
        lockKey = 'lockTerminateEmployee';
        actionTitle = 'فصل تأديبي وإنهاء خدمة موظف';
      } else if (pen.actionTitle === 'إيقاف مؤقت عن العمل لحين انتهاء التحقيق') {
        lockKey = 'lockSuspendBiometric';
        actionTitle = 'إيقاف مؤقت وتعليق بصمة الموظف';
      }

      executeWithOwnerGuard({
        lockKey,
        actionTitle,
        actionDetails: `الموظف: ${pen.employeeName} - الإجراء: ${pen.actionTitle}`,
        onExecute: performApprove
      });
    } else {
      await performApprove();
    }
  };

  const handleRejectPenalty = async (pen) => {
    if (isBranch || !isAdmin) {
      showToast?.('⛔ رفض الجزاءات التأديبية من صلاحيات الإدارة العليا فقط');
      return;
    }
    const actorRole = isBranch ? 'branch' : (userRole === 'owner' ? 'owner' : 'admin');
    const reason = window.prompt('يرجى كتابة سبب رفض مقترح الجزاء التأديبي:');
    if (reason === null) return;

    const nowIso = new Date().toISOString();
    const prevReqRef = (state.requests || []).find((r) => r && r.id === pen.id);
    const nextRev = nextDecisionRevision(pen, prevReqRef);
    let rejectedReqObj = null;
    const updatedRequests = (state.requests || []).map((r) => {
      if (r.id === pen.id) {
        rejectedReqObj = {
          ...r,
          status: 'rejected',
          adminApproved: false,
          isCancelled: false,
          rejectedAt: nowIso,
          rejectedBy: actorRole === 'owner' ? 'المالك' : 'الإدارة العليا',
          decisionRevision: nextRev,
          decisionUpdatedAt: nowIso,
          updatedAt: nowIso,
          rejectionReason: reason || 'تم الرفض بقرار الإدارة العليا',
          auditLog: [
            ...(r.auditLog || []),
            {
              action: 'rejected',
              by: actorRole === 'owner' ? 'المالك' : 'الإدارة العليا',
              role: actorRole,
              timestamp: nowIso,
              note: `تم رفض المخالفة: ${reason || 'بدون سبب إضافي'}`
            }
          ]
        };
        return rejectedReqObj;
      }
      return r;
    });

    let updatedEmployees = state.employees || [];
    const isSevere = 
      pen.actionTitle === 'إيقاف مؤقت عن العمل لحين انتهاء التحقيق' ||
      pen.actionTitle === 'إحالة فورية للتحقيق والشئون القانونية' ||
      pen.actionTitle?.includes('إيقاف مؤقت') ||
      pen.actionTitle?.includes('تحقيق');

    if (isSevere) {
      updatedEmployees = updatedEmployees.map(e => {
        if (String(e.id) === String(pen.employeeId)) {
          const { biometricSuspended, punchDisabled, accountSuspended, suspensionReason, suspendedAt, suspendedBy, ...rest } = e;
          return {
            ...rest,
            biometricSuspended: false,
            punchDisabled: false,
            accountSuspended: false,
            status: e.status === 'معلق' ? 'على رأس العمل' : e.status,
            reactivatedAt: nowIso,
            reactivatedBy: 'الإدارة العليا',
            updatedAt: nowIso
          };
        }
        return e;
      });
    }

    const updatedState = { ...state, requests: updatedRequests, employees: updatedEmployees };
    if (setState) setState(updatedState);
    if (saveState) {
      await saveState(updatedState, { entityType: 'requests', entityId: pen.id, immediate: true, keepalive: true }, {
        requests: updatedRequests,
        employees: updatedEmployees
      }, { immediate: true, keepalive: true });
    }
    await apiSubmitRequestDecision({
      requestId: pen.id,
      decision: 'reject',
      newStatus: 'rejected',
      role: actorRole,
      actorRole: actorRole,
      reason: reason || 'تم الرفض بقرار الإدارة العليا',
      request: rejectedReqObj || pen,
      employees: updatedEmployees !== state.employees ? updatedEmployees.filter(e => e && String(e.id) === String(pen.employeeId)) : undefined
    }, { keepalive: true }).catch(() => {});
    showToast?.('❌ تم رفض مقترح الجزاء التأديبي وإلغاؤه وإعادة تنشيط الموظف');
  };

  const handleConfirmCancelPenalty = async () => {
    if (!cancellingPenalty) return;
    if (!cancellationReason.trim()) {
      showToast?.('⚠️ يجب إدخال سبب إلغاء الجزاء التأديبي لتوثيقه في سجل التدقيق');
      return;
    }

    const penId = cancellingPenalty.id;
    const cleanPenId = String(penId).replace(/^(req_|late_inc_|adj_disc_|adj_pen_|adj_|disc_)/, '');
    const reasonText = cancellationReason.trim();

    const performCancel = async () => {
      const nowIso = new Date().toISOString();
      const prevReqRef = (state.requests || []).find((r) => {
        const rIdStr = String(r?.id || '');
        return rIdStr === String(penId) || rIdStr === cleanPenId || rIdStr === `req_${cleanPenId}`;
      });
      const nextRev = nextDecisionRevision(cancellingPenalty, prevReqRef);
      let cancelledReqObj = null;

      // Update Request to Cancelled
      const updatedRequests = (state.requests || []).map((r) => {
        const rIdStr = String(r.id || '');
        if (rIdStr === String(penId) || rIdStr === cleanPenId || rIdStr === `req_${cleanPenId}`) {
          cancelledReqObj = {
            ...r,
            status: 'cancelled',
            isCancelled: true,
            waived: true,
            adminApproved: false,
            isReactivated: false,
            reactivatedAt: null,
            cancelledAt: nowIso,
            waivedAt: nowIso,
            decisionRevision: nextRev,
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso,
            cancelledBy: 'الإدارة العليا',
            cancellationReason: reasonText,
            auditLog: [
              ...(r.auditLog || []),
              {
                action: 'cancelled',
                by: 'الإدارة العليا',
                role: 'admin',
                timestamp: nowIso,
                note: `تم إلغاء الجزاء التأديبي: ${reasonText}`
              }
            ]
          };
          return cancelledReqObj;
        }
        return r;
      });

      // Collect deleted adjustment IDs into _deletedIds (without breaking the cancelled request itself)
      const deletedIds = new Set((state._deletedIds || []).map(String));
      const isMatchingAdj = (a) => {
        if (!a) return false;
        const aId = String(a.id || '');
        const aReq = String(a.requestId || '');
        return (
          aReq === String(penId) ||
          aReq === cleanPenId ||
          aId === `adj_disc_${penId}` ||
          aId === `adj_disc_${cleanPenId}` ||
          aId === `adj_pen_${penId}` ||
          aId === `adj_pen_${cleanPenId}` ||
          aId === `adj_${penId}` ||
          aId === String(penId)
        );
      };
      deletedIds.add(`adj_disc_${penId}`);
      deletedIds.add(`adj_pen_${penId}`);
      (state.adjustments || []).forEach((a) => {
        if (isMatchingAdj(a) && a.id) deletedIds.add(String(a.id));
      });

      const updatedAdjustments = (state.adjustments || []).filter((a) => !isMatchingAdj(a));

      // تحصين وقائع التأخير والورديات المقترنة إذا كان الجزاء مرتبطاً بتأخير أو وردية
      const isLateSource = cancellingPenalty.sourceType === 'late_incident' || String(penId).includes('late_inc');
      const penDate = cancellingPenalty.date;
      const penEmpId = cancellingPenalty.employeeId ? String(cancellingPenalty.employeeId) : null;
      let changedShiftsList = [];
      let changedIncidentsList = [];

      const updatedLateIncidents = (state.lateIncidents || []).map((inc) => {
        if (!inc) return inc;
        const incIdStr = String(inc.id || '');
        const isMatch =
          incIdStr === String(penId) ||
          incIdStr === cleanPenId ||
          incIdStr === `late_inc_${cleanPenId}` ||
          (cancellingPenalty.shiftId && inc.shiftId && String(inc.shiftId) === String(cancellingPenalty.shiftId)) ||
          (isLateSource && penEmpId && penDate && String(inc.employeeId) === penEmpId && inc.date === penDate);
        if (isMatch) {
          const nextInc = {
            ...inc,
            ...buildWaivedIncidentFields({
              reason: reasonText,
              nowIso,
              revision: nextRev,
              actionLabel: 'سماح (تم إلغاء الجزاء)'
            })
          };
          changedIncidentsList.push(nextInc);
          return nextInc;
        }
        return inc;
      });

      const updatedShifts = (state.shifts || []).map((s) => {
        if (!s) return s;
        const isTargetShift =
          (cancellingPenalty.shiftId && String(s.id) === String(cancellingPenalty.shiftId)) ||
          (isLateSource && penEmpId && penDate && String(s.employeeId) === penEmpId && s.date === penDate);
        if (isTargetShift) {
          const nextShift = {
            ...s,
            ...buildWaivedShiftFields({
              reason: reasonText,
              nowIso,
              revision: nextRev,
              prevStatusLabel: s.statusLabel
            })
          };
          changedShiftsList.push(nextShift);
          return nextShift;
        }
        return s;
      });

      // إذا كان الجزاء الملغي قد تسبب في إيقاف الموظف، يتم رفع الإيقاف فورياً
      let updatedEmployees = [...(state.employees || [])];
      const isSevere = 
        cancellingPenalty.actionTitle === 'إيقاف مؤقت عن العمل لحين انتهاء التحقيق' ||
        cancellingPenalty.penaltyAction === 'إيقاف مؤقت عن العمل لحين انتهاء التحقيق' ||
        cancellingPenalty.actionTitle === 'إحالة فورية للتحقيق والشئون القانونية' ||
        cancellingPenalty.penaltyAction === 'إحالة فورية للتحقيق والشئون القانونية' ||
        cancellingPenalty.actionTitle?.includes('إيقاف مؤقت') ||
        cancellingPenalty.penaltyAction?.includes('إيقاف مؤقت') ||
        cancellingPenalty.actionTitle?.includes('تحقيق') ||
        cancellingPenalty.penaltyAction?.includes('تحقيق');

      if (isSevere) {
        updatedEmployees = updatedEmployees.map(e => {
          if (String(e.id) === String(cancellingPenalty.employeeId)) {
            const { biometricSuspended, punchDisabled, accountSuspended, suspensionReason, suspendedAt, suspendedBy, ...rest } = e;
            return {
              ...rest,
              biometricSuspended: false,
              punchDisabled: false,
              accountSuspended: false,
              status: e.status === 'معلق' ? 'على رأس العمل' : e.status,
              reactivatedAt: nowIso,
              reactivatedBy: 'الإدارة العليا',
              updatedAt: nowIso
            };
          }
          return e;
        });
      }

      const updatedState = {
        ...state,
        requests: updatedRequests,
        adjustments: updatedAdjustments,
        employees: updatedEmployees,
        lateIncidents: updatedLateIncidents,
        shifts: updatedShifts,
        _deletedIds: Array.from(deletedIds)
      };

      if (setState) setState(updatedState);
      if (saveState) {
        await saveState(updatedState, { entityType: 'requests', entityId: penId, immediate: true, keepalive: true }, {
          requests: updatedRequests,
          adjustments: updatedAdjustments,
          employees: updatedEmployees,
          lateIncidents: updatedLateIncidents,
          shifts: updatedShifts,
          _deletedIds: updatedState._deletedIds
        }, { immediate: true, keepalive: true });
      }
      await apiSubmitRequestDecision({
        requestId: penId,
        decision: 'cancel',
        status: 'cancelled',
        newStatus: 'cancelled',
        role: 'admin',
        reason: reasonText,
        request: cancelledReqObj || cancellingPenalty,
        shifts: changedShiftsList.length > 0 ? changedShiftsList : undefined,
        lateIncidents: changedIncidentsList.length > 0 ? changedIncidentsList : undefined,
        deletedIds: updatedState._deletedIds
      }, { keepalive: true }).catch(() => {});

      setCancellingPenalty(null);
      setCancellationReason('');
      showToast?.('✅ تم إلغاء الجزاء وسحب الخصم من مسير الأجور وإعادة تنشيط الموظف بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockDirectBonusDeduction',
        actionTitle: 'إلغاء جزاء تأديبي وسحب الخصم المالي',
        actionDetails: `الموظف: ${cancellingPenalty.employeeName || ''} - السبب: ${cancellationReason.trim()}`,
        onExecute: performCancel
      });
    } else {
      await performCancel();
    }
  };

  // ── Employee Objection Submission ──
  const handleSubmitObjection = async (e) => {
    e.preventDefault();
    if (!objectionTargetPen || !objectionReason.trim()) {
      showToast?.('يرجى كتابة أسباب ومبررات التظلم/الاعتراض');
      return;
    }

    const penId = objectionTargetPen.id;
    const objData = {
      status: 'pending',
      reason: objectionReason.trim(),
      submittedAt: new Date().toISOString()
    };

    let updatedRequests = [...(state.requests || [])];
    let updatedLateIncidents = [...(state.lateIncidents || [])];
    let updatedAdjustments = [...(state.adjustments || [])];

    if (objectionTargetPen.sourceType === 'late_incident') {
      updatedLateIncidents = updatedLateIncidents.map((inc) => {
        if (String(inc.id) === String(penId)) {
          return {
            ...inc,
            objection: objData,
            status: 'objection_pending'
          };
        }
        return inc;
      });
    } else if (objectionTargetPen.sourceType === 'adjustment') {
      updatedAdjustments = updatedAdjustments.map((a) => {
        if (String(a.id) === String(penId)) {
          return {
            ...a,
            objection: objData
          };
        }
        return a;
      });
    } else {
      updatedRequests = updatedRequests.map((r) => {
        if (String(r.id) === String(penId)) {
          return {
            ...r,
            objection: objData,
            auditLog: [
              ...(r.auditLog || []),
              {
                action: 'objection_submitted',
                by: objectionTargetPen.employeeName || 'الموظف',
                role: 'employee',
                timestamp: new Date().toISOString(),
                note: `تم تقديم تظلم/اعتراض: ${objectionReason.trim()}`
              }
            ]
          };
        }
        return r;
      });
    }

    // Create a formal request entry for Higher Management
    const objReq = {
      id: `obj_req_${penId}_${Date.now()}`,
      penaltyId: penId,
      sourceType: objectionTargetPen.sourceType || 'late_incident',
      type: 'penalty_objection',
      typeLabel: 'تظلم على جزاء لائحى',
      employeeId: objectionTargetPen.employeeId,
      employeeCode: objectionTargetPen.employeeCode,
      employeeName: objectionTargetPen.employeeName,
      branchId: objectionTargetPen.branchId,
      branchName: objectionTargetPen.branchName,
      date: objectionTargetPen.date || new Date().toISOString().slice(0, 10),
      reason: objectionReason.trim(),
      details: `تظلم على: ${objectionTargetPen.violationTitle || objectionTargetPen.title || 'جزاء تأديبي'} (${objectionTargetPen.penaltyAmount || objectionTargetPen.amount || 0} ج.م / ${objectionTargetPen.deductionMinutes || 0} دقيقة تأخير) — مبررات الموظف: ${objectionReason.trim()}`,
      penaltyAmount: objectionTargetPen.penaltyAmount || objectionTargetPen.amount || 0,
      deductionMinutes: objectionTargetPen.deductionMinutes || 0,
      violationTitle: objectionTargetPen.violationTitle || objectionTargetPen.title || 'جزاء تأديبي',
      status: 'pending',
      adminApproved: false,
      createdAt: new Date().toISOString()
    };

    updatedRequests = [objReq, ...updatedRequests.filter(r => r.penaltyId !== penId || r.type !== 'penalty_objection')];

    // Create admin notification
    const objNotif = {
      id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type: 'bylaws',
      targetRole: 'admin',
      requestId: objReq.id,
      employeeId: objectionTargetPen.employeeId,
      title: `✋ تظلم جديد على جزاء (${objectionTargetPen.employeeName || 'موظف'})`,
      message: `تظلم على: ${objectionTargetPen.violationTitle || objectionTargetPen.title || 'جزاء تأديبي'} — السبب: ${objectionReason.trim()}`,
      date: new Date().toISOString().slice(0, 10),
      timestamp: new Date().toISOString(),
      read: false
    };

    const updatedNotifications = [objNotif, ...(state.notifications || [])];

    const updatedState = {
      ...state,
      requests: updatedRequests,
      lateIncidents: updatedLateIncidents,
      adjustments: updatedAdjustments,
      notifications: updatedNotifications
    };

    // 0ms instant optimistic UI response
    if (setState) setState(updatedState);
    setObjectionTargetPen(null);
    setObjectionReason('');
    showToast?.('✅ تم إرسال تظلمك واعتراضك إلى الإدارة العليا فوراً وجاري مراجعته');

    // Non-blocking background sync
    if (saveState) {
      saveState(updatedState).catch(err => console.error('Background save error on objection submit:', err));
    }

    try {
      notifyAdminOnNewRequest?.({
        state: updatedState,
        newRequest: objReq,
        empName: objectionTargetPen?.employeeName,
        branchName: objectionTargetPen?.branchName
      })?.catch?.(() => {});
    } catch {}
  };

  // ── Admin Objection Handlers ──
  const handleAdminApproveObjection = async (penId) => {
    const performApproveObj = async () => {
      const cleanId = String(penId).replace(/^(req_|obj_req_|obj_inc_|obj_adj_)/, '');
      let empId = null;
      let ruleTitle = '';

      let updatedRequests = (state.requests || []).map((r) => {
        const rIdStr = String(r.id);
        const isTarget =
          rIdStr === String(penId) ||
          rIdStr === cleanId ||
          rIdStr === `req_${cleanId}` ||
          r.penaltyId === penId ||
          r.penaltyId === cleanId;

        if (isTarget) {
          empId = r.employeeId;
          ruleTitle = r.ruleTitle || r.reason;
          return {
            ...r,
            status: 'cancelled',
            isCancelled: true,
            amount: 0,
            deductionMinutes: 0,
            cancelledAt: new Date().toISOString(),
            cancelledBy: 'الإدارة العليا',
            cancellationReason: 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
            objection: {
              ...(r.objection || {}),
              status: 'approved',
              resolvedAt: new Date().toISOString()
            },
            auditLog: [
              ...(r.auditLog || []),
              {
                action: 'objection_approved',
                by: 'الإدارة العليا',
                role: 'admin',
                timestamp: new Date().toISOString(),
                note: 'تم قبول تظلم الموظف وإلغاء الجزاء وسحب الخصم'
              }
            ]
          };
        }
        return r;
      });

      let updatedLateIncidents = (state.lateIncidents || []).map((inc) => {
        const incIdStr = String(inc.id);
        const isTarget =
          incIdStr === String(penId) ||
          incIdStr === cleanId ||
          incIdStr === `late_inc_${cleanId}`;

        if (isTarget) {
          if (!empId) empId = inc.employeeId;
          return {
            ...inc,
            status: 'cancelled',
            actionType: 'grace',
            actionLabel: 'سماح (تم قبول التظلم وإلغاء الخصم)',
            deductionMinutes: 0,
            deductionHours: 0,
            penaltyAmount: 0,
            isCancelled: true,
            cancellationReason: 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
            objection: {
              ...(inc.objection || {}),
              status: 'approved',
              resolvedAt: new Date().toISOString()
            }
          };
        }
        return inc;
      });

      const updatedAdjustments = (state.adjustments || []).filter((a) => {
        const aIdStr = String(a.id);
        if (
          aIdStr === String(penId) ||
          aIdStr === cleanId ||
          aIdStr === `adj_${penId}` ||
          aIdStr === `adj_${cleanId}` ||
          aIdStr === `adj_penalty_${penId}` ||
          aIdStr === `adj_disc_${penId}` ||
          aIdStr === `adj_disc_${cleanId}` ||
          a.requestId === penId ||
          a.requestId === cleanId
        ) return false;
        if (empId && String(a.employeeId) === String(empId) && (a.type === 'penalty' || a.type === 'deduction') && (a.reason === ruleTitle || a.details === ruleTitle)) return false;
        return true;
      });

      const updatedState = {
        ...state,
        requests: updatedRequests,
        lateIncidents: updatedLateIncidents,
        adjustments: updatedAdjustments
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      showToast?.('✅ تم قبول التظلم وإلغاء الجزاء والخصم التأديبي بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockDirectBonusDeduction',
        actionTitle: 'قبول تظلم موظف وإلغاء الخصم المالي',
        actionDetails: `معرف الجزاء: ${penId}`,
        onExecute: performApproveObj
      });
    } else {
      await performApproveObj();
    }
  };

  const handleAdminRejectObjection = async (penId, replyText) => {
    const updatedRequests = (state.requests || []).map((r) => {
      if (String(r.id) === String(penId)) {
        return {
          ...r,
          objection: {
            ...(r.objection || {}),
            status: 'rejected',
            adminReply: replyText || 'تمت دراسة التظلم وتثبيت القرار التأديبي',
            resolvedAt: new Date().toISOString()
          },
          auditLog: [
            ...(r.auditLog || []),
            {
              action: 'objection_rejected',
              by: 'الإدارة العليا',
              role: 'admin',
              timestamp: new Date().toISOString(),
              note: `تم رفض التظلم وتثبيت الجزاء: ${replyText || 'بدون رد إضافي'}`
            }
          ]
        };
      }
      return r;
    });

    const updatedLateIncidents = (state.lateIncidents || []).map((inc) => {
      if (String(inc.id) === String(penId)) {
        return {
          ...inc,
          status: 'approved',
          objection: {
            ...(inc.objection || {}),
            status: 'rejected',
            adminReply: replyText || 'تمت دراسة التظلم وتثبيت القرار التأديبي',
            resolvedAt: new Date().toISOString()
          }
        };
      }
      return inc;
    });

    const updatedState = { ...state, requests: updatedRequests, lateIncidents: updatedLateIncidents };
    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);

    setAdminRejectReplyPen(null);
    setAdminRejectReplyText('');
    showToast?.('❌ تم رفض التظلم وتثبيت القرار التأديبي');
  };

  // ── Category Management Handlers ──
  const handleOpenEditCategory = (cat) => {
    setEditingCategory(cat);
    setCatFormData(JSON.parse(JSON.stringify(cat)));
    setNewRuleInput('');
  };

  const handleOpenAddCategory = () => {
    const nextCode = String.fromCharCode(65 + (policy.length % 26));
    const newCat = {
      id: 'cat_custom_' + Date.now(),
      code: nextCode,
      name: `الفئة ${nextCode} — تصنيف جديد`,
      description: 'وصف الفئة وطبيعة المخالفات التابعة لها...',
      color: '#0284c7',
      resetMonths: 12,
      rules: [
        { id: 'rule_' + Date.now() + '_1', title: 'مخالفة لائحية أولى' }
      ],
      escalation: [
        { occurrence: 1, action: 'تنبيه موثق', type: 'alert', deductionDays: 0, note: 'تنبيه موثق في السجل' },
        { occurrence: 2, action: 'إنذار كتابي', type: 'warning', deductionDays: 0, note: 'إنذار كتابي' },
        { occurrence: 3, action: 'إنذار نهائي', type: 'final_warning', deductionDays: 0, note: 'إنذار نهائي' },
        { occurrence: 4, action: 'خصم يوم من الأجر الأساسي', type: 'deduction', deductionDays: 1.0, note: 'خصم يوم' },
        { occurrence: 5, action: 'خصم يومين من الأجر الأساسي', type: 'deduction', deductionDays: 2.0, note: 'خصم يومين' },
        { occurrence: 6, action: 'إحالة للتحقيق واتخاذ الإجراء المناسب', type: 'investigation', deductionDays: 0, note: 'إحالة للتحقيق', isDefaultBeyond: true }
      ]
    };
    setEditingCategory({ isNew: true, ...newCat });
    setCatFormData(JSON.parse(JSON.stringify(newCat)));
    setNewRuleInput('');
  };

  const handleSaveCategory = async () => {
    if (!catFormData || !catFormData.name.trim()) {
      showToast?.('⚠️ يرجى كتابة اسم الفئة');
      return;
    }

    const performSaveCat = async () => {
      let updatedPolicy = [...policy];
      if (editingCategory?.isNew) {
        updatedPolicy.push(catFormData);
      } else {
        updatedPolicy = updatedPolicy.map((c) => (c.id === catFormData.id ? catFormData : c));
      }

      const updatedState = { ...state, disciplinaryPolicy: updatedPolicy };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      setEditingCategory(null);
      setCatFormData(null);
      showToast?.('✅ تم حفظ وتحديث الفئة وسلم الجزاءات بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'تعديل وحفظ فئة جزاءات لائحية',
        actionDetails: `الفئة: ${catFormData.name}`,
        onExecute: performSaveCat
      });
    } else {
      await performSaveCat();
    }
  };

  const handleResetCategoryToDefault = async (catId) => {
    const defaultCat = DEFAULT_DISCIPLINARY_CATEGORIES.find((c) => c && c.id === catId);
    if (!defaultCat) return;

    const isConfirmed = await showConfirm({
      title: 'استعادة الإعدادات الافتراضية للفئة',
      message: `هل ترغب في استعادة الإعدادات وسلم الجزاءات الافتراضي لـ "${defaultCat.name}"؟`,
      confirmText: 'استعادة الافتراضي',
      cancelText: 'إلغاء وتراجع',
      type: 'warning',
      icon: '🔄'
    });
    if (!isConfirmed) return;

    const performResetCat = async () => {
      const updatedPolicy = policy.map((c) => (c.id === catId ? JSON.parse(JSON.stringify(defaultCat)) : c));
      const updatedState = { ...state, disciplinaryPolicy: updatedPolicy };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      showToast?.(`🔄 تم استعادة الإعدادات الافتراضية لـ ${defaultCat.name}`);
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'استعادة الإعدادات الافتراضية لفئة الجزاءات',
        actionDetails: `الفئة: ${defaultCat.name}`,
        onExecute: performResetCat
      });
    } else {
      await performResetCat();
    }
  };

  const handleResetAllCategoriesToDefault = async () => {
    const isConfirmed = await showConfirm({
      title: 'استعادة لائحة الجزاءات التأديبية كاملة',
      message: 'هل أنت متأكد من استعادة كافة فئات لائحة الجزاءات التأديبية وسلالم التصعيد إلى الإعدادات القياسية الافتراضية؟',
      confirmText: 'استعادة كافة الفئات',
      cancelText: 'إلغاء وتراجع',
      type: 'warning',
      icon: '⚠️'
    });
    if (!isConfirmed) return;

    const performResetAll = async () => {
      const updatedState = { ...state, disciplinaryPolicy: DEFAULT_DISCIPLINARY_CATEGORIES };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      showToast?.('🔄 تم استعادة كافة فئات اللائحة الافتراضية بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'استعادة كافة فئات اللائحة للافتراضي',
        actionDetails: 'إعادة تعيين جدول الجزاءات بالكامل',
        onExecute: performResetAll
      });
    } else {
      await performResetAll();
    }
  };

  const handleDeleteCategory = async (catId, catName) => {
    const isConfirmed = await showConfirm({
      title: 'حذف فئة من لائحة الجزاءات',
      message: `هل أنت متأكد من حذف الفئة "${catName}" نهائياً من اللائحة؟`,
      confirmText: 'تأكيد الحذف',
      cancelText: 'إلغاء وتراجع',
      type: 'danger',
      icon: '🗑️'
    });
    if (!isConfirmed) return;

    const performDeleteCat = async () => {
      const updatedPolicy = policy.filter((c) => c.id !== catId);
      const updatedState = { ...state, disciplinaryPolicy: updatedPolicy };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);

      showToast?.(`🗑️ تم حذف الفئة "${catName}" من اللائحة`);
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'حذف فئة من لائحة الجزاءات',
        actionDetails: `الفئة: ${catName}`,
        onExecute: performDeleteCat
      });
    } else {
      await performDeleteCat();
    }
  };

  const handleUpdateEscalation = (index, field, value) => {
    const nextEsc = [...(catFormData.escalation || [])];
    nextEsc[index][field] = field === 'deductionDays' ? (parseFloat(value) || 0) : value;
    setCatFormData({ ...catFormData, escalation: nextEsc });
  };

  const handleAddEscalationStep = () => {
    const nextOcc = (catFormData.escalation?.length || 0) + 1;
    const newStep = {
      occurrence: nextOcc,
      action: `خصم ${nextOcc - 3 > 0 ? nextOcc - 3 : 1} يوم من الأجر الأساسي`,
      type: 'deduction',
      deductionDays: nextOcc - 3 > 0 ? nextOcc - 3 : 1,
      note: `تكرار المرة ${nextOcc}`
    };
    setCatFormData({
      ...catFormData,
      escalation: [...(catFormData.escalation || []), newStep]
    });
  };

  const handleRemoveEscalationStep = (index) => {
    if ((catFormData.escalation || []).length <= 1) {
      showToast?.('⚠️ يجب الإبقاء على مستوى تصعيد واحد على الأقل');
      return;
    }
    const nextEsc = catFormData.escalation.filter((_, i) => i !== index).map((esc, i) => ({
      ...esc,
      occurrence: i + 1
    }));
    setCatFormData({ ...catFormData, escalation: nextEsc });
  };

  const handleAddRule = () => {
    if (!newRuleInput.trim()) return;
    const newRule = { id: 'rule_' + Date.now(), title: newRuleInput.trim() };
    setCatFormData({
      ...catFormData,
      rules: [...(catFormData.rules || []), newRule]
    });
    setNewRuleInput('');
  };

  const handleRemoveRule = (ruleId) => {
    setCatFormData({
      ...catFormData,
      rules: (catFormData.rules || []).filter((r) => r.id !== ruleId)
    });
  };

  // Export Monthly Report to CSV/Excel
  const handleExportCSV = () => {
    const reportPenalties = allDisciplinaryPenalties.filter((p) => {
      const dateMatches = (p.date || p.createdAt || '').startsWith(reportMonth);
      if (!dateMatches) return false;
      if (isAdmin && filterBranch && String(p.branchId) !== String(filterBranch)) return false;
      return true;
    });

    if (reportPenalties.length === 0) {
      showToast?.('لا توجد بيانات جزاءات لهذا الشهر للتصدير');
      return;
    }

    let csvContent = '\uFEFF'; // UTF-8 BOM
    csvContent += 'كود الموظف,اسم الموظف,الفرع,التاريخ,فئة المخالفة,نوع المخالفة,تكرار المخالفة,الإجراء المتخذ,أيام الخصم,قيمة الخصم (ج.م),الحالة,المسؤول\n';

    reportPenalties.forEach((p) => {
      if (!p) return;
      const emp = allEmployeesList.find((e) => e && String(e.id) === String(p.employeeId));
      const bObj = branches.find((b) => b && String(b.id) === String(p.branchId));
      const statusLabel = p.status === 'approved' ? 'معتمد' : p.status === 'rejected' ? 'مرفوض' : p.status === 'cancelled' ? 'ملغي' : 'معلق';
      
      const row = [
        `"${p.employeeCode || emp?.code || ''}"`,
        `"${p.employeeName || emp?.name || ''}"`,
        `"${bObj?.name || 'الفرع الرئيسي'}"`,
        `"${p.date || ''}"`,
        `"${p.categoryName || ''}"`,
        `"${p.ruleTitle || ''}"`,
        `"المرة ${p.occurrenceNumber || 1}"`,
        `"${p.actionTitle || ''}"`,
        `"${p.deductionDays || 0}"`,
        `"${p.amount || 0}"`,
        `"${statusLabel}"`,
        `"${p.createdByName || ''}"`
      ];
      csvContent += row.join(',') + '\n';
    });

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `تقرير_الجزاءات_التأديبية_${reportMonth}.csv`;
    link.click();
    showToast?.('📥 تم تصدير تقرير الجزاءات التأديبية بنجاح');
  };

  // Clear all penalties, decisions & monthly reports to start fresh
  const handleClearAllPenaltiesLog = async () => {
    const isConfirmed = await showConfirm({
      title: '⚠️ مسح سجل الجزاءات والمخالفات والبدء من جديد',
      message: 'هل أنت متأكد من رغبتك في مسح كافة سجلات الجزاءات والمخالفات، وسجل القرارات والاعتمادات، وتصفير التقرير الشهري بالكامل للبدء من جديد؟ سيتم حذف جميع المخالفات والخصومات التأديبية المسجلة نهائياً.',
      confirmText: 'نعم، مسح السجل والبدء من جديد',
      cancelText: 'تراجع وإلغاء',
      type: 'danger',
      icon: '🗑️'
    });
    if (!isConfirmed) return;

    // Filter out penalty, lateness, and objection requests
    const cleanRequests = (state.requests || []).filter((r) => {
      if (!r) return false;
      const t = r.type;
      const st = r.subType;
      const idStr = String(r.id || '');
      if (
        t === 'disciplinary_penalty' ||
        st === 'disciplinary_penalty' ||
        t === 'penalty' ||
        t === 'deduction' ||
        st === 'penalty' ||
        t === 'late_penalty' ||
        t === 'penalty_objection' ||
        t === 'early_exit' ||
        st === 'lateness' ||
        idStr.startsWith('req_late_inc_') ||
        idStr.startsWith('obj_req_') ||
        idStr.startsWith('obj_inc_')
      ) {
        return false;
      }
      return true;
    });

    // Clear late incidents
    const cleanLateIncidents = [];

    // Filter out penalty adjustments from financial adjustments
    const cleanAdjustments = (state.adjustments || []).filter((a) => {
      if (!a) return false;
      const idStr = String(a.id || '');
      if (
        a.type === 'penalty' ||
        a.type === 'deduction' ||
        idStr.startsWith('adj_pen_') ||
        idStr.startsWith('adj_disc_') ||
        (a.reason && (a.reason.includes('جزاء') || a.reason.includes('مخالفة') || a.reason.includes('تأخير') || a.reason.includes('عجز الجرد')))
      ) {
        return false;
      }
      return true;
    });

    const updatedState = {
      ...state,
      requests: cleanRequests,
      lateIncidents: cleanLateIncidents,
      adjustments: cleanAdjustments,
      disciplinaryRecords: [],
      disciplinaryDecisions: []
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.('✅ تم مسح سجل الجزاءات والمخالفات والقرارات بنجاح والبدء من جديد');
  };

  return (
    <div style={{ fontFamily: "'Tajawal', sans-serif" }}>
      {/* Sub Navigation Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          background: 'var(--surface-muted)',
          padding: '10px 14px',
          borderRadius: '12px',
          border: '1px solid var(--border)',
          marginBottom: '20px',
          flexWrap: 'wrap',
          gap: '10px'
        }}
      >
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn ${subTab === 'dashboard' ? 'btn-start' : 'btn-ghost'}`}
            onClick={() => setSubTab('dashboard')}
            style={{ fontSize: '13px', padding: '8px 14px' }}
          >
            {isEmployee ? '📊 مؤشراتي التأديبية' : isBranch ? '📊 لوحة مؤشرات الفرع' : '📊 لوحة المؤشرات والإحصائيات'}
          </button>
          <button
            type="button"
            className={`btn ${subTab === 'matrix' ? 'btn-start' : 'btn-ghost'}`}
            onClick={() => setSubTab('matrix')}
            style={{ fontSize: '13px', padding: '8px 14px' }}
          >
            ⚖️ جدول الفئات ومصفوفة التصعيد
          </button>
          <button
            type="button"
            className={`btn ${subTab === 'counters' ? 'btn-start' : 'btn-ghost'}`}
            onClick={() => setSubTab('counters')}
            style={{ fontSize: '13px', padding: '8px 14px' }}
          >
            {isEmployee ? '👤 عدادات تكرار مخالفاتي' : isBranch ? '👥 سجل موظفي الفرع والعدادات' : '👥 سجل الموظفين وعدادات التكرار'}
          </button>
          <button
            type="button"
            className={`btn ${subTab === 'records' ? 'btn-start' : 'btn-ghost'}`}
            onClick={() => setSubTab('records')}
            style={{ fontSize: '13px', padding: '8px 14px', position: 'relative' }}
          >
            {isEmployee ? '📋 سجل جزاءاتي وقراراتي' : isBranch ? '📋 سجل قرارات الفرع والاعتمادات' : '📋 سجل القرارات والاعتمادات'}
            {pendingApprovalsCount > 0 && (
              <span
                style={{
                  background: '#dc2626',
                  color: '#fff',
                  borderRadius: '10px',
                  padding: '1px 6px',
                  fontSize: '11px',
                  marginRight: '6px',
                  fontWeight: 'bold'
                }}
              >
                {pendingApprovalsCount}
              </span>
            )}
          </button>
          {!isEmployee && (
            <button
              type="button"
              className={`btn ${subTab === 'report' ? 'btn-start' : 'btn-ghost'}`}
              onClick={() => setSubTab('report')}
              style={{ fontSize: '13px', padding: '8px 14px' }}
            >
              {isBranch ? '📄 تقرير الفرع الشهري والتصدير' : '📄 التقرير الشهري والتصدير'}
            </button>
          )}
        </div>

        {/* Action Button for Admin & Branch Manager Only */}
        {(isAdmin || isBranch) && (
          <div>
            <button
              type="button"
              className="btn btn-start"
              style={{
                background: '#dc2626',
                color: '#ffffff',
                fontWeight: 'bold',
                fontSize: '13.5px',
                padding: '8px 16px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
              onClick={() => {
                setTargetEmpForModal(null);
                setShowViolationModal(true);
              }}
            >
              ➕ {isAdmin ? 'توثيق وتطبيق جزاء تأديبي' : 'رفع مخالفة تأديبية للإدارة'}
            </button>
          </div>
        )}
      </div>

      {/* ── SubTab 1: Dashboard & Analytics ── */}
      {subTab === 'dashboard' && (
        <div>
          {/* Top KPI Cards Grid */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: '16px',
              marginBottom: '20px'
            }}
          >
            <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', borderRight: '4px solid #3b82f6' }}>
              <span style={{ fontSize: '13px', color: 'var(--muted)', display: 'block' }}>
                {isEmployee ? `مخالفاتي للشهر الحالي (${currentMonthStr})` : isBranch ? `مخالفات موظفي الفرع (${currentMonthStr})` : `مخالفات الشهر الحالي (${currentMonthStr})`}
              </span>
              <strong style={{ fontSize: '24px', color: '#1e293b', display: 'block', marginTop: '4px' }}>
                {currentMonthPenalties.length} <span style={{ fontSize: '14px', fontWeight: 'normal', color: 'var(--muted)' }}>واقعة</span>
              </strong>
            </div>

            <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', borderRight: '4px solid #dc2626' }}>
              <span style={{ fontSize: '13px', color: 'var(--muted)', display: 'block' }}>
                {isEmployee ? 'إجمالي الخصومات المنفذة عليّ' : isBranch ? 'إجمالي خصومات موظفي الفرع' : 'إجمالي الخصومات التأديبية المنفذة'}
              </span>
              <strong style={{ fontSize: '24px', color: '#dc2626', display: 'block', marginTop: '4px' }}>
                {totalMonthDeductionAmount.toLocaleString()} <span style={{ fontSize: '14px', fontWeight: 'normal' }}>ج.م</span>
              </strong>
            </div>

            <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', borderRight: '4px solid #ea580c' }}>
              <span style={{ fontSize: '13px', color: 'var(--muted)', display: 'block' }}>
                {isEmployee ? 'طلبات بانتظار قرار الإدارة' : isBranch ? 'طلبات الفرع بانتظار الاعتماد' : 'طلبات معلقة بانتظار الاعتماد'}
              </span>
              <strong style={{ fontSize: '24px', color: pendingApprovalsCount > 0 ? '#ea580c' : '#10b981', display: 'block', marginTop: '4px' }}>
                {pendingApprovalsCount} <span style={{ fontSize: '14px', fontWeight: 'normal', color: 'var(--muted)' }}>طلب</span>
              </strong>
            </div>

            <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px', borderRight: '4px solid #8b5cf6' }}>
              <span style={{ fontSize: '13px', color: 'var(--muted)', display: 'block' }}>
                {isEmployee ? 'إجمالي سجلي التأديبي التراكمي' : isBranch ? 'إجمالي سجل الفرع التراكمي' : 'إجمالي السجل التأديبي التراكمي'}
              </span>
              <strong style={{ fontSize: '24px', color: '#7c3aed', display: 'block', marginTop: '4px' }}>
                {allDisciplinaryPenalties.length} <span style={{ fontSize: '14px', fontWeight: 'normal', color: 'var(--muted)' }}>قرار</span>
              </strong>
            </div>
          </div>

          {/* Critical Warnings / Repetitions Alert */}
          {criticalEmployees.length > 0 && (
            <div
              style={{
                background: '#fff1f2',
                border: '1px solid #fecaca',
                borderRadius: '12px',
                padding: '16px 20px',
                marginBottom: '20px'
              }}
            >
              <h4 style={{ margin: '0 0 10px', color: '#991b1b', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                ⚠️ تنبيه تكرار المخالفات: {isEmployee ? 'وصلت 3 مخالفات أو أكثر في الفئات التالية' : `موظفون وصلوا 3 مخالفات أو أكثر في فئة معينة (${criticalEmployees.length})`}
              </h4>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                {criticalEmployees.map(({ emp, highCategories }) => (
                  <div
                    key={emp.id}
                    style={{
                      background: '#ffffff',
                      border: '1px solid #fca5a5',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      fontSize: '13px'
                    }}
                  >
                    {!isEmployee && <strong>{emp.name} ({emp.code}): </strong>}
                    {highCategories.map((c) => (
                      <span key={c.categoryId} className="badge badge-danger" style={{ marginRight: '6px' }}>
                        {c.categoryName.split('—')[0]}: {c.activeCount} مرات (المستوى القادم: {c.nextEscalationAction})
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Pending Approvals Quick Table for Admin */}
          {pendingApprovalsCount > 0 && isAdmin && (
            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '12px', padding: '16px', marginBottom: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <h4 style={{ margin: 0, color: '#92400e', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  ⏳ طلبات جزاءات تأديبية مرفوعة من مديري الفروع بانتظار قرار الإدارة العليا ({pendingApprovalsCount})
                </h4>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ fontSize: '12px', color: '#b45309' }}
                  onClick={() => {
                    setFilterStatus('pending_admin');
                    setSubTab('records');
                  }}
                >
                  استعراض في سجل القرارات ←
                </button>
              </div>

              <table className="bylaws-table" style={{ background: '#ffffff', borderRadius: '8px' }}>
                <thead>
                  <tr>
                    <th>التاريخ</th>
                    <th>الموظف</th>
                    <th>الفرع</th>
                    <th>نوع المخالفة</th>
                    <th>العداد</th>
                    <th>الإجراء المقترح</th>
                    <th>الخصم</th>
                    <th>الإجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  {allDisciplinaryPenalties
                    .filter((p) => p.status === 'pending_admin' || p.status === 'pending')
                    .map((pen) => {
                      const bObj = branches.find((b) => b && String(b.id) === String(pen.branchId));
                      return (
                        <tr key={pen.id}>
                          <td>{pen.date}</td>
                          <td><strong>{pen.employeeName}</strong> ({pen.employeeCode || '—'})</td>
                          <td>{bObj?.name || 'الفرع الرئيسي'}</td>
                          <td>
                            <span className="badge badge-primary">{pen.categoryCode || '—'}</span> {pen.ruleTitle}
                          </td>
                          <td>المرة {pen.occurrenceNumber || 1}</td>
                          <td><strong>{pen.actionTitle}</strong></td>
                          <td>
                            <span style={{ color: pen.amount > 0 ? '#dc2626' : 'var(--muted)', fontWeight: 'bold' }}>
                              {pen.amount > 0 ? `${pen.amount} ج.م` : 'بدون خصم'}
                            </span>
                          </td>
                          <td>
                            {isAdmin && (
                              <div style={{ display: 'flex', gap: '6px' }}>
                                <button
                                  type="button"
                                  className="btn btn-start"
                                  style={{ padding: '4px 8px', fontSize: '12px', background: '#16a34a' }}
                                  onClick={() => handleApprovePenalty(pen)}
                                >
                                  ✅ اعتماد
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  style={{ padding: '4px 8px', fontSize: '12px', color: '#dc2626' }}
                                  onClick={() => handleRejectPenalty(pen)}
                                >
                                  ❌ رفض
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}

          {/* Quick Categories Overview Grid */}
          <div style={{ marginTop: '10px' }}>
            <h4 style={{ fontFamily: 'Cairo', color: 'var(--primary-dark)', marginBottom: '12px' }}>
              📂 الفئات المعتمدة للائحة الجزاءات التأديبية (A إلى J)
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '14px' }}>
              {policy.map((cat) => {
                const countInCat = allDisciplinaryPenalties.filter((p) => p.categoryId === cat.id || p.categoryCode === cat.code).length;
                return (
                  <div
                    key={cat.id}
                    style={{
                      background: '#ffffff',
                      border: '1px solid var(--border)',
                      borderRadius: '10px',
                      padding: '14px 16px',
                      borderRight: `4px solid ${cat.color || '#3b82f6'}`
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <strong style={{ fontSize: '14px', color: cat.color || 'inherit' }}>{cat.name}</strong>
                      <span className="badge badge-primary" style={{ fontSize: '11px' }}>
                        {countInCat} {isEmployee ? 'واقعة عليك' : 'واقعة مسجلة'}
                      </span>
                    </div>
                    <p style={{ margin: '0 0 10px', fontSize: '12px', color: 'var(--muted)', lineHeight: 1.5 }}>
                      {cat.description}
                    </p>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px' }}>
                      <span style={{ color: 'var(--muted)' }}>
                        ⏱️ تصفير العداد: <strong>{formatCategoryResetPeriod(cat)}</strong>
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ padding: '2px 8px', fontSize: '11.5px', color: 'var(--primary)' }}
                        onClick={() => {
                          setFilterCategory(cat.id);
                          setSubTab('matrix');
                        }}
                      >
                        عرض السلم والتصعيد ←
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── SubTab 2: Regulation Matrix & Categories ── */}
      {subTab === 'matrix' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <h3 style={{ fontFamily: 'Cairo', margin: '0 0 4px', color: 'var(--primary-dark)' }}>
                ⚖️ جدول فئات المخالفات وسلم التدرج التأديبي
              </h3>
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: '13px' }}>
                تطبيق مبدأ التصعيد التدريجي المستقل لكل فئة مع إمكانية تعديل الإجراءات ونسب الخصم وفترة التصفير
              </p>
            </div>

            {isAdmin && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ fontSize: '13px' }}
                  onClick={handleResetAllCategoriesToDefault}
                  title="استعادة كافة الفئات والسلالم إلى الإعدادات الافتراضية المعتمدة"
                >
                  🔄 استعادة الافتراضي لكافة الفئات
                </button>
                <button
                  type="button"
                  className="btn btn-start"
                  style={{ fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
                  onClick={handleOpenAddCategory}
                >
                  ➕ إضافة فئة مخالفات جديدة
                </button>
              </div>
            )}
          </div>

          {/* Render Each Category Escalation Card */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {policy.map((cat) => (
              <div
                key={cat.id}
                style={{
                  background: '#ffffff',
                  border: '1px solid var(--border)',
                  borderRadius: '12px',
                  overflow: 'hidden',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
                }}
              >
                <div
                  style={{
                    background: cat.color ? `${cat.color}15` : '#f8fafc',
                    padding: '14px 18px',
                    borderBottom: '1px solid var(--border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '10px'
                  }}
                >
                  <div>
                    <h4 style={{ margin: '0 0 4px', color: cat.color || 'var(--text)', fontSize: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {cat.name}
                    </h4>
                    <p style={{ margin: 0, color: 'var(--muted)', fontSize: '12.5px' }}>
                      {cat.description}
                    </p>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="badge badge-primary">
                      🔄 فترة تصفير العداد: {formatCategoryResetPeriod(cat)}
                    </span>

                    {isAdmin && (
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button
                          type="button"
                          className="btn btn-start"
                          style={{ padding: '6px 12px', fontSize: '12px', background: 'var(--primary-dark)' }}
                          onClick={() => handleOpenEditCategory(cat)}
                        >
                          ✏️ تعديل الفئة والسلم
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ padding: '6px 10px', fontSize: '12px' }}
                          title="استعادة بنود وسلم هذه الفئة للافتراضي"
                          onClick={() => handleResetCategoryToDefault(cat.id)}
                        >
                          🔄 الافتراضي
                        </button>
                        {cat.id.startsWith('cat_custom_') && (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ padding: '6px 10px', fontSize: '12px', color: '#dc2626' }}
                            title="حذف هذه الفئة المخصصة"
                            onClick={() => handleDeleteCategory(cat.id, cat.name)}
                          >
                            🗑️ حذف
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div style={{ padding: '16px 18px' }}>
                  {/* Common Rules Examples */}
                  <div style={{ marginBottom: '14px' }}>
                    <strong style={{ fontSize: '12.5px', color: 'var(--muted)', display: 'block', marginBottom: '6px' }}>
                      📌 أمثلة المخالفات الشائعة تحت هذه الفئة:
                    </strong>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      {(cat.rules || []).length === 0 ? (
                        <span style={{ color: 'var(--muted)', fontSize: '12px' }}>لا توجد مخالفات مضافة حالياً.</span>
                      ) : (
                        (cat.rules || []).map((r) => (
                          <span key={r.id} style={{ background: 'var(--surface-muted)', border: '1px solid var(--border)', padding: '4px 10px', borderRadius: '6px', fontSize: '12px' }}>
                            • {r.title}
                          </span>
                        ))
                      )}
                    </div>
                  </div>

                  {/* Escalation Ladder Table */}
                  <table className="bylaws-table">
                    <thead>
                      <tr>
                        <th style={{ width: '120px' }}>التكرار (العداد)</th>
                        <th>الإجراء التأديبي المعتمد</th>
                        <th>نسبة الخصم من الأجر الأساسي</th>
                        <th>ملاحظات وتوجيهات</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(cat.escalation || []).map((esc, idx) => (
                        <tr key={idx}>
                          <td>
                            <strong>المرة {esc.occurrence}</strong>
                          </td>
                          <td>
                            <strong style={{ color: esc.deductionDays > 0 ? '#dc2626' : '#1e293b' }}>
                              {esc.action}
                            </strong>
                          </td>
                          <td>
                            <span className={`badge ${esc.deductionDays > 0 ? 'badge-danger' : 'badge-warning'}`}>
                              {esc.deductionDays > 0 ? `خصم ${esc.deductionDays} يوم` : 'بدون خصم مالي'}
                            </span>
                          </td>
                          <td style={{ color: 'var(--muted)', fontSize: '12.5px' }}>
                            {esc.note || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── SubTab 3: Employee Counters Records ── */}
      {subTab === 'counters' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ fontFamily: 'Cairo', margin: '0 0 4px', color: 'var(--primary-dark)' }}>
                {isEmployee ? '👤 عدادات تكرار مخالفاتي وسجلي التأديبي' : isBranch ? '👥 سجل موظفي الفرع وعدادات التكرار المستقلة' : '👥 سجل الموظفين وعدادات التكرار المستقلة'}
              </h3>
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: '13px' }}>
                {isEmployee
                  ? 'متابعة عدادات التكرار النشطة لكل فئة مخالفة وسجل القرارات التأديبية الخاصة بك'
                  : 'استعراض بطاقات الموظفين وعدادات التكرار النشطة لكل فئة مخالفة على حدة مع سجل المخالفات التاريخي'}
              </p>
            </div>

            {!isEmployee && (
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  placeholder="🔍 بحث باسم الموظف أو الكود..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', width: '220px' }}
                />
                {isAdmin && (
                  <select
                    value={filterBranch}
                    onChange={(e) => setFilterBranch(e.target.value)}
                    style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  >
                    <option value="">-- جميع الفروع --</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </div>

          {/* Employee Cards Grid */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {employees
              .filter((emp) => {
                if (isAdmin && filterBranch && String(emp.branchId) !== String(filterBranch)) {
                  return false;
                }
                if (searchQuery.trim()) {
                  const q = searchQuery.trim().toLowerCase();
                  if (!emp.name.toLowerCase().includes(q) && !emp.code.toLowerCase().includes(q)) return false;
                }
                return true;
              })
              .map((emp) => {
                const bObj = branches.find((b) => b && String(b.id) === String(emp.branchId));
                const dailyRate = getEmployeeDailyRate(emp, currentBranchId || emp.branchId);
                const empPenalties = allDisciplinaryPenalties.filter((p) => String(p.employeeId) === String(emp.id));
                const summary = getEmployeeDisciplinarySummary(emp.id, allDisciplinaryPenalties, policy);
                const isExpanded = expandedEmpId === emp.id;

                const activeViolationsCount = Object.values(summary).reduce((sum, c) => sum + c.activeCount, 0);

                return (
                  <div
                    key={emp.id}
                    style={{
                      background: '#ffffff',
                      border: '1px solid var(--border)',
                      borderRadius: '12px',
                      padding: '16px 20px',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.03)'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <div
                          style={{
                            width: '42px',
                            height: '42px',
                            borderRadius: '50%',
                            background: activeViolationsCount > 0 ? '#fee2e2' : '#f0fdf4',
                            color: activeViolationsCount > 0 ? '#dc2626' : '#16a34a',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontWeight: 'bold',
                            fontSize: '16px'
                          }}
                        >
                          {getEmpDisplayName(emp).slice(0, 1)}
                        </div>
                        <div>
                          <strong style={{ fontSize: '15px', color: 'var(--text)' }}>{getEmpDisplayName(emp)}</strong>
                          <div style={{ fontSize: '12px', color: 'var(--muted)', display: 'flex', gap: '10px', marginTop: '2px' }}>
                            <span>الكود: <strong>{emp.code || '—'}</strong></span>
                            {emp.nickname && emp.nickname.trim() !== emp.name?.trim() && <span>الرسمي: <strong>{emp.name}</strong></span>}
                            <span>الفرع: <strong>{bObj?.name || 'الفرع الرئيسي'}</strong></span>
                            <span>سعر اليوم: <strong>{dailyRate} ج.م</strong></span>
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <span className={`badge ${activeViolationsCount > 0 ? 'badge-danger' : 'badge-success'}`}>
                          {activeViolationsCount > 0 ? `⚠️ ${activeViolationsCount} مخالفات نشطة` : '✨ سجل نظيف تماماً'}
                        </span>

                        {(isAdmin || isBranch) && (
                          <button
                            type="button"
                            className="btn btn-outline"
                            style={{ fontSize: '12px', padding: '6px 12px' }}
                            onClick={() => {
                              setTargetEmpForModal(emp.id);
                              setShowViolationModal(true);
                            }}
                          >
                            ➕ إضافة مخالفة
                          </button>
                        )}

                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ fontSize: '12px', padding: '6px 12px' }}
                          onClick={() => setExpandedEmpId(isExpanded ? null : emp.id)}
                        >
                          {isExpanded ? 'إخفاء السجل ▲' : `السجل التأديبي (${empPenalties.length}) ▼`}
                        </button>
                      </div>
                    </div>

                    {/* Category Counters Grid */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                        gap: '8px',
                        background: 'var(--surface-muted)',
                        padding: '10px',
                        borderRadius: '10px'
                      }}
                    >
                      {policy.map((cat) => {
                        const catSum = summary[cat.id] || { activeCount: 0, nextEscalationAction: 'تنبيه' };
                        const hasCount = catSum.activeCount > 0;
                        return (
                          <div
                            key={cat.id}
                            style={{
                              background: hasCount ? '#ffffff' : 'rgba(255,255,255,0.6)',
                              border: `1px solid ${hasCount ? cat.color || '#cbd5e1' : '#e2e8f0'}`,
                              borderRadius: '8px',
                              padding: '6px 8px',
                              textAlign: 'center'
                            }}
                          >
                            <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>
                              فئة {cat.code}
                            </span>
                            <strong style={{ fontSize: '14px', color: hasCount ? '#dc2626' : '#64748b' }}>
                              {catSum.activeCount} {catSum.activeCount === 1 ? 'مرة' : 'مرات'}
                            </strong>
                            <span style={{ fontSize: '10.5px', color: 'var(--muted)', display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={catSum.nextEscalationAction}>
                              القادم: {catSum.nextEscalationAction}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Expandable Disciplinary History Table */}
                    {isExpanded && (
                      <div style={{ marginTop: '14px', borderTop: '1px solid var(--border)', paddingTop: '12px' }}>
                        <h5 style={{ margin: '0 0 8px', fontSize: '13.5px', color: 'var(--primary-dark)' }}>
                          📜 السجل التأديبي الكامل للموظف ({empPenalties.length} قرار مسجل):
                        </h5>

                        {empPenalties.length === 0 ? (
                          <div style={{ color: 'var(--muted)', fontSize: '13px', padding: '8px' }}>
                            لا توجد مخالفات مسجلة للموظف في السجل التأديبي.
                          </div>
                        ) : (
                          <table className="bylaws-table" style={{ fontSize: '12.5px' }}>
                            <thead>
                              <tr>
                                <th>التاريخ</th>
                                <th>الفئة ونوع المخالفة</th>
                                <th>العداد</th>
                                <th>الإجراء</th>
                                <th>قيمة الخصم</th>
                                <th>المسؤول</th>
                                <th>الحالة</th>
                              </tr>
                            </thead>
                            <tbody>
                              {empPenalties.map((p) => {
                                const isApproved = p.status === 'approved' || p.adminApproved;
                                const isCancelled = p.status === 'cancelled' || p.isCancelled;
                                const cat = resolveDisciplinaryCategory(p, policy);
                                const cleanTitle = String(p.ruleTitle || p.reason || 'مخالفة لائحية')
                                  .replace(/^CAT_ADMIN_PENALTY\s*/i, '')
                                  .replace(/^late_[a-z0-9_]+\s*/i, '');

                                return (
                                  <tr key={p.id} style={{ opacity: isCancelled ? 0.6 : 1 }}>
                                    <td>{p.date}</td>
                                    <td>
                                      <span
                                        className="badge badge-primary"
                                        style={{
                                          background: cat.color || '#0284c7',
                                          color: '#ffffff',
                                          fontSize: '11px',
                                          fontWeight: 'bold',
                                          padding: '2px 8px'
                                        }}
                                      >
                                        فئة {cat.code}
                                      </span>{' '}
                                      <span style={{ fontSize: '12.5px' }}>{cleanTitle}</span>
                                    </td>
                                    <td>المرة {p.occurrenceNumber || 1}</td>
                                    <td><strong>{p.actionTitle}</strong></td>
                                    <td>
                                      {p.amount > 0 ? (
                                        <span style={{ color: '#dc2626', fontWeight: 'bold' }}>{p.amount} ج.م ({p.deductionDays} يوم)</span>
                                      ) : (
                                        <span style={{ color: 'var(--muted)' }}>—</span>
                                      )}
                                    </td>
                                    <td>{p.createdByName || 'الإدارة'}</td>
                                    <td>
                                      {isCancelled ? (
                                        <span className="badge badge-danger">ملغي ({p.cancellationReason || ''})</span>
                                      ) : isApproved ? (
                                        <span className="badge badge-success">معتمد ومطبق</span>
                                      ) : (
                                        <span className="badge badge-warning">معلق</span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* ── SubTab 4: Penalties Records & Audit Log ── */}
      {subTab === 'records' && (
        <div>
          {/* Filters Bar */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid var(--border)',
              borderRadius: '12px',
              padding: '14px 18px',
              marginBottom: '16px',
              display: 'flex',
              gap: '12px',
              flexWrap: 'wrap',
              alignItems: 'center'
            }}
          >
            <div style={{ flex: '1 1 200px' }}>
              <input
                type="text"
                placeholder="🔍 بحث بالاسم، الكود، نوع المخالفة، أو الإجراء..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
              />
            </div>

            {isAdmin && (
              <div>
                <select
                  value={filterBranch}
                  onChange={(e) => setFilterBranch(e.target.value)}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                >
                  <option value="">-- كل الفروع --</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
              >
                <option value="all">-- جميع الحالات --</option>
                <option value="pending_admin">⏳ معلق بانتظار الاعتماد</option>
                <option value="approved">✅ معتمد ومطبق</option>
                <option value="cancelled">🚫 ملغي</option>
                <option value="rejected">❌ مرفوض</option>
                <option value="objection">✋ بها اعتراضات/تظلمات</option>
              </select>
            </div>

            <div>
              <select
                value={filterCategory}
                onChange={(e) => setFilterCategory(e.target.value)}
                style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
              >
                <option value="all">-- كل فئات المخالفات --</option>
                {policy.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            {isAdmin && (
              <div style={{ marginRight: 'auto' }}>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{
                    borderColor: '#ef4444',
                    color: '#dc2626',
                    fontWeight: 'bold',
                    fontSize: '12.5px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '7px 14px',
                    borderRadius: '8px',
                    background: '#ffffff',
                    boxShadow: '0 1px 2px rgba(220,38,38,0.06)'
                  }}
                  onClick={handleClearAllPenaltiesLog}
                  title="مسح سجل الجزاءات والمخالفات والقرارات بالكامل والبدء من جديد"
                >
                  <span>🗑️</span> مسح السجل والبدء من جديد
                </button>
              </div>
            )}
          </div>

          {/* Records Table */}
          <div style={{ background: '#ffffff', border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
            <table className="bylaws-table" style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '2px solid var(--border)' }}>
                  <th style={{ padding: '12px 10px', width: '90px', color: '#475569', fontSize: '13px' }}>التاريخ</th>
                  <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>الموظف</th>
                  <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>الفرع</th>
                  <th style={{ padding: '12px 10px', width: '110px', textAlign: 'center', color: '#475569', fontSize: '13px' }}>نوع الفئة</th>
                  <th style={{ padding: '12px 10px', width: '75px', textAlign: 'center', color: '#475569', fontSize: '13px' }}>العداد</th>
                  <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>الإجراء والخصم</th>
                  <th style={{ padding: '12px 10px', width: '135px', color: '#475569', fontSize: '13px' }}>منشئ المخالفة</th>
                  <th style={{ padding: '12px 10px', width: '110px', color: '#475569', fontSize: '13px' }}>الحالة</th>
                  <th style={{ padding: '12px 10px', width: '160px', textAlign: 'center', color: '#475569', fontSize: '13px' }}>الإجراءات والتدقيق</th>
                </tr>
              </thead>
              <tbody>
                {filteredPenalties.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ textAlign: 'center', padding: '36px', color: 'var(--muted)', fontSize: '14px' }}>
                      ✨ لا توجد قرارات أو مخالفات تأديبية مطابقة للبحث.
                    </td>
                  </tr>
                ) : (
                  filteredPenalties.map((pen) => {
                    const emp = allEmployeesList.find((e) => e && String(e.id) === String(pen.employeeId));
                    const bObj = branches.find((b) => b && String(b.id) === String(pen.branchId));
                    const isApproved = pen.status === 'approved' || pen.adminApproved;
                    const isPending = pen.status === 'pending_admin' || pen.status === 'pending';
                    const isCancelled = pen.status === 'cancelled' || pen.isCancelled;
                    const isRejected = pen.status === 'rejected';
                    const hasObjection = Boolean(pen.objection);
                    const objStatus = pen.objection?.status;

                    const defaultCat = policy?.[0] || DEFAULT_DISCIPLINARY_CATEGORIES[0];
                    const cat = resolveDisciplinaryCategory(pen, policy) || defaultCat;

                    return (
                      <tr key={pen.id} style={{ opacity: isCancelled ? 0.6 : 1, borderBottom: '1px solid var(--border)', transition: 'background 0.15s ease' }}>
                        <td style={{ padding: '10px', fontWeight: 600, fontSize: '12.5px', color: '#334155' }}>{pen.date}</td>
                        <td style={{ padding: '10px' }}>
                          <strong style={{ fontSize: '13px', color: 'var(--text)' }}>{emp ? getEmpDisplayName(emp) : (pen.employeeName || '—')}</strong>
                          <span style={{ display: 'block', fontSize: '11px', color: 'var(--muted)', marginTop: '2px' }}>
                            {pen.employeeCode || emp?.code || '—'}
                          </span>
                        </td>
                        <td style={{ padding: '10px', fontSize: '12.5px', color: '#475569' }}>{bObj?.name || 'الفرع الرئيسي'}</td>
                        <td style={{ padding: '10px', textAlign: 'center' }}>
                          <span
                            className="badge badge-primary"
                            style={{
                              background: cat?.color || '#0284c7',
                              color: '#ffffff',
                              fontSize: '11.5px',
                              fontWeight: 'bold',
                              padding: '3px 10px',
                              borderRadius: '6px',
                              display: 'inline-block'
                            }}
                            title={cat?.name || `فئة ${cat?.code || '—'}`}
                          >
                            {cat?.name ? cat.name.split('—')[0].trim() : `فئة ${cat?.code || '—'}`}
                          </span>
                        </td>
                        <td style={{ padding: '10px', textAlign: 'center' }}>
                          <span style={{ fontWeight: 'bold', color: '#047857', fontSize: '12px' }}>المرة {pen.occurrenceNumber || 1}</span>
                        </td>
                        <td style={{ padding: '10px' }}>
                          <strong style={{ color: pen.deductionDays > 0 ? '#b91c1c' : '#1e293b', fontSize: '12.5px', display: 'block' }}>
                            {pen.actionTitle}
                          </strong>
                          {pen.amount > 0 ? (
                            <span style={{ color: '#dc2626', fontWeight: 800, fontSize: '11.5px', display: 'block', marginTop: '2px' }}>
                              خصم {pen.amount} ج.م ({pen.deductionDays || 0} يوم)
                            </span>
                          ) : (
                            <span style={{ color: 'var(--muted)', fontSize: '11px', display: 'block', marginTop: '2px' }}>
                              بدون خصم مالي
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '10px' }}>
                          {renderPenaltyCreatorBadge(pen)}
                        </td>
                        <td style={{ padding: '10px' }}>
                          {isCancelled ? (
                            <span className="badge badge-danger" style={{ fontSize: '11px' }}>ملغي</span>
                          ) : isRejected ? (
                            <span className="badge badge-danger" style={{ fontSize: '11px' }}>مرفوض</span>
                          ) : isApproved ? (
                            <span className="badge badge-success" style={{ fontSize: '11px' }}>معتمد ومطبق</span>
                          ) : (
                            <span className="badge badge-warning" style={{ fontSize: '11px' }}>معلق للاعتماد</span>
                          )}
                        </td>
                        <td style={{ padding: '10px', textAlign: 'center' }}>
                          <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center' }}>
                            {/* Inspect / Audit log button */}
                            <button
                              type="button"
                              className="btn btn-ghost"
                              style={{ padding: '3px 8px', fontSize: '11.5px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                              title="استعراض التفاصيل وسجل التدقيق"
                              onClick={() => setInspectedPenalty(pen)}
                            >
                              🔍 تفاصيل
                            </button>

                            {/* Employee Objection Button */}
                            {isEmployee && !isCancelled && (
                              hasObjection ? (
                                <span className={`badge ${objStatus === 'approved' ? 'badge-success' : objStatus === 'rejected' ? 'badge-danger' : 'badge-warning'}`} style={{ fontSize: '11px' }}>
                                  {objStatus === 'approved' ? '✅ تم قبول تظلمك' : objStatus === 'rejected' ? '❌ تم رفض التظلم' : '⏳ التظلم قيد المراجعة'}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn-outline"
                                  style={{ padding: '3px 8px', fontSize: '11px', color: '#dc2626', borderColor: '#fca5a5' }}
                                  onClick={() => {
                                    setObjectionTargetPen(pen);
                                    setObjectionReason('');
                                  }}
                                >
                                  ✋ تقديم تظلم
                                </button>
                              )
                            )}

                            {/* Admin Actions on Pending */}
                            {isAdmin && isPending && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-start"
                                  style={{ padding: '3px 8px', fontSize: '11px', background: '#16a34a' }}
                                  onClick={() => handleApprovePenalty(pen)}
                                >
                                  ✅ اعتماد
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  style={{ padding: '3px 8px', fontSize: '11px', color: '#dc2626', border: '1px solid #fca5a5' }}
                                  onClick={() => handleRejectPenalty(pen)}
                                >
                                  ❌ رفض
                                </button>
                              </>
                            )}

                            {/* Admin Objection Review Actions */}
                            {isAdmin && hasObjection && objStatus === 'pending' && (
                              <div style={{ display: 'flex', gap: '4px' }}>
                                <button
                                  type="button"
                                  className="btn btn-start"
                                  style={{ padding: '2px 6px', fontSize: '10.5px', background: '#16a34a' }}
                                  title="قبول التظلم وإلغاء الجزاء"
                                  onClick={() => handleAdminApproveObjection(pen.id)}
                                >
                                  قبول التظلم
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  style={{ padding: '2px 6px', fontSize: '10.5px', color: '#dc2626', border: '1px solid #fca5a5' }}
                                  title="رفض التظلم"
                                  onClick={() => {
                                    setAdminRejectReplyPen(pen);
                                    setAdminRejectReplyText('');
                                  }}
                                >
                                  رفض التظلم
                                </button>
                              </div>
                            )}

                            {/* Admin Reasoned Cancellation on approved */}
                            {isAdmin && isApproved && !isCancelled && (
                              <button
                                type="button"
                                className="btn btn-outline"
                                style={{ padding: '3px 8px', fontSize: '11px', color: '#dc2626', borderColor: '#fca5a5' }}
                                title="إلغاء مسبب وسحب الخصم من الرواتب"
                                onClick={() => {
                                  setCancellingPenalty(pen);
                                  setCancellationReason('');
                                }}
                              >
                                🚫 إلغاء مسبب
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── SubTab 5: Monthly Report & Export (Admin & Branch Only) ── */}
      {subTab === 'report' && !isEmployee && (
        <div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: '#ffffff',
              border: '1px solid var(--border)',
              borderRadius: '12px',
              padding: '16px 20px',
              marginBottom: '16px',
              flexWrap: 'wrap',
              gap: '12px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>📅 شهر التقرير:</label>
                <input
                  type="month"
                  value={reportMonth}
                  onChange={(e) => setReportMonth(e.target.value)}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                />
              </div>

              {isAdmin && (
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>🏢 تصفية الفرع:</label>
                  <select
                    value={filterBranch}
                    onChange={(e) => setFilterBranch(e.target.value)}
                    style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  >
                    <option value="">-- جميع الفروع --</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div>
              <button
                type="button"
                className="btn btn-start"
                onClick={handleExportCSV}
                style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                📥 تصدير التقرير (Excel / CSV)
              </button>
            </div>
          </div>

          {/* Executive KPI Summary Cards for Selected Report Month */}
          {(() => {
            const reportList = filteredPenalties.filter((p) => (p.date || p.createdAt || '').startsWith(reportMonth));
            const totalMonthAmt = reportList.reduce((acc, p) => acc + (p.status === 'approved' || p.adminApproved ? (parseFloat(p.amount) || 0) : 0), 0);
            const totalMonthDays = reportList.reduce((acc, p) => acc + (p.status === 'approved' || p.adminApproved ? (parseFloat(p.deductionDays) || 0) : 0), 0);
            const uniqueEmpsCount = new Set(reportList.map((p) => p.employeeId)).size;

            return (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '12px',
                  marginBottom: '16px'
                }}
              >
                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 16px' }}>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>إجمالي وقائع الشهر</span>
                  <h4 style={{ margin: '4px 0 0', fontSize: '20px', color: '#1e293b' }}>{reportList.length} مخالفة</h4>
                </div>
                <div style={{ background: '#fff1f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '12px 16px' }}>
                  <span style={{ fontSize: '12px', color: '#991b1b' }}>إجمالي الخصومات المنفذة</span>
                  <h4 style={{ margin: '4px 0 0', fontSize: '20px', color: '#dc2626' }}>{totalMonthAmt.toLocaleString()} ج.م</h4>
                </div>
                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '12px 16px' }}>
                  <span style={{ fontSize: '12px', color: '#92400e' }}>إجمالي أيام الخصم</span>
                  <h4 style={{ margin: '4px 0 0', fontSize: '20px', color: '#b45309' }}>{totalMonthDays} يوم</h4>
                </div>
                <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '10px', padding: '12px 16px' }}>
                  <span style={{ fontSize: '12px', color: '#166534' }}>الموظفون المتأثرون</span>
                  <h4 style={{ margin: '4px 0 0', fontSize: '20px', color: '#15803d' }}>{uniqueEmpsCount} موظف</h4>
                </div>
              </div>
            );
          })()}

          {/* Monthly Report Table */}
          <div style={{ background: '#ffffff', border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
            <table className="bylaws-table" style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '2px solid var(--border)' }}>
                  <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>الموظف والفرع</th>
                  <th style={{ padding: '12px 10px', width: '95px', color: '#475569', fontSize: '13px' }}>التاريخ</th>
                  <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>فئة ونوع المخالفة</th>
                  <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>العداد والإجراء</th>
                  <th style={{ padding: '12px 10px', width: '130px', color: '#475569', fontSize: '13px' }}>الخصم المالي</th>
                  <th style={{ padding: '12px 10px', width: '115px', color: '#475569', fontSize: '13px' }}>الحالة</th>
                  <th style={{ padding: '12px 10px', width: '90px', textAlign: 'center', color: '#475569', fontSize: '13px' }}>معاينة</th>
                </tr>
              </thead>
              <tbody>
                {filteredPenalties
                  .filter((p) => (p.date || p.createdAt || '').startsWith(reportMonth))
                  .length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ textAlign: 'center', padding: '36px', color: 'var(--muted)', fontSize: '14px' }}>
                      ✨ لا توجد مخالفات أو جزاءات مسجلة لهذا الشهر ({reportMonth}).
                    </td>
                  </tr>
                ) : (
                  filteredPenalties
                    .filter((p) => (p.date || p.createdAt || '').startsWith(reportMonth))
                    .map((pen) => {
                      const emp = allEmployeesList.find((e) => e && String(e.id) === String(pen.employeeId));
                      const bObj = branches.find((b) => b && String(b.id) === String(pen.branchId));
                      const defaultCat = policy?.[0] || DEFAULT_DISCIPLINARY_CATEGORIES[0];
                      const cat = resolveDisciplinaryCategory(pen, policy) || defaultCat;

                      return (
                        <tr key={pen.id} style={{ borderBottom: '1px solid var(--border)', transition: 'background 0.15s ease' }}>
                          <td style={{ padding: '10px' }}>
                            <strong style={{ fontSize: '13px', color: 'var(--text)' }}>{pen.employeeName || emp?.name}</strong>
                            <span style={{ display: 'block', fontSize: '11px', color: 'var(--muted)', marginTop: '2px' }}>
                              كود: {pen.employeeCode || emp?.code || '—'} | {bObj?.name || 'الفرع الرئيسي'}
                            </span>
                          </td>
                          <td style={{ padding: '10px', fontWeight: 600, fontSize: '12.5px', color: '#334155' }}>
                            {pen.date}
                          </td>
                          <td style={{ padding: '10px' }}>
                            <span
                              className="badge badge-primary"
                              style={{
                                background: cat?.color || '#0284c7',
                                color: '#ffffff',
                                fontSize: '11px',
                                fontWeight: 'bold',
                                padding: '2px 8px',
                                borderRadius: '4px'
                              }}
                            >
                              فئة {cat.code}
                            </span>
                            <span style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginTop: '2px', color: '#1e293b' }}>
                              {pen.ruleTitle}
                            </span>
                          </td>
                          <td style={{ padding: '10px' }}>
                            <span style={{ fontSize: '11px', color: '#047857', fontWeight: 'bold', display: 'block' }}>
                              المرة {pen.occurrenceNumber || 1}
                            </span>
                            <strong style={{ fontSize: '12.5px', color: '#334155' }}>{pen.actionTitle}</strong>
                          </td>
                          <td style={{ padding: '10px' }}>
                            {pen.amount > 0 ? (
                              <div>
                                <span style={{ color: '#dc2626', fontWeight: 800, fontSize: '12.5px' }}>
                                  {pen.amount} ج.م
                                </span>
                                <span style={{ display: 'block', fontSize: '11px', color: 'var(--muted)' }}>
                                  ({pen.deductionDays || 0} يوم)
                                </span>
                              </div>
                            ) : (
                              <span style={{ color: 'var(--muted)', fontSize: '11.5px' }}>بدون خصم</span>
                            )}
                          </td>
                          <td style={{ padding: '10px' }}>
                            {pen.status === 'approved' ? (
                              <span className="badge badge-success" style={{ fontSize: '11px' }}>معتمد ومخصوم</span>
                            ) : pen.status === 'rejected' ? (
                              <span className="badge badge-danger" style={{ fontSize: '11px' }}>مرفوض</span>
                            ) : pen.status === 'cancelled' ? (
                              <span className="badge badge-danger" style={{ fontSize: '11px' }}>ملغي</span>
                            ) : (
                              <span className="badge badge-warning" style={{ fontSize: '11px' }}>معلق</span>
                            )}
                          </td>
                          <td style={{ padding: '10px', textAlign: 'center' }}>
                            <button
                              type="button"
                              className="btn btn-ghost"
                              style={{ padding: '3px 8px', fontSize: '11.5px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                              title="استعراض التفاصيل الكاملة وسجل التدقيق"
                              onClick={() => setInspectedPenalty(pen)}
                            >
                              🔍 تفاصيل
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
      )}

      {/* ── Modal: Record New Violation ── */}
      {showViolationModal && (isAdmin || isBranch) && (
        <DisciplinaryViolationModal
          isOpen={showViolationModal}
          onClose={() => {
            setShowViolationModal(false);
            setTargetEmpForModal(null);
          }}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          userRole={userRole}
          currentBranch={currentBranch}
          currentBranchId={currentBranchId || currentBranch?.id}
          branchEmployees={isBranch ? (branchEmployees || employees) : null}
          preSelectedEmpId={targetEmpForModal}
          executeWithOwnerGuard={executeWithOwnerGuard}
          onViolationSaved={() => {
            setShowViolationModal(false);
            setTargetEmpForModal(null);
          }}
        />
      )}

      {/* ── Modal: Reasoned Cancellation ── */}
      {cancellingPenalty && (
        <div className="modal-backdrop" onClick={() => setCancellingPenalty(null)}>
          <div className="modal-card" style={{ maxWidth: '550px', width: '95%' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'Cairo', margin: '0 0 12px', color: '#dc2626' }}>
              🚫 إلغاء مسبب لقرار تأديبي
            </h3>
            <p style={{ fontSize: '13px', color: 'var(--muted)', marginBottom: '16px' }}>
              سيتم إلغاء القرار وسحب الخصم المالي تلقائياً من مسير الأجور، مع توثيق اسم المسؤول والسبب في سجل التدقيق (Audit Log).
            </p>

            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', padding: '12px', borderRadius: '8px', marginBottom: '16px', fontSize: '13px' }}>
              <div><strong>الموظف: </strong>{cancellingPenalty.employeeName}</div>
              <div><strong>نوع المخالفة: </strong>{cancellingPenalty.ruleTitle}</div>
              <div><strong>قيمة الخصم: </strong>{cancellingPenalty.amount} ج.م</div>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>
                سبب ومبررات الإلغاء (إلزامي للتوثيق): *
              </label>
              <textarea
                rows={3}
                value={cancellationReason}
                onChange={(e) => setCancellationReason(e.target.value)}
                placeholder="مثال: تقديم عذر طبي معتمد تم قبوله لاحقاً من الإدارة العليا..."
                style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)' }}
                required
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-ghost" onClick={() => setCancellingPenalty(null)}>
                تراجع
              </button>
              <button
                type="button"
                className="btn btn-start"
                style={{ background: '#dc2626' }}
                onClick={handleConfirmCancelPenalty}
              >
                تأكيد الإلغاء وسحب الخصم
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Inspect & Audit Trail ── */}
      {inspectedPenalty && (
        <div className="modal-backdrop" onClick={() => setInspectedPenalty(null)} style={{ background: 'rgba(15, 23, 42, 0.7)', backdropFilter: 'blur(4px)', zIndex: 1200 }}>
          <div
            className="modal-card"
            style={{
              maxWidth: '680px',
              width: '95%',
              maxHeight: '90vh',
              overflowY: 'auto',
              borderRadius: '16px',
              padding: '0',
              border: '1px solid #cbd5e1',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
              background: '#ffffff'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div style={{ padding: '18px 22px', borderBottom: '1px solid #e2e8f0', background: 'linear-gradient(to left, #f8fafc, #ffffff)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: 'linear-gradient(135deg, #0284c7, #0369a1)', color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '20px', boxShadow: '0 4px 8px -2px rgba(2, 132, 199, 0.3)' }}>
                  ⚖️
                </div>
                <div>
                  <h3 style={{ fontFamily: 'Cairo, Tajawal, sans-serif', margin: 0, fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                    تفاصيل القرار التأديبي وسجل التدقيق
                  </h3>
                  <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#64748b' }}>
                    سجل الوقائع المعتمدة، الأثر المالي، والمسار الزمني الرقمي (Audit Log)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPenalty(null)}
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '50%',
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                  color: '#64748b',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '15px',
                  cursor: 'pointer',
                  padding: 0
                }}
                title="إغلاق"
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '20px 22px' }}>
              {/* Top Status & Date Banner */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px 16px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {inspectedPenalty.status === 'cancelled' || inspectedPenalty.isCancelled ? (
                    <span className="badge badge-danger" style={{ fontSize: '12px', padding: '4px 10px', borderRadius: '6px' }}>🚫 قرار ملغي ومسترد</span>
                  ) : inspectedPenalty.status === 'rejected' ? (
                    <span className="badge badge-danger" style={{ fontSize: '12px', padding: '4px 10px', borderRadius: '6px' }}>❌ قرار مرفوض</span>
                  ) : inspectedPenalty.status === 'approved' || inspectedPenalty.adminApproved ? (
                    <span className="badge badge-success" style={{ fontSize: '12px', padding: '4px 10px', borderRadius: '6px' }}>✅ معتمد ومطبق بالراتب</span>
                  ) : (
                    <span className="badge badge-warning" style={{ fontSize: '12px', padding: '4px 10px', borderRadius: '6px' }}>⏳ معلق بانتظار قرار الإدارة</span>
                  )}
                  <span style={{ fontSize: '11px', color: '#64748b', fontFamily: 'monospace', background: '#ffffff', padding: '3px 8px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                    #{String(inspectedPenalty.id).slice(-12)}
                  </span>
                </div>
                <div style={{ fontSize: '12.5px', color: '#475569', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span>📅 تاريخ الواقعة:</span>
                  <span style={{ color: '#0f172a', fontWeight: 700 }}>{inspectedPenalty.date}</span>
                </div>
              </div>

              {/* Grid 1: Employee & Branch & Origin */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '16px' }}>
                <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ width: '38px', height: '38px', borderRadius: '50%', background: '#eff6ff', color: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '16px', fontWeight: 'bold' }}>
                    👤
                  </div>
                  <div>
                    <span style={{ fontSize: '11px', color: '#64748b', display: 'block' }}>الموظف المعني:</span>
                    <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{inspectedPenalty.employeeName}</strong>
                    <span style={{ fontSize: '11px', color: '#64748b', display: 'block' }}>كود: {inspectedPenalty.employeeCode || '—'}</span>
                  </div>
                </div>

                <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ width: '38px', height: '38px', borderRadius: '50%', background: '#f0fdf4', color: '#16a34a', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '16px', fontWeight: 'bold' }}>
                    🏢
                  </div>
                  <div>
                    <span style={{ fontSize: '11px', color: '#64748b', display: 'block' }}>الفرع التابع له:</span>
                    <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{inspectedPenalty.branchName || 'الفرع الرئيسي'}</strong>
                    <span style={{ fontSize: '11px', color: '#64748b', display: 'block' }}>مقر العمل</span>
                  </div>
                </div>

                <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ width: '38px', height: '38px', borderRadius: '50%', background: '#faf5ff', color: '#7c3aed', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '16px', fontWeight: 'bold' }}>
                    🛡️
                  </div>
                  <div>
                    <span style={{ fontSize: '11px', color: '#64748b', display: 'block' }}>جهة التوثيق والإصدار:</span>
                    <div style={{ marginTop: '2px' }}>{renderPenaltyCreatorBadge(inspectedPenalty)}</div>
                  </div>
                </div>
              </div>

              {/* Card 2: Violation & Rule */}
              <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px 16px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span
                      style={{
                        background: '#0284c7',
                        color: '#ffffff',
                        fontSize: '11px',
                        fontWeight: 'bold',
                        padding: '3px 8px',
                        borderRadius: '6px'
                      }}
                    >
                      {inspectedPenalty.categoryName || 'مخالفة لائحية'}
                    </span>
                    <span style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontSize: '11px', fontWeight: 'bold', padding: '2px 8px', borderRadius: '6px' }}>
                      المرة {inspectedPenalty.occurrenceNumber || 1}
                    </span>
                  </div>
                </div>

                <div style={{ fontSize: '14px', fontWeight: 700, color: '#1e293b', lineHeight: 1.6 }}>
                  {inspectedPenalty.ruleTitle}
                </div>

                {inspectedPenalty.details && inspectedPenalty.details !== inspectedPenalty.ruleTitle && (
                  <div style={{ marginTop: '8px', padding: '10px 12px', background: '#f8fafc', borderRight: '3px solid #0284c7', borderRadius: '6px', fontSize: '12.5px', color: '#475569', lineHeight: 1.6 }}>
                    <strong style={{ color: '#0f172a', display: 'block', fontSize: '12px', marginBottom: '2px' }}>بيان وتفاصيل الواقعة:</strong>
                    {inspectedPenalty.details}
                  </div>
                )}

                {inspectedPenalty.investigationNotes && (
                  <div style={{ marginTop: '8px', padding: '10px 12px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', fontSize: '12.5px', color: '#1e40af' }}>
                    <strong>📝 ملاحظات التحقيق والشئون الإدارية: </strong>{inspectedPenalty.investigationNotes}
                  </div>
                )}
              </div>

              {/* Card 3: Financial & Disciplinary Action */}
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px 16px', marginBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div>
                  <span style={{ fontSize: '11.5px', color: '#64748b', display: 'block' }}>الإجراء التأديبي المتخذ:</span>
                  <strong style={{ fontSize: '14px', color: '#0f172a' }}>{inspectedPenalty.actionTitle}</strong>
                  {inspectedPenalty.deductionDays > 0 && (
                    <span style={{ fontSize: '11.5px', color: '#dc2626', display: 'block', marginTop: '2px', fontWeight: 600 }}>
                      مستقطع: {inspectedPenalty.deductionDays} يوم عمل
                    </span>
                  )}
                </div>

                <div style={{ textAlign: 'left' }}>
                  <span style={{ fontSize: '11.5px', color: '#64748b', display: 'block' }}>المقدار المالي:</span>
                  {inspectedPenalty.amount > 0 ? (
                    <span style={{ fontSize: '20px', fontWeight: 800, color: '#dc2626', display: 'block' }}>
                      {inspectedPenalty.amount} <span style={{ fontSize: '13px', fontWeight: 600 }}>ج.م</span>
                    </span>
                  ) : (
                    <span style={{ fontSize: '13px', fontWeight: 700, color: '#16a34a', background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '3px 10px', borderRadius: '6px', display: 'inline-block' }}>
                      بدون خصم مالي
                    </span>
                  )}
                </div>
              </div>

              {/* Attachments (if any) */}
              {(inspectedPenalty.attachmentName || inspectedPenalty.attachmentData) && (
                <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', marginBottom: '16px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#1e293b', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>📎</span>
                    <span>المستندات والأدلة المرفقة:</span>
                    <span style={{ color: '#2563eb' }}>{inspectedPenalty.attachmentName || 'ملف مرفق'}</span>
                    {inspectedPenalty.attachmentSize && <span style={{ fontSize: '11px', color: '#64748b', fontWeight: 'normal' }}>({inspectedPenalty.attachmentSize})</span>}
                  </div>

                  {inspectedPenalty.attachmentData && (
                    <div>
                      {inspectedPenalty.attachmentType === 'image' && (
                        <div style={{ textAlign: 'center', marginTop: '6px' }}>
                          <img
                            src={inspectedPenalty.attachmentData}
                            alt={inspectedPenalty.attachmentName}
                            style={{ maxHeight: '220px', maxWidth: '100%', borderRadius: '8px', border: '1px solid #cbd5e1', objectFit: 'contain' }}
                          />
                        </div>
                      )}

                      {inspectedPenalty.attachmentType === 'pdf' && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', background: '#fef2f2', padding: '10px 14px', borderRadius: '8px', border: '1px solid #fecaca' }}>
                          <span style={{ fontSize: '24px' }}>📄</span>
                          <div style={{ flex: 1 }}>
                            <strong style={{ color: '#991b1b', fontSize: '13px', display: 'block' }}>{inspectedPenalty.attachmentName}</strong>
                            <span style={{ fontSize: '11.5px', color: '#7f1d1d' }}>مستند PDF رسمي</span>
                          </div>
                          <a
                            href={inspectedPenalty.attachmentData}
                            download={inspectedPenalty.attachmentName || 'document.pdf'}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn-ghost"
                            style={{ fontSize: '12px', padding: '5px 12px', background: '#fee2e2', color: '#991b1b', fontWeight: 'bold' }}
                          >
                            👁️ فتح / تحميل PDF
                          </a>
                        </div>
                      )}

                      {inspectedPenalty.attachmentType === 'video' && (
                        <div style={{ marginTop: '6px', textAlign: 'center' }}>
                          <video
                            controls
                            src={inspectedPenalty.attachmentData}
                            style={{ maxHeight: '220px', maxWidth: '100%', borderRadius: '8px', background: '#000' }}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Objection Section (if employee submitted an objection) */}
              {inspectedPenalty.objection && (
                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '12px', padding: '14px 16px', marginBottom: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <strong style={{ color: '#b45309', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>✋</span> تظلم الموظف المقدم:
                    </strong>
                    <span style={{
                      fontSize: '11px',
                      fontWeight: 'bold',
                      padding: '2px 8px',
                      borderRadius: '6px',
                      background: inspectedPenalty.objection.status === 'approved' ? '#dcfce7' : inspectedPenalty.objection.status === 'rejected' ? '#fee2e2' : '#fef3c7',
                      color: inspectedPenalty.objection.status === 'approved' ? '#166534' : inspectedPenalty.objection.status === 'rejected' ? '#991b1b' : '#92400e'
                    }}>
                      {inspectedPenalty.objection.status === 'approved' ? '✅ تم قبول التظلم' : inspectedPenalty.objection.status === 'rejected' ? '❌ تم رفض التظلم' : '⏳ التظلم قيد المراجعة'}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: '12.5px', color: '#78350f', lineHeight: 1.6 }}>
                    "{inspectedPenalty.objection.reason}"
                  </p>
                </div>
              )}

              {/* Audit Timeline */}
              <div style={{ marginTop: '16px', borderTop: '1px solid #e2e8f0', paddingTop: '14px' }}>
                <strong style={{ fontSize: '13.5px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '12px' }}>
                  <span>📜</span> سجل التدقيق الزمني (Audit Trail):
                </strong>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {(inspectedPenalty.auditLog || [
                    { action: 'created', by: inspectedPenalty.createdByName || 'المسؤول', timestamp: inspectedPenalty.createdAt, note: 'تسجيل وتوثيق المخالفة في النظام' }
                  ]).map((log, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '10px 12px' }}>
                      <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: log.action === 'approved' ? '#16a34a' : log.action === 'cancelled' ? '#dc2626' : '#0284c7', marginTop: '5px' }} />
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', marginBottom: '2px' }}>
                          <span style={{ fontWeight: 700, color: '#1e293b' }}>{log.note || log.action}</span>
                          <span style={{ fontSize: '11px', color: '#64748b' }}>
                            {log.timestamp ? new Date(log.timestamp).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : '—'}
                          </span>
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#64748b' }}>بواسطة: <strong style={{ color: '#334155' }}>{log.by}</strong></div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div style={{ padding: '14px 22px', borderTop: '1px solid #e2e8f0', background: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div>
                {/* Admin Quick Actions in Modal if pending */}
                {isAdmin && (inspectedPenalty.status === 'pending_admin' || inspectedPenalty.status === 'pending') && (
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn btn-start"
                      style={{ padding: '6px 14px', fontSize: '12px', background: '#16a34a' }}
                      onClick={() => {
                        handleApprovePenalty(inspectedPenalty);
                        setInspectedPenalty(null);
                      }}
                    >
                      ✅ اعتماد القرار وتطبيق الخصم
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: '6px 14px', fontSize: '12px', color: '#dc2626', border: '1px solid #fca5a5' }}
                      onClick={() => {
                        handleRejectPenalty(inspectedPenalty);
                        setInspectedPenalty(null);
                      }}
                    >
                      ❌ رفض القرار
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: '6px 20px', fontSize: '13px', background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '8px', color: '#334155', fontWeight: 600 }}
                onClick={() => setInspectedPenalty(null)}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Employee Submit Objection / Tazallom ── */}
      {objectionTargetPen && (
        <div className="modal-backdrop" onClick={() => setObjectionTargetPen(null)}>
          <div className="modal-card" style={{ maxWidth: '600px', width: '96%' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '10px', marginBottom: '14px' }}>
              <h3 style={{ fontFamily: 'Cairo', margin: 0, color: '#dc2626' }}>
                ✋ تقديم تظلم / اعتراض على القرار التأديبي
              </h3>
              <button type="button" className="btn btn-ghost" onClick={() => setObjectionTargetPen(null)}>✕</button>
            </div>

            <div style={{ background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: '10px', padding: '12px', marginBottom: '14px', fontSize: '13px' }}>
              <div><strong>المخالفة: </strong>{objectionTargetPen.ruleTitle} ({objectionTargetPen.categoryCode})</div>
              <div><strong>الإجراء المتخذ: </strong>{objectionTargetPen.actionTitle}</div>
              <div><strong>الخصم المالي: </strong>{objectionTargetPen.amount || 0} ج.م</div>
              <div><strong>التاريخ: </strong>{objectionTargetPen.date}</div>
            </div>

            <form onSubmit={handleSubmitObjection}>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>
                  أسباب ومبررات التظلم بالتفصيل: *
                </label>
                <textarea
                  rows={4}
                  value={objectionReason}
                  onChange={(e) => setObjectionReason(e.target.value)}
                  placeholder="اكتب أسباب التظلم والظروف والمبررات التي ترغب في رفعها للإدارة العليا..."
                  required
                  style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', fontFamily: 'inherit' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setObjectionTargetPen(null)}>
                  إلغاء
                </button>
                <button type="submit" className="btn btn-start" style={{ background: '#dc2626' }}>
                  📤 إرسال التظلم للإدارة العليا
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Admin Reject Objection Reply ── */}
      {adminRejectReplyPen && (
        <div className="modal-backdrop" onClick={() => setAdminRejectReplyPen(null)}>
          <div className="modal-card" style={{ maxWidth: '600px', width: '96%' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'Cairo', margin: '0 0 14px', color: '#dc2626' }}>
              ❌ رفض تظلم الموظف وتثبيت الجزاء
            </h3>

            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '12px', marginBottom: '14px', fontSize: '13px' }}>
              <strong>تظلم الموظف: </strong>"{adminRejectReplyPen.objection?.reason}"
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>
                ملاحظات وسبب رفض التظلم:
              </label>
              <textarea
                rows={3}
                value={adminRejectReplyText}
                onChange={(e) => setAdminRejectReplyText(e.target.value)}
                placeholder="تمت دراسة التظلم ورؤي عدم كفاية المبررات وتثبيت القرار التأديبي..."
                style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-ghost" onClick={() => setAdminRejectReplyPen(null)}>
                إلغاء
              </button>
              <button
                type="button"
                className="btn btn-start"
                style={{ background: '#dc2626' }}
                onClick={() => handleAdminRejectObjection(adminRejectReplyPen.id, adminRejectReplyText)}
              >
                تأكيد الرفض وتثبيت القرار
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Edit / Add Category & Escalation Ladder ── */}
      {editingCategory && catFormData && (
        <div className="modal-backdrop" onClick={() => setEditingCategory(null)} style={{ zIndex: 1060 }}>
          <div
            className="modal-card"
            style={{
              maxWidth: '850px',
              width: '96%',
              maxHeight: '92vh',
              overflowY: 'auto',
              borderRadius: '16px',
              padding: '24px',
              fontFamily: "'Tajawal', sans-serif"
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '12px', marginBottom: '18px' }}>
              <div>
                <h3 style={{ fontFamily: 'Cairo', margin: '0 0 4px', color: 'var(--primary-dark)', fontSize: '18px' }}>
                  {editingCategory.isNew ? '➕ إضافة فئة مخالفات جديدة' : `✏️ تعديل بيانات وسلم ${catFormData.name}`}
                </h3>
                <p style={{ margin: 0, color: 'var(--muted)', fontSize: '13px' }}>
                  تخصيص بنود الفئة، مدة تصفير العداد، أمثلة المخالفات، وسلم التدرج التأديبي
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setEditingCategory(null)}
                style={{ fontSize: '18px', padding: '4px 8px' }}
              >
                ✕
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSaveCategory();
              }}
            >
              {/* General Category Settings */}
              <div style={{ background: 'var(--surface-muted)', padding: '16px', borderRadius: '12px', marginBottom: '18px', border: '1px solid var(--border)' }}>
                <h4 style={{ margin: '0 0 12px', fontSize: '14px', color: 'var(--primary-dark)' }}>
                  ⚙️ الإعدادات العامة للفئة:
                </h4>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '12px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>
                      اسم الفئة الكامل:
                    </label>
                    <input
                      type="text"
                      value={catFormData.name}
                      onChange={(e) => setCatFormData({ ...catFormData, name: e.target.value })}
                      required
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>
                      رمز الفئة (الكود):
                    </label>
                    <input
                      type="text"
                      value={catFormData.code}
                      onChange={(e) => setCatFormData({ ...catFormData, code: e.target.value.toUpperCase() })}
                      required
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff', fontWeight: 'bold' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>
                      لون الفئة للتمييز:
                    </label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="color"
                        value={catFormData.color || '#3b82f6'}
                        onChange={(e) => setCatFormData({ ...catFormData, color: e.target.value })}
                        style={{ width: '45px', height: '36px', borderRadius: '6px', border: '1px solid var(--border)', cursor: 'pointer', padding: '2px' }}
                      />
                      <input
                        type="text"
                        value={catFormData.color || '#3b82f6'}
                        onChange={(e) => setCatFormData({ ...catFormData, color: e.target.value })}
                        style={{ flex: 1, padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff' }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>
                      مدة ونظام تصفير العداد (Reset Period):
                    </label>
                    <select
                      value={
                        (catFormData.resetType === 'cycle' || catFormData.resetMonths === 'cycle' || catFormData.resetMonths === -1)
                          ? 'cycle'
                          : (catFormData.resetType === 'none' || catFormData.resetMonths === 0 || catFormData.resetMonths === '0')
                            ? 'none'
                            : 'months'
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === 'cycle') {
                          setCatFormData({ ...catFormData, resetType: 'cycle', resetMonths: -1 });
                        } else if (val === 'none') {
                          setCatFormData({ ...catFormData, resetType: 'none', resetMonths: 0 });
                        } else {
                          const prevMonths = (catFormData.resetMonths && catFormData.resetMonths > 0) ? catFormData.resetMonths : 12;
                          setCatFormData({ ...catFormData, resetType: 'months', resetMonths: prevMonths });
                        }
                      }}
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid var(--border)', background: '#fff', fontWeight: 600 }}
                    >
                      <option value="months">🗓️ بعدد شهور مخصص من آخر مخالفة (إدخال عدد الشهور)</option>
                      <option value="cycle">🔄 تصفير حسب الدورة الشهرية المعتمدة (Payroll Cycle)</option>
                      <option value="none">♾️ بدون تصفير (تراكمي دائم)</option>
                    </select>

                    {/* إذا اختار بعدد الشهور: يظهر حقل إدخال رقمي مرن وأزرار سريعة */}
                    {catFormData.resetType !== 'cycle' && catFormData.resetMonths !== 'cycle' && catFormData.resetMonths !== -1 && catFormData.resetType !== 'none' && catFormData.resetMonths !== 0 && catFormData.resetMonths !== '0' && (
                      <div style={{ marginTop: '8px', padding: '10px 12px', background: '#f8fafc', borderRadius: '8px', border: '1px dashed #cbd5e1' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text)' }}>أدخل عدد الشهور:</span>
                          <input
                            type="number"
                            min="1"
                            max="120"
                            step="1"
                            value={catFormData.resetMonths > 0 ? catFormData.resetMonths : 12}
                            onChange={(e) => {
                              const val = Math.max(1, parseInt(e.target.value) || 1);
                              setCatFormData({ ...catFormData, resetType: 'months', resetMonths: val });
                            }}
                            style={{ width: '85px', padding: '6px 10px', borderRadius: '6px', border: '1.5px solid var(--primary, #0f766e)', fontWeight: 'bold', fontSize: '13.5px', textAlign: 'center' }}
                          />
                          <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#0369a1' }}>شهرًا من آخر مخالفة</span>

                          <div style={{ display: 'flex', gap: '4px', marginRight: 'auto' }}>
                            {[3, 6, 12, 24].map(m => (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setCatFormData({ ...catFormData, resetType: 'months', resetMonths: m })}
                                style={{
                                  padding: '3px 8px',
                                  fontSize: '11px',
                                  borderRadius: '5px',
                                  border: '1px solid #cbd5e1',
                                  background: catFormData.resetMonths === m ? '#0f766e' : '#ffffff',
                                  color: catFormData.resetMonths === m ? '#ffffff' : '#334155',
                                  cursor: 'pointer',
                                  fontWeight: 700
                                }}
                              >
                                {m} شهر
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* توضيح في حالة اختيار الدورة الشهرية */}
                    {(catFormData.resetType === 'cycle' || catFormData.resetMonths === 'cycle' || catFormData.resetMonths === -1) && (
                      <div style={{ marginTop: '8px', padding: '8px 12px', background: '#ecfdf5', borderRadius: '8px', border: '1px solid #a7f3d0', fontSize: '12px', color: '#065f46', lineHeight: 1.5 }}>
                        🔄 <strong>تصفير دوري معتمد:</strong> يتم تصفير عداد المخالفات تلقائياً مع بداية كل دورة شهرية (دورة الرواتب المحددة بالمنظومة). عند ارتكاب مخالفة في دورة شهرية جديدة، يبدأ احتساب سلم التدرج التأديبي من المستوى الأول.
                      </div>
                    )}

                    {/* توضيح في حالة اختيار بدون تصفير */}
                    {(catFormData.resetType === 'none' || catFormData.resetMonths === 0 || catFormData.resetMonths === '0') && (
                      <div style={{ marginTop: '8px', padding: '8px 12px', background: '#fffbeb', borderRadius: '8px', border: '1px solid #fde68a', fontSize: '12px', color: '#92400e', lineHeight: 1.5 }}>
                        ♾️ <strong>تراكمي دائم:</strong> تستمر المخالفات بالتصعيد طوال فترة خدمة الموظف دون أي تصفير للعداد.
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 'bold', marginBottom: '4px' }}>
                    وصف ونطاق الفئة:
                  </label>
                  <textarea
                    rows={2}
                    value={catFormData.description || ''}
                    onChange={(e) => setCatFormData({ ...catFormData, description: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', background: '#fff' }}
                  />
                </div>
              </div>

              {/* Common Rules Examples Editor */}
              <div style={{ background: '#ffffff', border: '1px solid var(--border)', padding: '16px', borderRadius: '12px', marginBottom: '18px' }}>
                <h4 style={{ margin: '0 0 10px', fontSize: '14px', color: 'var(--primary-dark)' }}>
                  📌 أمثلة المخالفات الشائعة التابعة لهذه الفئة:
                </h4>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                  {(catFormData.rules || []).map((r) => (
                    <span
                      key={r.id}
                      style={{
                        background: 'var(--surface-muted)',
                        border: '1px solid var(--border)',
                        padding: '6px 12px',
                        borderRadius: '20px',
                        fontSize: '12.5px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px'
                      }}
                    >
                      {r.title}
                      <button
                        type="button"
                        onClick={() => handleRemoveRule(r.id)}
                        style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#dc2626', fontWeight: 'bold' }}
                        title="حذف هذا البند"
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>

                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    type="text"
                    placeholder="اكتب مخالفة جديدة ثم اضغط إضافة..."
                    value={newRuleInput}
                    onChange={(e) => setNewRuleInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddRule();
                      }
                    }}
                    style={{ flex: 1, padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)' }}
                  />
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={handleAddRule}
                    style={{ fontSize: '12.5px' }}
                  >
                    ➕ إضافة بند
                  </button>
                </div>
              </div>

              {/* Escalation Ladder Table Editor */}
              <div style={{ background: '#ffffff', border: '1px solid var(--border)', padding: '16px', borderRadius: '12px', marginBottom: '20px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <h4 style={{ margin: 0, fontSize: '14px', color: 'var(--primary-dark)' }}>
                    📈 سلم التدرج التأديبي وحساب الخصومات:
                  </h4>
                  <button
                    type="button"
                    className="btn btn-start"
                    style={{ fontSize: '12px', padding: '6px 12px', background: '#0284c7' }}
                    onClick={handleAddEscalationStep}
                  >
                    ➕ إضافة مستوى تصعيد (+1)
                  </button>
                </div>

                <table className="bylaws-table" style={{ fontSize: '13px' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '100px' }}>العداد</th>
                      <th>الإجراء التأديبي المقرر</th>
                      <th style={{ width: '150px' }}>نوع الإجراء</th>
                      <th style={{ width: '130px' }}>أيام الخصم</th>
                      <th>ملاحظات وتوجيهات</th>
                      <th style={{ width: '60px' }}>حذف</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(catFormData.escalation || []).map((esc, idx) => (
                      <tr key={idx}>
                        <td>
                          <strong>المرة {esc.occurrence}</strong>
                        </td>
                        <td>
                          <input
                            type="text"
                            value={esc.action}
                            onChange={(e) => handleUpdateEscalation(idx, 'action', e.target.value)}
                            required
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)', fontWeight: 'bold' }}
                          />
                        </td>
                        <td>
                          <select
                            value={esc.type || (esc.deductionDays > 0 ? 'deduction' : 'warning')}
                            onChange={(e) => handleUpdateEscalation(idx, 'type', e.target.value)}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)' }}
                          >
                            <option value="alert">تنبيه موثق</option>
                            <option value="warning">إنذار كتابي</option>
                            <option value="final_warning">إنذار نهائي</option>
                            <option value="deduction">خصم مالي</option>
                            <option value="investigation">تحقيق / مساءلة</option>
                          </select>
                        </td>
                        <td>
                          <input
                            type="number"
                            step="0.25"
                            min="0"
                            max="30"
                            value={esc.deductionDays}
                            onChange={(e) => handleUpdateEscalation(idx, 'deductionDays', e.target.value)}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)', textAlign: 'center', fontWeight: 'bold' }}
                          />
                        </td>
                        <td>
                          <input
                            type="text"
                            value={esc.note || ''}
                            onChange={(e) => handleUpdateEscalation(idx, 'note', e.target.value)}
                            placeholder="توجيه أو ملاحظة..."
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)' }}
                          />
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ color: '#dc2626', padding: '4px 6px', fontSize: '13px' }}
                            title="حذف هذا المستوى"
                            onClick={() => handleRemoveEscalationStep(idx)}
                          >
                            🗑️
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Modal Footer Actions */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setEditingCategory(null)}>
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="btn btn-start"
                  style={{ background: '#16a34a', color: '#fff', fontWeight: 'bold', padding: '10px 24px' }}
                >
                  💾 حفظ وتحديث بنود الفئة في اللائحة
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
