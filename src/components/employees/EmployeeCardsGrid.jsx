import React, { useState, useMemo, useEffect } from 'react';
import { fmt, getRealTodayStr, getEmpDisplayName, isEmployeeActive } from '../../utils/formatters';
import { getJobsList } from '../../utils/jobsHelper';
import { getActivePayrollMonth, getCycleDateRange } from '../../utils/periodEngine';
import { useUI } from '../../context/UIContext';
import EmployeeTerminationModal from './EmployeeTerminationModal';
import EmployeeComprehensiveDossierModal from './EmployeeComprehensiveDossierModal';
import EmployeeSalaryDetailsModal from './EmployeeSalaryDetailsModal';
import SalaryIncreasesHub from './SalaryIncreasesHub';
import EmployeeCredentialsModal from './EmployeeCredentialsModal';
import { getActiveSecondment, formatSecondmentPeriodText } from '../../utils/secondmentEngine';

// ⚡ مؤقت مركزي موحد للورديات النشطة (Single Heartbeat Ticker instead of 30+ setIntervals)
const shiftHeartbeatSubscribers = new Set();
let sharedShiftHeartbeatTimer = null;

function subscribeToShiftHeartbeat(cb) {
  shiftHeartbeatSubscribers.add(cb);
  if (!sharedShiftHeartbeatTimer && shiftHeartbeatSubscribers.size > 0) {
    sharedShiftHeartbeatTimer = setInterval(() => {
      shiftHeartbeatSubscribers.forEach((fn) => {
        try {
          fn();
        } catch {}
      });
    }, 1000);
  }
  return () => {
    shiftHeartbeatSubscribers.delete(cb);
    if (shiftHeartbeatSubscribers.size === 0 && sharedShiftHeartbeatTimer) {
      clearInterval(sharedShiftHeartbeatTimer);
      sharedShiftHeartbeatTimer = null;
    }
  };
}

const LiveShiftElapsedBadge = React.memo(function LiveShiftElapsedBadge({ empId, active, isEmpSuspended, getActiveElapsedStr, getActiveBreakStr }) {
  const [elapsed, setElapsed] = useState(() => (active && getActiveElapsedStr ? getActiveElapsedStr(empId) : '—'));
  const [breakStr, setBreakStr] = useState(() => (active && getActiveBreakStr ? getActiveBreakStr(empId) : null));

  useEffect(() => {
    if (!active) return;
    if (getActiveElapsedStr) setElapsed(getActiveElapsedStr(empId));
    if (getActiveBreakStr) setBreakStr(getActiveBreakStr(empId));
    return subscribeToShiftHeartbeat(() => {
      if (getActiveElapsedStr) setElapsed(getActiveElapsedStr(empId));
      if (getActiveBreakStr) setBreakStr(getActiveBreakStr(empId));
    });
  }, [active, empId, getActiveElapsedStr, getActiveBreakStr]);

  if (isEmpSuspended) {
    return (
      <div>
        <div style={{ fontWeight: 'bold', fontSize: '15px', color: '#be123c' }}>
          البصمة والحساب موقوفان
        </div>
        <div style={{ fontSize: '12.5px', color: '#9f1239' }}>
          ممنوع من تسجيل الحضور لحين انتهاء التحقيق
        </div>
      </div>
    );
  }

  if (!active) {
    return (
      <div>
        <div style={{ fontWeight: 'bold', fontSize: '15px', color: 'var(--text)' }}>
          لا توجد وردية نشطة الآن
        </div>
        <div style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
          تتم البصمة من بوابة الحضور / الكشك
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ fontWeight: 'bold', fontSize: '15px', color: 'var(--text)' }}>
        {elapsed}
      </div>
      <div style={{ fontSize: '12.5px', color: 'var(--muted)' }}>
        {active.isPaused ? (
          <span style={{ color: 'var(--accent)', fontWeight: 'bold' }}>
            موقفة مؤقتاً (بريك: {breakStr})
          </span>
        ) : (
          `جارية منذ ${active.timeIn}${breakStr ? ` · (بريك: ${breakStr})` : ''}`
        )}
      </div>
    </div>
  );
});

export default function EmployeeCardsGrid({
  state,
  setState,
  saveState,
  showToast,
  monthPicker,
  filterFn,
  computeEmpSummary,
  openEmpCard,
  openEditEmpModal,
  handleDeleteEmp,
  getActiveElapsedStr,
  getActiveBreakStr,
  pauseShift,
  resumeShift,
  stopShift,
  importEmployeesFromExcel,
  exportEmployeesToExcel,
  openAddEmpModal,
  openEmpPhonesModal,
  onTerminateEmployee,
  onReinstateEmployee,
  executeWithOwnerGuard
}) {
  const ui = useUI();
  const [activeMainTab, setActiveMainTab] = useState('active'); // 'active' | 'resigned'
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('all');

  const handleOpenEmpPhones = () => {
    if (typeof openEmpPhonesModal === 'function') {
      openEmpPhonesModal();
    } else if (ui?.openEmpPhonesModal) {
      ui.openEmpPhonesModal();
    } else if (ui?.setIsEmpPhonesModalOpen) {
      ui.setIsEmpPhonesModalOpen(true);
    }
  };

  // Modals state
  const [selectedSalaryEmp, setSelectedSalaryEmp] = useState(null);
  const [terminationModalEmp, setTerminationModalEmp] = useState(null);
  const [dossierModalEmp, setDossierModalEmp] = useState(null);
  const [dossierInitialTab, setDossierInitialTab] = useState('summary');
  const [rehireModalEmp, setRehireModalEmp] = useState(null);
  const [rehireDate, setRehireDate] = useState(getRealTodayStr());
  const [rehireBranchId, setRehireBranchId] = useState('');
  const [rehireHourlyRate, setRehireHourlyRate] = useState('');
  const [rehireNotes, setRehireNotes] = useState('');
  const [isRehiring, setIsRehiring] = useState(false);
  const [previewPhotoEmp, setPreviewPhotoEmp] = useState(null);
  const [showSalaryIncreasesHub, setShowSalaryIncreasesHub] = useState(false);
  const [showCredentialsModal, setShowCredentialsModal] = useState(false);
  const [stoppingEmpIds, setStoppingEmpIds] = useState(new Set());

  const openRehireModal = (emp) => {
    if (!emp) return;
    setRehireModalEmp(emp);
    setRehireBranchId(emp.branchId || (emp.branchesDetails?.[0]?.branchId) || 'main');
    setRehireHourlyRate(emp.salary || emp.hourlyRate || (emp.branchesDetails?.[0]?.salary) || '');
    setRehireDate(getRealTodayStr());
    setRehireNotes('');
  };

  const handleStopShift = async (empId) => {
    if (stoppingEmpIds.has(empId)) return;
    setStoppingEmpIds(prev => new Set([...prev, empId]));
    try {
      if (typeof stopShift === 'function') {
        await stopShift(empId);
      }
    } catch (e) {
      console.error('Error stopping shift:', e);
    } finally {
      setStoppingEmpIds(prev => {
        const next = new Set(prev);
        next.delete(empId);
        return next;
      });
    }
  };
  // Branch Cards Collapse/Expand state (Default is collapsed as requested by user)
  const [expandedBranches, setExpandedBranches] = useState({});

  const toggleBranchCollapse = (bKey) => {
    React.startTransition(() => {
      setExpandedBranches((prev) => {
        const current = prev[bKey] !== undefined ? prev[bKey] : false;
        return {
          ...prev,
          [bKey]: !current
        };
      });
    });
  };

  const branches = state.branches || [];
  const employees = state.employees || [];
  const empRequests = state.resignationRequests || [];

  // ⚡ فهرسة سريعة للورديات الحية لمنع المسح الخطي داخل حلقة الموظفين
  const activeShiftsLookupMap = useMemo(() => {
    const map = new Map();
    const raw = state.activeShifts || {};
    Object.entries(raw).forEach(([key, shift]) => {
      if (!shift) return;
      if (key) map.set(String(key), shift);
      if (shift.employeeId) map.set(String(shift.employeeId), shift);
      if (shift.employeeCode) map.set(String(shift.employeeCode), shift);
    });
    return map;
  }, [state.activeShifts]);

  const empRequestsMap = useMemo(() => {
    const map = new Map();
    (state.resignationRequests || []).forEach((r) => {
      if (!r) return;
      const ids = [
        String(r.employeeId || '').trim(),
        String(r.code || '').trim(),
        String(r.username || '').trim()
      ].filter(Boolean);
      ids.forEach((id) => {
        if (!map.has(id)) map.set(id, []);
        map.get(id).push(r);
      });
    });
    for (const list of map.values()) {
      list.sort((a, b) => {
        const tB = new Date(b.createdAt || b.updatedAt || b.requestDate || 0).getTime();
        const tA = new Date(a.createdAt || a.updatedAt || a.requestDate || 0).getTime();
        return tB - tA;
      });
    }
    return map;
  }, [state.resignationRequests]);

  const parseDateStr = (s) => {
    if (!s) return new Date();
    const c = String(s).slice(0, 10);
    const p = c.split('-');
    if (p.length === 3) return new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
    return new Date(s);
  };

  // Helper for resignation notice end date & remaining days calculation
  const getResignationNoticeDetails = (start, days) => {
    const nDays = parseInt(days, 10) || 0;
    if (nDays <= 0) return { endDate: '', remainingDays: 0 };
    const sDate = parseDateStr(start || getRealTodayStr());
    const eDate = new Date(sDate);
    eDate.setDate(eDate.getDate() + nDays);
    const endDate = `${eDate.getFullYear()}-${String(eDate.getMonth() + 1).padStart(2, '0')}-${String(eDate.getDate()).padStart(2, '0')}`;

    const today = parseDateStr(getRealTodayStr());
    const diffMs = eDate.getTime() - today.getTime();
    const remainingDays = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    return { endDate, remainingDays };
  };

  // Group employees by branch
  const getBranchName = (bId) => {
    const b = branches.find((item) => String(item.id) === String(bId));
    return b ? `${b.name} (${b.branchCode})` : 'المركز الرئيسي / بدون فرع';
  };

  // Split Active vs Resigned
  const activeEmployeesList = useMemo(() => {
    return employees.filter(isEmployeeActive);
  }, [employees]);

  const resignedEmployeesList = useMemo(() => {
    return employees.filter((emp) => {
      const isInactive = !isEmployeeActive(emp);
      const hasArchivedBranches = Array.isArray(emp.archivedBranchesDetails) && emp.archivedBranchesDetails.length > 0;
      return isInactive || hasArchivedBranches;
    });
  }, [employees]);

  // Current list based on active tab and search filters
  const displayedEmployees = useMemo(() => {
    const baseList = activeMainTab === 'active' ? activeEmployeesList : resignedEmployeesList;
    const seen = new Set();
    return baseList.filter((emp) => {
      // حماية صارمة لمنع ظهور أي موظف مكرر في الواجهة
      const empKey = emp.id || (emp.code ? `code_${emp.code}` : null);
      if (empKey && seen.has(String(empKey))) return false;
      if (empKey) seen.add(String(empKey));

      // Branch filter
      if (selectedBranchFilter !== 'all') {
        if (activeMainTab === 'resigned') {
          const matchesMain = String(emp.branchId) === String(selectedBranchFilter);
          const matchesDetails = emp.branchesDetails?.some((b) => String(b.branchId) === String(selectedBranchFilter));
          const matchesArchived = emp.archivedBranchesDetails?.some((ab) => String(ab.branchId) === String(selectedBranchFilter));
          if (!matchesMain && !matchesDetails && !matchesArchived) return false;
        } else {
          const matchesMain = String(emp.branchId) === String(selectedBranchFilter);
          const matchesDetails = emp.branchesDetails?.some((b) => String(b.branchId) === String(selectedBranchFilter) && b.status !== 'cycle_terminated' && !b.isTerminatedInCycle);
          const activeSec = getActiveSecondment(emp.id, null, state);
          const matchesSec = activeSec && String(activeSec.targetBranchId) === String(selectedBranchFilter);
          if (!matchesMain && !matchesDetails && !matchesSec) return false;
        }
      }
      // Search term
      if (searchTerm.trim()) {
        const term = searchTerm.trim().toLowerCase();
        const matchName = emp.name?.toLowerCase().includes(term);
        const matchNickname = emp.nickname?.toLowerCase().includes(term);
        const matchCode = emp.code?.toLowerCase().includes(term);
        const matchJob = emp.jobTitle?.toLowerCase().includes(term);
        const matchPhone = emp.phone?.includes(term);
        if (!matchName && !matchNickname && !matchCode && !matchJob && !matchPhone) return false;
      }
      return true;
    });
  }, [activeMainTab, activeEmployeesList, resignedEmployeesList, selectedBranchFilter, searchTerm, state?.secondments]);

  // Grouping map for displayed employees
  const groupedEmployees = useMemo(() => {
    const grouped = {};
    const validBranchIds = new Set((branches || []).map((b) => String(b.id)));

    displayedEmployees.forEach((emp) => {
      const activeSec = getActiveSecondment(emp.id, null, state);

      if (selectedBranchFilter !== 'all') {
        const key = selectedBranchFilter;
        let belongs = false;
        if (activeMainTab === 'resigned') {
          belongs = (Array.isArray(emp.archivedBranchesDetails) && emp.archivedBranchesDetails.some((ab) => String(ab.branchId) === key)) ||
            (!isEmployeeActive(emp) && (String(emp.branchId) === key || emp.branchesDetails?.some((b) => String(b.branchId) === key)));
        } else {
          belongs = (String(emp.branchId) === key && (!emp.branchesDetails || !emp.branchesDetails.some((b) => String(b.branchId) === key && (b.status === 'cycle_terminated' || b.isTerminatedInCycle)))) ||
            emp.branchesDetails?.some((b) => String(b.branchId) === key && b.status !== 'cycle_terminated' && !b.isTerminatedInCycle) ||
            (activeSec && String(activeSec.targetBranchId) === key);
        }
        if (belongs) {
          if (!grouped[key]) grouped[key] = [];
          if (!grouped[key].some((e) => String(e.id) === String(emp.id))) {
            const isSecInBranch = activeSec && String(activeSec.targetBranchId) === key;
            grouped[key].push(isSecInBranch ? { ...emp, isSecondedInThisBranch: true, secondmentInfo: activeSec } : emp);
          }
        }
      } else {
        if (activeMainTab === 'resigned') {
          let placed = false;
          if (Array.isArray(emp.archivedBranchesDetails) && emp.archivedBranchesDetails.length > 0) {
            emp.archivedBranchesDetails.forEach((ab) => {
              const rawId = ab.branchId ? String(ab.branchId) : '';
              const key = rawId && validBranchIds.has(rawId) ? rawId : 'main';
              if (!grouped[key]) grouped[key] = [];
              if (!grouped[key].some((e) => String(e.id) === String(emp.id))) {
                grouped[key].push(emp);
              }
              placed = true;
            });
          }
          if (!isEmployeeActive(emp) || !placed) {
            if (emp.branchesDetails && emp.branchesDetails.length > 0) {
              emp.branchesDetails.forEach((bd) => {
                const rawId = bd.branchId ? String(bd.branchId) : '';
                const key = rawId && validBranchIds.has(rawId) ? rawId : 'main';
                if (!grouped[key]) grouped[key] = [];
                if (!grouped[key].some((e) => String(e.id) === String(emp.id))) {
                  grouped[key].push(emp);
                }
              });
            } else {
              const rawId = emp.branchId ? String(emp.branchId) : '';
              const key = rawId && validBranchIds.has(rawId) ? rawId : 'main';
              if (!grouped[key]) grouped[key] = [];
              if (!grouped[key].some((e) => String(e.id) === String(emp.id))) {
                grouped[key].push(emp);
              }
            }
          }
        } else {
          // في تبويب الموظفين الحاليين: إدراج الفروع النشطة فقط واستبعاد أي فرع تم إنهاء خدمته منه
          const activeDetails = (emp.branchesDetails || []).filter(
            (bd) => bd && bd.status !== 'cycle_terminated' && !bd.isTerminatedInCycle
          );
          if (activeDetails.length > 0) {
            activeDetails.forEach((bd) => {
              const rawId = bd.branchId ? String(bd.branchId) : '';
              const key = rawId && validBranchIds.has(rawId) ? rawId : 'main';
              if (!grouped[key]) grouped[key] = [];
              if (!grouped[key].some((e) => String(e.id) === String(emp.id))) {
                grouped[key].push(emp);
              }
            });
          } else {
            const rawId = emp.branchId ? String(emp.branchId) : '';
            const key = rawId && validBranchIds.has(rawId) ? rawId : 'main';
            if (!grouped[key]) grouped[key] = [];
            if (!grouped[key].some((e) => String(e.id) === String(emp.id))) {
              grouped[key].push(emp);
            }
          }

          // إضافة الموظف أيضاً تحت الفرع المنتدب إليه خلال فترة الانتداب النشط
          if (activeSec && activeSec.targetBranchId) {
            const secKey = String(activeSec.targetBranchId);
            if (!grouped[secKey]) grouped[secKey] = [];
            if (!grouped[secKey].some((e) => String(e.id) === String(emp.id))) {
              grouped[secKey].push({ ...emp, isSecondedInThisBranch: true, secondmentInfo: activeSec });
            }
          }
        }
      }
    });
    return grouped;
  }, [displayedEmployees, selectedBranchFilter, branches, activeMainTab]);

  // Handle Termination
  const handleConfirmTermination = async (empId, data) => {
    const targetEmp = employees.find((e) => String(e.id) === String(empId));
    const performTermination = async () => {
      if (onTerminateEmployee) {
        await onTerminateEmployee(empId, data);
        setTerminationModalEmp(null);
        return;
      }

      // Case A: Single-Branch Termination (Clean Decoupling to Archived Branches for Payroll Grace)
      if (data.terminationScope === 'single_branch' && data.targetBranchId) {
        const termDate = data.terminationDate || new Date().toISOString().slice(0, 10);
        const termCycleMonth = getActivePayrollMonth(state.orgSettings, new Date(termDate + 'T12:00:00'));
        const termCycleRange = getCycleDateRange(termCycleMonth, state.orgSettings);
        const activeCycleMonth = getActivePayrollMonth(state.orgSettings);

        // الفصل المعماري الذري (Approach A): إزالة الفرع المنتهي فوراً وبشكل نهائي من قائمة الفروع النشطة
        const targetBranchDetail = (targetEmp?.branchesDetails || []).find(
          (b) => String(b.branchId) === String(data.targetBranchId)
        );
        const updatedBranchesDetails = (targetEmp?.branchesDetails || []).filter(
          (b) => String(b.branchId) !== String(data.targetBranchId)
        );

        // اختيار الفرع الأساسي الجديد من بين الفروع النشطة المتبقية
        const newPrimaryBranchId = updatedBranchesDetails[0]?.branchId || (String(targetEmp?.branchId) !== String(data.targetBranchId) ? targetEmp?.branchId : 'main');
        const newPrimaryRate = updatedBranchesDetails[0]?.salary || targetEmp?.salary;

        const branchArchiveRecord = {
          branchId: data.targetBranchId,
          branchName: data.targetBranchName || `فرع ${data.targetBranchId}`,
          salary: targetBranchDetail?.salary || targetEmp?.salary || 0,
          workHoursPerDay: targetBranchDetail?.workHoursPerDay || targetBranchDetail?.workHours || 8,
          workDaysPerMonth: targetBranchDetail?.workDaysPerMonth || targetBranchDetail?.workDays || 26,
          breakHours: targetBranchDetail?.breakHours || 0,
          terminationDate: termDate,
          terminationReason: data.terminationReason || 'إنهاء خدمة من الفرع',
          clearanceNotes: data.clearanceNotes || '',
          finalSettlement: data.settlement,
          signedClearanceDoc: data.signedClearanceDoc || null,
          terminatedAt: new Date().toISOString(),
          terminatedCycleMonth: termCycleMonth,
          payrollGraceCycle: termCycleMonth,
          cycleEndDate: termCycleRange.endDate
        };

        const updatedEmployees = employees.map((e) => {
          if (String(e.id) === String(empId)) {
            return {
              ...e,
              // Remains actively working in remaining branches
              status: 'على رأس العمل',
              employmentStatus: 'active',
              is_active: true,
              branchId: newPrimaryBranchId,
              salary: newPrimaryRate,
              branchesDetails: updatedBranchesDetails,
              archivedBranchesDetails: [
                ...(e.archivedBranchesDetails || []).filter(
                  (ab) => !(String(ab.branchId) === String(data.targetBranchId) && ab.terminatedCycleMonth === termCycleMonth)
                ),
                branchArchiveRecord
              ],
              updatedAt: new Date().toISOString()
            };
          }
          return e;
        });

        // Clear active shift if it was in the terminated branch
        const updatedActiveShifts = { ...(state.activeShifts || {}) };
        const activeShift = updatedActiveShifts[empId] || updatedActiveShifts[String(empId)];
        if (activeShift && String(activeShift.branchId) === String(data.targetBranchId)) {
          delete updatedActiveShifts[empId];
          delete updatedActiveShifts[String(empId)];
        }

        // Add to resignationRequests so it immediately appears in AdminResignationModule & BranchResignationModule
        const newResignationRecord = {
          id: `res_${empId}_${data.targetBranchId}_${Date.now()}`,
          employeeId: targetEmp?.id || empId,
          employeeCode: targetEmp?.code || '',
          employeeName: targetEmp?.name || '',
          branchId: data.targetBranchId,
          branchName: data.targetBranchName || (data.targetBranchId ? (state.branches?.find(b => String(b.id) === String(data.targetBranchId))?.name || `فرع ${data.targetBranchId}`) : 'الفرع المحدد'),
          type: 'resignation',
          resignationType: 'single_branch',
          isSingleBranch: true,
          reason: data.terminationReason || 'إنهاء خدمة من الفرع',
          employeeReason: data.terminationReason || 'إنهاء خدمة من الفرع',
          status: 'approved',
          managerStatus: 'approved',
          adminStatus: 'approved',
          adminApproved: true,
          branchApproved: true,
          requestDate: data.terminationDate,
          terminationDate: data.terminationDate,
          date: data.terminationDate,
          noticeDays: 0,
          finalSettlement: data.settlement,
          signedClearanceDoc: data.signedClearanceDoc || null,
          clearanceNotes: data.clearanceNotes || '',
          approvedBy: 'الإدارة',
          approvedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        const updatedResignationRequests = [
          newResignationRecord,
          ...(state.resignationRequests || []).filter(r => !(String(r.employeeId) === String(empId) && String(r.branchId) === String(data.targetBranchId)))
        ];

        const updatedState = {
          ...state,
          employees: updatedEmployees,
          activeShifts: updatedActiveShifts,
          resignationRequests: updatedResignationRequests
        };

        if (setState) setState(updatedState);
        if (saveState) await saveState(updatedState);
        if (showToast) {
          showToast(`✅ تم إنهاء خدمة الموظف (${targetEmp?.name}) من فرع (${data.targetBranchName}) وتصفية مستحقاته؛ وستظل بصماته وسجلاته محفوظة ومتاحة للمراجعة حتى نهاية دورة شهر (${activeCycleMonth})`);
        }

        setTerminationModalEmp(null);
        return;
      }

      // Case B: Global/Full Termination from all branches
      const updatedEmployees = employees.map((e) => {
        if (String(e.id) === String(empId)) {
          return {
            ...e,
            status: 'تم الاستقالة',
            employmentStatus: 'terminated',
            is_active: false,
            fingerprint_active: false,
            isTerminated: true,
            isResigned: true,
            terminationReason: data.terminationReason,
            terminationDate: data.terminationDate,
            resignationDate: data.terminationDate,
            terminationNotes: data.clearanceNotes,
            terminatedAt: new Date().toISOString(),
            finalSettlement: data.settlement,
            signedClearanceDoc: data.signedClearanceDoc || e.signedClearanceDoc || null,
            updatedAt: new Date().toISOString()
          };
        }
        return e;
      });

      const updatedActiveShifts = { ...(state.activeShifts || {}) };
      delete updatedActiveShifts[empId];
      delete updatedActiveShifts[String(empId)];

      // Add to resignationRequests so it immediately appears in AdminResignationModule & BranchResignationModule
      const newResignationRecord = {
        id: `res_${empId}_all_${Date.now()}`,
        employeeId: targetEmp?.id || empId,
        employeeCode: targetEmp?.code || '',
        employeeName: targetEmp?.name || '',
        branchId: targetEmp?.branchId || 'main',
        branchName: targetEmp?.branchId ? (state.branches?.find(b => String(b.id) === String(targetEmp.branchId))?.name || `فرع ${targetEmp.branchId}`) : 'كافة الفروع',
        type: 'resignation',
        resignationType: 'full',
        isSingleBranch: false,
        reason: data.terminationReason || 'إنهاء خدمة شامل',
        employeeReason: data.terminationReason || 'إنهاء خدمة شامل',
        status: 'approved',
        managerStatus: 'approved',
        adminStatus: 'approved',
        adminApproved: true,
        branchApproved: true,
        requestDate: data.terminationDate,
        terminationDate: data.terminationDate,
        date: data.terminationDate,
        noticeDays: 0,
        finalSettlement: data.settlement,
        signedClearanceDoc: data.signedClearanceDoc || targetEmp?.signedClearanceDoc || null,
        clearanceNotes: data.clearanceNotes || '',
        approvedBy: 'الإدارة',
        approvedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const updatedResignationRequests = [
        newResignationRecord,
        ...(state.resignationRequests || []).filter(r => String(r.employeeId) !== String(empId))
      ];

      const updatedState = {
        ...state,
        employees: updatedEmployees,
        activeShifts: updatedActiveShifts,
        resignationRequests: updatedResignationRequests
      };

      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      if (showToast) showToast('✅ تم إنهاء خدمة الموظف وتصفية حسابه المالي ونقله لتبويبة المستقيلين');

      setTerminationModalEmp(null);
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockTerminateEmployee',
        actionTitle: `اعتماد إنهاء خدمة الموظف (${targetEmp?.name || empId})`,
        actionDetails: `سبب الإنهاء: ${data.terminationReason || '—'} · تاريخ السريان: ${data.terminationDate || '—'}`,
        onExecute: performTermination
      });
    } else {
      await performTermination();
    }
  };

  // Handle Save / Delete Signed Clearance Document
  const handleSaveSignedClearance = async (empId, signedDoc) => {
    const updatedEmployees = employees.map((e) => {
      if (String(e.id) === String(empId)) {
        return {
          ...e,
          signedClearanceDoc: signedDoc,
          updatedAt: new Date().toISOString()
        };
      }
      return e;
    });

    const updatedState = {
      ...state,
      employees: updatedEmployees
    };

    if (setState) setState(updatedState);
    if (saveState) await saveState(updatedState);

    // Update active modal emp reference in real-time
    if (dossierModalEmp && String(dossierModalEmp.id) === String(empId)) {
      setDossierModalEmp({ ...dossierModalEmp, signedClearanceDoc: signedDoc });
    }
    if (terminationModalEmp && String(terminationModalEmp.id) === String(empId)) {
      setTerminationModalEmp({ ...terminationModalEmp, signedClearanceDoc: signedDoc });
    }

    if (showToast) {
      showToast(signedDoc ? '✅ تم حفظ وأرشفة إخلاء الطرف الموقع بنجاح' : '🗑️ تم حذف مستند إخلاء الطرف');
    }
  };

  // Handle Rehire / Reinstate
  const handleConfirmRehire = async (e) => {
    e.preventDefault();
    if (!rehireModalEmp) return;

    setIsRehiring(true);
    try {
      const newRate = parseFloat(rehireHourlyRate) > 0
        ? parseFloat(rehireHourlyRate)
        : (parseFloat(rehireModalEmp.salary) || parseFloat(rehireModalEmp.hourlyRate) || 0);

      const targetBranch = rehireBranchId || rehireModalEmp.branchId || 'main';

      if (onReinstateEmployee) {
        await onReinstateEmployee(rehireModalEmp.id, {
          rehireDate,
          rehireBranchId: targetBranch,
          rehireHourlyRate: newRate,
          rehireNotes
        });
      } else {
        const updatedEmployees = employees.map((emp) => {
          if (String(emp.id) === String(rehireModalEmp.id)) {
            return {
              ...emp,
              // 1. Core Active Status
              status: 'على رأس العمل',
              employmentStatus: 'active',
              is_active: true,
              fingerprint_active: true,
              suspension_reason: '',
              isTerminated: false,
              isResigned: false,
              isArchived: false,
              resignationStatus: null,

              // 2. Clear all resignation and termination dates/flags so isEmployeeActive evaluates to true
              terminationDate: null,
              resignationDate: null,
              terminatedAt: null,
              resignedAt: null,
              terminationReason: null,
              terminationNotes: null,
              finalSettlement: null,

              // 3. New Rate / Salary confirmation
              salary: newRate,
              hourlyRate: newRate,
              branchId: targetBranch,
              branchesDetails: [
                ...((emp.branchesDetails || []).filter(b => String(b.branchId) !== String(targetBranch))),
                {
                  branchId: targetBranch,
                  salary: newRate,
                  workHoursPerDay: emp.workHoursPerDay || 8,
                  workDaysPerMonth: emp.workDaysPerMonth || 26
                }
              ],
              archivedBranchesDetails: (emp.archivedBranchesDetails || []).filter(
                ab => String(ab.branchId) !== String(targetBranch)
              ),

              // 4. Audit Trail & Rehire History
              rejoinDate: rehireDate,
              reinstatedAt: new Date().toISOString(),
              reinstatementNotes: rehireNotes.trim(),
              updatedAt: new Date().toISOString(),
              rehireHistory: [
                ...(emp.rehireHistory || []),
                {
                  rehireDate,
                  hourlyRate: newRate,
                  branchId: targetBranch,
                  notes: rehireNotes.trim(),
                  reinstatedAt: new Date().toISOString()
                }
              ]
            };
          }
          return emp;
        });

        // 5. Update previous resignation requests in resignationRequests to mark as reinstated
        const updatedResignationRequests = (state.resignationRequests || []).map((r) => {
          if (String(r.employeeId) === String(rehireModalEmp.id) || (rehireModalEmp.code && String(r.employeeCode) === String(rehireModalEmp.code))) {
            return {
              ...r,
              isReinstated: true,
              reinstatedAt: new Date().toISOString()
            };
          }
          return r;
        });

        const updatedState = {
          ...state,
          employees: updatedEmployees,
          resignationRequests: updatedResignationRequests
        };

        if (setState) setState(updatedState);
        if (saveState) await saveState(updatedState);
        if (showToast) showToast(`✅ تم إعادة الموظف (${rehireModalEmp.name}) على رأس العمل بسعر ساعة (${newRate} ج.م) بنجاح`);
      }

      setRehireModalEmp(null);
      setRehireNotes('');
      setRehireHourlyRate('');
    } catch (err) {
      console.error(err);
    } finally {
      setIsRehiring(false);
    }
  };

  // Handle Reactivate Account & Biometric for Suspended Employees
  const handleReactivateAccountAndBiometric = async (emp) => {
    if (!window.confirm(`هل أنت متأكد من إعادة تنشيط بصمة وحساب الموظف (${emp.name}) ورفع الإيقاف المؤقت؟`)) return;

    const performReactivate = async () => {
      const updatedEmployees = employees.map((e) => {
        if (String(e.id) === String(emp.id)) {
          const { biometricSuspended, punchDisabled, accountSuspended, suspensionReason, suspendedAt, suspendedBy, ...rest } = e;
          return {
            ...rest,
            biometricSuspended: false,
            punchDisabled: false,
            accountSuspended: false,
            status: e.status === 'معلق' ? 'على رأس العمل' : e.status,
            reactivatedAt: new Date().toISOString(),
            reactivatedBy: 'الإدارة العليا'
          };
        }
        return e;
      });

      const updatedState = { ...state, employees: updatedEmployees };
      if (setState) setState(updatedState);
      if (saveState) await saveState(updatedState);
      if (showToast) showToast(`🟢 تم إعادة تنشيط بصمة وحساب الموظف (${emp.name}) بنجاح!`);
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockSuspendBiometric',
        actionTitle: `إعادة تنشيط بصمة وحساب الموظف (${emp.name})`,
        actionDetails: 'إلغاء الإيقاف المؤقت وإعادة تفعيل الحساب والبصمة',
        onExecute: performReactivate
      });
    } else {
      await performReactivate();
    }
  };

  return (
    <>
      {/* ── TOP SECTION HEADER & TAB CONTROLS ── */}
      <div className="section-head" style={{ marginBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '20px', fontFamily: 'Cairo', color: 'var(--text)' }}>
            👥 إدارة ملفات وشؤون الموظفين
          </h2>
          <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
            إجمالي القوى العاملة المسجلة: <strong>{employees.length} موظف</strong> (النشطون: {activeEmployeesList.length} · المستقيلون: {resignedEmployeesList.length})
          </span>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={handleOpenEmpPhones}
            style={{
              background: 'var(--primary-light, #e0f2fe)',
              color: 'var(--primary-dark, #0369a1)',
              border: '1px solid var(--primary-tint, #bae6fd)',
              fontWeight: 800,
              fontSize: '13px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <span>📞</span> أرقام الموظفين
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setShowCredentialsModal(true)}
            style={{
              background: 'linear-gradient(135deg, #eef2ff 0%, #e0e7ff 100%)',
              color: '#4338ca',
              border: '1.5px solid #c7d2fe',
              fontWeight: 800,
              fontSize: '13px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 4px rgba(67, 56, 202, 0.08)'
            }}
            title="سجل بيانات دخول ويوزريات وباسوردات الموظفين وإدارتها"
          >
            <span>🔐</span> يوزريات الموظفين
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setShowSalaryIncreasesHub(true)}
            style={{
              background: 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)',
              color: '#065f46',
              border: '1.5px solid #a7f3d0',
              fontWeight: 800,
              fontSize: '13px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              boxShadow: '0 2px 4px rgba(6, 95, 70, 0.08)'
            }}
            title="سجل وشهادات الزيادات والعلاوات والإرسال الجماعي عبر الواتساب"
          >
            <span>📜</span> شهادات الزيادات والإرسال الجماعي
          </button>
          <label className="btn btn-ghost" style={{ cursor: 'pointer', margin: 0, fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span>📤</span> استيراد الموظفين Excel
            <input
              type="file"
              accept=".xlsx, .xls"
              onClick={(e) => { e.target.value = ''; }}
              onChange={importEmployeesFromExcel}
              style={{ display: 'none' }}
            />
          </label>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={exportEmployeesToExcel}
            style={{ fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px' }}
          >
            <span>📥</span> تصدير الموظفين Excel
          </button>
          <button className="btn-add-job" onClick={openAddEmpModal} style={{ fontSize: '13px' }}>
            + إضافة موظف جديد
          </button>
        </div>
      </div>

      {/* ── MODERN MAIN TABS (ACTIVE vs RESIGNED) ── */}
      <div style={{ display: 'flex', gap: '12px', marginBottom: '20px', borderBottom: '2px solid var(--border)', paddingBottom: '14px' }}>
        <button
          type="button"
          onClick={() => setActiveMainTab('active')}
          style={{
            padding: '11px 24px',
            borderRadius: '14px',
            border: activeMainTab === 'active' ? '1px solid rgba(13, 148, 136, 0.4)' : '1px solid var(--border)',
            background: activeMainTab === 'active' ? 'linear-gradient(135deg, var(--primary-dark) 0%, var(--primary) 100%)' : 'var(--surface)',
            color: activeMainTab === 'active' ? '#fff' : 'var(--text-secondary)',
            fontWeight: '800',
            fontSize: '14px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            boxShadow: activeMainTab === 'active' ? '0 4px 14px rgba(13,148,136,0.3)' : 'var(--shadow-sm)',
            transition: 'all 0.2s ease'
          }}
        >
          <span>🟢 الموظفون الحاليون (على رأس العمل)</span>
          <span
            style={{
              background: activeMainTab === 'active' ? 'rgba(255,255,255,0.25)' : 'var(--surface-muted)',
              color: activeMainTab === 'active' ? '#fff' : 'var(--primary)',
              padding: '2px 8px',
              borderRadius: '20px',
              fontSize: '12px',
              fontWeight: '900',
              border: activeMainTab === 'active' ? 'none' : '1px solid var(--border)'
            }}
          >
            {activeEmployeesList.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveMainTab('resigned')}
          style={{
            padding: '11px 24px',
            borderRadius: '14px',
            border: activeMainTab === 'resigned' ? '1px solid rgba(220, 38, 38, 0.4)' : '1px solid var(--border)',
            background: activeMainTab === 'resigned' ? 'linear-gradient(135deg, var(--danger-dark) 0%, var(--danger) 100%)' : 'var(--surface)',
            color: activeMainTab === 'resigned' ? '#fff' : 'var(--text-secondary)',
            fontWeight: '800',
            fontSize: '14px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            boxShadow: activeMainTab === 'resigned' ? '0 4px 14px rgba(220,38,38,0.3)' : 'var(--shadow-sm)',
            transition: 'all 0.2s ease'
          }}
        >
          <span>📁 المستقيلون ومنتهية خدمتهم</span>
          <span
            style={{
              background: activeMainTab === 'resigned' ? 'rgba(255,255,255,0.25)' : 'var(--danger-tint)',
              color: activeMainTab === 'resigned' ? '#fff' : 'var(--danger)',
              padding: '2px 8px',
              borderRadius: '20px',
              fontSize: '12px',
              fontWeight: '900'
            }}
          >
            {resignedEmployeesList.length}
          </span>
        </button>
      </div>

      {/* ── SEARCH & FILTER TOOLBAR ── */}
      <div style={{ display: 'flex', gap: '12px', marginBottom: '20px', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ flex: '1 1 260px', position: 'relative' }}>
          <input
            type="text"
            placeholder={`🔍 البحث في ${activeMainTab === 'active' ? 'الموظفين الحاليين' : 'المستقيلين'} بالاسم، الكود، الوظيفة أو الهاتف...`}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{
              width: '100%',
              padding: '11px 16px',
              borderRadius: '12px',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--text)',
              fontSize: '13.5px',
              boxSizing: 'border-box'
            }}
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'none', cursor: 'pointer', color: 'var(--muted)' }}
            >
              ✕
            </button>
          )}
        </div>

        <div style={{ minWidth: '180px' }}>
          <select
            value={selectedBranchFilter}
            onChange={(e) => setSelectedBranchFilter(e.target.value)}
            style={{
              width: '100%',
              padding: '11px 16px',
              borderRadius: '12px',
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--text)',
              fontSize: '13.5px',
              boxSizing: 'border-box'
            }}
          >
            <option value="all">🏬 جميع الفروع</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </div>

        {/* Quick Collapse / Expand All Buttons */}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              const allCollapsed = {};
              Object.keys(groupedEmployees).forEach((k) => { allCollapsed[k] = false; });
              setExpandedBranches(allCollapsed);
            }}
            style={{ padding: '9px 13px', fontSize: '12.5px', borderRadius: '10px', border: '1px solid var(--border)' }}
            title="طي جميع الفروع"
          >
            📁 طي الكل
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              const allExpanded = {};
              Object.keys(groupedEmployees).forEach((k) => { allExpanded[k] = true; });
              setExpandedBranches(allExpanded);
            }}
            style={{ padding: '9px 13px', fontSize: '12.5px', borderRadius: '10px', border: '1px solid var(--border)' }}
            title="فتح وعرض جميع الفروع"
          >
            📂 فتح الكل
          </button>
        </div>
      </div>

      {/* ── NO RESULTS ALERT ── */}
      {displayedEmployees.length === 0 && (
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '16px', padding: '40px 20px', textAlign: 'center', color: 'var(--muted)', boxShadow: 'var(--shadow-sm)' }}>
          <span style={{ fontSize: '40px', display: 'block', marginBottom: '10px' }}>
            {activeMainTab === 'active' ? '👥' : '📁'}
          </span>
          <h3 style={{ margin: '0 0 6px', color: 'var(--text)' }}>
            {activeMainTab === 'active' ? 'لا يوجد موظفون على رأس العمل يطابقون البحث' : 'لا يوجد موظفون مستقيلون أو منتهية خدمتهم'}
          </h3>
          <p style={{ fontSize: '13px', margin: 0 }}>
            {activeMainTab === 'active' ? 'يمكنك إضافة موظف جديد من الزر بالأعلى' : 'عند إنهاء خدمة أي موظف سيتم نقله وحفظ سجلاته الكاملة هنا'}
          </p>
        </div>
      )}

      {/* ── RENDER BRANCH GROUPS & EMPLOYEE CARDS ── */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '28px' }}>
        {Object.keys(groupedEmployees).map((branchKey) => {
          const branchEmps = groupedEmployees[branchKey];
          if (!branchEmps || branchEmps.length === 0) return null;
          const branchTitle = getBranchName(branchKey);
          const isExpanded = searchTerm ? true : (expandedBranches[branchKey] !== undefined ? Boolean(expandedBranches[branchKey]) : false);

          return (
            <div key={branchKey} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '16px', padding: isExpanded ? '20px' : '12px 18px', transition: 'all 0.2s ease' }}>
              {/* Branch Header Banner (Clickable to Expand / Collapse) */}
              <div
                onClick={() => toggleBranchCollapse(branchKey)}
                style={{
                  background: activeMainTab === 'active'
                    ? 'linear-gradient(135deg, var(--primary) 0%, var(--primary-dark) 100%)'
                    : 'linear-gradient(135deg, #7f1d1d 0%, #991b1b 100%)',
                  color: '#fff',
                  padding: '12px 20px',
                  borderRadius: '12px',
                  marginBottom: isExpanded ? '16px' : '0',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  cursor: 'pointer',
                  userSelect: 'none',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.08)',
                  transition: 'margin-bottom 0.2s ease, opacity 0.15s ease'
                }}
                title={isExpanded ? 'اضغط لطي الفرع' : 'اضغط لفتح وعرض موظفي هذا الفرع'}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '14px', display: 'inline-block', transition: 'transform 0.2s ease', transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)' }}>
                    {isExpanded ? '▲' : '▼'}
                  </span>
                  <h3 style={{ margin: 0, fontFamily: 'Cairo', fontSize: '16.5px', color: '#fff' }}>
                    🏬 {branchTitle} {activeMainTab === 'resigned' ? '(المستقيلون)' : ''}
                  </h3>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ background: 'rgba(255,255,255,0.2)', padding: '4px 12px', borderRadius: '20px', fontSize: '13px', fontWeight: 'bold' }}>
                    {branchEmps.length} موظف
                  </span>
                  <span style={{ fontSize: '12px', opacity: 0.85, fontWeight: 'normal' }}>
                    {isExpanded ? '(انقر للطي)' : '(انقر للعرض)'}
                  </span>
                </div>
              </div>

              {/* Full Width Horizontal Rectangular Cards (Only visible when expanded) */}
              {isExpanded && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  {branchEmps.map((emp) => {
                    const empIdStr = String(emp.id || '').trim();
                    const empCodeStr = String(emp.code || '').trim();
                    const empUserStr = String(emp.username || '').trim();
                    const active = activeShiftsLookupMap.get(empIdStr) || (empCodeStr ? activeShiftsLookupMap.get(empCodeStr) : null) || null;

                    // Resignation requests details (< 0.1ms fast-path lookup from pre-indexed Map)
                    const empReqs = empRequestsMap.get(empIdStr) || (empCodeStr ? empRequestsMap.get(empCodeStr) : null) || (empUserStr ? empRequestsMap.get(empUserStr) : null) || [];

                    const latestReq = empReqs[0];
                    const hasApprovedWithdraw = latestReq && latestReq.type === 'withdraw' && (latestReq.adminStatus === 'approved' || latestReq.managerStatus === 'approved');

                    let resStatusBadge = null;

                    const isArchivedInThisBranch = (emp.archivedBranchesDetails || []).some((ab) => String(ab.branchId) === String(branchKey));
                    const branchArchiveRecord = (emp.archivedBranchesDetails || []).find((ab) => String(ab.branchId) === String(branchKey));

                    if (emp.status === 'تم الاستقالة' || emp.is_active === false || (activeMainTab === 'resigned' && isArchivedInThisBranch)) {
                      const reasonText = branchArchiveRecord?.terminationReason || emp.terminationReason || emp.suspension_reason || 'تم إنهاء الخدمة';
                      const termDate = branchArchiveRecord?.terminationDate || emp.terminationDate || emp.resignationDate || emp.terminatedAt?.slice(0, 10);
                      const settlementData = branchArchiveRecord?.finalSettlement || emp.finalSettlement;

                      resStatusBadge = (
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
                          <span style={{ background: '#fee2e2', color: '#991b1b', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 'bold', border: '1px solid #fca5a5' }}>
                            🔴 {isArchivedInThisBranch && isEmployeeActive(emp) ? 'إنهاء خدمة من هذا الفرع' : 'إنهاء الخدمة'}: {reasonText}
                          </span>
                          {termDate && (
                            <span style={{ background: '#f1f5f9', color: '#475569', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', border: '1px solid #cbd5e1' }}>
                              📅 تاريخ: {termDate}
                            </span>
                          )}
                          {settlementData && (
                            <span style={{ background: '#dcfce7', color: '#166534', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 'bold', border: '1px solid #86efac' }}>
                              💰 صافي المخالصة: {fmt(settlementData.netSettlement || 0)} ج.م
                            </span>
                          )}
                          {isArchivedInThisBranch && isEmployeeActive(emp) && (
                            <span style={{ background: '#ecfdf5', color: '#047857', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 'bold', border: '1px solid #a7f3d0' }}>
                              🟢 لا يزال على رأس العمل بالفروع الأخرى
                            </span>
                          )}
                        </div>
                      );
                    } else if (!hasApprovedWithdraw && empReqs.length > 0) {
                      const activeRes = empReqs.find((r) => r.type === 'resignation' && !r.isCancelled && r.adminStatus !== 'cancelled');
                      if (activeRes) {
                        if (activeRes.adminStatus === 'approved') {
                          const { endDate, remainingDays } = getResignationNoticeDetails(activeRes.conditionsStartDate || activeRes.requestDate, activeRes.conditionsDaysRemaining);
                          if (remainingDays > 0 && activeRes.employeeConditionStatus !== 'rejected') {
                            resStatusBadge = (
                              <div style={{ background: 'var(--warning-light, #fef3c7)', color: 'var(--warning-dark, #92400e)', padding: '4px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', marginTop: '6px', display: 'inline-block', border: '1px solid #fde68a' }}>
                                ⏳ متبقي على إنهاء الخدمة: {remainingDays} يوم عمل (تاريخ الانتهاء: {endDate})
                              </div>
                            );
                          }
                        } else if (activeRes.adminStatus === 'pending') {
                          resStatusBadge = (
                            <div style={{ background: 'var(--primary-light, #e0f2fe)', color: 'var(--primary-dark, #0369a1)', padding: '4px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 'bold', marginTop: '6px', display: 'inline-block', border: '1px solid #bae6fd' }}>
                              📝 استقالة قيد المراجعة
                            </div>
                          );
                        }
                      }
                    }

                    const isEmpTerminated = activeMainTab === 'resigned'
                      ? (emp.status === 'تم الاستقالة' || emp.is_active === false || isArchivedInThisBranch)
                      : (emp.status === 'تم الاستقالة' || emp.is_active === false);
                    const isEmpSuspended = Boolean(emp.accountSuspended || emp.biometricSuspended || emp.punchDisabled || emp.status === 'معلق');

                    let suspStatusBadge = null;
                    if (isEmpSuspended && !isEmpTerminated) {
                      suspStatusBadge = (
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
                          <span style={{ background: '#fff1f2', color: '#be123c', padding: '3px 9px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 'bold', border: '1px solid #fda4af' }}>
                            ⏸️ موقوف مؤقتاً وموقوفة بصمته: {emp.suspensionReason || 'إحالة فورية للتحقيق / إيقاف مؤقت'}
                          </span>
                          {emp.suspendedBy && (
                            <span style={{ background: '#f8fafc', color: '#475569', padding: '3px 8px', borderRadius: '6px', fontSize: '11.5px', border: '1px solid #cbd5e1' }}>
                              الجهة: {emp.suspendedBy}
                            </span>
                          )}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={emp.id}
                        style={{
                          background: 'var(--surface)',
                          border: isEmpTerminated ? '1px solid var(--danger-border, #fca5a5)' : isEmpSuspended ? '1.5px solid #fda4af' : '1px solid var(--border)',
                          borderRadius: '16px',
                          padding: '18px 22px',
                          display: 'flex',
                          flexDirection: 'row',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '16px',
                          width: '100%',
                          boxSizing: 'border-box',
                          boxShadow: 'var(--shadow-sm)',
                          transition: 'all 0.2s ease'
                        }}
                      >
                        {/* Left Block: Avatar, Name, Title & Code */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', minWidth: '260px', flex: 1 }}>
                          <div
                            className="emp-avatar-circle"
                            style={{
                              width: '52px',
                              height: '52px',
                              flexShrink: 0,
                              opacity: isEmpTerminated ? 0.75 : 1,
                              cursor: (emp.photoUrl || emp.photo) ? 'pointer' : 'default',
                              transition: 'transform 0.15s ease'
                            }}
                            onClick={() => {
                              if (emp.photoUrl || emp.photo) {
                                setPreviewPhotoEmp(emp);
                              }
                            }}
                            title={emp.photoUrl || emp.photo ? '🔍 انقر لمعاينة وتكبير صورة الموظف' : ''}
                          >
                            {emp.photoUrl || emp.photo ? (
                              <img src={emp.photoUrl || emp.photo} alt={getEmpDisplayName(emp)} className="emp-img" />
                            ) : (
                              <span style={{ fontSize: '20px' }}>{getEmpDisplayName(emp).charAt(0)}</span>
                            )}
                          </div>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                              <h3 style={{ margin: 0, fontFamily: 'Cairo', fontSize: '17px', color: isEmpTerminated ? 'var(--danger-dark, #dc2626)' : 'var(--text)' }}>
                                {getEmpDisplayName(emp)}
                              </h3>
                              {emp.nickname && emp.nickname.trim() !== emp.name?.trim() && (
                                <span style={{ fontSize: '11px', color: 'var(--muted)', background: 'var(--surface-muted)', padding: '1px 7px', borderRadius: '4px', border: '1px solid var(--border)' }} title="الاسم الرسمي الكامل">
                                  📋 {emp.name}
                                </span>
                              )}
                              <span className="code-badge">كود: {emp.code}</span>
                              {emp.devices && emp.devices.some((d) => d.status === 'pending') && (
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    width: '10px',
                                    height: '10px',
                                    backgroundColor: '#ef4444',
                                    borderRadius: '50%',
                                    boxShadow: '0 0 0 4px #fee2e2'
                                  }}
                                  title="يوجد طلب اعتماد جهاز قيد الانتظار"
                                ></span>
                              )}
                              {emp.noMonthlySchedule && (
                                <span style={{ background: '#ede9fe', color: '#6d28d9', border: '1px solid #c4b5fd', fontSize: '11px', fontWeight: 700, padding: '1px 7px', borderRadius: '4px', marginRight: '6px' }}>
                                  ⏱️ مواعيد متغيرة
                                </span>
                              )}
                              {(() => {
                                const sec = getActiveSecondment(emp.id, null, state);
                                if (!sec) return null;
                                return (
                                  <span
                                    style={{
                                      background: 'rgba(2, 132, 199, 0.15)',
                                      color: '#0284c7',
                                      border: '1px solid rgba(2, 132, 199, 0.35)',
                                      fontSize: '11px',
                                      fontWeight: 700,
                                      padding: '2px 8px',
                                      borderRadius: '6px',
                                      marginRight: '6px',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '3px'
                                    }}
                                    title={`منتدب إلى: ${sec.targetBranchName} (${formatSecondmentPeriodText(sec)})`}
                                  >
                                    🔀 منتدب: {sec.targetBranchName} ({sec.assignmentType === 'open_ended' ? 'مفتوح' : `حتى ${sec.endDate}`})
                                  </span>
                                );
                              })()}
                            </div>
                            <span style={{ color: 'var(--muted)', fontSize: '13px', display: 'block' }}>
                              {emp.jobTitle} {emp.department ? ` · قسم: ${emp.department}` : ''} {(emp.phone || emp.phones?.[0]?.number) ? ` · 📞 ${emp.phone || emp.phones?.[0]?.number}` : ''}
                            </span>
                            {resStatusBadge}
                            {suspStatusBadge}
                          </div>
                        </div>

                        {/* Middle Block: Live Punch Clock Status (Only for active tab) */}
                        {!isEmpTerminated ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: '220px' }}>
                            <span className={`dot ${active ? (active.isPaused ? 'paused' : 'live') : isEmpSuspended ? 'paused' : ''}`}></span>
                            <LiveShiftElapsedBadge
                              empId={emp.id}
                              active={active}
                              isEmpSuspended={isEmpSuspended}
                              getActiveElapsedStr={getActiveElapsedStr}
                              getActiveBreakStr={getActiveBreakStr}
                            />

                            {active && (
                              <div style={{ display: 'flex', gap: '6px' }}>
                                {active.isPaused ? (
                                  <button className="btn btn-resume" style={{ padding: '6px 12px', fontSize: '12px' }} onClick={() => resumeShift(emp.id)}>
                                    استئناف
                                  </button>
                                ) : (
                                  <button className="btn btn-pause" style={{ padding: '6px 12px', fontSize: '12px' }} onClick={() => pauseShift(emp.id)}>
                                    بريك
                                  </button>
                                )}
                                <button
                                  className="btn btn-stop"
                                  style={{ padding: '6px 12px', fontSize: '12px', opacity: stoppingEmpIds.has(emp.id) ? 0.6 : 1 }}
                                  disabled={stoppingEmpIds.has(emp.id)}
                                  onClick={() => handleStopShift(emp.id)}
                                >
                                  {stoppingEmpIds.has(emp.id) ? 'جاري الإنهاء...' : 'إنهاء'}
                                </button>
                              </div>
                            )}
                          </div>
                        ) : (
                          /* Middle Block for Resigned: Archive Summary snippet */
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '12px', color: '#64748b', flexWrap: 'wrap' }}>
                            <span style={{ background: '#f1f5f9', padding: '3px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }}>
                              📁 تاريخ الإنهاء: <strong>{branchArchiveRecord?.terminationDate || emp.terminationDate || emp.resignationDate || '—'}</strong>
                            </span>
                            {(branchArchiveRecord?.signedClearanceDoc || emp.signedClearanceDoc) && (
                              <span
                                onClick={() => {
                                  setDossierInitialTab('settlement');
                                  setDossierModalEmp({
                                    ...emp,
                                    signedClearanceDoc: branchArchiveRecord?.signedClearanceDoc || emp.signedClearanceDoc,
                                    finalSettlement: branchArchiveRecord?.finalSettlement || emp.finalSettlement
                                  });
                                }}
                                style={{ background: '#dcfce7', color: '#166534', border: '1px solid #86efac', padding: '3px 8px', borderRadius: '6px', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
                                title="اضغط لفتح ومعاينة إخلاء الطرف الموقع"
                              >
                                <span>🟢</span> إخلاء طرف موقع
                              </span>
                            )}
                          </div>
                        )}

                        {/* Action Buttons Group */}
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                          {/* 1. If Active: End of Service Button & Reactivate Button */}
                          {!isEmpTerminated ? (
                            <>
                              {isEmpSuspended && (
                                <button
                                  type="button"
                                  className="btn btn-start"
                                  onClick={() => handleReactivateAccountAndBiometric(emp)}
                                  title="إعادة تنشيط البصمة وحساب الموظف ورفع الإيقاف المؤقت"
                                  style={{
                                    background: '#10b981',
                                    color: '#fff',
                                    fontWeight: 'bold',
                                    fontSize: '12px',
                                    padding: '6px 12px',
                                    borderRadius: '8px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    boxShadow: '0 2px 5px rgba(16,185,129,0.25)'
                                  }}
                                >
                                  <span>🟢</span> تنشيط البصمة والحساب
                                </button>
                              )}

                              <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={() => setTerminationModalEmp({ ...emp, currentSelectedBranchId: branchKey })}
                                title="إنهاء الخدمة النهائي وتصفية الحساب"
                                style={{
                                  background: '#fef2f2',
                                  color: '#991b1b',
                                  border: '1px solid #fecaca',
                                  fontWeight: 'bold',
                                  fontSize: '12px',
                                  padding: '6px 12px',
                                  borderRadius: '8px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                              >
                                <span>🛑</span> إنهاء الخدمة النهائي
                              </button>
                            </>
                          ) : (
                            /* 2. If Resigned: Rehire & Dossier Buttons */
                            <>
                              <button
                                type="button"
                                className="btn btn-start"
                                onClick={() => openRehireModal(emp)}
                                title="إعادة الموظف على رأس العمل وتحديد سعر الساعة"
                                style={{
                                  background: '#059669',
                                  color: '#fff',
                                  fontWeight: 'bold',
                                  fontSize: '12px',
                                  padding: '6px 12px',
                                  borderRadius: '8px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                              >
                                <span>🔄</span> إعادة للعمل
                              </button>

                              <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={() => {
                                  setDossierInitialTab('settlement');
                                  setDossierModalEmp({
                                    ...emp,
                                    signedClearanceDoc: branchArchiveRecord?.signedClearanceDoc || emp.signedClearanceDoc,
                                    finalSettlement: branchArchiveRecord?.finalSettlement || emp.finalSettlement
                                  });
                                }}
                                title="فتح صفحة المخالصة المالية وإخلاء الطرف"
                                style={{
                                  background: '#fef3c7',
                                  color: '#92400e',
                                  border: '1px solid #fde68a',
                                  fontWeight: 'bold',
                                  fontSize: '12px',
                                  padding: '6px 12px',
                                  borderRadius: '8px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                              >
                                <span>📥</span> إخلاء الطرف
                              </button>

                              <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={() => {
                                  setDossierInitialTab('summary');
                                  setDossierModalEmp(emp);
                                }}
                                title="فتح السجل الشامل لجميع بيانات وسجلات الموظف"
                                style={{
                                  background: '#e0f2fe',
                                  color: '#0369a1',
                                  border: '1px solid #bae6fd',
                                  fontWeight: 'bold',
                                  fontSize: '12px',
                                  padding: '6px 12px',
                                  borderRadius: '8px',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                              >
                                <span>📄</span> السجل الشامل
                              </button>

                              <button
                                type="button"
                                className="icon-btn"
                                onClick={() => setTerminationModalEmp({
                                  ...emp,
                                  currentSelectedBranchId: branchKey,
                                  signedClearanceDoc: branchArchiveRecord?.signedClearanceDoc || emp.signedClearanceDoc,
                                  finalSettlement: branchArchiveRecord?.finalSettlement || emp.finalSettlement
                                })}
                                title="إعادة معاينة وطباعة المخالصة المالية"
                              >
                                🖨️
                              </button>
                            </>
                          )}

                          {emp.driveFolderUrl && (
                            <a
                              href={emp.driveFolderUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="icon-btn"
                              title="فتح مجلد Google Drive للموظف"
                              style={{
                                background: '#eff6ff',
                                borderColor: '#bfdbfe',
                                textDecoration: 'none',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                              }}
                            >
                              📁
                            </a>
                          )}
                          {/* 🗂️ زر أيقونة سجل الموظف الشامل 360° (بدون عنوان بجانبه) */}
                          <button
                            type="button"
                            className="icon-btn"
                            title="سجل الموظف الشامل 360° (الملف العام، البصمات، الجدول، الإجازات، السلف، الجزاءات، المكافآت)"
                            style={{
                              background: '#eff6ff',
                              borderColor: '#93c5fd',
                              color: '#1d4ed8',
                              fontSize: '14px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              transition: 'all 0.2s ease'
                            }}
                            onClick={() => {
                              setDossierInitialTab('summary');
                              setDossierModalEmp(emp);
                            }}
                          >
                            🗂️
                          </button>
                          <button
                            className="icon-btn"
                            title="تفاصيل مفردات المرتب والبدلات التعاقدية"
                            style={{
                              background: '#ecfdf5',
                              borderColor: '#a7f3d0',
                              color: '#047857'
                            }}
                            onClick={() => setSelectedSalaryEmp(emp)}
                          >
                            💵
                          </button>
                          <button className="icon-btn" title="بطاقة الموظف والـ QR" onClick={() => openEmpCard(emp)}>
                            🪪 QR
                          </button>
                          <button className="icon-btn" title="تعديل بيانات الموظف" onClick={() => openEditEmpModal(emp)}>
                            ✏️
                          </button>
                          <button className="icon-btn danger" title="حذف الموظف نهائياً" onClick={() => handleDeleteEmp(emp.id)}>
                            🗑️
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ── MODAL 1: TERMINATION & FINANCIAL SETTLEMENT ── */}
      {terminationModalEmp && (
        <EmployeeTerminationModal
          emp={terminationModalEmp}
          state={state}
          onClose={() => setTerminationModalEmp(null)}
          onConfirmTermination={handleConfirmTermination}
        />
      )}

      {/* ── MODAL 2: COMPREHENSIVE DOSSIER MODAL ── */}
      {dossierModalEmp && (
        <EmployeeComprehensiveDossierModal
          emp={(state?.employees || []).find((e) => String(e.id) === String(dossierModalEmp.id) || (dossierModalEmp.code && String(e.code) === String(dossierModalEmp.code))) || dossierModalEmp}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          monthPicker={monthPicker}
          computeEmpSummary={computeEmpSummary}
          executeWithOwnerGuard={executeWithOwnerGuard}
          initialTab={dossierInitialTab}
          onClose={() => {
            setDossierModalEmp(null);
            setDossierInitialTab('summary');
          }}
          onSaveSignedClearance={handleSaveSignedClearance}
          onOpenRehireModal={(emp) => {
            setDossierModalEmp(null);
            openRehireModal(emp);
          }}
          onOpenEditModal={(emp) => {
            setDossierModalEmp(null);
            openEditEmpModal(emp);
          }}
          onOpenIDCardModal={(emp) => {
            setDossierModalEmp(null);
            openEmpCard(emp);
          }}
        />
      )}

      {/* ── MODAL 3: REHIRE / REINSTATE CONFIRMATION MODAL ── */}
      {rehireModalEmp && (
        <div className="modal-backdrop" style={{ zIndex: 1300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="modal-content" style={{ maxWidth: '520px', width: '92%', borderRadius: '16px', padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: '12px', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, color: '#059669', fontSize: '17px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                🔄 إعادة الموظف على رأس العمل
              </h3>
              <button className="del-btn" onClick={() => setRehireModalEmp(null)} disabled={isRehiring}>✕</button>
            </div>

            <form onSubmit={handleConfirmRehire}>
              <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: '10px', padding: '12px 16px', marginBottom: '16px', color: '#166534', fontSize: '13px' }}>
                هل تريد إعادة الموظف <strong>{rehireModalEmp.name} ({rehireModalEmp.code})</strong> إلى الخدمة وعلى رأس العمل؟
                <div style={{ fontSize: '12px', color: '#15803d', marginTop: '4px' }}>
                  ⭐ سيعود الموظف لكافة سجلاته السابقة (البصمات، الورديات، الرواتب، الأذونات، والتقييمات) مع تفعيل حسابه وبصمته فوراً.
                </div>
              </div>

              <div className="field" style={{ marginBottom: '12px' }}>
                <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>تاريخ مباشرة العمل / العودة *</label>
                <input
                  type="date"
                  value={rehireDate}
                  onChange={(e) => setRehireDate(e.target.value)}
                  required
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
                />
              </div>

              <div className="field" style={{ marginBottom: '12px' }}>
                <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>الفرع المسند إليه *</label>
                <select
                  value={rehireBranchId}
                  onChange={(e) => setRehireBranchId(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px' }}
                >
                  <option value="main">المركز الرئيسي / عام</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>

              {/* سعر الساعة المؤكد للعودة */}
              <div className="field" style={{ marginBottom: '12px' }}>
                <label style={{ fontSize: '12.5px', fontWeight: 'bold', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>💰 سعر الساعة المعتمد للعودة (ج.م/ساعة) *</span>
                  {rehireModalEmp && (
                    <span style={{ fontSize: '11px', color: '#047857', background: '#ecfdf5', padding: '1px 6px', borderRadius: '4px', border: '1px solid #a7f3d0' }}>
                      السعر السابق: {rehireModalEmp.salary || rehireModalEmp.hourlyRate || 0} ج.م
                    </span>
                  )}
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    placeholder="أدخل سعر الساعة الجديد..."
                    value={rehireHourlyRate}
                    onChange={(e) => setRehireHourlyRate(e.target.value)}
                    required
                    style={{ width: '100%', padding: '8px 12px', paddingLeft: '50px', borderRadius: '8px', border: '1.5px solid #059669', fontSize: '13.5px', fontWeight: 'bold', background: '#fff' }}
                  />
                  <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontSize: '12px', color: '#059669', fontWeight: 'bold' }}>
                    ج.م/س
                  </span>
                </div>
              </div>

              <div className="field" style={{ marginBottom: '16px' }}>
                <label style={{ fontSize: '12.5px', fontWeight: 'bold' }}>ملاحظات وتفاصيل إعادة التعيين</label>
                <textarea
                  rows={2}
                  placeholder="ملاحظات قرار المباشرة والعودة..."
                  value={rehireNotes}
                  onChange={(e) => setRehireNotes(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '13px', resize: 'vertical' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', borderTop: '1px solid var(--border)', paddingTop: '14px' }}>
                <button type="button" className="btn btn-ghost" onClick={() => setRehireModalEmp(null)} disabled={isRehiring}>
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="btn btn-start"
                  style={{ background: '#059669', color: '#fff', fontWeight: 'bold', padding: '8px 20px' }}
                  disabled={isRehiring}
                >
                  {isRehiring ? '⏳ جاري الحفظ...' : '✅ تأكيد العودة على رأس العمل'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Employee Photo Preview Lightbox Modal ── */}
      {previewPhotoEmp && (
        <div
          className="modal-backdrop"
          style={{
            zIndex: 1500,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(4px)',
            padding: '20px'
          }}
          onClick={() => setPreviewPhotoEmp(null)}
        >
          <div
            className="modal-content"
            style={{
              maxWidth: '480px',
              width: '100%',
              background: 'var(--surface)',
              borderRadius: '20px',
              overflow: 'hidden',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
              border: '1px solid var(--border)',
              animation: 'scaleUp 0.2s ease-out'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '14px 18px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--surface-muted)'
            }}>
              <div>
                <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: 'var(--text)' }}>
                  👤 {getEmpDisplayName(previewPhotoEmp)}
                </h4>
                <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                  كود: {previewPhotoEmp.code} · {previewPhotoEmp.jobTitle || 'موظف'}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPreviewPhotoEmp(null)}
                style={{ fontSize: '16px', padding: '4px 10px', borderRadius: '8px' }}
              >
                ✕
              </button>
            </div>

            <div style={{ padding: '16px', textAlign: 'center', background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '260px' }}>
              <img
                src={previewPhotoEmp.photoUrl || previewPhotoEmp.photo}
                alt={getEmpDisplayName(previewPhotoEmp)}
                style={{
                  maxWidth: '100%',
                  maxHeight: '420px',
                  objectFit: 'contain',
                  borderRadius: '12px'
                }}
              />
            </div>

            <div style={{ padding: '12px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--surface)' }}>
              <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                📍 {getBranchName(previewPhotoEmp.branchId)}
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPreviewPhotoEmp(null)}
                style={{ fontSize: '12.5px', fontWeight: 'bold' }}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL 4: SALARY & CONTRACTUAL ALLOWANCES DETAILS ── */}
      {selectedSalaryEmp && (
        <EmployeeSalaryDetailsModal
          emp={state.employees?.find(e => String(e.id) === String(selectedSalaryEmp.id)) || selectedSalaryEmp}
          branches={branches}
          jobs={getJobsList(state)}
          onClose={() => setSelectedSalaryEmp(null)}
          onEdit={() => {
            const target = state.employees?.find(e => String(e.id) === String(selectedSalaryEmp.id)) || selectedSalaryEmp;
            setSelectedSalaryEmp(null);
            openEditEmpModal(target);
          }}
        />
      )}

      {/* ── MODAL 5: SALARY INCREASES HUB & BULK DISPATCH ── */}
      {showSalaryIncreasesHub && (
        <SalaryIncreasesHub
          isOpen={showSalaryIncreasesHub}
          onClose={() => setShowSalaryIncreasesHub(false)}
          state={state}
          showToast={showToast}
        />
      )}

      {/* ── MODAL 6: EMPLOYEE CREDENTIALS & PASSWORDS DIRECTORY ── */}
      {showCredentialsModal && (
        <EmployeeCredentialsModal
          isOpen={showCredentialsModal}
          onClose={() => setShowCredentialsModal(false)}
          employees={state?.employees || []}
          branches={branches}
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          openEditEmpModal={openEditEmpModal}
        />
      )}
    </>
  );
}
