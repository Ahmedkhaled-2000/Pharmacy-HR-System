import { getCycleDateRange } from '../../utils/periodEngine';
import React, { useState, useMemo, useEffect } from 'react';
import LatePenaltyPolicyModule from './LatePenaltyPolicyModule';
import DisciplinaryPenaltiesTab from './DisciplinaryPenaltiesTab';
import { computeLatenessFinancialAmount, isApprovedPermissionForDate } from '../../utils/latePenaltyEngine';
import {
  DEFAULT_PHARMACY_BYLAWS_SECTIONS,
  parseBylawsIntoSections,
  sectionsToBylawsText,
  getBylawsSectionsFromState
} from '../../utils/bylawsDefaults';
import { useUI } from '../../context/UIContext';
import { notifyAdminOnNewRequest } from '../../utils/gmailService';
import { canUserModifyOrExemptPenalties } from '../../utils/permissionUtils';
import { getEmployeeDailyRate } from '../../utils/disciplinaryPenaltyEngine';
import { nextDecisionRevision, buildWaivedIncidentFields, buildWaivedShiftFields } from '../../utils/penaltyDecisionHelpers';

export default function BylawsModule({
  state,
  setState,
  saveState,
  showToast,
  userRole = 'admin',
  activeSubTab = 'disciplinary_penalties',
  setActiveSubTab,
  currentEmpId = null,
  currentEmpUser = null,
  currentBranch = null,
  currentBranchId = null,
  branchEmployees = null,
  filterFn = null,
  monthPicker = null,
  filterMode = 'all',
  customFrom = '',
  customTo = '',
  executeWithOwnerGuard
}) {
  const { showConfirm } = useUI();
  const [isMobileScreen, setIsMobileScreen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth <= 768 : false));
  useEffect(() => {
    const handleResize = () => setIsMobileScreen(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const [activeTab, setActiveTab] = useState(activeSubTab || (userRole === 'employee' ? 'records' : 'disciplinary_penalties')); // 'disciplinary_penalties' | 'text' | 'records' | 'late_penalties'

  useEffect(() => {
    if (activeSubTab) {
      setActiveTab(activeSubTab);
    }
  }, [activeSubTab]);
  const isManagerOrAdmin = userRole === 'admin' || userRole === 'owner' || userRole === 'branch';
  const isAdmin = userRole === 'admin' || userRole === 'owner';

  const employees = (state.employees || []).filter((e) => e && e.id);
  const resolvedCurrentUser = useMemo(() => {
    if (currentEmpUser) return currentEmpUser;
    if (currentEmpId) {
      const found = employees.find((e) => e && (String(e.id) === String(currentEmpId) || (e.code && String(e.code) === String(currentEmpId))));
      if (found) return found;
    }
    try {
      const uStr = localStorage.getItem('app_current_emp_user') || localStorage.getItem('outstock_user');
      if (uStr) return JSON.parse(uStr);
    } catch { }
    return null;
  }, [currentEmpUser, currentEmpId, employees]);

  // فحص صلاحية تعديل أو استثناء الجزاءات والخصومات
  const canModifyOrExempt = useMemo(() => {
    return canUserModifyOrExemptPenalties(resolvedCurrentUser, state?.orgSettings, userRole);
  }, [resolvedCurrentUser, state?.orgSettings, userRole]);

  // State for official bylaws structured sections & raw text
  const [bylawsSections, setBylawsSections] = useState(() => getBylawsSectionsFromState(state));
  const [bylawsViewMode, setBylawsViewMode] = useState('structured'); // 'structured' | 'raw_text'
  const [bylawsRawText, setBylawsRawText] = useState(() => {
    if (state.bylawsText && typeof state.bylawsText === 'string' && state.bylawsText.trim().length > 0) {
      return state.bylawsText;
    }
    return sectionsToBylawsText(getBylawsSectionsFromState(state));
  });

  // Keep synced if state changes from remote
  useEffect(() => {
    if (state.bylawsSections && Array.isArray(state.bylawsSections) && state.bylawsSections.length > 0) {
      setBylawsSections(state.bylawsSections);
      setBylawsRawText(sectionsToBylawsText(state.bylawsSections));
    } else if (state.bylawsText) {
      const parsed = parseBylawsIntoSections(state.bylawsText);
      setBylawsSections(parsed);
      setBylawsRawText(state.bylawsText);
    }
  }, [state.bylawsSections, state.bylawsText]);

  // Penalty Objection State
  const [objectionTargetReq, setObjectionTargetReq] = useState(null);
  const [objectionReason, setObjectionReason] = useState('');
  const [adminRejectReplyReq, setAdminRejectReplyReq] = useState(null);
  const [adminRejectReplyText, setAdminRejectReplyText] = useState('');

  // Penalty Record Inspection Modal State
  const [inspectedPenaltyRecord, setInspectedPenaltyRecord] = useState(null);

  // Clear all penalties & disciplinary records to start fresh with absolute tombstone synchronization
  const handleClearAllPenaltiesLog = async () => {
    if (!canModifyOrExempt || !isAdmin) {
      showToast?.('🚫 مسح سجل الجزاءات مقتصر حصرياً على الإدارة العليا المصرح لها.');
      return;
    }
    const isConfirmed = await showConfirm({
      title: '⚠️ مسح سجل الجزاءات والمخالفات والبدء من جديد',
      message: 'هل أنت متأكد من رغبتك في مسح كافة سجلات الجزاءات والمخالفات، وسجل القرارات والاعتمادات، وتصفير التقرير الشهري بالكامل للبدء من جديد؟ سيتم حذف جميع المخالفات والخصومات التأديبية والجزاءات نهائياً.',
      confirmText: 'نعم، مسح السجل والبدء من جديد',
      cancelText: 'تراجع وإلغاء',
      type: 'danger',
      icon: '🗑️'
    });
    if (!isConfirmed) return;

    const allDeletedKeys = new Set((state._deletedIds || []).map(String));
    const collectKeys = (rawKey) => {
      if (!rawKey) return;
      const s = String(rawKey);
      const raw = s.replace(/^(req_|late_inc_|adj_|adj-inv-shortage-|disc_|obj_inc_|obj_adj_|obj_req_)/, '');
      [s, raw, `req_${raw}`, `adj_${raw}`, `late_inc_${raw}`, `disc_${raw}`, `obj_inc_${raw}`].forEach((k) => {
        if (k) allDeletedKeys.add(k);
      });
    };

    // Filter out penalty, lateness, and objection requests
    const cleanRequests = (state.requests || []).filter((r) => {
      if (!r) return false;
      const t = r.type;
      const st = r.subType;
      const idStr = String(r.id || '');
      const isTarget =
        t === 'disciplinary_penalty' ||
        st === 'disciplinary_penalty' ||
        t === 'penalty' ||
        t === 'deduction' ||
        st === 'penalty' ||
        t === 'late_penalty' ||
        t === 'penalty_objection' ||
        t === 'early_exit' ||
        st === 'lateness' ||
        idStr.startsWith('disc_') ||
        idStr.startsWith('req_adj_') ||
        idStr.startsWith('req_late_inc_') ||
        idStr.startsWith('obj_req_') ||
        idStr.startsWith('obj_inc_');

      if (isTarget) {
        collectKeys(idStr);
        if (r.penaltyId) collectKeys(r.penaltyId);
        return false;
      }
      return true;
    });

    // Clear late incidents & collect keys
    (state.lateIncidents || []).forEach((inc) => {
      if (inc && inc.id) collectKeys(inc.id);
    });
    const cleanLateIncidents = [];

    // Filter out penalty adjustments from financial adjustments & collect keys
    const cleanAdjustments = (state.adjustments || []).filter((a) => {
      if (!a) return false;
      const idStr = String(a.id || '');
      const isPenaltyAdj =
        a.type === 'penalty' ||
        a.type === 'deduction' ||
        idStr.startsWith('adj_pen_') ||
        idStr.startsWith('adj_disc_') ||
        idStr.startsWith('adj-inv-shortage') ||
        (a.reason && (a.reason.includes('جزاء') || a.reason.includes('مخالفة') || a.reason.includes('تأخير') || a.reason.includes('عجز الجرد')));

      if (isPenaltyAdj) {
        collectKeys(idStr);
        if (a.requestId) collectKeys(a.requestId);
        return false;
      }
      return true;
    });

    // Clear disciplinary records & decisions
    (state.disciplinaryRecords || []).forEach((dr) => {
      if (dr && dr.id) collectKeys(dr.id);
    });
    (state.disciplinaryDecisions || []).forEach((dd) => {
      if (dd && dd.id) collectKeys(dd.id);
    });

    const updatedDeleted = Array.from(allDeletedKeys);
    const updatedState = {
      ...state,
      requests: cleanRequests,
      lateIncidents: cleanLateIncidents,
      adjustments: cleanAdjustments,
      disciplinaryRecords: [],
      disciplinaryDecisions: [],
      _penaltiesClearedAt: new Date().toISOString(),
      _deletedIds: updatedDeleted
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.('✅ تم مسح سجل الجزاءات والمخالفات والقرارات بنجاح وتصفير السجل');
  };

  // 🛡️ إسقاط الجزاءات الإدارية وعجز الجرد فقط مع الاحتفاظ التام بجميع جزاءات وتأخيرات البصمة
  const handleClearAdminAndShortageOnly = async () => {
    if (!canModifyOrExempt || !isAdmin) {
      showToast?.('🚫 مسح الجزاءات مقتصر حصرياً على الإدارة العليا المصرح لها.');
      return;
    }
    const isConfirmed = await showConfirm({
      title: '⚖️ إسقاط الجزاءات الإدارية وعجز الجرد',
      message: 'هل أنت متأكد من رغبتك في إزالة كافة الجزاءات الإدارية، الخصومات التأديبية، واستقطاعات عجز الجرد من جميع الموظفين؟ (سيتم الاحتفاظ بكافة جزاءات التأخير اللائحية وحركات الحضور كما هي دون أي مساس).',
      confirmText: 'نعم، إزالة الجزاءات الإدارية وعجز الجرد',
      cancelText: 'تراجع وإلغاء',
      type: 'warning',
      icon: '⚖️'
    });
    if (!isConfirmed) return;

    const allDeletedKeys = new Set((state._deletedIds || []).map(String));
    const collectKeys = (rawKey) => {
      if (!rawKey) return;
      const s = String(rawKey);
      const raw = s.replace(/^(req_|late_inc_|adj_|adj-inv-shortage-|disc_|obj_inc_|obj_adj_|obj_req_)/, '');
      [s, raw, `req_${raw}`, `adj_${raw}`, `adj_pen_${raw}`, `adj_disc_${raw}`, `disc_${raw}`].forEach((k) => {
        if (k) allDeletedKeys.add(k);
      });
    };

    // Filter out ONLY disciplinary & shortage requests, PRESERVE all lateness/attendance requests
    const cleanRequests = (state.requests || []).map((r) => {
      if (!r) return r;
      const t = r.type;
      const st = r.subType;
      const idStr = String(r.id || '');

      const isLateOrAttendance = (
        idStr.startsWith('req_late_inc_') ||
        idStr.startsWith('req_late_') ||
        idStr.startsWith('late_inc_') ||
        idStr.startsWith('req_early_') ||
        t === 'lateness' ||
        t === 'late_penalty' ||
        t === 'early_exit' ||
        st === 'lateness' ||
        st === 'early_exit' ||
        r.source === 'late_penalty_engine' ||
        r.source === 'system_lateness' ||
        (typeof r.ruleTitle === 'string' && r.ruleTitle.includes('تأخير')) ||
        (typeof r.reason === 'string' && (r.reason.includes('تأخر الموظف') || r.reason.includes('جزاء تأخير')))
      );
      if (isLateOrAttendance) return r; // Keep intact!

      const isTarget =
        t === 'disciplinary_penalty' ||
        st === 'disciplinary_penalty' ||
        t === 'shortage' ||
        idStr.startsWith('disc_') ||
        (t === 'penalty' && st !== 'lateness') ||
        (t === 'deduction' && !r.reason?.includes('سلفة') && !r.isLoan) ||
        (r.reason && (r.reason.includes('عجز') || r.reason.includes('جرد') || r.reason.includes('تأديبي')));

      if (isTarget) {
        collectKeys(idStr);
        return {
          ...r,
          status: 'cancelled',
          isCancelled: true,
          clearedAt: new Date().toISOString()
        };
      }
      return r;
    });

    // Filter out penalty & shortage adjustments, preserve loans, meds, bonuses, lateness
    const cleanAdjustments = (state.adjustments || []).filter((a) => {
      if (!a) return false;
      const aId = String(a.id || '');
      const isLoanOrMeds = a.isLoan || a.loanId || a.type === 'loan' || a.type === 'loan_installment' || a.type === 'meds' ||
        (a.reason && (a.reason.includes('سلفة') || a.reason.includes('أدوية') || a.reason.includes('قسط')));
      if (isLoanOrMeds) return true;
      if (a.type === 'bonus' || a.type === 'مكافأة') return true;

      const isLateness = aId.startsWith('adj_late_') || a.source === 'late_penalty_engine' || (a.reason && a.reason.includes('تأخير'));
      if (isLateness) return true;

      const isPenaltyAdj =
        a.type === 'penalty' ||
        a.type === 'deduction' ||
        a.type === 'shortage' ||
        a.type === 'خصم' ||
        aId.startsWith('adj_pen_') ||
        aId.startsWith('adj_disc_') ||
        aId.startsWith('adj-inv-shortage') ||
        (a.reason && (a.reason.includes('جزاء') || a.reason.includes('مخالفة') || a.reason.includes('عجز') || a.reason.includes('جرد')));

      if (isPenaltyAdj) {
        collectKeys(aId);
        if (a.requestId) collectKeys(a.requestId);
        return false;
      }
      return true;
    });

    const updatedDeleted = Array.from(allDeletedKeys);
    const updatedState = {
      ...state,
      requests: cleanRequests,
      adjustments: cleanAdjustments,
      disciplinaryRecords: [],
      disciplinaryDecisions: [],
      _deletedIds: updatedDeleted
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.('✅ تم مسح جميع الجزاءات الإدارية واستقطاعات عجز الجرد بنجاح مع الاحتفاظ بكافة جزاءات التأخير اللائحية.');
  };

  // Delete a single penalty record permanently
  const handleDeleteSinglePenaltyRecord = async (record) => {
    if (!record || !record.id) return;
    if (!canModifyOrExempt || !isAdmin) {
      showToast?.('🚫 حذف سجلات الجزاءات مقتصر حصرياً على الإدارة العليا المصرح لها.');
      return;
    }
    const isConfirmed = await showConfirm({
      title: '🗑️ حذف سجل الجزاء نهائياً',
      message: `هل أنت متأكد من حذف هذا الجزاء نهائياً للموظف (${record.employeeName || 'الموظف'}) بمبلغ (${record.amount || 0} ج.م)؟ سيتم حذفه من السجلات ومسير الرواتب نهائياً.`,
      confirmText: 'نعم، حذف نهائياً',
      cancelText: 'إلغاء',
      type: 'danger',
      icon: '🗑️'
    });
    if (!isConfirmed) return;

    const allDeletedKeys = new Set((state._deletedIds || []).map(String));
    const collectKeys = (rawKey) => {
      if (!rawKey) return;
      const s = String(rawKey);
      const raw = s.replace(/^(req_|late_inc_|adj_|adj-inv-shortage-|disc_|obj_inc_|obj_adj_|obj_req_)/, '');
      [s, raw, `req_${raw}`, `adj_${raw}`, `late_inc_${raw}`, `disc_${raw}`, `obj_inc_${raw}`].forEach((k) => {
        if (k) allDeletedKeys.add(k);
      });
    };

    collectKeys(record.id);
    if (record.requestId) collectKeys(record.requestId);

    const cleanRequests = (state.requests || []).filter((r) => {
      if (!r) return false;
      const idStr = String(r.id);
      if (allDeletedKeys.has(idStr) || (record.id && idStr === String(record.id))) return false;
      return true;
    });

    const cleanLateIncidents = (state.lateIncidents || []).filter((inc) => {
      if (!inc) return false;
      const idStr = String(inc.id);
      if (allDeletedKeys.has(idStr) || (record.id && idStr === String(record.id))) return false;
      return true;
    });

    const cleanAdjustments = (state.adjustments || []).filter((a) => {
      if (!a) return false;
      const idStr = String(a.id);
      if (allDeletedKeys.has(idStr) || (record.id && idStr === String(record.id))) return false;
      return true;
    });

    const updatedDeleted = Array.from(allDeletedKeys);
    const updatedState = {
      ...state,
      requests: cleanRequests,
      lateIncidents: cleanLateIncidents,
      adjustments: cleanAdjustments,
      _deletedIds: updatedDeleted
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);
    showToast?.('✅ تم حذف سجل الجزاء نهائياً');
  };

  // ── Clause / Section Management Handlers ──
  const handleAddBylawSection = () => {
    const nextNum = bylawsSections.length;
    const newSection = {
      id: `bylaw_${Date.now()}`,
      title: `البند رقم (${nextNum}): بند وسياسة جديدة`,
      category: 'general',
      points: ['اكتب نص الضابط أو السياسة التنظيمية هنا...']
    };
    const updated = [...bylawsSections, newSection];
    setBylawsSections(updated);
    setBylawsRawText(sectionsToBylawsText(updated));
  };

  const handleUpdateBylawSection = (secId, field, val) => {
    const updated = bylawsSections.map((s) => (s.id === secId ? { ...s, [field]: val } : s));
    setBylawsSections(updated);
    setBylawsRawText(sectionsToBylawsText(updated));
  };

  const handleMoveBylawSection = (idx, direction) => {
    if (direction === 'up' && idx === 0) return;
    if (direction === 'down' && idx === bylawsSections.length - 1) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    const updated = [...bylawsSections];
    const temp = updated[idx];
    updated[idx] = updated[targetIdx];
    updated[targetIdx] = temp;
    setBylawsSections(updated);
    setBylawsRawText(sectionsToBylawsText(updated));
  };

  const handleDeleteBylawSection = async (secId) => {
    const isConfirmed = await showConfirm({
      title: 'حذف بند من لائحة العمل',
      message: 'هل أنت متأكد من حذف هذا البند من لائحة العمل؟',
      confirmText: 'تأكيد الحذف',
      cancelText: 'إلغاء وتراجع',
      type: 'danger',
      icon: '📜'
    });
    if (isConfirmed) {
      const updated = bylawsSections.filter((s) => s.id !== secId);
      setBylawsSections(updated);
      setBylawsRawText(sectionsToBylawsText(updated));
    }
  };

  const handleAddPointToSection = (secId, initialText = '') => {
    const updated = bylawsSections.map((s) => {
      if (s.id === secId) {
        return {
          ...s,
          points: [...(s.points || []), initialText || 'ضابط أو تعليمات جديدة...']
        };
      }
      return s;
    });
    setBylawsSections(updated);
    setBylawsRawText(sectionsToBylawsText(updated));
  };

  const handleUpdatePoint = (secId, pIdx, val) => {
    const updated = bylawsSections.map((s) => {
      if (s.id === secId) {
        const newPoints = [...(s.points || [])];
        newPoints[pIdx] = val;
        return { ...s, points: newPoints };
      }
      return s;
    });
    setBylawsSections(updated);
    setBylawsRawText(sectionsToBylawsText(updated));
  };

  const handleTogglePointMarker = (secId, pIdx) => {
    const updated = bylawsSections.map((s) => {
      if (s.id === secId) {
        const newPoints = [...(s.points || [])];
        let p = String(newPoints[pIdx] || '').trim();
        if (p.startsWith('❌')) {
          p = '✔️ ' + p.replace(/^❌\s*/, '');
        } else if (p.startsWith('✔️')) {
          p = p.replace(/^✔️\s*/, '');
        } else {
          p = '❌ ' + p.replace(/^▪\s*/, '').replace(/^\-\s*/, '');
        }
        newPoints[pIdx] = p;
        return { ...s, points: newPoints };
      }
      return s;
    });
    setBylawsSections(updated);
    setBylawsRawText(sectionsToBylawsText(updated));
  };

  const handleDeletePoint = (secId, pIdx) => {
    const updated = bylawsSections.map((s) => {
      if (s.id === secId) {
        const newPoints = (s.points || []).filter((_, idx) => idx !== pIdx);
        return { ...s, points: newPoints };
      }
      return s;
    });
    setBylawsSections(updated);
    setBylawsRawText(sectionsToBylawsText(updated));
  };

  const handleRawTextChange = (text) => {
    setBylawsRawText(text);
    const parsed = parseBylawsIntoSections(text);
    setBylawsSections(parsed);
  };

  const handleSaveBylawsText = async () => {
    const performSaveText = async () => {
      const formattedText = sectionsToBylawsText(bylawsSections);
      const updatedState = {
        ...state,
        bylawsSections: bylawsSections,
        bylawsText: formattedText,
        bylawsUpdatedAt: new Date().toISOString()
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.('✅ تم حفظ وتحديث بنود وسياسات لائحة العمل الرسمية بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'حفظ وتحديث بنود لائحة العمل الرسمية',
        actionDetails: `عدد البنود المعتمدة: ${bylawsSections.length} بند`,
        onExecute: performSaveText
      });
    } else {
      await performSaveText();
    }
  };

  const handleResetDefaultBylawsText = async () => {
    const isConfirmed = await showConfirm({
      title: 'استعادة اللائحة النموذجية المعتمدة',
      message: 'هل ترغب في استعادة بنود اللائحة النموذجية المعتمدة للصيدلية (14 بنداً شاملاً لكافة السياسات)؟\nسيتم استبدال النصوص الحالية بالنصوص النموذجية.',
      confirmText: 'استعادة النموذج القياسي',
      cancelText: 'إلغاء وتراجع',
      type: 'warning',
      icon: '📋'
    });
    if (!isConfirmed) return;

    const performResetText = async () => {
      const defaultSections = DEFAULT_PHARMACY_BYLAWS_SECTIONS;
      const defaultText = sectionsToBylawsText(defaultSections);
      setBylawsSections(defaultSections);
      setBylawsRawText(defaultText);
      const updatedState = {
        ...state,
        bylawsSections: defaultSections,
        bylawsText: defaultText,
        bylawsUpdatedAt: new Date().toISOString()
      };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      showToast?.('🔄 تم استعادة بنود اللائحة النموذجية المعتمدة للصيدلية بنجاح');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockEditSystemPermissions',
        actionTitle: 'استعادة بنود اللائحة النموذجية',
        actionDetails: 'إعادة ضبط اللائحة للنموذج المعتمد',
        onExecute: performResetText
      });
    } else {
      await performResetText();
    }
  };

  const handleSubmitObjection = (e) => {
    e.preventDefault();
    if (!objectionTargetReq || !objectionReason.trim()) {
      showToast?.('يرجى كتابة أسباب ومبررات الاعتراض');
      return;
    }

    const penId = objectionTargetReq.id;
    const reasonText = objectionReason.trim();
    const objData = {
      status: 'pending',
      reason: reasonText,
      submittedAt: new Date().toISOString()
    };

    let updatedRequests = [...(state.requests || [])];
    let updatedLateIncidents = [...(state.lateIncidents || [])];
    let updatedAdjustments = [...(state.adjustments || [])];

    if (objectionTargetReq.sourceType === 'late_incident') {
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
    } else if (objectionTargetReq.sourceType === 'adjustment') {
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
            objection: objData
          };
        }
        return r;
      });
    }

    // Create a formal request entry for Higher Management
    const objReq = {
      id: `obj_req_${penId}_${Date.now()}`,
      penaltyId: penId,
      sourceType: objectionTargetReq.sourceType || 'late_incident',
      type: 'penalty_objection',
      typeLabel: 'تظلم على جزاء لائحى',
      employeeId: objectionTargetReq.employeeId,
      employeeCode: objectionTargetReq.employeeCode,
      employeeName: objectionTargetReq.employeeName,
      branchId: objectionTargetReq.branchId,
      branchName: objectionTargetReq.branchName,
      date: objectionTargetReq.date || new Date().toISOString().slice(0, 10),
      reason: reasonText,
      details: `تظلم على: ${objectionTargetReq.ruleTitle || objectionTargetReq.reason || 'جزاء تأديبي'} (${objectionTargetReq.penaltyAmount || objectionTargetReq.amount || 0} ج.م / ${objectionTargetReq.deductionMinutes || 0} دقيقة) — مبررات الموظف: ${reasonText}`,
      penaltyAmount: objectionTargetReq.penaltyAmount || objectionTargetReq.amount || 0,
      deductionMinutes: objectionTargetReq.deductionMinutes || 0,
      violationTitle: objectionTargetReq.ruleTitle || objectionTargetReq.reason || 'جزاء تأديبي',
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
      employeeId: objectionTargetReq.employeeId,
      title: `✋ تظلم جديد على جزاء (${objectionTargetReq.employeeName || 'موظف'})`,
      message: `تظلم على: ${objectionTargetReq.ruleTitle || objectionTargetReq.reason || 'جزاء تأديبي'} — السبب: ${reasonText}`,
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
    setObjectionTargetReq(null);
    setObjectionReason('');
    showToast?.('✅ تم إرسال اعتراضك إلى الإدارة العليا فوراً وجاري مراجعته');

    // Non-blocking background sync
    if (saveState) {
      saveState(updatedState).catch(err => console.error('Background save error on objection submit:', err));
    }

    try {
      notifyAdminOnNewRequest?.({
        state: updatedState,
        newRequest: objReq,
        empName: objectionTargetReq?.employeeName,
        branchName: objectionTargetReq?.branchName
      })?.catch?.(() => { });
    } catch { }
  };

  const handleAdminApproveObjection = async (reqId) => {
    if (!canModifyOrExempt || !isAdmin) {
      showToast?.('🚫 ليس لديك صلاحية البت في تظلمات أو استثناء الجزاءات.');
      return;
    }
    const performApproveObj = async () => {
      let empId = null;
      let ruleTitle = '';
      const cleanId = String(reqId).replace(/^(req_|obj_req_|obj_inc_|obj_adj_)/, '');
      const updatedRequests = (state.requests || []).map((r) => {
        const rIdStr = String(r.id);
        const isTarget =
          rIdStr === String(reqId) ||
          rIdStr === cleanId ||
          rIdStr === `req_${cleanId}` ||
          r.penaltyId === reqId ||
          r.penaltyId === cleanId;

        if (isTarget) {
          empId = r.employeeId;
          ruleTitle = r.ruleTitle || r.reason;
          const nowIso = new Date().toISOString();
          return {
            ...r,
            status: 'cancelled',
            isCancelled: true,
            waived: true,
            adminApproved: false,
            isReactivated: false,
            reactivatedAt: null,
            decisionRevision: nextDecisionRevision(r),
            decisionUpdatedAt: nowIso,
            updatedAt: nowIso,
            amount: 0,
            deductionMinutes: 0,
            cancelledAt: nowIso,
            waivedAt: nowIso,
            cancelledBy: 'الإدارة العليا',
            cancellationReason: 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
            objection: {
              ...(r.objection || {}),
              status: 'approved',
              resolvedAt: nowIso
            }
          };
        }
        return r;
      });

      const objDate = updatedRequests.find((r) => r && String(r.id) === String(reqId))?.date;
      const updatedLateIncidents = (state.lateIncidents || []).map((inc) => {
        const incIdStr = String(inc.id);
        const isTarget =
          incIdStr === String(reqId) ||
          incIdStr === cleanId ||
          incIdStr === `late_inc_${cleanId}`;

        if (isTarget) {
          if (!empId) empId = inc.employeeId;
          const nowIso = new Date().toISOString();
          return {
            ...inc,
            ...buildWaivedIncidentFields({
              reason: 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
              nowIso,
              revision: nextDecisionRevision(inc),
              waiverSource: 'admin_objection_approval',
              waiverLabel: '👔 إلغاء بقرار الإدارة (قبول تظلم)',
              actionLabel: 'سماح (تم قبول التظلم وإلغاء الخصم)',
              objection: {
                ...(inc.objection || {}),
                status: 'approved',
                resolvedAt: nowIso
              }
            })
          };
        }
        return inc;
      });

      const updatedShifts = (state.shifts || []).map((s) => {
        if (!s) return s;
        const isTargetShift =
          (empId && s.date === objDate && String(s.employeeId) === String(empId)) ||
          updatedLateIncidents.some((inc) => inc && (inc.id === cleanId || inc.id === `late_inc_${cleanId}`) && inc.shiftId && String(inc.shiftId) === String(s.id));
        if (isTargetShift) {
          return {
            ...s,
            ...buildWaivedShiftFields({
              reason: 'تم قبول تظلم الموظف وإلغاء الجزاء التأديبي',
              nowIso: new Date().toISOString(),
              revision: nextDecisionRevision(s),
              prevStatusLabel: s.statusLabel
            })
          };
        }
        return s;
      });

      // Automatically remove any corresponding deduction from adjustments
      const deletedIds = new Set((state._deletedIds || []).map(String));
      const updatedAdjustments = (state.adjustments || []).filter((a) => {
        const aIdStr = String(a.id);
        const matchById =
          aIdStr === String(reqId) ||
          aIdStr === cleanId ||
          aIdStr === `adj_${reqId}` ||
          aIdStr === `adj_${cleanId}` ||
          aIdStr === `adj_penalty_${reqId}` ||
          aIdStr === `adj_pen_${reqId}` ||
          aIdStr === `adj_disc_${reqId}` ||
          aIdStr === `adj_disc_${cleanId}` ||
          a.requestId === reqId ||
          a.requestId === cleanId;
        const matchByEmpRule = empId && String(a.employeeId) === String(empId) && (a.type === 'penalty' || a.type === 'deduction') && (a.reason === ruleTitle || a.details === ruleTitle);
        if (matchById || matchByEmpRule) {
          if (a.id) deletedIds.add(String(a.id));
          return false;
        }
        return true;
      });

      const updatedState = {
        ...state,
        requests: updatedRequests,
        lateIncidents: updatedLateIncidents,
        shifts: updatedShifts,
        adjustments: updatedAdjustments,
        _deletedIds: Array.from(deletedIds)
      };
      if (setState) setState(updatedState);
      if (saveState) {
        await saveState(updatedState, { entityType: 'requests', entityId: reqId, immediate: true, keepalive: true }, {
          requests: updatedRequests,
          lateIncidents: updatedLateIncidents,
          shifts: updatedShifts,
          adjustments: updatedAdjustments,
          _deletedIds: updatedState._deletedIds
        }, { immediate: true, keepalive: true });
      }

      showToast?.('✅ تم قبول الاعتراض وإلغاء الخصم والجزاء اللائحي تلقائياً');
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockDirectBonusDeduction',
        actionTitle: 'قبول اعتراض وإلغاء خصم جزاء لائحي',
        actionDetails: `معرف الطلب: ${reqId}`,
        onExecute: performApproveObj
      });
    } else {
      await performApproveObj();
    }
  };

  const handleAdminRejectObjection = async (reqId, reply = '') => {
    if (!canModifyOrExempt || !isAdmin) {
      showToast?.('🚫 ليس لديك صلاحية البت في تظلمات أو استثناء الجزاءات.');
      return;
    }
    const cleanId = String(reqId).replace(/^(req_|obj_req_|obj_inc_|obj_adj_)/, '');
    const nowIso = new Date().toISOString();
    const updatedRequests = (state.requests || []).map((r) => {
      const rIdStr = String(r.id);
      if (rIdStr === String(reqId) || rIdStr === cleanId || rIdStr === `req_${cleanId}` || r.penaltyId === reqId || r.penaltyId === cleanId) {
        return {
          ...r,
          updatedAt: nowIso,
          objection: {
            ...(r.objection || {}),
            status: 'rejected',
            adminReply: reply || 'تمت مراجعة ودراسة الاعتراض وتثبيت الجزاء المالي وفق اللائحة',
            resolvedAt: nowIso
          }
        };
      }
      return r;
    });

    const updatedLateIncidents = (state.lateIncidents || []).map((inc) => {
      const incIdStr = String(inc.id);
      if (incIdStr === String(reqId) || incIdStr === cleanId || incIdStr === `late_inc_${cleanId}`) {
        return {
          ...inc,
          status: 'approved',
          isCancelled: false,
          waived: false,
          updatedAt: nowIso,
          objection: {
            ...(inc.objection || {}),
            status: 'rejected',
            adminReply: reply || 'تمت مراجعة ودراسة الاعتراض وتثبيت الجزاء المالي وفق اللائحة',
            resolvedAt: nowIso
          }
        };
      }
      return inc;
    });

    const updatedState = { ...state, requests: updatedRequests, lateIncidents: updatedLateIncidents };
    if (setState) setState(updatedState);
    if (saveState) {
      await saveState(updatedState, { entityType: 'lateIncidents', entityId: reqId, immediate: true, keepalive: true }, {
        requests: updatedRequests,
        lateIncidents: updatedLateIncidents
      }, { immediate: true, keepalive: true });
    }

    setAdminRejectReplyReq(null);
    setAdminRejectReplyText('');
    showToast?.('تم تسجيل قرار الرفض على الاعتراض');
  };

  const [recordsSearch, setRecordsSearch] = useState('');
  const [recordsBranch, setRecordsBranch] = useState(currentBranchId ? String(currentBranchId) : '');
  const [recordsStatus, setRecordsStatus] = useState('all');
  const [recordsPeriodMode, setRecordsPeriodMode] = useState('all');
  const [recordsCycleMonth, setRecordsCycleMonth] = useState(monthPicker || new Date().toISOString().slice(0, 7));
  const [recordsCustomFrom, setRecordsCustomFrom] = useState(customFrom || '');
  const [recordsCustomTo, setRecordsCustomTo] = useState(customTo || '');

  const branches = (state.branches || []).filter((b) => b && b.id);

  const allPenalties = useMemo(() => {
    const list = [];
    const seenReqIds = new Set();
    const seenLateKeys = new Set();
    const deletedIdsSet = new Set((state._deletedIds || []).map(String));

    const isIdDeleted = (rawId, itemDate = null, createdAt = null, isExplicitApproved = false) => {
      if (isExplicitApproved) return false;
      if (!rawId) return false;
      const s = String(rawId);
      const raw = s.replace(/^(req_|late_inc_|adj_|adj-inv-shortage-|disc_|obj_inc_|obj_adj_|obj_req_)/, '');
      if (
        deletedIdsSet.has(s) ||
        deletedIdsSet.has(raw) ||
        deletedIdsSet.has(`req_${raw}`) ||
        deletedIdsSet.has(`adj_${raw}`) ||
        deletedIdsSet.has(`late_inc_${raw}`) ||
        deletedIdsSet.has(`disc_${raw}`) ||
        deletedIdsSet.has(`obj_inc_${raw}`)
      ) {
        return true;
      }
      if (state._penaltiesClearedAt) {
        const clearTime = new Date(state._penaltiesClearedAt).getTime();
        const recordTime = new Date(createdAt || itemDate || 0).getTime();
        if (!isNaN(recordTime) && !isNaN(clearTime) && recordTime <= clearTime) {
          return true;
        }
      }
      return false;
    };

    (state.requests || []).forEach((r) => {
      if (!r) return;
      if (
        r.type === 'penalty' ||
        r.type === 'early_exit' ||
        r.subType === 'lateness' ||
        (r.type === 'adjustment' && r.subType === 'penalty') ||
        r.type === 'disciplinary_penalty' ||
        r.subType === 'disciplinary_penalty' ||
        r.type === 'violation' ||
        r.ruleTitle
      ) {
        const idStr = String(r.id);
        const isExplicitApproved = (r.adminApproved === true || r.status === 'approved') && !r.isCancelled && (parseFloat(r.amount) > 0 || parseFloat(r.penaltyAmount) > 0);
        if (isIdDeleted(idStr, r.date, r.createdAt, isExplicitApproved)) return;

        const cleanId = idStr.replace(/^req_/, '');
        seenReqIds.add(idStr);
        seenReqIds.add(cleanId);
        seenReqIds.add(`req_${cleanId}`);
        seenReqIds.add(`late_inc_${cleanId.replace(/^late_inc_/, '')}`);
        seenReqIds.add(`req_late_inc_${cleanId.replace(/^late_inc_/, '')}`);

        const isLateReq = r.subType === 'lateness' || r.type === 'late_penalty' || idStr.startsWith('req_late_inc_');
        if (isLateReq && !isExplicitApproved && (isApprovedPermissionForDate(r.employeeId, r.date, state) || r.status === 'approved_permission_exempt')) {
          return;
        }
        if (isLateReq && r.employeeId && r.date) {
          const reqBranchKey = r.branchId ? `_${r.branchId}` : '';
          seenLateKeys.add(`${r.employeeId}_${r.date}${reqBranchKey}`);
        }

        const emp = employees.find((e) => e && String(e.id) === String(r.employeeId));
        const bObj = branches.find((b) => b && String(b.id) === String(r.branchId || emp?.branchId));

        let amount = parseFloat(r.amount) || 0;
        if (!amount && (r.impactType || r.impactVal || r.deductionDays || r.penaltyDays)) {
          if (r.impactType === 'deduction_days' || r.deductionDays || r.penaltyDays) {
            const dailyRate = r.dailyRate ? parseFloat(r.dailyRate) : getEmployeeDailyRate(emp, r.branchId);
            const days = parseFloat(r.impactVal || r.deductionDays || r.penaltyDays || 1);
            amount = Math.round(dailyRate * days * 100) / 100;
          } else if (r.impactType === 'fixed_amount') {
            amount = parseFloat(r.impactVal || r.deductionFixedAmount) || 0;
          }
        }

        let effectiveStatus = r.status || (r.adminApproved ? 'approved' : 'pending');
        let effectiveObjection = r.objection ? { ...r.objection } : null;

        // Check for approved objection in requests (exact ID match only)
        const isApprovedObjection =
          !isExplicitApproved && (
            r.objection?.status === 'approved' ||
            r.isCancelled ||
            r.status === 'cancelled' ||
            (state.requests || []).some(
              (req) =>
                (req.type === 'penalty_objection' || req.type === 'objection') &&
                (req.status === 'approved' || req.adminApproved) &&
                (req.penaltyId === r.id || req.id === `obj_inc_${r.id}` || req.id === `obj_req_${r.id}`)
            )
          );

        const isPendingObjection =
          !isApprovedObjection &&
          (r.objection?.status === 'pending' ||
            r.status === 'objection_pending' ||
            (state.requests || []).some(
              (req) =>
                (req.type === 'penalty_objection' || req.type === 'objection') &&
                req.status === 'pending' &&
                (req.penaltyId === r.id || req.id === `obj_inc_${r.id}` || req.id === `obj_req_${r.id}`)
            ));

        // matching incident check
        const matchingInc = isLateReq ? (state.lateIncidents || []).find(inc =>
          String(inc.id) === cleanId ||
          `req_${inc.id}` === idStr ||
          (String(inc.employeeId) === String(r.employeeId) && inc.date === r.date && (!r.branchId || String(inc.branchId) === String(r.branchId)))
        ) : null;

        if (matchingInc && !isExplicitApproved) {
          if (matchingInc.status === 'cancelled' || matchingInc.isCancelled || matchingInc.actionType === 'grace') {
            effectiveStatus = 'cancelled';
            amount = 0;
          } else if (matchingInc.penaltyAmount !== undefined && parseFloat(matchingInc.penaltyAmount) > 0) {
            amount = parseFloat(matchingInc.penaltyAmount);
          }
        }

        if (isApprovedObjection) {
          effectiveStatus = 'cancelled';
          amount = 0;
          effectiveObjection = { ...(effectiveObjection || {}), status: 'approved' };
        } else if (isPendingObjection) {
          effectiveObjection = { ...(effectiveObjection || {}), status: 'pending' };
        }

        list.push({
          id: r.id,
          employeeId: r.employeeId,
          employeeName: emp?.name || r.employeeName || 'موظف',
          employeeCode: emp?.code || r.employeeCode || '—',
          branchId: r.branchId || emp?.branchId,
          branchName: bObj?.name || 'الفرع الرئيسي',
          ruleTitle: r.ruleTitle || r.actionTitle || (r.subType === 'lateness' ? `تأخير عن الشيفت (${r.latenessMinutes || ''} د)` : r.reason) || 'مخالفة لائحية',
          category: r.categoryName || r.category || 'انضباط ولائحة',
          impactType: r.impactType || (r.impactVal ? 'deduction_days' : 'fixed_amount'),
          impactVal: r.impactVal || r.deductionDays || 0,
          amount: amount,
          date: r.date || (r.createdAt ? r.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
          createdAt: r.createdAt || new Date().toISOString(),
          reason: r.reason || r.ruleTitle || r.details || 'مخالفة لائحية',
          details: r.details || r.reason || 'مخالفة لائحية',
          status: effectiveStatus,
          adminApproved: r.adminApproved,
          objection: effectiveObjection,
          isCancelled: isApprovedObjection,
          sourceType: 'request'
        });
      }
    });

    (state.lateIncidents || []).forEach((inc) => {
      if (!inc) return;
      const isExplicitApprovedInc = (inc.adminApproved === true || inc.status === 'approved') && !inc.isCancelled && (parseFloat(inc.penaltyAmount) > 0 || inc.deductionMinutes > 0);
      if (isIdDeleted(inc.id, inc.date, inc.createdAt, isExplicitApprovedInc)) return;
      if (
        !isExplicitApprovedInc && (
          inc.status === 'cancelled' ||
          inc.isCancelled ||
          inc.objection?.status === 'approved' ||
          inc.status === 'approved_permission_exempt' ||
          inc.actionType === 'grace' ||
          ((inc.deductionMinutes || 0) <= 0 && (parseFloat(inc.penaltyAmount) || 0) <= 0) ||
          isApprovedPermissionForDate(inc.employeeId, inc.date, state)
        )
      ) return;
      const incIdStr = String(inc.id);
      const cleanIncId = incIdStr.replace(/^late_inc_/, '');
      const lateBranchKey = inc.branchId ? `_${inc.branchId}` : '';
      if (
        seenReqIds.has(incIdStr) ||
        seenReqIds.has(cleanIncId) ||
        seenReqIds.has(`req_${incIdStr}`) ||
        seenReqIds.has(`req_late_inc_${cleanIncId}`) ||
        (inc.employeeId && inc.date && seenLateKeys.has(`${inc.employeeId}_${inc.date}${lateBranchKey}`))
      ) {
        return;
      }
      seenReqIds.add(incIdStr);
      seenReqIds.add(`req_${incIdStr}`);
      if (inc.employeeId && inc.date) seenLateKeys.add(`${inc.employeeId}_${inc.date}${lateBranchKey}`);

      const emp = employees.find((e) => e && String(e.id) === String(inc.employeeId));
      const bObj = branches.find((b) => b && String(b.id) === String(inc.branchId || emp?.branchId));
      const dayAmt = computeLatenessFinancialAmount(inc.deductionMinutes || 0, emp, inc.branchId);
      const incAmount = dayAmt > 0 ? dayAmt : (parseFloat(inc.penaltyAmount) || 0);

      const isApprovedObjection =
        !isExplicitApprovedInc && (
          inc.objection?.status === 'approved' ||
          inc.isCancelled ||
          inc.status === 'cancelled' ||
          (state.requests || []).some(
            (req) =>
              (req.type === 'penalty_objection' || req.type === 'objection') &&
              (req.status === 'approved' || req.adminApproved) &&
              (req.penaltyId === inc.id || req.id === `obj_inc_${inc.id}` || req.id === `obj_req_${inc.id}`)
          )
        );

      if (isApprovedObjection) return;

      list.push({
        id: inc.id,
        employeeId: inc.employeeId,
        employeeName: emp?.name || inc.employeeName || 'موظف',
        employeeCode: emp?.code || inc.employeeCode || '—',
        branchId: inc.branchId || emp?.branchId,
        branchName: inc.branchName || bObj?.name || 'الفرع الرئيسي',
        ruleTitle: `⏱️ تأخير عن الشيفت (${inc.lateMinutes || 0} دقيقة) - ${inc.tierName || 'اللائحة'}`,
        category: 'تأخيرات الحضور والورديات',
        impactType: 'deduction_minutes',
        impactVal: inc.deductionMinutes || 0,
        amount: incAmount,
        date: inc.date || (inc.createdAt ? inc.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
        createdAt: inc.createdAt || inc.date,
        reason: `حضور ${inc.actualPunchInTime || '—'} بدلاً من ${inc.scheduledStartTime || '—'} (تأخير ${inc.lateMinutes || 0} دقيقة)`,
        details: inc.actionLabel || `خصم ${inc.deductionMinutes || 0} دقيقة`,
        status: inc.status === 'overridden' ? 'overridden' : (inc.status || 'approved'),
        adminApproved: true,
        objection: inc.objection || null,
        sourceType: 'late_incident'
      });
    });

    (state.adjustments || []).forEach((a) => {
      if (!a) return;
      if (isIdDeleted(a.id, a.date, a.createdAt)) return;
      const isLinkedToReq = Array.from(seenReqIds).some(
        (reqId) => a.id === `adj_pen_${reqId}` || a.id === `adj_disc_${reqId}` || a.id === reqId || a.id === `adj_${reqId}` || a.requestId === reqId
      );
      if (!isLinkedToReq && (a.type === 'deduction' || a.type === 'penalty')) {
        const emp = employees.find((e) => e && String(e.id) === String(a.employeeId));
        const bObj = branches.find((b) => b && String(b.id) === String(a.branchId || emp?.branchId));

        list.push({
          id: a.id,
          employeeId: a.employeeId,
          employeeName: emp?.name || a.employeeName || 'موظف',
          employeeCode: emp?.code || a.employeeCode || '—',
          branchId: a.branchId || emp?.branchId,
          branchName: bObj?.name || 'الفرع الرئيسي',
          ruleTitle: a.reason || a.description || 'خصم مالي مباشر',
          category: 'ماليات وخصومات',
          impactType: 'fixed_amount',
          impactVal: parseFloat(a.amount) || 0,
          amount: parseFloat(a.amount) || 0,
          date: a.date || (a.createdAt ? a.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
          createdAt: a.createdAt || new Date().toISOString(),
          reason: a.reason || a.description || 'خصم مباشر',
          details: a.description || a.reason || 'خصم مباشر',
          status: 'approved',
          adminApproved: true,
          objection: null,
          sourceType: 'adjustment'
        });
      }
    });

    return list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [state.requests, state.adjustments, state.lateIncidents, state._deletedIds, state._penaltiesClearedAt, employees, branches]);

  const filteredPenalties = useMemo(() => {
    const targetBranchStr = currentBranchId ? String(currentBranchId) : null;

    return allPenalties.filter((p) => {
      if (!p) return false;
      if (currentEmpId && String(p.employeeId) !== String(currentEmpId)) return false;

      if (targetBranchStr) {
        const emp = employees.find((e) => e && String(e.id) === String(p.employeeId));
        const isEmpInBranch = emp && (
          String(emp.branchId) === targetBranchStr ||
          (emp.branchesDetails && emp.branchesDetails.some((bd) => String(bd.branchId) === targetBranchStr))
        );
        const isDirectBranch = p.branchId && String(p.branchId) === targetBranchStr;
        if (!isEmpInBranch && !isDirectBranch) return false;
      } else if (recordsBranch && String(p.branchId) !== String(recordsBranch)) {
        return false;
      }

      if (recordsStatus !== 'all') {
        if (recordsStatus === 'objection') {
          if (!p.objection) return false;
        } else if (recordsStatus === 'approved') {
          if (p.status !== 'approved' && !p.adminApproved) return false;
        } else if (recordsStatus === 'pending') {
          if (p.status !== 'pending' && p.status !== 'pending_admin') return false;
        } else if (recordsStatus === 'rejected') {
          if (p.status !== 'rejected') return false;
        }
      }

      if (recordsSearch.trim()) {
        const q = recordsSearch.trim().toLowerCase();
        const matchName = (p.employeeName || '').toLowerCase().includes(q);
        const matchCode = (p.employeeCode || '').toLowerCase().includes(q);
        const matchBranch = (p.branchName || '').toLowerCase().includes(q);
        const matchRule = (p.ruleTitle || '').toLowerCase().includes(q);
        const matchReason = (p.reason || '').toLowerCase().includes(q);
        if (!matchName && !matchCode && !matchBranch && !matchRule && !matchReason) return false;
      }
      if (recordsPeriodMode === 'current') {
        if (filterFn) {
          if (!filterFn(p.date)) return false;
        } else if (monthPicker) {
          const cRange = getCycleDateRange(monthPicker, state.orgSettings);
          if (cRange && cRange.startDate && cRange.endDate) {
            if (p.date < cRange.startDate || p.date > cRange.endDate) return false;
          } else if (!p.date.startsWith(monthPicker)) return false;
        }
      } else if (recordsPeriodMode === 'cycle') {
        const cRange = getCycleDateRange(recordsCycleMonth, state.orgSettings);
        if (cRange && cRange.startDate && cRange.endDate) {
          if (p.date < cRange.startDate || p.date > cRange.endDate) return false;
        } else if (!p.date.startsWith(recordsCycleMonth)) return false;
      } else if (recordsPeriodMode === 'custom') {
        if (recordsCustomFrom && p.date < recordsCustomFrom) return false;
        if (recordsCustomTo && p.date > recordsCustomTo) return false;
      }
      return true;
    });
  }, [allPenalties, currentEmpId, recordsBranch, recordsStatus, recordsSearch, recordsPeriodMode, recordsCycleMonth, recordsCustomFrom, recordsCustomTo, filterFn, monthPicker]);

  const totalFilteredDeduction = filteredPenalties
    .filter((p) => p.status === 'approved' || p.adminApproved)
    .reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);

  const pendingCount = filteredPenalties.filter((p) => p.status === 'pending' || p.status === 'pending_admin').length;
  const approvedCount = filteredPenalties.filter((p) => p.status === 'approved' || p.adminApproved).length;

  return (
    <div className="bylaws-card" style={{ fontFamily: "'Tajawal', sans-serif" }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--text)' }}>
            📜 لائحة العمل والجزاءات التأديبية
          </h2>
          <p style={{ margin: '4px 0 0 0', color: 'var(--muted)', fontSize: '14px' }}>
            نظام عداد تكرار المخالفات المستقل، سياسات العمل الرسمية، وسجل القرارات والخصومات
          </p>
        </div>

        {/* Interactive Tabs Switcher Bar */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', background: 'var(--surface-muted)', padding: '4px', borderRadius: '12px', border: '1px solid var(--border)' }}>
          <button
            type="button"
            onClick={() => setActiveTab('text')}
            style={{
              padding: '7px 14px',
              borderRadius: '8px',
              border: 'none',
              fontSize: '13px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              background: activeTab === 'text' ? '#0f766e' : 'transparent',
              color: activeTab === 'text' ? '#ffffff' : 'var(--text)',
              boxShadow: activeTab === 'text' ? '0 2px 6px rgba(15,118,110,0.25)' : 'none',
              transition: 'all 0.15s ease'
            }}
          >
            <span>📖</span> نصوص وسياسات اللائحة ({bylawsSections.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('disciplinary_penalties')}
            style={{
              padding: '7px 14px',
              borderRadius: '8px',
              border: 'none',
              fontSize: '13px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              background: activeTab === 'disciplinary_penalties' ? '#dc2626' : 'transparent',
              color: activeTab === 'disciplinary_penalties' ? '#ffffff' : 'var(--text)',
              boxShadow: activeTab === 'disciplinary_penalties' ? '0 2px 6px rgba(220,38,38,0.25)' : 'none',
              transition: 'all 0.15s ease'
            }}
          >
            <span>⚖️</span> لائحة الجزاءات والمخالفات
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('records')}
            style={{
              padding: '7px 14px',
              borderRadius: '8px',
              border: 'none',
              fontSize: '13px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              background: activeTab === 'records' ? '#2563eb' : 'transparent',
              color: activeTab === 'records' ? '#ffffff' : 'var(--text)',
              boxShadow: activeTab === 'records' ? '0 2px 6px rgba(37,99,235,0.25)' : 'none',
              transition: 'all 0.15s ease'
            }}
          >
            <span>📋</span> سجل القرارات والخصومات {filteredPenalties.length > 0 && `(${filteredPenalties.length})`}
          </button>

          {isManagerOrAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('late_penalties')}
              style={{
                padding: '7px 14px',
                borderRadius: '8px',
                border: 'none',
                fontSize: '13px',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: activeTab === 'late_penalties' ? '#16a34a' : 'transparent',
                color: activeTab === 'late_penalties' ? '#ffffff' : 'var(--text)',
                boxShadow: activeTab === 'late_penalties' ? '0 2px 6px rgba(22,163,74,0.25)' : 'none',
                transition: 'all 0.15s ease'
              }}
            >
              <span>⏱️</span> جزاءات التأخير
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Disciplinary Penalties & Violation Counter Module */}
      {activeTab === 'disciplinary_penalties' && (
        <DisciplinaryPenaltiesTab
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          userRole={userRole}
          currentEmpId={currentEmpId}
          currentBranch={currentBranch}
          currentBranchId={currentBranchId || currentBranch?.id}
          branchEmployees={branchEmployees}
          filterFn={filterFn}
          monthPicker={monthPicker}
          customFrom={customFrom}
          customTo={customTo}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}

      {/* Tab 2: Bylaws Official Structured Clauses & Policies */}
      {activeTab === 'text' && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '22px', borderRadius: '16px', boxShadow: '0 2px 10px rgba(0,0,0,0.03)' }}>
          {/* Section Header & Toolbar */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', flexWrap: 'wrap', gap: '12px', borderBottom: '1.5px solid var(--border)', paddingBottom: '14px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <h3 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--primary-dark)', fontSize: '17px', fontWeight: 800 }}>
                  📜 نصوص وسياسات لائحة العمل الرسمية للصيدلية
                </h3>
                <span style={{ background: '#f0fdf4', color: '#166534', border: '1px solid #86efac', padding: '3px 10px', borderRadius: '99px', fontSize: '11.5px', fontWeight: 'bold' }}>
                  {bylawsSections.length} بند وسياسة معتمدة
                </span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--muted)' }}>
                صياغة وتنظيم بنود وسياسات وضوابط ومحظورات العمل الرسمية التي تُستدعى تلقائياً في عقود الموظفين
              </p>
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              {isAdmin && (
                <>
                  <div style={{ display: 'inline-flex', background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: '8px', padding: '3px' }}>
                    <button
                      type="button"
                      onClick={() => setBylawsViewMode('structured')}
                      style={{
                        padding: '5px 12px',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '12px',
                        fontWeight: 'bold',
                        cursor: 'pointer',
                        background: bylawsViewMode === 'structured' ? '#0f766e' : 'transparent',
                        color: bylawsViewMode === 'structured' ? '#fff' : 'var(--text)'
                      }}
                    >
                      🗂️ بنود تفاعلية
                    </button>
                    <button
                      type="button"
                      onClick={() => setBylawsViewMode('raw_text')}
                      style={{
                        padding: '5px 12px',
                        borderRadius: '6px',
                        border: 'none',
                        fontSize: '12px',
                        fontWeight: 'bold',
                        cursor: 'pointer',
                        background: bylawsViewMode === 'raw_text' ? '#0f766e' : 'transparent',
                        color: bylawsViewMode === 'raw_text' ? '#fff' : 'var(--text)'
                      }}
                    >
                      📝 محرر النص
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={handleResetDefaultBylawsText}
                    style={{ fontSize: '12px', color: 'var(--muted)', padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--border)' }}
                    title="استعادة بنود اللائحة النموذجية المعتمدة للصيدلية (14 بنداً)"
                  >
                    🔄 استعادة النموذجية
                  </button>

                  <button
                    type="button"
                    className="btn btn-start"
                    onClick={handleSaveBylawsText}
                    style={{ background: '#0f766e', color: '#fff', fontWeight: 'bold', fontSize: '13px', padding: '7px 16px', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    💾 حفظ وتحديث اللائحة
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Admin: Structured Builder Mode */}
          {isAdmin && bylawsViewMode === 'structured' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ background: '#f8fafc', border: '1px dashed #cbd5e1', padding: '10px 14px', borderRadius: '10px', fontSize: '12.5px', color: '#475569', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <span>💡 يمكنك تعديل عناوين البنود، وإضافة أو حذف الضوابط والنقاط، والتبديل بين نقطة عادية (▪) أو تحذير وحظر (❌) أو التزام (✔️).</span>
                <button
                  type="button"
                  onClick={handleAddBylawSection}
                  style={{ background: '#0f766e', color: '#fff', border: 'none', padding: '5px 12px', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  ➕ إضافة بند جديد
                </button>
              </div>

              {bylawsSections.map((sec, sIdx) => {
                const isPreamble = sec.category === 'preamble' || sec.title?.includes('مقدمة') || sec.title?.includes('تمهيد');

                return (
                  <div
                    key={sec.id || `sec_${sIdx}`}
                    style={{
                      background: isPreamble ? '#f0fdfa' : '#ffffff',
                      border: `1.5px solid ${isPreamble ? '#99f6e4' : '#e2e8f0'}`,
                      borderRadius: '12px',
                      padding: '16px 18px',
                      boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    {/* Clause Header Bar */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 320px' }}>
                        <span style={{
                          background: isPreamble ? '#ccfbf1' : '#f1f5f9',
                          color: isPreamble ? '#0f766e' : '#334155',
                          fontWeight: 800,
                          fontSize: '11.5px',
                          padding: '3px 8px',
                          borderRadius: '6px',
                          border: `1px solid ${isPreamble ? '#99f6e4' : '#cbd5e1'}`,
                          whiteSpace: 'nowrap'
                        }}>
                          {isPreamble ? 'مقدمة' : `البند ${sIdx}`}
                        </span>

                        <input
                          type="text"
                          value={sec.title}
                          onChange={(e) => handleUpdateBylawSection(sec.id, 'title', e.target.value)}
                          placeholder="عنوان البند (مثال: أولاً: الانضباط العام ومواعيد العمل)"
                          style={{
                            flex: 1,
                            fontWeight: 800,
                            fontSize: '14px',
                            color: '#0f766e',
                            fontFamily: 'Cairo',
                            padding: '6px 10px',
                            borderRadius: '8px',
                            border: '1px solid #cbd5e1',
                            background: '#ffffff'
                          }}
                        />
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <button
                          type="button"
                          onClick={() => handleMoveBylawSection(sIdx, 'up')}
                          disabled={sIdx === 0}
                          title="تحريك لأعلى"
                          style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '4px 8px', cursor: sIdx === 0 ? 'not-allowed' : 'pointer', opacity: sIdx === 0 ? 0.4 : 1, fontSize: '11px' }}
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveBylawSection(sIdx, 'down')}
                          disabled={sIdx === bylawsSections.length - 1}
                          title="تحريك لأسفل"
                          style={{ background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '4px 8px', cursor: sIdx === bylawsSections.length - 1 ? 'not-allowed' : 'pointer', opacity: sIdx === bylawsSections.length - 1 ? 0.4 : 1, fontSize: '11px' }}
                        >
                          ▼
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBylawSection(sec.id)}
                          title="حذف هذا البند"
                          style={{ background: '#fee2e2', color: '#dc2626', border: '1px solid #fca5a5', borderRadius: '6px', padding: '4px 8px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold' }}
                        >
                          🗑️ حذف
                        </button>
                      </div>
                    </div>

                    {/* Points / Policy Items */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '10px' }}>
                      {(sec.points || []).map((point, pIdx) => {
                        const pointStr = String(point || '');
                        const isWarning = pointStr.startsWith('❌');
                        const isObligation = pointStr.startsWith('✔️');

                        return (
                          <div
                            key={pIdx}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                              background: isWarning ? '#fef2f2' : isObligation ? '#f0fdf4' : '#f8fafc',
                              border: `1px solid ${isWarning ? '#fecaca' : isObligation ? '#bbf7d0' : '#e2e8f0'}`,
                              borderRadius: '8px',
                              padding: '5px 8px'
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => handleTogglePointMarker(sec.id, pIdx)}
                              title="انقر لتغيير الرمز (▪ عادي / ❌ حظر ومحظورات / ✔️ التزام وقاعدة)"
                              style={{
                                background: isWarning ? '#fee2e2' : isObligation ? '#dcfce7' : '#e2e8f0',
                                border: 'none',
                                borderRadius: '4px',
                                padding: '3px 6px',
                                cursor: 'pointer',
                                fontSize: '12px'
                              }}
                            >
                              {isWarning ? '❌' : isObligation ? '✔️' : '▪'}
                            </button>

                            <input
                              type="text"
                              value={pointStr.replace(/^❌\s*/, '').replace(/^✔️\s*/, '').replace(/^▪\s*/, '').replace(/^\-\s*/, '')}
                              onChange={(e) => {
                                const prefix = isWarning ? '❌ ' : isObligation ? '✔️ ' : '';
                                handleUpdatePoint(sec.id, pIdx, prefix + e.target.value);
                              }}
                              style={{
                                flex: 1,
                                border: 'none',
                                background: 'transparent',
                                fontSize: '13px',
                                fontFamily: 'Tajawal, sans-serif',
                                color: isWarning ? '#991b1b' : isObligation ? '#166534' : '#1e293b',
                                outline: 'none'
                              }}
                            />

                            <button
                              type="button"
                              onClick={() => handleDeletePoint(sec.id, pIdx)}
                              title="حذف هذه النقطة"
                              style={{
                                background: 'transparent',
                                border: 'none',
                                color: '#94a3b8',
                                cursor: 'pointer',
                                fontSize: '13px',
                                padding: '2px 6px'
                              }}
                            >
                              ✕
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {/* Add Point Form inside this section */}
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginTop: '6px' }}>
                      <input
                        type="text"
                        placeholder="✍️ اكتب ضابطاً أو حظراً جديداً واضغط Enter أو زر الإضافة..."
                        id={`input_new_point_${sec.id}`}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && e.target.value.trim()) {
                            handleAddPointToSection(sec.id, e.target.value.trim());
                            e.target.value = '';
                          }
                        }}
                        style={{
                          flex: 1,
                          padding: '6px 12px',
                          borderRadius: '6px',
                          border: '1px dashed #cbd5e1',
                          fontSize: '12px',
                          background: '#fff'
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const inputEl = document.getElementById(`input_new_point_${sec.id}`);
                          if (inputEl && inputEl.value.trim()) {
                            handleAddPointToSection(sec.id, inputEl.value.trim());
                            inputEl.value = '';
                          } else {
                            handleAddPointToSection(sec.id);
                          }
                        }}
                        style={{
                          background: '#f1f5f9',
                          border: '1px solid #cbd5e1',
                          borderRadius: '6px',
                          padding: '6px 12px',
                          fontSize: '11.5px',
                          fontWeight: 'bold',
                          cursor: 'pointer',
                          color: '#334155'
                        }}
                      >
                        ➕ إضافة نقطة
                      </button>
                    </div>
                  </div>
                );
              })}

              {/* Add New Section Big Button */}
              <button
                type="button"
                onClick={handleAddBylawSection}
                style={{
                  padding: '14px',
                  borderRadius: '12px',
                  border: '2px dashed #0f766e',
                  background: '#f0fdfa',
                  color: '#0f766e',
                  fontWeight: 800,
                  fontSize: '14px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  transition: 'all 0.15s ease'
                }}
              >
                <span>➕</span> إضافة بند وسياسة تنظيمية جديدة للائحة العمل
              </button>
            </div>
          )}

          {/* Admin: Raw Text Mode with Instant Live Sync */}
          {isAdmin && bylawsViewMode === 'raw_text' && (
            <div>
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', padding: '10px 14px', borderRadius: '10px', fontSize: '12.5px', color: '#92400e', marginBottom: '12px' }}>
                ℹ️ <strong>ملاحظة المزامنة الذكية:</strong> أي تعديل تجريه على النص أدناه يتم تحليله وتقسيمه تلقائياً إلى بنود وضوابط منظمة داخل عقود الموظفين والطباعة.
              </div>
              <textarea
                value={bylawsRawText}
                onChange={(e) => handleRawTextChange(e.target.value)}
                rows={16}
                style={{
                  width: '100%',
                  padding: '14px',
                  borderRadius: '10px',
                  border: '1px solid var(--border)',
                  fontFamily: 'Tajawal, monospace, sans-serif',
                  fontSize: '13.5px',
                  lineHeight: '1.8',
                  background: 'var(--surface-muted)',
                  resize: 'vertical'
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px', gap: '10px' }}>
                <button className="btn btn-start" onClick={handleSaveBylawsText} style={{ background: '#0f766e', color: '#fff', fontWeight: 'bold' }}>
                  💾 حفظ وتحديث نصوص اللائحة
                </button>
              </div>
            </div>
          )}

          {/* Read-Only Clean Cards for Employees / Non-Admins */}
          {!isAdmin && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '12px' }}>
              {bylawsSections.map((sec, idx) => {
                const isPreamble = sec.category === 'preamble' || sec.title?.includes('مقدمة');
                return (
                  <div
                    key={sec.id || idx}
                    style={{
                      background: isPreamble ? '#f0fdfa' : '#f8fafc',
                      border: `1px solid ${isPreamble ? '#99f6e4' : '#e2e8f0'}`,
                      borderRadius: '10px',
                      padding: '14px',
                      fontSize: '12.5px'
                    }}
                  >
                    <div style={{ fontWeight: 800, color: '#0f766e', marginBottom: '8px', borderBottom: '1px dashed #cbd5e1', paddingBottom: '4px', fontSize: '13.5px' }}>
                      {sec.title}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', color: '#334155', lineHeight: 1.5 }}>
                      {(sec.points || []).map((p, pIdx) => {
                        const pStr = String(p || '');
                        const isWarning = pStr.startsWith('❌');
                        const isObligation = pStr.startsWith('✔️');
                        return (
                          <div key={pIdx} style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                            <span style={{ fontSize: '11px', marginTop: '2px', color: isWarning ? '#dc2626' : isObligation ? '#16a34a' : '#0f766e' }}>
                              {isWarning ? '❌' : isObligation ? '✔️' : '▪'}
                            </span>
                            <span style={{ color: isWarning ? '#991b1b' : isObligation ? '#166534' : '#334155' }}>
                              {pStr.replace(/^❌\s*/, '').replace(/^✔️\s*/, '').replace(/^▪\s*/, '').replace(/^\-\s*/, '')}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Applied Penalty Records */}
      {activeTab === 'records' && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', padding: '20px', borderRadius: '14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--primary-dark)' }}>
                📋 سجل الجزاءات والمخالفات اللائحية الموثقة
              </h3>
              <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--muted)' }}>
                استعراض كافة الخصومات والجزاءات لجميع الموظفين بالفروع مع إمكانية التصفية المباشرة
              </p>
            </div>
            {isAdmin && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{
                    borderColor: '#0284c7',
                    color: '#0369a1',
                    fontWeight: 'bold',
                    fontSize: '13px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 16px',
                    borderRadius: '8px',
                    background: '#f0f9ff',
                    boxShadow: '0 1px 3px rgba(2,132,199,0.08)'
                  }}
                  onClick={handleClearAdminAndShortageOnly}
                  title="إسقاط جميع الجزاءات والاستقطاعات الإدارية وعجز الجرد مع الاحتفاظ الكامل بجزاءات التأخير اللائحية"
                >
                  <span>⚖️</span> إسقاط الجزاءات الإدارية وعجز الجرد (مع الحفاظ على التأخيرات)
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{
                    borderColor: '#ef4444',
                    color: '#dc2626',
                    fontWeight: 'bold',
                    fontSize: '13px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 16px',
                    borderRadius: '8px',
                    background: '#ffffff',
                    boxShadow: '0 1px 3px rgba(220,38,38,0.08)'
                  }}
                  onClick={handleClearAllPenaltiesLog}
                  title="مسح سجل الجزاءات والمخالفات والقرارات والبدء من جديد"
                >
                  <span>🗑️</span> مسح السجل والبدء من جديد
                </button>
              </div>
            )}
          </div>

          {/* Metric Summary Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '20px' }}>
            <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', padding: '12px 16px', borderRadius: '10px' }}>
              <span style={{ fontSize: '12px', color: '#64748b' }}>إجمالي الجزاءات بالسجل</span>
              <h4 style={{ margin: '4px 0 0', fontSize: '20px', color: '#1e293b' }}>{filteredPenalties.length} مخالفة</h4>
            </div>
            <div style={{ background: '#f0fdf4', border: '1px solid #86efac', padding: '12px 16px', borderRadius: '10px' }}>
              <span style={{ fontSize: '12px', color: '#166534' }}>مطبقة ومخصومة بالراتب</span>
              <h4 style={{ margin: '4px 0 0', fontSize: '20px', color: '#15803d' }}>{approvedCount} معتمدة</h4>
            </div>
            <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', padding: '12px 16px', borderRadius: '10px' }}>
              <span style={{ fontSize: '12px', color: '#991b1b' }}>بانتظار قرار الإدارة</span>
              <h4 style={{ margin: '4px 0 0', fontSize: '20px', color: '#dc2626' }}>{pendingCount} معلقة</h4>
            </div>
            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', padding: '12px 16px', borderRadius: '10px' }}>
              <span style={{ fontSize: '12px', color: '#92400e' }}>إجمالي مبالغ الخصومات</span>
              <h4 style={{ margin: '4px 0 0', fontSize: '20px', color: '#b45309' }}>{totalFilteredDeduction.toFixed(2)} ج.م</h4>
            </div>
          </div>

          {/* Advanced Filter Bar */}
          <div style={{ background: 'var(--surface-muted)', border: '1px solid var(--border)', padding: '14px 16px', borderRadius: '12px', marginBottom: '20px', display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
            <div style={{ flex: '1 1 200px' }}>
              <input
                type="text"
                placeholder="🔍 بحث بالاسم، الكود، نوع الجزاء..."
                value={recordsSearch}
                onChange={(e) => setRecordsSearch(e.target.value)}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
              />
            </div>

            {!currentEmpId && (
              <div>
                <select value={recordsBranch} onChange={(e) => setRecordsBranch(e.target.value)} style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}>
                  <option value="">🏢 جميع الفروع</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name} ({b.branchCode})</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <select value={recordsStatus} onChange={(e) => setRecordsStatus(e.target.value)} style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}>
                <option value="all">📋 جميع الحالات</option>
                <option value="approved">🟢 المعتمدة والمخصومة</option>
                <option value="pending">⏳ المعلقة بانتظار الإدارة</option>
                <option value="rejected">🔴 المرفوعة المرفوضة</option>
                <option value="objection">✋ بها اعتراضات موظفين</option>
              </select>
            </div>

            <div>
              <select value={recordsPeriodMode} onChange={(e) => setRecordsPeriodMode(e.target.value)} style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', fontWeight: 'bold' }}>
                <option value="all">📅 كل الفترات (شامل)</option>
                <option value="current">📅 حسب دورة النظام الحالية</option>
                <option value="cycle">🗓️ دورة شهر محددة</option>
                <option value="custom">📆 فترة مخصصة (من - إلى)</option>
              </select>
            </div>

            {recordsPeriodMode === 'cycle' && (
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  type="month"
                  value={recordsCycleMonth}
                  onChange={(e) => setRecordsCycleMonth(e.target.value)}
                  style={{ padding: '6px 10px', borderRadius: '8px', border: '1.5px solid #0f766e', fontSize: '13px', fontWeight: 'bold' }}
                />
              </div>
            )}

            {recordsPeriodMode === 'custom' && (
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <input
                  type="date"
                  value={recordsCustomFrom}
                  onChange={(e) => setRecordsCustomFrom(e.target.value)}
                  style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12.5px' }}
                />
                <span>إلى</span>
                <input
                  type="date"
                  value={recordsCustomTo}
                  onChange={(e) => setRecordsCustomTo(e.target.value)}
                  style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--border)', fontSize: '12.5px' }}
                />
              </div>
            )}
          </div>

          {/* Records Table */}
          {isMobileScreen ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {filteredPenalties.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '24px', color: 'var(--muted)', background: 'var(--surface-muted)', borderRadius: '12px', border: '1px solid var(--border)' }}>
                  لا توجد جزاءات أو خصومات مسجلة في هذا النطاق.
                </div>
              ) : (
                filteredPenalties.map((p) => {
                  const isApproved = p.status === 'approved' || p.adminApproved;
                  const isRejected = p.status === 'rejected';
                  const isCancelled = p.status === 'cancelled';
                  const hasObjection = Boolean(p.objection);
                  const objStatus = p.objection?.status;

                  return (
                    <div
                      key={p.id}
                      style={{
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                        borderRadius: '14px',
                        padding: '14px 16px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '10px',
                        boxShadow: '0 2px 5px rgba(0,0,0,0.03)'
                      }}
                    >
                      {/* Card Header: Employee + Date + Amount */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '8px' }}>
                        <div>
                          <strong style={{ fontSize: '14px', color: 'var(--text)' }}>{p.employeeName}</strong>
                          <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block' }}>
                            كود: {p.employeeCode} {p.branchName ? `| فرع: ${p.branchName}` : ''}
                          </span>
                        </div>
                        <div style={{ textAlign: 'left' }}>
                          <span style={{
                            display: 'inline-block',
                            padding: '3px 8px',
                            borderRadius: '6px',
                            background: p.amount > 0 ? 'rgba(220,38,38,0.1)' : 'var(--surface-muted)',
                            color: p.amount > 0 ? '#dc2626' : 'var(--muted)',
                            fontWeight: 800,
                            fontSize: '13px'
                          }}>
                            {p.amount > 0 ? `${p.amount} ج.م` : 'بدون خصم'}
                          </span>
                          <span style={{ display: 'block', fontSize: '11px', color: 'var(--muted)', marginTop: '2px' }}>📅 {p.date}</span>
                        </div>
                      </div>

                      {/* Rule details */}
                      <div style={{ background: 'var(--surface-muted)', padding: '10px 12px', borderRadius: '10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                          <span className="badge badge-primary" style={{ fontSize: '11px' }}>{p.category}</span>
                          <strong style={{ fontSize: '12.5px', color: 'var(--primary-dark)' }}>{p.ruleTitle}</strong>
                        </div>
                        <div style={{ fontSize: '12.5px', color: 'var(--text)' }}>{p.reason}</div>
                        {p.details && p.details !== p.reason && (
                          <div style={{ fontSize: '11.5px', color: 'var(--muted)', marginTop: '4px' }}>{p.details}</div>
                        )}
                      </div>

                      {/* Status & Actions Footer */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', paddingTop: '2px' }}>
                        <div>
                          {isCancelled ? (
                            <span className="badge badge-danger" style={{ fontSize: '11px' }}>ملغي ومسترد</span>
                          ) : isRejected ? (
                            <span className="badge badge-danger" style={{ fontSize: '11px' }}>مرفوض</span>
                          ) : isApproved ? (
                            <span className="badge badge-success" style={{ fontSize: '11px' }}>معتمد ومخصوم</span>
                          ) : (
                            <span className="badge badge-warning" style={{ fontSize: '11px' }}>معلق بانتظار الإدارة</span>
                          )}
                        </div>

                        <div>
                          {isAdmin ? (
                            hasObjection && objStatus === 'pending' ? (
                              <div style={{ display: 'flex', gap: '4px' }}>
                                <button
                                  className="btn btn-start"
                                  style={{ fontSize: '11px', padding: '3px 8px', background: '#16a34a' }}
                                  onClick={() => handleAdminApproveObjection(p.id)}
                                >
                                  قبول وإلغاء
                                </button>
                                <button
                                  className="btn btn-ghost"
                                  style={{ fontSize: '11px', padding: '3px 8px', color: '#dc2626' }}
                                  onClick={() => { setAdminRejectReplyReq(p); setAdminRejectReplyText(''); }}
                                >
                                  رفض
                                </button>
                              </div>
                            ) : hasObjection && objStatus === 'approved' ? (
                              <span className="badge badge-success" style={{ fontSize: '11px' }}>✅ قُبل الاعتراض</span>
                            ) : hasObjection && objStatus === 'rejected' ? (
                              <span className="badge badge-danger" style={{ fontSize: '11px' }}>❌ رُفض الاعتراض</span>
                            ) : null
                          ) : userRole === 'employee' ? (
                            hasObjection ? (
                              <span className={`badge ${objStatus === 'approved' ? 'badge-success' : objStatus === 'rejected' ? 'badge-danger' : 'badge-warning'}`} style={{ fontSize: '11px' }}>
                                {objStatus === 'approved' ? 'تم قبول الاعتراض' : objStatus === 'rejected' ? 'تم رفض الاعتراض' : 'الاعتراض قيد المراجعة'}
                              </span>
                            ) : !isCancelled ? (
                              <button
                                className="btn btn-outline"
                                style={{ color: '#dc2626', borderColor: '#dc2626', fontSize: '11px', padding: '3px 8px' }}
                                onClick={() => { setObjectionTargetReq(p); setObjectionReason(''); }}
                              >
                                ✋ تقديم اعتراض
                              </button>
                            ) : null
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="table-responsive" style={{ border: '1px solid var(--border)', borderRadius: '12px', overflow: 'hidden', background: '#ffffff', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
              <table className="bylaws-table" style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'right' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid var(--border)' }}>
                    <th style={{ padding: '12px 10px', width: '95px', color: '#475569', fontSize: '13px' }}>التاريخ</th>
                    <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>الموظف</th>
                    <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>الفرع</th>
                    <th style={{ padding: '12px 10px', width: '120px', color: '#475569', fontSize: '13px' }}>المقدار المالي</th>
                    <th style={{ padding: '12px 10px', color: '#475569', fontSize: '13px' }}>البيان والسبب</th>
                    <th style={{ padding: '12px 10px', width: '135px', color: '#475569', fontSize: '13px' }}>الحالة</th>
                    <th style={{ padding: '12px 10px', width: '160px', textAlign: 'center', color: '#475569', fontSize: '13px' }}>معاينة وإجراءات</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPenalties.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', padding: '36px', color: 'var(--muted)', fontSize: '14px' }}>
                        ✨ لا توجد جزاءات أو خصومات مسجلة في هذا النطاق.
                      </td>
                    </tr>
                  ) : (
                    filteredPenalties.map((p) => {
                      const isApproved = p.status === 'approved' || p.adminApproved;
                      const isRejected = p.status === 'rejected';
                      const isCancelled = p.status === 'cancelled';
                      const isGrace = p.amount === 0 || p.actionType === 'grace' || (p.ruleTitle && p.ruleTitle.includes('سماح')) || (p.category && p.category.includes('سماح'));
                      const hasObjection = Boolean(p.objection);
                      const objStatus = p.objection?.status;

                      return (
                        <tr key={p.id} style={{ borderBottom: '1px solid var(--border)', transition: 'background 0.15s ease' }}>
                          <td style={{ padding: '10px', fontWeight: 600, fontSize: '12.5px', color: '#334155' }}>
                            {p.date}
                          </td>
                          <td style={{ padding: '10px' }}>
                            <strong style={{ fontSize: '13.5px', color: 'var(--text)' }}>{p.employeeName}</strong>
                            <span style={{ display: 'block', fontSize: '11px', color: 'var(--muted)', marginTop: '2px' }}>
                              كود: {p.employeeCode}
                            </span>
                          </td>
                          <td style={{ padding: '10px', fontSize: '12.5px', color: '#475569' }}>
                            {p.branchName}
                          </td>
                          <td style={{ padding: '10px' }}>
                            {p.amount > 0 ? (
                              <span style={{
                                display: 'inline-block',
                                padding: '3px 8px',
                                borderRadius: '6px',
                                background: '#fee2e2',
                                color: '#dc2626',
                                fontWeight: 800,
                                fontSize: '12.5px'
                              }}>
                                {p.amount} ج.م
                              </span>
                            ) : (
                              <span style={{
                                display: 'inline-block',
                                padding: '3px 8px',
                                borderRadius: '6px',
                                background: '#f0fdf4',
                                color: '#166534',
                                fontWeight: 600,
                                fontSize: '11.5px'
                              }}>
                                بدون خصم
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '10px', fontSize: '12.5px' }}>
                            <div style={{ fontWeight: 600, color: 'var(--text)' }}>{p.reason}</div>
                            {p.details && p.details !== p.reason && (
                              <span
                                style={{
                                  display: 'block',
                                  marginTop: '2px',
                                  fontSize: '11px',
                                  color: 'var(--muted)',
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  maxWidth: '260px'
                                }}
                                title={p.details}
                              >
                                {p.details}
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '10px' }}>
                            {isCancelled ? (
                              <span className="badge badge-danger" style={{ fontSize: '11px' }}>ملغي ومسترد</span>
                            ) : isRejected ? (
                              <span className="badge badge-danger" style={{ fontSize: '11px' }}>مرفوض</span>
                            ) : isApproved ? (
                              isGrace ? (
                                <span className="badge" style={{ background: 'rgba(16,185,129,0.15)', color: '#047857', border: '1px solid rgba(16,185,129,0.3)', padding: '3px 7px', borderRadius: '6px', fontSize: '11px', fontWeight: 700 }}>
                                  سماح
                                </span>
                              ) : (
                                <span className="badge badge-success" style={{ fontSize: '11px' }}>معتمد ومخصوم</span>
                              )
                            ) : (
                              <span className="badge badge-warning" style={{ fontSize: '11px' }}>معلق بانتظار الإدارة</span>
                            )}
                          </td>
                          <td style={{ padding: '10px', textAlign: 'center' }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="btn btn-ghost"
                                style={{ padding: '3px 8px', fontSize: '11.5px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                                onClick={() => setInspectedPenaltyRecord(p)}
                                title="معاينة تفاصيل المخالفة"
                              >
                                🔍 تفاصيل
                              </button>

                              {isAdmin && (
                                <button
                                  type="button"
                                  className="btn btn-ghost"
                                  style={{ padding: '3px 8px', fontSize: '11.5px', background: '#fef2f2', border: '1px solid #fecaca', color: '#dc2626', borderRadius: '6px' }}
                                  onClick={() => handleDeleteSinglePenaltyRecord(p)}
                                  title="حذف هذا السجل نهائياً ومنع عودته"
                                >
                                  🗑️ حذف
                                </button>
                              )}

                              {isAdmin ? (
                                hasObjection && objStatus === 'pending' ? (
                                  <div style={{ display: 'flex', gap: '3px' }}>
                                    <button
                                      type="button"
                                      className="btn btn-start"
                                      style={{ fontSize: '10.5px', padding: '2px 6px', background: '#16a34a' }}
                                      onClick={() => handleAdminApproveObjection(p.id)}
                                      title="قبول الاعتراض وإلغاء الجزاء"
                                    >
                                      قبول
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-ghost"
                                      style={{ fontSize: '10.5px', padding: '2px 6px', color: '#dc2626', border: '1px solid #fca5a5' }}
                                      onClick={() => { setAdminRejectReplyReq(p); setAdminRejectReplyText(''); }}
                                      title="رفض الاعتراض"
                                    >
                                      رفض
                                    </button>
                                  </div>
                                ) : hasObjection && objStatus === 'approved' ? (
                                  <span className="badge badge-success" style={{ fontSize: '10.5px' }}>✅ قُبل</span>
                                ) : hasObjection && objStatus === 'rejected' ? (
                                  <span className="badge badge-danger" style={{ fontSize: '10.5px' }}>❌ رُفض</span>
                                ) : null
                              ) : userRole === 'employee' ? (
                                hasObjection ? (
                                  <span className={`badge ${objStatus === 'approved' ? 'badge-success' : objStatus === 'rejected' ? 'badge-danger' : 'badge-warning'}`} style={{ fontSize: '10.5px' }}>
                                    {objStatus === 'approved' ? 'قُبل الاعتراض' : objStatus === 'rejected' ? 'رُفض الاعتراض' : 'قيد المراجعة'}
                                  </span>
                                ) : !isCancelled ? (
                                  <button
                                    type="button"
                                    className="btn btn-outline"
                                    style={{ color: '#dc2626', borderColor: '#dc2626', fontSize: '10.5px', padding: '2px 6px' }}
                                    onClick={() => { setObjectionTargetReq(p); setObjectionReason(''); }}
                                  >
                                    ✋ تظلم
                                  </button>
                                ) : null
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Late Penalties Module */}
      {activeTab === 'late_penalties' && (
        <LatePenaltyPolicyModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          userRole={userRole}
          currentEmpId={currentEmpId}
          currentBranchId={userRole === 'branch' ? currentBranchId : null}
          filterFn={filterFn}
          monthPicker={monthPicker}
          customFrom={customFrom}
          customTo={customTo}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}

      {/* Modal: Employee Submit Objection */}
      {objectionTargetReq && (
        <div className="modal-backdrop" onClick={() => setObjectionTargetReq(null)}>
          <div className="modal-card" style={{ maxWidth: '750px', width: '96%', padding: '28px' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontFamily: 'Cairo', margin: 0, color: '#dc2626' }}>
                ✋ تقديم اعتراض للإدارة العليا على الجزاء اللائحي
              </h3>
              <button className="btn btn-ghost" onClick={() => setObjectionTargetReq(null)}>✕ إغلاق</button>
            </div>

            <div style={{ background: 'var(--surface-muted)', border: '1px solid var(--border)', borderRadius: '10px', padding: '14px', marginBottom: '16px', fontSize: '13.5px', lineHeight: '1.7' }}>
              <div><strong>بند المخالفة:</strong> {objectionTargetReq.ruleTitle || 'جزاء لائحي'}</div>
              <div><strong>البيان والسبب:</strong> {objectionTargetReq.reason || objectionTargetReq.details}</div>
              <div><strong>تاريخ المخالفة:</strong> {new Date(objectionTargetReq.createdAt).toLocaleDateString('ar-EG')}</div>
            </div>

            <form onSubmit={handleSubmitObjection}>
              <div className="field" style={{ marginBottom: '20px' }}>
                <label style={{ fontWeight: '700', marginBottom: '8px', display: 'block' }}>
                  أسباب ومبررات الاعتراض على هذا الجزاء بالتفصيل:
                </label>
                <textarea
                  value={objectionReason}
                  onChange={(e) => setObjectionReason(e.target.value)}
                  placeholder="يرجى كتابة أسباب الاعتراض والمبررات أو الظروف التي حالت دون الالتزام..."
                  rows={4}
                  required
                  style={{ width: '100%', padding: '12px', borderRadius: '10px', border: '1px solid var(--border)', fontSize: '13.5px', fontFamily: 'inherit' }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setObjectionTargetReq(null)}>إلغاء</button>
                <button type="submit" className="btn btn-start" style={{ background: '#dc2626' }}>
                  📤 إرسال الاعتراض للإدارة العليا
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Admin Reject Objection with Note */}
      {adminRejectReplyReq && (
        <div className="modal-backdrop" onClick={() => setAdminRejectReplyReq(null)}>
          <div className="modal-card" style={{ maxWidth: '650px', width: '96%', padding: '24px' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontFamily: 'Cairo', margin: '0 0 16px', color: '#dc2626' }}>
              ❌ رفض الاعتراض وتثبيت الجزاء
            </h3>

            <div style={{ background: '#fef3c7', border: '1px solid #fde68a', borderRadius: '8px', padding: '12px', marginBottom: '16px', fontSize: '13px' }}>
              <strong>اعتراض الموظف:</strong> "{adminRejectReplyReq.objection?.reason}"
            </div>

            <div className="field" style={{ marginBottom: '20px' }}>
              <label style={{ fontWeight: '700', marginBottom: '8px', display: 'block' }}>سبب رفض الاعتراض وملاحظات الإدارة العليا:</label>
              <textarea
                value={adminRejectReplyText}
                onChange={(e) => setAdminRejectReplyText(e.target.value)}
                placeholder="مثال: تمت دراسة المبررات ورؤي عدم كفايتها وتثبيت الجزاء المالي وفق لائحة العمل..."
                rows={3}
                style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
              />
            </div>

            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-ghost" onClick={() => setAdminRejectReplyReq(null)}>إلغاء</button>
              <button
                type="button"
                className="btn btn-start"
                style={{ background: '#dc2626' }}
                onClick={() => handleAdminRejectObjection(adminRejectReplyReq.id, adminRejectReplyText)}
              >
                تأكيد الرفض وتثبيت الجزاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: View Full Penalty Record Details */}
      {inspectedPenaltyRecord && (
        <div className="modal-backdrop" onClick={() => setInspectedPenaltyRecord(null)}>
          <div className="modal-card" style={{ maxWidth: '640px', width: '95%', padding: '24px' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '12px', marginBottom: '16px' }}>
              <h3 style={{ fontFamily: 'Cairo', margin: 0, color: 'var(--primary-dark)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>🔍</span> تفاصيل المخالفة والجزاء اللائحي
              </h3>
              <button type="button" className="btn btn-ghost" onClick={() => setInspectedPenaltyRecord(null)} style={{ fontSize: '16px', padding: '4px 8px' }}>✕</button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', background: 'var(--surface-muted)', padding: '14px', borderRadius: '10px', marginBottom: '16px', fontSize: '13px' }}>
              <div><span style={{ color: 'var(--muted)' }}>الموظف: </span><strong>{inspectedPenaltyRecord.employeeName}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>الكود: </span><strong>{inspectedPenaltyRecord.employeeCode || '—'}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>الفرع: </span><strong>{inspectedPenaltyRecord.branchName || 'الفرع الرئيسي'}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>التاريخ: </span><strong>{inspectedPenaltyRecord.date}</strong></div>
              <div><span style={{ color: 'var(--muted)' }}>فئة الجزاء: </span><span className="badge badge-primary">{inspectedPenaltyRecord.category || 'انضباط ولائحة'}</span></div>
              <div>
                <span style={{ color: 'var(--muted)' }}>المقدار المالي: </span>
                <strong style={{ color: inspectedPenaltyRecord.amount > 0 ? '#dc2626' : '#15803d' }}>
                  {inspectedPenaltyRecord.amount > 0 ? `${inspectedPenaltyRecord.amount} ج.م` : 'بدون خصم (سماح)'}
                </strong>
              </div>
            </div>

            <div style={{ marginBottom: '14px' }}>
              <div style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--muted)', marginBottom: '4px' }}>بند اللائحة والواقعة:</div>
              <div style={{ padding: '10px 12px', background: '#ffffff', border: '1px solid var(--border)', borderRadius: '8px', fontSize: '13.5px', fontWeight: 600, color: 'var(--primary-dark)' }}>
                {inspectedPenaltyRecord.ruleTitle || inspectedPenaltyRecord.reason || 'مخالفة لائحية'}
              </div>
            </div>

            {inspectedPenaltyRecord.details && (
              <div style={{ marginBottom: '14px' }}>
                <div style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--muted)', marginBottom: '4px' }}>البيان والتفاصيل الإضافية:</div>
                <div style={{ padding: '10px 12px', background: '#ffffff', border: '1px solid var(--border)', borderRadius: '8px', fontSize: '13px', lineHeight: '1.6', color: 'var(--text)' }}>
                  {inspectedPenaltyRecord.details}
                </div>
              </div>
            )}

            {inspectedPenaltyRecord.objection && (
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '12px', marginBottom: '14px' }}>
                <div style={{ fontWeight: 'bold', color: '#b45309', fontSize: '13px', marginBottom: '4px' }}>✋ بيانات تظلم الموظف:</div>
                <div style={{ fontSize: '12.5px', color: '#78350f' }}>"{inspectedPenaltyRecord.objection.reason}"</div>
                <div style={{ marginTop: '6px', fontSize: '11.5px', color: '#92400e' }}>
                  الحالة: <strong>{inspectedPenaltyRecord.objection.status === 'approved' ? 'مقبول وتم إلغاء الجزاء' : inspectedPenaltyRecord.objection.status === 'rejected' ? 'مرفوض' : 'قيد المراجعة'}</strong>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '16px' }}>
              <button type="button" className="btn btn-ghost" onClick={() => setInspectedPenaltyRecord(null)}>
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
