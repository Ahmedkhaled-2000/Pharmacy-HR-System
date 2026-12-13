import React, { useState, useEffect, useMemo } from 'react';
import { compressImage } from '../../utils/imageCompressor';
import { DEFAULT_JOBS, isManagementJob, DEFAULT_DEPARTMENTS, getJobsList, getDepartmentsList } from '../../utils/jobsHelper';
import { syncEmployeeEntireDrive } from '../../utils/googleDriveService';
import { normalizeState, parseAnnualLeaveBalance, fmt } from '../../utils/formatters';
import { getRealTodayStr } from '../../utils/timeEngine';
import { useUI } from '../../context/UIContext';
import { useAuth } from '../../context/AuthContext';
import { emitRevokeSession } from '../../utils/socketClient';
import SalaryIncreaseCertificateModal from './SalaryIncreaseCertificateModal';
import BranchWageModePanel, { WhatIfSalarySimulatorModal } from './BranchWageModePanel';
import {
  buildBranchWageSavePayload,
  buildSimulatedEmployeeForWhatIf,
  computeBranchPreviewRates,
  getFixedLogicBadgeLabel,
  normalizeBranchWageFormState,
  resolveActiveCycleMonth
} from '../../utils/wageFormHelper';
import {
  aggregateEmployeeAllowancesRollup,
  normalizeBranchAllowancesHelper,
  resolveEffectiveBranchHireDate
} from '../../utils/wagePolicyHelper';
import { sanitizeRosterSchedulePreHire } from '../../utils/rosterEngine';

export default function EmployeeFileModal({
  isOpen,
  onClose,
  editingEmp,
  emp,
  branches = [],
  allEmployees = [],
  jobs = DEFAULT_JOBS,
  departments = DEFAULT_DEPARTMENTS,
  onSave,
  handleFileUpload,
  executeWithOwnerGuard: propExecuteWithOwnerGuard,
  state,
  setState,
  saveState,
  showToast
}) {
  const { showConfirm, executeWithOwnerGuard: contextExecuteWithOwnerGuard } = useUI();
  const { authRole } = useAuth?.() || {};
  const executeWithOwnerGuard = propExecuteWithOwnerGuard || contextExecuteWithOwnerGuard;
  const currentEmp = editingEmp || emp;
  const isRecruitmentDraft = Boolean(currentEmp && currentEmp.isFromRecruitment && !currentEmp.id);

  // Reactively derive jobs and departments from state if custom ones exist
  const effectiveJobs = (jobs && jobs !== DEFAULT_JOBS && jobs.length > 0)
    ? jobs
    : (state ? getJobsList(state) : (jobs || DEFAULT_JOBS));
  const effectiveDepartments = (departments && departments !== DEFAULT_DEPARTMENTS && departments.length > 0)
    ? departments
    : (state ? getDepartmentsList(state) : (departments || DEFAULT_DEPARTMENTS));

  const [activeTab, setActiveTab] = useState('personal'); // 'personal' | 'job' | 'financial' | 'documents'

  // Escape key listener for keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Google Drive Cloud State
  const [driveFolderId, setDriveFolderId] = useState('');
  const [driveFolderUrl, setDriveFolderUrl] = useState('');
  const [biometricFolderId, setBiometricFolderId] = useState('');
  const [driveLastSyncAt, setDriveLastSyncAt] = useState('');
  const [isDriveSyncing, setIsDriveSyncing] = useState(false);
  const [driveSyncMsg, setDriveSyncMsg] = useState('');

  // 1. Personal Data
  const [name, setName] = useState('');
  const [nickname, setNickname] = useState('');
  const [phone, setPhone] = useState('');
  const [phones, setPhones] = useState([
    { id: '1', number: '', type: 'mobile' }
  ]);
  const [email, setEmail] = useState('');
  const [relativePhone, setRelativePhone] = useState('');
  const [nationalId, setNationalId] = useState('');
  const [dob, setDob] = useState('');
  const [address, setAddress] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [maritalStatus, setMaritalStatus] = useState('أعزب');

  // Employee Photo Upload Handler
  const handlePhotoUpload = async (e) => {
    const file = e.target?.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      if (showToast) showToast('حجم الصورة كبير جداً، يرجى اختيار صورة أقل من 10 ميجابايت');
      else alert('حجم الصورة كبير جداً، يرجى اختيار صورة أقل من 10 ميجابايت');
      if (e?.target) e.target.value = '';
      return;
    }

    try {
      if (handleFileUpload) {
        await handleFileUpload(e, (url) => setPhotoUrl(url));
      } else {
        const compressedDataUrl = await compressImage(file, 1000, 0.75);
        setPhotoUrl(compressedDataUrl);
        if (showToast) showToast('تم رفع وتجهيز الصورة بنجاح');
      }
    } catch (err) {
      console.error('Failed to upload employee photo:', err);
      if (showToast) showToast('حدث خطأ أثناء رفع الصورة');
    } finally {
      if (e?.target) e.target.value = '';
    }
  };

  // Phone list handlers
  const handleAddPhoneField = () => {
    setPhones([
      ...phones,
      { id: Date.now().toString() + '_' + Math.random().toString(36).substr(2, 4), number: '', type: 'mobile' }
    ]);
  };

  const handlePhoneChange = (id, field, value) => {
    setPhones(phones.map(p => {
      if (p.id === id) {
        if (field === 'number') {
          // Numbers only validation
          const numericOnly = value.replace(/\D/g, '');
          return { ...p, number: numericOnly };
        }
        return { ...p, [field]: value };
      }
      return p;
    }));
  };

  const handleRemovePhoneField = (id) => {
    if (phones.length <= 1) {
      setPhones([{ id: '1', number: '', type: 'mobile' }]);
      return;
    }
    setPhones(phones.filter(p => p.id !== id));
  };

  // 2. Job Data
  const [code, setCode] = useState('');
  const [jobTitle, setJobTitle] = useState('صيدلي');
  const [department, setDepartment] = useState('الصيدلية');
  
  // 3. Financial & Branches & Schedule (Multi-Branch Support)
  const activePayrollCycle = resolveActiveCycleMonth(state?.orgSettings);
  const [isFloatingStaff, setIsFloatingStaff] = useState(false); // موظف حر / بدون فرع أساسي (Floating Pool Staff)
  const [branchesDetails, setBranchesDetails] = useState([
    normalizeBranchWageFormState({ id: Date.now().toString(), branchId: '', salary: '', workHours: '', workDays: '', breakHours: '' }, null, activePayrollCycle)
  ]);
  // Preserved/Archived financial data for branches the employee was unassigned from
  const [archivedBranchesDetails, setArchivedBranchesDetails] = useState([]);
  const [selectedAllowanceBranchIdx, setSelectedAllowanceBranchIdx] = useState(0);
  const [isWhatIfOpen, setIsWhatIfOpen] = useState(false);

  const earliestPunchByBranch = useMemo(() => {
    const map = {};
    const punchesList = Array.isArray(state?.punches) ? state.punches : [];
    if (!currentEmp || (!currentEmp.id && !currentEmp.code) || punchesList.length === 0) return map;
    const targetId = currentEmp.id ? String(currentEmp.id).trim() : '';
    const targetCode = currentEmp.code ? String(currentEmp.code).trim().toLowerCase() : '';
    punchesList.forEach((p) => {
      if (!p || p.ignored) return;
      const pEmpId = p.employeeId ? String(p.employeeId).trim() : '';
      const pEmpCode = p.employeeCode ? String(p.employeeCode).trim().toLowerCase() : '';
      const matchesEmp = (targetId && pEmpId === targetId) || (targetCode && pEmpCode === targetCode);
      if (!matchesEmp) return;
      const rawDate = String(p.date || p.punchDate || (p.timestamp ? String(p.timestamp).slice(0, 10) : '')).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) return;
      const bKey = String(p.branchId || '').trim();
      if (!bKey) return;
      if (!map[bKey] || rawDate < map[bKey]) {
        map[bKey] = rawDate;
      }
    });
    return map;
  }, [state?.punches, currentEmp]);

  const updateBranchAllowancesByIdx = (branchIdx, patch) => {
    setBranchesDetails((prev) =>
      prev.map((bd, i) => {
        if (i !== branchIdx) return bd;
        const curr = normalizeBranchAllowancesHelper(bd, null, { allowRootFallback: false });
        const nextNorm = normalizeBranchAllowancesHelper(
          { allowances: { ...curr, ...patch, hasExplicitConfig: true } },
          null,
          { allowRootFallback: false }
        );
        return {
          ...bd,
          allowances: { ...nextNorm, hasExplicitConfig: true }
        };
      })
    );
  };

  // Allowances are stored & edited per-branch inside branchesDetails[i].allowances (rolled up cleanly on save)

  // Salary Increases / Raises States (سجل الزيادات السنوية والاستثنائية)
  const [salaryIncreases, setSalaryIncreases] = useState([]);
  const [showIncreasesModal, setShowIncreasesModal] = useState(false);
  const [newRaiseType, setNewRaiseType] = useState('annual'); // 'annual' | 'exceptional' | 'adjustment'
  const [newRaiseDecisionDate, setNewRaiseDecisionDate] = useState('');
  const [newRaiseDate, setNewRaiseDate] = useState('');
  const [newRaiseRateBefore, setNewRaiseRateBefore] = useState('');
  const [newRaiseRateAfter, setNewRaiseRateAfter] = useState('');
  const [newRaiseNotes, setNewRaiseNotes] = useState('');

  // Certificate Modal State
  const [isCertModalOpen, setIsCertModalOpen] = useState(false);
  const [certModalIncreaseRecord, setCertModalIncreaseRecord] = useState(null);

  const handleOpenCertificateModal = (incRecord = null) => {
    setCertModalIncreaseRecord(incRecord);
    setIsCertModalOpen(true);
  };

  const handleOpenIncreasesModal = () => {
    const currentRate = (branchesDetails && branchesDetails[0]?.salary !== undefined && branchesDetails[0]?.salary !== '')
      ? branchesDetails[0].salary
      : (editingEmp?.salary || '0');
    const today = getRealTodayStr();
    setNewRaiseRateBefore(String(parseFloat(currentRate) || 0));
    setNewRaiseRateAfter('');
    setNewRaiseNotes('');
    setNewRaiseType('annual');
    setNewRaiseDecisionDate(today);
    setNewRaiseDate(today);
    setShowIncreasesModal(true);
  };

  const handleAddNewRaise = (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const rateBeforeNum = parseFloat(newRaiseRateBefore) || 0;
    const rateAfterNum = parseFloat(newRaiseRateAfter) || 0;

    if (!rateAfterNum || rateAfterNum <= 0) {
      if (showToast) showToast('⚠️ يرجى إدخال سعر الساعة بعد الزيادة بشكل صحيح (أكبر من صفر)');
      else alert('يرجى إدخال سعر الساعة بعد الزيادة بشكل صحيح (أكبر من صفر)');
      return;
    }

    if (!newRaiseDate) {
      if (showToast) showToast('⚠️ يرجى تحديد تاريخ تطبيق الزيادة');
      else alert('يرجى تحديد تاريخ تطبيق الزيادة');
      return;
    }

    const diff = Math.round((rateAfterNum - rateBeforeNum) * 100) / 100;
    const pct = rateBeforeNum > 0 ? Math.round(((rateAfterNum - rateBeforeNum) / rateBeforeNum) * 1000) / 10 : 0;
    const decDate = newRaiseDecisionDate || newRaiseDate;
    const decNumber = `INC-${decDate.replace(/[^0-9]/g, '')}-${code || editingEmp?.code || 'EMP'}`;

    const newRaiseItem = {
      id: 'inc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      type: newRaiseType, // 'annual' | 'exceptional' | 'adjustment'
      decisionDate: decDate,
      decisionNumber: decNumber,
      effectiveDate: newRaiseDate,
      rateBefore: rateBeforeNum,
      rateAfter: rateAfterNum,
      diffAmount: diff,
      percentage: pct,
      notes: newRaiseNotes?.trim() || '',
      createdAt: new Date().toISOString()
    };

    const updatedIncreases = [newRaiseItem, ...salaryIncreases];
    setSalaryIncreases(updatedIncreases);

    // تحديث سعر الساعة الحالي تلقائياً للفرع المعين به الموظف
    const updatedBd = branchesDetails.map((b, i) => i === 0 ? { ...b, salary: String(rateAfterNum) } : b);
    setBranchesDetails(updatedBd);

    // تفريغ النموذج وتحديث سعر الأساس للزيادة القادمة
    setNewRaiseRateBefore(String(rateAfterNum));
    setNewRaiseRateAfter('');
    setNewRaiseNotes('');

    if (showToast) {
      const typeLabel = newRaiseType === 'exceptional' ? 'الزيادة الاستثنائية' : (newRaiseType === 'adjustment' ? 'التعديل الهيكلي' : 'الزيادة السنوية');
      showToast(`✅ تم إدراج ${typeLabel} بنجاح وتحديث سعر الساعة الحالي للموظف إلى ${rateAfterNum} ج.م`);
    }
  };

  const handleRemoveRaise = (raiseId) => {
    if (window.confirm('هل أنت متأكد من حذف هذا السجل من سجل الزيادات والعلاوات؟')) {
      setSalaryIncreases(salaryIncreases.filter(item => item.id !== raiseId));
      if (showToast) showToast('تم حذف سجل الزيادة بنجاح');
    }
  };

  const handleBranchRowChange = (idx, patch) => {
    setBranchesDetails((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  // Branch Selection & Re-activation Handler
  const handleBranchSelectChange = (idx, selectedBranchId) => {
    const newBd = [...branchesDetails];
    
    // Check if the selected branch has previously saved financial data in archivedBranchesDetails
    const foundArchived = archivedBranchesDetails.find(ab => String(ab.branchId) === String(selectedBranchId));
    
    if (foundArchived) {
      // Re-activate previously saved financial configuration (including wageMode, fixedSalaryConfig, wageHistory)!
      const restored = normalizeBranchWageFormState(
        {
          ...foundArchived,
          id: newBd[idx]?.id || foundArchived.id,
          branchId: selectedBranchId
        },
        null,
        activePayrollCycle
      );
      newBd[idx] = restored;
      // Remove from archived list since it is now active
      setArchivedBranchesDetails(prev => prev.filter(ab => String(ab.branchId) !== String(selectedBranchId)));
    } else {
      newBd[idx] = {
        ...newBd[idx],
        branchId: selectedBranchId
      };
    }
    setBranchesDetails(newBd);
  };

  // Branch Removal Handler (Preserves financial data in archivedBranchesDetails)
  const handleRemoveActiveBranch = (idx) => {
    const targetBranch = branchesDetails[idx];
    if (targetBranch && targetBranch.branchId && targetBranch.branchId.trim()) {
      const bId = targetBranch.branchId.trim();
      const branchObj = branches.find(b => String(b.id) === String(bId));
      
      // Preserve financial data (including wageMode, fixedSalaryConfig, wageHistory) in archivedBranchesDetails
      setArchivedBranchesDetails(prev => {
        const filtered = prev.filter(ab => String(ab.branchId) !== String(bId));
        const normalizedArchived = normalizeBranchWageFormState(
          {
            ...targetBranch,
            id: Date.now().toString() + '_' + Math.random().toString(36).substr(2, 4),
            branchId: bId,
            branchName: branchObj ? branchObj.name : (targetBranch.branchName || 'فرع غير معروف'),
            branchCode: branchObj ? branchObj.branchCode : '',
            archivedAt: new Date().toISOString()
          },
          null,
          activePayrollCycle
        );
        return [...filtered, normalizedArchived];
      });
    }

    if (branchesDetails.length <= 1) {
      setBranchesDetails([normalizeBranchWageFormState({ id: Math.random().toString(), branchId: '', salary: '', workHours: '', workDays: '', breakHours: '' }, null, activePayrollCycle)]);
    } else {
      setBranchesDetails(branchesDetails.filter((_, i) => i !== idx));
    }
  };

  // Permanently delete an archived branch salary record
  const handleDeleteArchivedBranch = async (branchIdToDelete) => {
    const target = archivedBranchesDetails.find(ab => String(ab.branchId) === String(branchIdToDelete));
    const branchName = target?.branchName || branches.find(b => String(b.id) === String(branchIdToDelete))?.name || 'هذا الفرع';
    const isConfirmed = await showConfirm({
      title: 'حذف سجل راتب الفرع المؤرشف',
      message: `هل أنت متأكد من حذف بيانات وراتب "${branchName}" نهائياً من سجل الموظف؟`,
      confirmText: 'تأكيد الحذف',
      cancelText: 'إلغاء وتراجع',
      type: 'danger',
      icon: '🏢'
    });
    if (isConfirmed) {
      setArchivedBranchesDetails(prev => prev.filter(ab => String(ab.branchId) !== String(branchIdToDelete)));
    }
  };

  const [hireDate, setHireDate] = useState('');
  const [contractType, setContractType] = useState('دوام كامل');
  const [status, setStatus] = useState('على رأس العمل'); // 'على رأس العمل' | 'تم الاستقالة'
  const [terminationReason, setTerminationReason] = useState('');
  const [password, setPassword] = useState('');
  const [annualLeaveBalance, setAnnualLeaveBalance] = useState('21');
  const [compOffBalance, setCompOffBalance] = useState('0');
  const [noMonthlySchedule, setNoMonthlySchedule] = useState(false);
  const [weeklyRestDays, setWeeklyRestDays] = useState(['الجمعة']);

  // 4. Documents Data (Array of { id, title, fileUrl, fileType, uploadedAt })
  const [documents, setDocuments] = useState([]);
  const [newDocTitle, setNewDocTitle] = useState('');
  const [selectedDocType, setSelectedDocType] = useState('الرقم القومي');
  const [previewDoc, setPreviewDoc] = useState(null);
  const [codeError, setCodeError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setActiveTab('personal');
    }
    if (editingEmp) {
      if (Array.isArray(editingEmp.phones) && editingEmp.phones.length > 0) {
        setPhones(editingEmp.phones.map((p, idx) => ({
          id: (typeof p === 'object' && p?.id) || String(idx + 1),
          number: typeof p === 'string' ? String(p).replace(/\D/g, '') : (p?.number ? String(p.number).replace(/\D/g, '') : ''),
          type: (typeof p === 'object' && p?.type) || 'mobile'
        })));
      } else if (editingEmp.phone && String(editingEmp.phone).trim()) {
        setPhones([
          { id: '1', number: String(editingEmp.phone).replace(/\D/g, ''), type: 'mobile' }
        ]);
      } else {
        setPhones([
          { id: '1', number: '', type: 'mobile' }
        ]);
      }

      setName(editingEmp.name || '');
      setNickname(editingEmp.nickname || '');
      setPhone(editingEmp.phone || '');
      setEmail(editingEmp.email || '');
      setRelativePhone(String(editingEmp.relativePhone || editingEmp.emergencyPhone || '').replace(/\D/g, ''));
      setNationalId(String(editingEmp.nationalId || '').replace(/\D/g, ''));
      setDob(editingEmp.dob || '');
      setAddress(editingEmp.address || '');
      setPhotoUrl(editingEmp.photoUrl || '');
      setMaritalStatus(editingEmp.maritalStatus || 'أعزب');

      let initialEmpCode = String(editingEmp.code || editingEmp.username || '').trim();
      if (!initialEmpCode) {
        const existingCodes = (allEmployees || [])
          .map(e => parseInt(String(e.code || '').replace(/\D/g, ''), 10))
          .filter(n => !isNaN(n) && n > 0 && n < 99999);
        initialEmpCode = existingCodes.length > 0 ? String(Math.max(...existingCodes) + 1) : '101';
      }
      setCode(initialEmpCode);
      setJobTitle(editingEmp.jobTitle || 'صيدلي');
      setDepartment(editingEmp.department || jobs.find(j => j.title === editingEmp.jobTitle)?.department || departments[0] || 'الصيدلية');

      // Load branchesDetails if they exist, otherwise fallback to legacy fields (per-branch allowances hydrated automatically)
      let loadedActiveBranches = [];
      if (editingEmp.branchesDetails && editingEmp.branchesDetails.length > 0) {
        loadedActiveBranches = editingEmp.branchesDetails.map((bd, idx) =>
          normalizeBranchWageFormState(
            { ...bd, id: bd.id || Math.random().toString() },
            editingEmp,
            activePayrollCycle,
            idx
          )
        );
      } else {
        loadedActiveBranches = [
          normalizeBranchWageFormState(
            {
              id: Math.random().toString(),
              branchId: editingEmp.branchId || (branches[0]?.id || ''),
              salary: editingEmp.salary,
              workHoursPerDay: editingEmp.workHoursPerDay,
              workHours: editingEmp.workHours,
              workDaysPerMonth: editingEmp.workDaysPerMonth,
              workDays: editingEmp.workDays,
              breakHours: editingEmp.breakHours,
              defaultBreakHours: editingEmp.defaultBreakHours,
              wageMode: editingEmp.wageMode,
              fixedSalaryConfig: editingEmp.fixedSalaryConfig,
              wageHistory: editingEmp.wageHistory
            },
            editingEmp,
            activePayrollCycle,
            0
          )
        ];
      }
      setBranchesDetails(loadedActiveBranches);
      setSelectedAllowanceBranchIdx(0);

      // Load preserved / archived branch salaries (retaining wageMode, fixedSalaryConfig, wageHistory)
      const activeIdsSet = new Set(loadedActiveBranches.map(b => String(b.branchId)).filter(Boolean));
      const rawArchived = editingEmp.archivedBranchesDetails || editingEmp.inactiveBranchesDetails || [];
      const cleanArchived = rawArchived
        .filter(ab => ab.branchId && !activeIdsSet.has(String(ab.branchId)))
        .map(ab => {
          const bObj = branches.find(b => String(b.id) === String(ab.branchId));
          return normalizeBranchWageFormState(
            {
              ...ab,
              id: ab.id || Math.random().toString(),
              branchName: ab.branchName || (bObj ? bObj.name : 'فرع غير معروف'),
              branchCode: ab.branchCode || (bObj ? bObj.branchCode : ''),
              archivedAt: ab.archivedAt || new Date().toISOString()
            },
            null,
            activePayrollCycle
          );
        });
      setArchivedBranchesDetails(cleanArchived);
      setIsFloatingStaff(Boolean(editingEmp.isFloatingStaff || editingEmp.isFloating || editingEmp.isRoaming || (editingEmp.isMultiBranch && editingEmp.primaryBranchId === null)));

      setHireDate(editingEmp.hireDate || '');
      setContractType(editingEmp.contractType || 'دوام كامل');
      const rawStatus = editingEmp.status || (editingEmp.is_active === false ? 'تم الاستقالة' : 'على رأس العمل');
      const isActuallyActive = editingEmp.is_active !== false && rawStatus === 'على رأس العمل';
      setStatus(isActuallyActive ? 'على رأس العمل' : 'تم الاستقالة');
      setTerminationReason(editingEmp.terminationReason || editingEmp.suspension_reason || '');
      setPassword(editingEmp.password || '');

      setAnnualLeaveBalance(editingEmp.annualLeaveBalance !== undefined && editingEmp.annualLeaveBalance !== null && editingEmp.annualLeaveBalance !== '' ? String(editingEmp.annualLeaveBalance) : '21');
      setCompOffBalance(editingEmp.compOffBalance !== undefined && editingEmp.compOffBalance !== null && editingEmp.compOffBalance !== '' ? String(editingEmp.compOffBalance) : '0');
      setNoMonthlySchedule(Boolean(editingEmp.noMonthlySchedule));
      setWeeklyRestDays(
        Array.isArray(editingEmp.weeklyRestDays) && editingEmp.weeklyRestDays.length > 0
          ? editingEmp.weeklyRestDays
          : ['الجمعة']
      );

      setDocuments(Array.isArray(editingEmp.documents) ? editingEmp.documents.filter(d => d && d.fileUrl) : []);
      setSalaryIncreases(Array.isArray(editingEmp.salaryIncreases) ? [...editingEmp.salaryIncreases] : []);

      setDriveFolderId(editingEmp.driveFolderId || '');
      setDriveFolderUrl(editingEmp.driveFolderUrl || '');
      setBiometricFolderId(editingEmp.biometricFolderId || '');
      setDriveLastSyncAt(editingEmp.driveLastSyncAt || '');
    } else {
      setSalaryIncreases([]);
      setName('');
      setPhone('');
      setPhones([
        { id: '1', number: '', type: 'mobile' }
      ]);
      setRelativePhone('');
      setNationalId('');
      setDob('');
      setAddress('');
      setPhotoUrl('');
      setMaritalStatus('أعزب');

      setDriveFolderId('');
      setDriveFolderUrl('');
      setBiometricFolderId('');
      setDriveLastSyncAt('');

      const existingCodes = (allEmployees || [])
        .map(e => parseInt(String(e.code || '').replace(/\D/g, ''), 10))
        .filter(n => !isNaN(n) && n > 0 && n < 99999);
      const nextSuggestedCode = existingCodes.length > 0 ? String(Math.max(...existingCodes) + 1) : '101';
      setCode(nextSuggestedCode);
      const defaultJob = jobs[0]?.title || '';
      setJobTitle(defaultJob);
      setDepartment(jobs[0]?.department || departments[0] || 'الصيدلية');
      setSelectedAllowanceBranchIdx(0);

      setBranchesDetails([
        normalizeBranchWageFormState(
          { id: Math.random().toString(), branchId: branches[0]?.id || '', salary: '', workHours: '', workDays: '', breakHours: '' },
          null,
          activePayrollCycle
        )
      ]);
      setArchivedBranchesDetails([]);
      setIsFloatingStaff(false);
      
      setHireDate(new Date().toISOString().slice(0, 10));
      setContractType('دوام كامل');
      setStatus('على رأس العمل');
      setTerminationReason('');
      setPassword('');

      setAnnualLeaveBalance('21');
      setCompOffBalance('0');
      setNoMonthlySchedule(false);
      setWeeklyRestDays(['الجمعة']);

      setDocuments([]);
    }
    setCodeError('');
  }, [editingEmp, isOpen]);

  if (!isOpen) return null;

  // Handle unique code verification
  const handleCodeChange = (val) => {
    setCode(val);
    const cleanVal = val.trim().toLowerCase();
    if (!cleanVal) {
      setCodeError('');
      return;
    }
    const exists = allEmployees.some(
      (e) => ((e.code && e.code.trim().toLowerCase() === cleanVal) || (e.username && e.username.trim().toLowerCase() === cleanVal)) && 
             e.id !== (editingEmp ? editingEmp.id : null)
    );
    const branchConflict = branches.find(
      (b) => b.username && b.username.trim().toLowerCase() === cleanVal
    );
    if (exists) {
      setCodeError('⚠️ هذا الكود مستخدم بالفعل لموظف آخر');
    } else if (branchConflict) {
      setCodeError(`⚠️ هذا الكود مستخدم بالفعل كاسم مستخدم لفرع "${branchConflict.name}"`);
    } else {
      setCodeError('');
    }
  };

  // Handle document management
  const handleAddCustomDocument = () => {
    if (!newDocTitle.trim()) return;
    const newDoc = {
      id: `doc_${Date.now()}`,
      title: newDocTitle.trim(),
      fileUrl: '',
      fileType: 'image',
      fileName: ''
    };
    setDocuments((prevDocs) => [...prevDocs, newDoc]);
    setNewDocTitle('');
  };

  const handleDocFileUpload = async (e, docId) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      const fileUrl = await compressImage(file, 1600, 0.85);
      setDocuments((prevDocs) =>
        prevDocs.map((d) =>
          d.id === docId
            ? {
                ...d,
                fileUrl,
                fileName: file.name,
                fileType: isPdf ? 'application/pdf' : (file.type || 'image/jpeg'),
                uploadedAt: new Date().toISOString(),
                driveFileId: null,
                driveViewLink: null,
                driveDownloadUrl: null
              }
            : d
        )
      );
    } catch (err) {
      console.error('Error reading/compressing doc file:', err);
    }
  };

  const handleDeleteDocument = (docId) => {
    setDocuments((prevDocs) => prevDocs.filter((d) => d.id !== docId));
  };

  const handleManualDriveSync = async () => {
    const driveConfig = state?.orgSettings?.driveConfig;
    if (!driveConfig || !driveConfig.enabled || !driveConfig.serviceUrl) {
      alert('⚠️ خدمة Google Drive غير مفعلة. يرجى تفعيلها وإدخال رابط الخدمة من شاشة الإعدادات ➔ أرشفة Google Drive.');
      return;
    }

    setIsDriveSyncing(true);
    setDriveSyncMsg('جاري الاتصال بـ Google Drive...');

    const validPhones = phones.filter(p => p.number && p.number.trim());
    const primaryPhone = validPhones[0]?.number || '';

    const empDataToSync = {
      id: currentEmp?.id || `emp_${Date.now()}`,
      name: name.trim(),
      code: code.trim(),
      jobTitle: jobTitle.trim(),
      department: department || 'الصيدلية',
      phone: primaryPhone,
      phones: validPhones,
      relativePhone: relativePhone.trim(),
      nationalId: nationalId.trim(),
      dob,
      address,
      photoUrl,
      maritalStatus,
      contractType,
      hireDate,
      status,
      annualLeaveBalance: parseAnnualLeaveBalance(annualLeaveBalance, 21),
      compOffBalance: parseFloat(compOffBalance) || 0,
      branchesDetails,
      documents,
      driveFolderId,
      driveFolderUrl,
      biometricFolderId
    };

    const res = await syncEmployeeEntireDrive(empDataToSync, state.orgSettings, (msg) => setDriveSyncMsg(msg));
    setIsDriveSyncing(false);

    if (res.success && res.updatedEmp) {
      setDriveFolderId(res.updatedEmp.driveFolderId);
      setDriveFolderUrl(res.updatedEmp.driveFolderUrl);
      setBiometricFolderId(res.updatedEmp.biometricFolderId);
      setDocuments(res.updatedEmp.documents || documents);
      setDriveLastSyncAt(res.updatedEmp.driveLastSyncAt || new Date().toISOString());

      if (setState && state) {
        const updatedEmps = (state.employees || []).map(e => 
          String(e.id) === String(res.updatedEmp.id) ? res.updatedEmp : e
        );
        const updatedState = { ...state, employees: updatedEmps };
        setState(updatedState);
        if (saveState) saveState(updatedState);
      }
      if (showToast) showToast('✅ تمت مزامنة ملف الموظف ومستنداته وصور البصمة مع Google Drive بنجاح');
      else alert('✅ تمت مزامنة ملف الموظف ومستنداته وصور البصمة مع Google Drive بنجاح');
    } else {
      const errText = res.error || res.reason || 'تعذر استكمال المزامنة';
      if (showToast) showToast(`❌ فشل المزامنة: ${errText}`);
      else alert(`❌ فشل المزامنة: ${errText}`);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (codeError) {
      if (showToast) showToast('⚠️ يرجى تصحيح كود الموظف قبل الحفظ');
      else alert('يرجى تصحيح كود الموظف قبل الحفظ');
      return;
    }

    if (!name.trim()) {
      if (showToast) showToast('⚠️ يرجى إدخال اسم الموظف');
      else alert('يرجى إدخال اسم الموظف');
      return;
    }

    const cleanCode = String(code || '').trim().toLowerCase();
    if (!cleanCode) {
      if (showToast) showToast('⚠️ يرجى إدخال كود الموظف');
      else alert('يرجى إدخال كود الموظف');
      return;
    }

    // Double check duplicate employee code
    const isEmpDuplicate = allEmployees.some((e) => {
      const isCodeMatch = (e.code && String(e.code).trim().toLowerCase() === cleanCode) ||
                          (e.username && String(e.username).trim().toLowerCase() === cleanCode);
      if (!isCodeMatch) return false;
      // إذا كان هذا السجل هو نفس الموظف الجاري تعديله فليس تعارضاً
      if (editingEmp) {
        if (editingEmp.id && String(e.id) === String(editingEmp.id)) return false;
        if (editingEmp.code && String(e.code).trim().toLowerCase() === String(editingEmp.code).trim().toLowerCase()) return false;
        if (editingEmp.nationalId && e.nationalId && String(e.nationalId).replace(/\D/g, '') === String(editingEmp.nationalId).replace(/\D/g, '')) return false;
        if (editingEmp.recruitmentApplicationId && e.recruitmentApplicationId === editingEmp.recruitmentApplicationId) return false;
      }
      return true;
    });

    if (isEmpDuplicate) {
      if (showToast) showToast('⚠️ كود الموظف مستخدم بالفعل لموظف آخر');
      else alert('⚠️ كود الموظف مستخدم بالفعل لموظف آخر');
      return;
    }

    // Double check duplicate with any branch username
    const branchConflict = branches.find(
      (b) => b.username && String(b.username).trim().toLowerCase() === cleanCode
    );
    if (branchConflict) {
      const msg = `⚠️ لا يمكن استخدام هذا الكود لأنه مستخدم كاسم مستخدم لفرع "${branchConflict.name}"`;
      if (showToast) showToast(msg);
      else alert(msg);
      return;
    }

    // بناء حزمة الفروع والأجور مع حفظ wageMode و fixedSalaryConfig و wageHistory وبدلات كل فرع المؤرخة بالدورة
    const isMgmt = isManagementJob(jobTitle, jobs);
    const sanitizedBranchesForSave = branchesDetails.map((bd) => {
      const normAllow = normalizeBranchAllowancesHelper(bd, null, { allowRootFallback: false });
      return {
        ...bd,
        allowances: {
          ...normAllow,
          managementAllowance: isMgmt ? normAllow.managementAllowance : 0,
          hasExplicitConfig: true
        }
      };
    });
    const firstBd = sanitizedBranchesForSave[0] || {};
    const defaultBranchAssignmentId = firstBd.branchId || editingEmp?.branchId || branches[0]?.id || '';
    const wagePayload = buildBranchWageSavePayload({
      branchesDetails: sanitizedBranchesForSave,
      archivedBranchesDetails,
      editingEmp,
      branches,
      orgSettings: state?.orgSettings || {}
    });
    const finalBranchesDetails = wagePayload.branchesDetails;
    const validArchivedBranchesDetails = wagePayload.archivedBranchesDetails;

    const isTerminated = status === 'تم الاستقالة';
    if (isTerminated && !terminationReason.trim()) {
      if (showToast) showToast('⚠️ يرجى إدخال سبب الاستقالة / إنهاء الخدمة');
      else alert('يرجى إدخال سبب الاستقالة / إنهاء الخدمة');
      return;
    }

    const validPhones = phones
      .map((p, idx) => ({
        id: p.id || String(idx + 1),
        number: String(p.number || '').replace(/\D/g, '').trim(),
        type: p.type || 'mobile'
      }))
      .filter(p => p.number.length > 0);

    const primaryPhone = validPhones[0]?.number || (phone ? String(phone).replace(/\D/g, '').trim() : (editingEmp?.phone || ''));

    const rolledAllowances = wagePayload.rootAllowanceFields || aggregateEmployeeAllowancesRollup(finalBranchesDetails);

    const employeeData = {
      ...(editingEmp || {}),
      // ── حماية صارمة لمعرف الموظف: منع استعارة ID موظف آخر وتوليد ID فريد للجديد ──
      id: (() => {
        if (editingEmp?.id) return editingEmp.id;
        return `emp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      })(),
      recruitmentApplicationId: editingEmp?.recruitmentApplicationId || editingEmp?.applicationId || undefined,
      isFromRecruitment: undefined,
      name: name.trim(),
      nickname: (() => {
        const cleanNick = nickname.trim();
        if (!cleanNick) return name.trim();
        if (editingEmp && editingEmp.nickname === editingEmp.name && editingEmp.name !== name.trim()) {
          return name.trim();
        }
        return cleanNick;
      })(),
      phone: primaryPhone,
      phones: validPhones.length > 0 ? validPhones : (primaryPhone ? [{ id: '1', type: 'mobile', number: primaryPhone }] : []),
      email: email.trim(),
      relativePhone: relativePhone.trim(),
      emergencyPhone: relativePhone.trim(),
      nationalId: nationalId.trim(),
      dob,
      address,
      photoUrl,
      maritalStatus,
      code,
      username: code,
      jobTitle: jobTitle.trim(),
      department: department || (departments[0] || 'الصيدلية'),
      // Allowances (Rolled up from per-branch allowances so legacy & summary views stay 100% synced)
      ...rolledAllowances,
      managementAllowance: isMgmt ? (parseFloat(rolledAllowances.managementAllowance) || 0) : 0,
      // For backwards compatibility and main branch logic, sync branchesDetails[0] wageMode/fixedSalaryConfig/wageHistory onto root
      isFloatingStaff: Boolean(isFloatingStaff),
      primaryBranchId: isFloatingStaff ? null : (finalBranchesDetails[0]?.branchId || defaultBranchAssignmentId || ''),
      branchId: finalBranchesDetails[0]?.branchId || editingEmp?.branchId || defaultBranchAssignmentId || '',
      isMultiBranch: finalBranchesDetails.length > 1 || Boolean(isFloatingStaff),
      ...wagePayload.rootWageFields,
      // Store all active branches details here (تطهير أختام isPreHire القديمة عند تعديل تاريخ التعيين لكل فرع بعزل تام)
      branchesDetails: (finalBranchesDetails || []).map((bd) => {
        if (!bd || !bd.schedule || typeof bd.schedule !== 'object') return bd;
        const effBdHire = resolveEffectiveBranchHireDate({ hireDate, branchesDetails: finalBranchesDetails }, bd);
        return { ...bd, schedule: sanitizeRosterSchedulePreHire(bd.schedule, effBdHire) };
      }),
      // Store preserved/archived branch salaries here
      archivedBranchesDetails: validArchivedBranchesDetails,
      
      hireDate,
      contractType,
      status: isTerminated ? 'تم الاستقالة' : 'على رأس العمل',
      is_active: !isTerminated,
      fingerprint_active: !isTerminated,
      suspension_reason: isTerminated ? terminationReason.trim() : '',
      password,
      passwordChangedAt: (editingEmp && String(editingEmp.password || '').trim() !== String(password || '').trim())
        ? new Date().toISOString()
        : (editingEmp?.passwordChangedAt || null),
      sessionVersion: (editingEmp && String(editingEmp.password || '').trim() !== String(password || '').trim())
        ? (Number(editingEmp?.sessionVersion || 0)) + 1
        : (Number(editingEmp?.sessionVersion || 0)),
      annualLeaveBalance: parseAnnualLeaveBalance(annualLeaveBalance, 21),
      compOffBalance: parseFloat(compOffBalance) || 0,
      noMonthlySchedule: Boolean(noMonthlySchedule),
      weeklyRestDays: Array.isArray(weeklyRestDays) && weeklyRestDays.length > 0 ? weeklyRestDays : ['الجمعة'],
      salaryIncreases: Array.isArray(salaryIncreases) ? salaryIncreases : [],
      documents,
      driveFolderId,
      driveFolderUrl,
      biometricFolderId,
      driveLastSyncAt,
      updatedAt: new Date().toISOString(),
      createdAt: editingEmp?.createdAt || new Date().toISOString()
    };

    const performActualSave = async () => {
      if (isSaving) return;
      setIsSaving(true);
      try {
        const isPasswordChanged = editingEmp && String(editingEmp.password || '').trim() !== String(password || '').trim();
        if (isPasswordChanged) {
          emitRevokeSession({
            role: 'employee',
            targetId: employeeData.id,
            targetCode: employeeData.code,
            sessionVersion: employeeData.sessionVersion,
            reason: 'employee_password_changed'
          });
        }

        if (onSave) {
          await onSave(employeeData);
        } else if (setState) {
          const currentState = state || {};
          const cleanCode = String(employeeData.code || '').trim().toLowerCase();
          const cleanNid = String(employeeData.nationalId || '').replace(/\D/g, '');

          // ── تحديث مصفوفة الموظفين بدقة: عزل تام بين الإضافة والتعديل لمنع مسح أي موظف قائم ──
          let found = false;
          const updatedEmps = [];

          const isExistingEmpEdit = Boolean(editingEmp && editingEmp.id);

          if (isExistingEmpEdit) {
            // حالة تعديل موظف قائم: نستهدف فقط الموظف المحدد بمعرفه الأصلي
            const targetId = String(editingEmp.id);
            for (const e of (currentState.employees || [])) {
              if (String(e.id) === targetId) {
                updatedEmps.push({
                  ...e,
                  ...employeeData,
                  id: e.id,
                  updatedAt: new Date().toISOString()
                });
                found = true;
              } else {
                updatedEmps.push(e);
              }
            }
            if (!found) {
              updatedEmps.push({
                ...employeeData,
                updatedAt: new Date().toISOString()
              });
            }
          } else {
            // حالة إضافة موظف جديد أو تعيين مرشح توظيف: نحتفظ بكافة الموظفين القائمين 100% ونضيف الموظف الجديد
            for (const e of (currentState.employees || [])) {
              // تجنب التكرار إذا كان الموظف أضيف مسبقاً بنفس المعرف أو الكود
              if (String(e.id) === String(employeeData.id) || (cleanCode && e.code && String(e.code).trim().toLowerCase() === cleanCode)) {
                continue;
              }
              updatedEmps.push(e);
            }
            updatedEmps.push({
              ...employeeData,
              updatedAt: new Date().toISOString()
            });
          }

          // ── تحديث ومزامنة حالة طلب التوظيف في حال تعيين المرشح ──
          const recAppId = employeeData.recruitmentApplicationId;
          const recAppCode = employeeData.recruitmentApplicationCode;
          const empCleanName = String(employeeData.name || '').trim().toLowerCase();
          const empCleanPhone = String(employeeData.phone || '').replace(/\D/g, '');

          const updatedApplications = (currentState.recruitmentApplications || []).map(app => {
            const isTargetApp = (recAppId && String(app.id) === String(recAppId)) ||
                                (recAppCode && String(app.code) === String(recAppCode)) ||
                                (cleanNid && app.nationalId && String(app.nationalId).replace(/\D/g, '') === cleanNid) ||
                                (empCleanName && app.name && String(app.name).trim().toLowerCase() === empCleanName && (
                                  (empCleanPhone && app.phone && String(app.phone).replace(/\D/g, '') === empCleanPhone) ||
                                  (app.targetJobTitle && employeeData.jobTitle && app.targetJobTitle === employeeData.jobTitle)
                                ));
            if (isTargetApp) {
              return {
                ...app,
                status: 'hired',
                hiredAt: app.hiredAt || employeeData.hireDate || new Date().toISOString(),
                hiredEmployeeId: employeeData.id,
                hiredEmployeeCode: employeeData.code,
                updatedAt: new Date().toISOString()
              };
            }
            return app;
          });

          // ── تطهير سجل المحذوفات (_deletedIds) فوراً من أي كود أو معرف يخص هذا الموظف ──
          const keysToUnblock = new Set([
            String(employeeData.id),
            String(employeeData.id).toLowerCase(),
            `emp_${employeeData.id}`,
            `emp_${String(employeeData.id).toLowerCase()}`,
            `emp_del_${employeeData.id}`,
            `emp_del_${String(employeeData.id).toLowerCase()}`,
            cleanCode,
            `emp_${cleanCode}`,
            `emp_code_${cleanCode}`,
            `code_${cleanCode}`,
            cleanNid,
            `emp_nid_${cleanNid}`,
            `nid_${cleanNid}`
          ]);
          if (employeeData.username) {
            const u = String(employeeData.username).trim().toLowerCase();
            keysToUnblock.add(u);
            keysToUnblock.add(`emp_${u}`);
            keysToUnblock.add(`user_${u}`);
          }
          // فك الحظر مقتصر حصراً على الموظف الجاري حفظه أو تعديله فقط لمنع إحياء المحذوفين
          for (const app of (currentState.recruitmentApplications || [])) {
            if (app && app.status === 'hired') {
              if (app.hiredEmployeeId) {
                const aId = String(app.hiredEmployeeId).trim();
                keysToUnblock.add(aId);
                keysToUnblock.add(`emp_${aId}`);
                keysToUnblock.add(`emp_${aId.toLowerCase()}`);
              }
              if (app.hiredEmployeeCode) {
                const aCode = String(app.hiredEmployeeCode).trim();
                keysToUnblock.add(aCode);
                keysToUnblock.add(`emp_${aCode}`);
                keysToUnblock.add(`emp_code_${aCode}`);
              }
            }
          }
          const cleanedDeletedIds = (currentState._deletedIds || []).filter(
            d => d !== null && d !== undefined && !keysToUnblock.has(String(d).trim().toLowerCase())
          );

          // ── تطهير أختام isPreHire القديمة في جداول الموظف المحفوظة وفق تواريخ التعيين الجديدة لكل فرع بعزل تام ──
          const empMinGlobalHire = resolveEffectiveBranchHireDate(employeeData, null);
          const cleanedRosters = Array.isArray(currentState.rosters)
            ? currentState.rosters.map((r) => {
                if (!r || !r.schedule || typeof r.schedule !== 'object') return r;
                const matchEmp =
                  String(r.employeeId) === String(employeeData.id) ||
                  (employeeData.code && String(r.employeeCode) === String(employeeData.code));
                if (!matchEmp) return r;
                const isUnifiedR = Boolean(r.isUnifiedMaster || String(r.id || '').includes('unified'));
                const rHire = isUnifiedR
                  ? empMinGlobalHire
                  : resolveEffectiveBranchHireDate(employeeData, r.branchId || null);
                const cleanedSch = sanitizeRosterSchedulePreHire(r.schedule, rHire);
                if (cleanedSch === r.schedule) return r;
                return { ...r, schedule: cleanedSch, updatedAt: new Date().toISOString() };
              })
            : currentState.rosters;

          // تطبيع وضمان عدم وجود تكرار وإعادة توجيه أي علاقات
          const updatedState = normalizeState({
            ...currentState,
            employees: updatedEmps,
            rosters: cleanedRosters,
            recruitmentApplications: updatedApplications,
            _deletedIds: cleanedDeletedIds
          });

          // ── Optimistic UI: تحديث الواجهة فوراً بلا تأخير ──
          setState(updatedState);

          // ── حفظ وتأمين الحالة في السحابة والقاعدة المحلية مع التحقق الصارم ──
          if (saveState) {
            const saveRes = await saveState(updatedState);
            if (saveRes && saveRes.success === false && !saveRes.queued) {
              throw new Error(saveRes.error || 'تعذر حفظ وتأمين البيانات في السحابة');
            }
          }

          // ── Google Drive Sync في الخلفية (يستخدم updatedState لا state القديمة) ──
          const driveConfig = currentState?.orgSettings?.driveConfig;
          if (driveConfig?.enabled && driveConfig?.serviceUrl && driveConfig?.autoSyncOnEmployeeSave !== false) {
            syncEmployeeEntireDrive(employeeData, currentState.orgSettings)
              .then((res) => {
                if (res.success && res.updatedEmp) {
                  // نستخدم functional setState لضمان أننا نعمل على أحدث state
                  setState((latestState) => {
                    const finalEmps = (latestState.employees || []).map((e) =>
                      String(e.id) === String(res.updatedEmp.id) ? { ...e, ...res.updatedEmp } : e
                    );
                    const finalState = { ...latestState, employees: finalEmps };
                    if (saveState) saveState(finalState).catch(() => {});
                    return finalState;
                  });
                  if (showToast) showToast(`☁️ تم تحديث مجلد الموظف (${employeeData.name}) على Google Drive بنجاح`);
                }
              })
              .catch((err) => console.warn('Background Google Drive sync error:', err));
          }
        }

        if (showToast) {
          showToast(`✅ تم حفظ ملف الموظف (${employeeData.name}) بنجاح`);
        }

        onClose();
      } catch (err) {
        console.error('Save error:', err);
        if (showToast) {
          showToast('❌ حدث خطأ أثناء حفظ بيانات الموظف: ' + (err.message || 'يرجى المحاولة مجدداً'));
        } else {
          alert('❌ حدث خطأ أثناء حفظ بيانات الموظف: ' + (err.message || ''));
        }
      } finally {
        setIsSaving(false);
      }
    };

    // ── فحص أقفال المالك للتعديلات المالية والإدارية الحساسة ──
    const isOwnerOrAdminSession = authRole === 'owner' || authRole === 'admin' || (() => {
      try {
        return localStorage.getItem('app_auth_role') === 'owner' ||
               localStorage.getItem('app_auth_role') === 'admin' ||
               localStorage.getItem('app_is_admin') === 'true' ||
               localStorage.getItem('app_owner_authenticated') === 'true' ||
               sessionStorage.getItem('app_owner_authenticated') === 'true';
      } catch {
        return false;
      }
    })();

    if (isOwnerOrAdminSession) {
      performActualSave();
      return;
    }

    const targetEmp = editingEmp || emp;
    const locks = state?.orgSettings?.ownerModificationLocks || {};

    let isSalaryChanged = false;
    let isAllowancesChanged = false;
    let isCutoffChanged = false;

    if (targetEmp && targetEmp.id && !isRecruitmentDraft) {
      // 1. فحص تغير الراتب الأساسي وسعر الساعة
      const oldSal = parseFloat(targetEmp.salary) || 0;
      const newSal = parseFloat(employeeData.salary) || 0;
      if (Math.abs(oldSal - newSal) > 0.01) {
        isSalaryChanged = true;
      }
      const oldBranches = Array.isArray(targetEmp.branchesDetails) ? targetEmp.branchesDetails : [];
      const newBranches = Array.isArray(employeeData.branchesDetails) ? employeeData.branchesDetails : [];
      for (const nb of newBranches) {
        const ob = oldBranches.find(b => String(b.branchId) === String(nb.branchId));
        const nbSal = parseFloat(nb.salary) || 0;
        const obSal = ob ? (parseFloat(ob.salary) || 0) : 0;
        if (Math.abs(nbSal - obSal) > 0.01) {
          isSalaryChanged = true;
          break;
        }
      }

      // 2. فحص تغير البدلات والأجور الإضافية (على الجذر وعلى مستوى كل فرع)
      const oldMgmt = parseFloat(targetEmp.managementAllowance) || 0;
      const newMgmt = parseFloat(employeeData.managementAllowance) || 0;
      const oldTrans = parseFloat(targetEmp.transportAllowance) || 0;
      const newTrans = parseFloat(employeeData.transportAllowance) || 0;
      const oldExtra = parseFloat(targetEmp.extraAllowance) || 0;
      const newExtra = parseFloat(employeeData.extraAllowance) || 0;
      const oldDailyAmt = parseFloat(targetEmp.dailyAllowanceAmount) || 0;
      const newDailyAmt = parseFloat(employeeData.dailyAllowanceAmount) || 0;
      if (Math.abs(oldMgmt - newMgmt) > 0.01 ||
          Math.abs(oldTrans - newTrans) > 0.01 ||
          Math.abs(oldExtra - newExtra) > 0.01 ||
          Math.abs(oldDailyAmt - newDailyAmt) > 0.01) {
        isAllowancesChanged = true;
      }
      const oldExtraList = Array.isArray(targetEmp.extraAllowances) ? targetEmp.extraAllowances : [];
      const newExtraList = Array.isArray(employeeData.extraAllowances) ? employeeData.extraAllowances : [];
      if (oldExtraList.length !== newExtraList.length) {
        isAllowancesChanged = true;
      }
      if (!isAllowancesChanged) {
        for (const nb of newBranches) {
          const ob = oldBranches.find(b => String(b.branchId) === String(nb.branchId));
          const nbAllow = normalizeBranchAllowancesHelper(nb, null, { allowRootFallback: false });
          const obAllow = ob ? normalizeBranchAllowancesHelper(ob, targetEmp, { allowRootFallback: String(ob.branchId) === String(targetEmp.branchId) }) : normalizeBranchAllowancesHelper({}, null);
          if (Math.abs(nbAllow.managementAllowance - obAllow.managementAllowance) > 0.01 ||
              Math.abs(nbAllow.transportAllowance - obAllow.transportAllowance) > 0.01 ||
              Math.abs(nbAllow.extraAllowancesTotal - obAllow.extraAllowancesTotal) > 0.01 ||
              Math.abs(nbAllow.dailyAllowanceRate - obAllow.dailyAllowanceRate) > 0.01) {
            isAllowancesChanged = true;
            break;
          }
        }
      }

      // 3. فحص تغير ساعات وأيام العمل (دورة المرتبات والقواعد)
      const oldH = parseFloat(targetEmp.workHoursPerDay || targetEmp.workHours) || 8;
      const newH = parseFloat(employeeData.workHoursPerDay) || 8;
      const oldD = parseFloat(targetEmp.workDaysPerMonth || targetEmp.workDays) || 26;
      const newD = parseFloat(employeeData.workDaysPerMonth) || 26;
      if (Math.abs(oldH - newH) > 0.01 || Math.abs(oldD - newD) > 0.01) {
        isCutoffChanged = true;
      }
      for (const nb of newBranches) {
        const ob = oldBranches.find(b => String(b.branchId) === String(nb.branchId));
        if (ob) {
          const obH = parseFloat(ob.workHoursPerDay || ob.workHours) || 8;
          const nbH = parseFloat(nb.workHoursPerDay || nb.workHours) || 8;
          const obD = parseFloat(ob.workDaysPerMonth || ob.workDays) || 26;
          const nbD = parseFloat(nb.workDaysPerMonth || nb.workDays) || 26;
          if (Math.abs(obH - nbH) > 0.01 || Math.abs(obD - nbD) > 0.01) {
            isCutoffChanged = true;
            break;
          }
        }
      }
    }

    const isTerminatedChanged = isTerminated && targetEmp && targetEmp.status !== 'تم الاستقالة';

    const triggeredLocks = [];
    if (isSalaryChanged && Boolean(locks.lockEditSalary)) {
      triggeredLocks.push({
        key: 'lockEditSalary',
        title: 'الرواتب الأساسية وأجر الساعة',
        details: `تعديل الراتب الأساسي وسعر الساعة للموظف (${name.trim()}) إلى ${employeeData.salary} ج.م`
      });
    }
    if (isAllowancesChanged && Boolean(locks.lockEditAllowances)) {
      triggeredLocks.push({
        key: 'lockEditAllowances',
        title: 'البدلات والأجور الإضافية',
        details: `تعديل البدلات والأجور الإضافية الشهرية للموظف (${name.trim()})`
      });
    }
    if (isCutoffChanged && Boolean(locks.lockEditCutoffRules)) {
      triggeredLocks.push({
        key: 'lockEditCutoffRules',
        title: 'دورة وساعات/أيام العمل (26/25)',
        details: `تعديل ساعات/أيام العمل الشهرية للموظف (${name.trim()})`
      });
    }
    if (isTerminatedChanged && Boolean(locks.lockTerminateEmployee)) {
      triggeredLocks.push({
        key: 'lockTerminateEmployee',
        title: 'إنهاء الخدمة والاستقالة',
        details: `إنهاء خدمة واستقالة الموظف (${name.trim()})`
      });
    }

    if (triggeredLocks.length > 0 && executeWithOwnerGuard) {
      const primaryLock = triggeredLocks[0];
      const titles = triggeredLocks.map(t => t.title).join(' و ');
      executeWithOwnerGuard({
        lockKey: primaryLock.key,
        actionTitle: `قفل المالك: تعديل ${titles}`,
        actionDetails: triggeredLocks.map(t => t.details).join(' | '),
        onExecute: performActualSave
      });
      return;
    }

    performActualSave();
  };

  return (
    <div className="modal-overlay">
      <div
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: 'min(940px, 96vw)',
          width: '95%',
          maxHeight: 'min(92vh, calc(100dvh - 28px))',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: '20px',
          boxShadow: '0 25px 60px -15px rgba(15, 23, 42, 0.3)'
        }}
      >
        {/* Modern Modal Header Pro */}
        <div className="modal-header-pro">
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
            <div
              style={{
                width: '46px',
                height: '46px',
                borderRadius: '14px',
                background: 'linear-gradient(135deg, #0d9488, #0f766e)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '22px',
                flexShrink: 0,
                boxShadow: '0 4px 14px rgba(13, 148, 136, 0.28)',
                overflow: 'hidden'
              }}
            >
              {photoUrl ? (
                <img src={photoUrl} alt="Avatar" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                isRecruitmentDraft ? '🎯' : (editingEmp?.id ? '📄' : '👤')
              )}
            </div>

            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h3
                  style={{
                    fontFamily: 'Cairo',
                    fontSize: '17.5px',
                    fontWeight: 800,
                    margin: 0,
                    color: 'var(--text, #0f172a)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis'
                  }}
                >
                  {isRecruitmentDraft
                    ? `إضافة وتعيين موظف: ${editingEmp.name}`
                    : editingEmp && editingEmp.id
                    ? `ملف الموظف: ${editingEmp.name}`
                    : 'إضافة ملف موظف جديد'}
                </h3>

                {editingEmp?.code && (
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      background: 'rgba(13, 148, 136, 0.1)',
                      color: 'var(--primary, #0d9488)',
                      padding: '2px 8px',
                      borderRadius: '6px',
                      border: '1px solid rgba(13, 148, 136, 0.2)'
                    }}
                  >
                    كود: {editingEmp.code}
                  </span>
                )}
                {jobTitle && (
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      background: 'var(--surface-muted, #f1f5f9)',
                      color: 'var(--text-secondary, #64748b)',
                      padding: '2px 8px',
                      borderRadius: '6px'
                    }}
                  >
                    {jobTitle}
                  </span>
                )}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--muted, #64748b)', marginTop: '3px' }}>
                {editingEmp?.id ? 'السجل الوظيفي والمالي والمستندات الرسمية للموظف' : 'إنشاء وتجهيز ملف وظيفي متكامل بالمنظومة'}
              </div>
            </div>
          </div>

          {/* Close Button */}
          <button
            type="button"
            onClick={onClose}
            className="modal-close-circle-btn"
            title="إغلاق النافذة (Esc)"
            aria-label="إغلاق"
          >
            ✕
          </button>
        </div>

        {/* Header Top Sub-Bar (Recruitment Banner + Tabs + Drive Sync) - NEVER SCROLLS */}
        <div style={{ padding: '14px 20px 0 20px', flexShrink: 0, overflow: 'visible' }}>
          {isRecruitmentDraft && (
            <div
              style={{
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(5, 150, 105, 0.08))',
                border: '1px solid #10b981',
                borderRadius: '10px',
                padding: '10px 14px',
                marginBottom: '12px',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                color: '#065f46',
                fontSize: '12.5px',
                fontWeight: 700
              }}
            >
              <span style={{ fontSize: '18px' }}>✨</span>
              <span>تم استيراد البيانات الشخصية والمؤهلات والوثائق تلقائياً من بوابة التوظيف وطلب التعيين. يرجى استكمال بيانات الوظيفة والفرع والراتب لاعتماد تعيين الموظف.</span>
            </div>
          )}

          {/* Segmented Control Tab Navigation (Strictly Zero Vertical Scroll, 100% Full Visibility) */}
          <div className="modal-tabs-pro">
            <button
              type="button"
              className={`modal-tab-pill ${activeTab === 'personal' ? 'active' : ''}`}
              onClick={() => setActiveTab('personal')}
            >
              <span>👤</span>
              <span className="tab-label">1. البيانات الشخصية</span>
            </button>

            <button
              type="button"
              className={`modal-tab-pill ${activeTab === 'job' ? 'active' : ''}`}
              onClick={() => setActiveTab('job')}
            >
              <span>💼</span>
              <span className="tab-label">2. بيانات الوظيفة</span>
            </button>

            <button
              type="button"
              className={`modal-tab-pill ${activeTab === 'financial' ? 'active' : ''}`}
              onClick={() => setActiveTab('financial')}
            >
              <span>💳</span>
              <span className="tab-label">3. المالية وساعات العمل</span>
            </button>

            <button
              type="button"
              className={`modal-tab-pill ${activeTab === 'documents' ? 'active' : ''}`}
              onClick={() => setActiveTab('documents')}
            >
              <span>📁</span>
              <span className="tab-label">4. المستندات والوثائق</span>
              {documents.length > 0 && (
                <span
                  style={{
                    fontSize: '10.5px',
                    fontWeight: 800,
                    background: activeTab === 'documents' ? '#ffffff' : 'var(--primary, #0d9488)',
                    color: activeTab === 'documents' ? 'var(--primary, #0d9488)' : '#ffffff',
                    padding: '1px 6px',
                    borderRadius: '10px',
                    marginRight: '3px'
                  }}
                >
                  {documents.length}
                </span>
              )}
            </button>
          </div>

          {/* Google Drive Sync & Quick Access Bar */}
          {state?.orgSettings?.driveConfig?.enabled && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'linear-gradient(135deg, rgba(66, 133, 244, 0.08), rgba(52, 168, 83, 0.08))',
                border: '1px solid rgba(66, 133, 244, 0.25)',
                borderRadius: '10px',
                padding: '8px 14px',
                marginBottom: '12px',
                fontSize: '12.5px',
                flexWrap: 'wrap',
                gap: '8px'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '16px' }}>📁</span>
                <div>
                  <strong>Google Drive للموظف: </strong>
                  {driveFolderUrl ? (
                    <a
                      href={driveFolderUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#0284c7', fontWeight: 'bold', textDecoration: 'underline', marginRight: '6px' }}
                    >
                      فتح المجلد السحابي ↗
                    </a>
                  ) : (
                    <span style={{ color: 'var(--muted)' }}>سيتم إنشاء المجلد سحابياً عند الحفظ تلقائياً</span>
                  )}
                  {driveLastSyncAt && (
                    <span style={{ fontSize: '11px', color: 'var(--muted)', display: 'block', marginTop: '1px' }}>
                      آخر مزامنة: {new Date(driveLastSyncAt).toLocaleString('ar-EG')}
                    </span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {isDriveSyncing ? (
                  <span style={{ color: '#0284c7', fontWeight: 'bold', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span className="spinner" style={{ width: '14px', height: '14px', borderWidth: '2px' }}></span>
                    {driveSyncMsg || 'جاري المزامنة مع Drive...'}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={handleManualDriveSync}
                    style={{
                      fontSize: '11.5px',
                      padding: '4px 10px',
                      background: '#fff',
                      border: '1px solid #93c5fd',
                      color: '#1d4ed8',
                      fontWeight: 'bold',
                      borderRadius: '8px'
                    }}
                  >
                    🔄 مزامنة درايف الآن
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} style={{ overflowY: 'auto', overflowX: 'hidden', flex: 1, minHeight: 0, padding: '6px 20px 16px 20px' }}>
          {/* TAB 1: Personal Data */}
          {activeTab === 'personal' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '10px' }}>
                <div style={{ width: '80px', height: '80px', borderRadius: '50%', background: '#F3F4F6', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', border: '2px dashed var(--primary)' }}>
                  {photoUrl ? (
                    <img src={photoUrl} alt="Avatar" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    <span style={{ fontSize: '32px' }}>👤</span>
                  )}
                </div>
                <div>
                  <label className="btn btn-ghost" style={{ cursor: 'pointer', fontSize: '13px' }}>
                    📷 رفع صورة الموظف
                    <input
                      type="file"
                      accept="image/*"
                      style={{ display: 'none' }}
                      onChange={handlePhotoUpload}
                    />
                  </label>
                  {photoUrl && (
                    <button type="button" className="del-btn" style={{ marginLeft: '8px', fontSize: '12px' }} onClick={() => setPhotoUrl('')}>
                      حذف الصورة
                    </button>
                  )}
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                <div className="field">
                  <label>الاسم بالكامل (الرسمي في مسير الرواتب والمفردات) *</label>
                  <input type="text" value={name} onChange={(e) => setName(e.target.value)} required placeholder="اسم الموظف الثلاثي أو الرباعي الرسمي" />
                </div>

                <div className="field">
                  <label>اسم الشهرة (يظهر في جميع شاشات وصفحات النظام)</label>
                  <input type="text" value={nickname} onChange={(e) => setNickname(e.target.value)} placeholder="مثال: د. أحمد / دكتور كريم (اختياري)" />
                </div>

                <div className="field" style={{ gridColumn: 'span 2' }}>
                  <label>البريد الإلكتروني الشخصي (Gmail التنبيهات)</label>
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="employee@gmail.com" />
                </div>

                {/* Multiple Phone Numbers Section */}
                <div className="field" style={{ gridColumn: 'span 2', background: 'var(--surface-muted)', padding: '14px', borderRadius: '10px', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <label style={{ fontWeight: 800, margin: 0 }}>📞 أرقام الهواتف الشخصية والتواصل</label>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={handleAddPhoneField}
                      style={{ fontSize: '12px', padding: '4px 10px', background: 'var(--primary-light)', color: 'var(--primary-dark)', fontWeight: 'bold' }}
                    >
                      ➕ إضافة رقم هاتف آخر
                    </button>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {phones.map((p, idx) => (
                      <div key={p.id || idx} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <select
                          value={p.type || 'mobile'}
                          onChange={(e) => handlePhoneChange(p.id, 'type', e.target.value)}
                          style={{ width: '130px', padding: '8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', fontSize: '12.5px', fontWeight: 'bold' }}
                        >
                          <option value="mobile">📱 محمول</option>
                          <option value="whatsapp">💬 واتساب</option>
                          <option value="landline">☎️ خط أرضي</option>
                        </select>

                        <input
                          type="text"
                          placeholder="رقم الهاتف المحمول"
                          value={p.number}
                          onChange={(e) => handlePhoneChange(p.id, 'number', e.target.value)}
                          style={{ flex: 1, padding: '8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', fontSize: '13px', direction: 'ltr', textAlign: 'right' }}
                        />

                        {phones.length > 1 && (
                          <button
                            type="button"
                            className="del-btn"
                            onClick={() => handleRemovePhoneField(p.id)}
                            style={{ padding: '6px 10px', fontSize: '12px' }}
                            title="حذف هذا الرقم"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--muted)', marginTop: '6px' }}>
                    * تقبل أرقام الهواتف الأرقام فقط (0-9). يمكنك تحديد نوع الرقم (محمول / واتساب / أرضي).
                  </div>
                </div>

                <div className="field">
                  <label>رقم هاتف قريب من الدرجة الأولى (للطوارئ)</label>
                  <input
                    type="text"
                    value={relativePhone}
                    onChange={(e) => setRelativePhone(e.target.value.replace(/\D/g, ''))}
                    placeholder="01112345678 (أرقام فقط)"
                  />
                </div>

                <div className="field">
                  <label>الرقم القومي (14 رقم)</label>
                  <input
                    type="text"
                    value={nationalId}
                    onChange={(e) => setNationalId(e.target.value.replace(/\D/g, ''))}
                    placeholder="الرقم القومي (14 رقم)"
                  />
                </div>

                <div className="field">
                  <label>تاريخ الميلاد</label>
                  <input type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
                </div>

                <div className="field">
                  <label>الحالة الاجتماعية</label>
                  <select value={maritalStatus} onChange={(e) => setMaritalStatus(e.target.value)}>
                    <option value="أعزب">أعزب</option>
                    <option value="متزوج">متزوج</option>
                    <option value="غير ذلك">غير ذلك</option>
                  </select>
                </div>

                <div className="field" style={{ gridColumn: 'span 2' }}>
                  <label>العنوان السكني</label>
                  <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="المدينة - الشارع - رقم المبنى" />
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: Job Data */}
          {activeTab === 'job' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
              <div className="field" style={{ gridColumn: 'span 2' }}>
                <label style={{ fontWeight: 'bold' }}>كود الموظف / اسم المستخدم للدخول (موحد وغير قابل للتكرار) *</label>
                <input
                  type="text"
                  value={code}
                  onChange={(e) => handleCodeChange(e.target.value)}
                  style={codeError ? { borderColor: 'var(--danger)', borderWidth: '2px' } : {}}
                  placeholder="كود الموظف الفريد"
                  required
                />
                {codeError ? (
                  <span style={{ color: 'var(--danger)', fontSize: '12px', fontWeight: 'bold', marginTop: '4px', display: 'block' }}>
                    {codeError}
                  </span>
                ) : code.trim() ? (
                  <span style={{ color: '#16a34a', fontSize: '11.5px', fontWeight: 'bold', marginTop: '4px', display: 'block' }}>
                    ✓ كود الموظف متاح وجاهز لتسجيل الدخول
                  </span>
                ) : null}
              </div>

              <div className="field">
                <label style={{ fontWeight: 'bold' }}>المسمى الوظيفي *</label>
                <select
                  value={jobTitle}
                  onChange={(e) => {
                    const newTitle = e.target.value;
                    setJobTitle(newTitle);
                    const matchedJob = effectiveJobs.find(j => j.title?.trim() === newTitle?.trim());
                    if (matchedJob && matchedJob.department) {
                      setDepartment(matchedJob.department);
                    }
                  }}
                  style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--surface)', fontWeight: 'bold' }}
                  required
                >
                  <option value="">-- اختر المسمى الوظيفي --</option>
                  {effectiveJobs.map((j) => {
                    const isMgmt = isManagementJob(j.title, effectiveJobs);
                    return (
                      <option key={j.id || j.title} value={j.title}>
                        {isMgmt ? `👔 ${j.title} (إدارية)` : `🏬 ${j.title}`}
                      </option>
                    );
                  })}
                  {/* Keep current jobTitle if it was custom */}
                  {jobTitle && !effectiveJobs.some(j => j.title?.trim() === jobTitle.trim()) && (
                    <option value={jobTitle}>
                      📌 {jobTitle} (مخصص)
                    </option>
                  )}
                </select>

                {/* Job Classification Info Badge */}
                {jobTitle && (() => {
                  const isMgmt = isManagementJob(jobTitle, effectiveJobs);
                  return isMgmt ? (
                    <div style={{ background: '#f0fdf4', color: '#166534', border: '1px solid #86efac', padding: '6px 10px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 'bold', marginTop: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      👔 وظيفة إدارية: تمنح الموظف أحقية صرف بدل الإدارة وتوجه كافة طلباته للإدارة العليا مباشرة.
                    </div>
                  ) : (
                    <div style={{ background: '#f8fafc', color: '#475569', border: '1px solid #cbd5e1', padding: '6px 10px', borderRadius: '6px', fontSize: '11.5px', marginTop: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      🏬 كادر تشغيلي / فني.
                    </div>
                  );
                })()}
              </div>

              <div className="field">
                <label style={{ fontWeight: 'bold' }}>القسم *</label>
                <select
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                  style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--surface)', fontWeight: 'bold' }}
                  required
                >
                  <option value="">-- اختر القسم --</option>
                  {effectiveDepartments.map((d) => (
                    <option key={d} value={d}>
                      🏢 {d}
                    </option>
                  ))}
                  {department && !effectiveDepartments.includes(department) && (
                    <option value={department}>
                      📌 {department} (مخصص)
                    </option>
                  )}
                </select>
              </div>

              <div className="field" style={{ gridColumn: 'span 2' }}>
                <div style={{ background: '#f8fafc', padding: '12px 16px', borderRadius: '12px', border: '1.5px solid #cbd5e1', marginBottom: '14px' }}>
                  <label style={{ fontSize: '13px', fontWeight: 800, color: '#1e293b', marginBottom: '8px', display: 'block' }}>
                    🏢 نمط التعيين بالفروع (Multi-Branch Mode)
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                    <button
                      type="button"
                      onClick={() => setIsFloatingStaff(false)}
                      style={{
                        padding: '10px 14px',
                        borderRadius: '10px',
                        border: !isFloatingStaff ? '2px solid #0f766e' : '1px solid #cbd5e1',
                        background: !isFloatingStaff ? '#f0fdfa' : '#ffffff',
                        color: !isFloatingStaff ? '#0f766e' : '#64748b',
                        fontWeight: 800,
                        fontSize: '12.5px',
                        cursor: 'pointer',
                        textAlign: 'right',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '3px',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <span style={{ fontSize: '13px' }}>🏠 موظف بفرع أساسي</span>
                      <span style={{ fontSize: '11px', fontWeight: 400, opacity: 0.85 }}>
                        (الفرع الأول هو الفرع الرئيسي، مع إمكانية الانتداب الجزئي لفروع أخرى)
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsFloatingStaff(true)}
                      style={{
                        padding: '10px 14px',
                        borderRadius: '10px',
                        border: isFloatingStaff ? '2px solid #0284c7' : '1px solid #cbd5e1',
                        background: isFloatingStaff ? '#f0f9ff' : '#ffffff',
                        color: isFloatingStaff ? '#0284c7' : '#64748b',
                        fontWeight: 800,
                        fontSize: '12.5px',
                        cursor: 'pointer',
                        textAlign: 'right',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '3px',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <span style={{ fontSize: '13px' }}>🌐 موظف حر متنقل / تغطية طوارئ</span>
                      <span style={{ fontSize: '11px', fontWeight: 400, opacity: 0.85 }}>
                        (ليس له فرع أساسي، متاح للتغطية السريعة والتحرك بين كافة الفروع المعينة)
                      </span>
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <label style={{ fontWeight: 800 }}>
                    {isFloatingStaff ? '🌐 الفروع المؤهل للتغطية بها (نطاق العمل الحر):' : '🏢 الفروع المعين بها الموظف:'}
                  </label>
                  <button 
                    type="button" 
                    className="btn btn-ghost" 
                    style={{ fontSize: '12px', background: '#f1f5f9', fontWeight: 700 }}
                    onClick={() => {
                      setBranchesDetails([
                        ...branchesDetails,
                        normalizeBranchWageFormState({ id: Math.random().toString(), branchId: '', salary: '', workHours: '', workDays: '', breakHours: '' }, null, activePayrollCycle)
                      ]);
                    }}
                  >
                    ➕ إضافة فرع آخر
                  </button>
                </div>
                
                {branchesDetails.map((bd, idx) => (
                  <div key={bd.id} style={{ display: 'flex', gap: '8px', marginBottom: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{
                      minWidth: '110px',
                      fontSize: '11px',
                      fontWeight: 800,
                      padding: '5px 8px',
                      borderRadius: '6px',
                      textAlign: 'center',
                      background: isFloatingStaff ? '#e0f2fe' : (idx === 0 ? '#f0fdf4' : '#fef3c7'),
                      color: isFloatingStaff ? '#0369a1' : (idx === 0 ? '#166534' : '#b45309'),
                      border: `1px solid ${isFloatingStaff ? '#bae6fd' : (idx === 0 ? '#bbf7d0' : '#fde68a')}`
                    }}>
                      {isFloatingStaff ? `🌐 تغطية #${idx + 1}` : (idx === 0 ? '🏠 الفرع الأساسي' : `🔄 فرع منتدب #${idx}`)}
                    </span>
                    <select 
                      value={bd.branchId} 
                      onChange={(e) => handleBranchSelectChange(idx, e.target.value)}
                      style={{ flex: '1 1 220px' }}
                    >
                      <option value="">-- اختر الفرع --</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.branchCode})
                        </option>
                      ))}
                    </select>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '3px 8px' }} title={`تاريخ مباشرة العمل واحتساب الراتب في هذا الفرع (الافتراضي: ${hireDate || 'تاريخ التعيين العام'})`}>
                      <span style={{ fontSize: '11px', fontWeight: 700, color: '#475569', whiteSpace: 'nowrap' }}>
                        📅 التعيين بالفرع:
                      </span>
                      <input
                        type="date"
                        value={bd.hireDate || ''}
                        min={hireDate || undefined}
                        onChange={(e) => handleBranchRowChange(idx, { hireDate: e.target.value })}
                        style={{ border: 'none', background: 'transparent', fontSize: '12px', fontWeight: 700, color: bd.hireDate ? '#0f766e' : '#64748b', padding: '2px 0' }}
                      />
                      {bd.hireDate && (
                        <button
                          type="button"
                          onClick={() => handleBranchRowChange(idx, { hireDate: '' })}
                          title="مسح تاريخ الفرع والعودة لتاريخ التعيين العام"
                          style={{ border: 'none', background: '#e2e8f0', color: '#334155', borderRadius: '50%', width: '18px', height: '18px', fontSize: '10px', cursor: 'pointer', lineHeight: 1 }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                    {branchesDetails.length > 1 && (
                      <button 
                        type="button" 
                        className="del-btn" 
                        style={{ padding: '6px' }}
                        title="إزالة الفرع من الفروع المعين بها الموظف (سيتم حفظ بيانات الراتب بالأرشيف المالي)"
                        onClick={() => handleRemoveActiveBranch(idx)}
                      >
                        ❌
                      </button>
                    )}
                  </div>
                ))}
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                  ℹ️ <strong>تاريخ التعيين بالفرع:</strong> اختياري — عند تحديده لفرع منتدب أو جديد يبدأ احتساب راتبه وجدوله في ذلك الفرع من هذا التاريخ دون احتساب الأيام السابقة كغياب.
                </div>

                {archivedBranchesDetails.length > 0 && (
                  <div style={{ marginTop: '8px', padding: '10px 14px', background: '#f8fafc', borderRadius: '8px', border: '1px dashed #cbd5e1', fontSize: '12px', color: '#475569', lineHeight: '1.6' }}>
                    💡 <strong>فروع سابقة محفوظة مالياً:</strong>{' '}
                    {archivedBranchesDetails.map(ab => ab.branchName || branches.find(b => String(b.id) === String(ab.branchId))?.name).filter(Boolean).join('، ')}
                    <br />
                    <span style={{ color: '#0284c7' }}>
                      (عند اختيار أي من هذه الفروع في القائمة أعلاه سيتم تفعيل واسترجاع تفاصيل راتبه وساعاته تلقائياً فوراً).
                    </span>
                  </div>
                )}
              </div>

              <div className="field">
                <label>تاريخ التعيين</label>
                <input type="date" value={hireDate} onChange={(e) => setHireDate(e.target.value)} />
              </div>

              <div className="field">
                <label>نوع العقد</label>
                <select value={contractType} onChange={(e) => setContractType(e.target.value)}>
                  <option value="دوام كامل">دوام كامل (Full-Time)</option>
                  <option value="دوام جزئي">دوام جزئي (Part-Time)</option>
                  <option value="مؤقت">عقد مؤقت</option>
                </select>
              </div>

              <div className="field">
                <label>حالة الموظف</label>
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="على رأس العمل">🟢 على رأس العمل</option>
                  <option value="تم الاستقالة">🔴 تم الاستقالة / إنهاء الخدمة</option>
                </select>
              </div>

              {status === 'تم الاستقالة' && (
                <div className="field" style={{ gridColumn: 'span 2' }}>
                  <label style={{ color: 'var(--danger-dark)', fontWeight: 'bold' }}>سبب الإيقاف / إنهاء الخدمة</label>
                  <textarea
                    value={terminationReason}
                    onChange={(e) => setTerminationReason(e.target.value)}
                    placeholder="اكتب سبب تغيير الحالة وإيقاف الحساب"
                    required
                    style={{ width: '100%', padding: '10px', borderRadius: '6px', border: '1px solid var(--danger-light)', minHeight: '60px' }}
                  />
                </div>
              )}

              <div className="field">
                <label>رصيد الإجازات السنوية (يوم)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={annualLeaveBalance}
                  onChange={(e) => setAnnualLeaveBalance(e.target.value)}
                  placeholder="21"
                />
              </div>

              <div className="field">
                <label style={{ color: '#7e22ce', fontWeight: 800 }}>🛋️ رصيد إجازات بدل الراحة (يوم)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={compOffBalance}
                  onChange={(e) => setCompOffBalance(e.target.value)}
                  placeholder="0"
                  style={{ borderColor: '#c084fc', background: '#faf5ff' }}
                />
              </div>

              {/* ── خيار ليس له جدول شهري (مواعيد متغيرة واحتساب الأجر بالساعات) ── */}
              <div
                style={{
                  gridColumn: 'span 2',
                  background: noMonthlySchedule ? '#f5f3ff' : '#f8fafc',
                  border: `1.5px solid ${noMonthlySchedule ? '#8b5cf6' : 'var(--border)'}`,
                  borderRadius: '12px',
                  padding: '16px',
                  transition: 'all 0.25s ease'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', margin: 0, fontWeight: 'bold', color: noMonthlySchedule ? '#5b21b6' : 'var(--text)' }}>
                    <input
                      type="checkbox"
                      checked={noMonthlySchedule}
                      onChange={(e) => setNoMonthlySchedule(e.target.checked)}
                      style={{ width: '20px', height: '20px', accentColor: '#7c3aed', cursor: 'pointer' }}
                    />
                    <span style={{ fontSize: '14.5px' }}>
                      ⏱️ ليس له جدول شهري (مواعيد متغيرة واحتساب الراتب بالساعات الفعلية)
                    </span>
                  </label>
                  {noMonthlySchedule && (
                    <span style={{ background: '#ede9fe', color: '#6d28d9', fontSize: '11.5px', fontWeight: 'bold', padding: '3px 10px', borderRadius: '20px', border: '1px solid #c4b5fd' }}>
                      ✓ نظام الدوام المرن بالساعات مفعل
                    </span>
                  )}
                </div>

                <p style={{ margin: '8px 30px 0 0', fontSize: '12.5px', color: noMonthlySchedule ? '#5b21b6' : 'var(--muted)', lineHeight: '1.6' }}>
                  {noMonthlySchedule 
                    ? '✓ يتم إعفاء هذا الموظف من لائحة التأخيرات والساعات الإضافية والمواعيد الثابتة. يتم إخفاء صفحة الجدول الشهري من بوابته، ويعتمد مسير الرواتب كلياً على عدد الساعات الفعلية المقضية وفق البصمة.'
                    : 'تفعيل هذا الخيار يعفي الموظف من قيود الجدول الشهري الثابت وتطبيقه على نظام الدوام الحر بالساعات عبر البصمة.'}
                </p>

                {/* محدد أيام الراحة الأسبوعية عند تفعيل الخيار */}
                {noMonthlySchedule && (
                  <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px dashed #c4b5fd' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                      <span style={{ fontSize: '13px', fontWeight: 'bold', color: '#4c1d95' }}>
                        🛋️ أيام الراحة الأسبوعية المحددة للموظف:
                      </span>
                      <span style={{ fontSize: '11.5px', color: '#6d28d9' }}>
                        (انقر على اليوم لتحديده أو إلغائه — محدد: {weeklyRestDays.length} يوم)
                      </span>
                    </div>

                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'].map((day) => {
                        const isSelected = weeklyRestDays.includes(day);
                        return (
                          <button
                            key={day}
                            type="button"
                            onClick={() => {
                              if (isSelected) {
                                if (weeklyRestDays.length === 1) {
                                  if (showToast) showToast('⚠️ يجب تحديد يوم راحة أسبوعية واحد على الأقل للموظف');
                                  return;
                                }
                                setWeeklyRestDays(weeklyRestDays.filter(d => d !== day));
                              } else {
                                setWeeklyRestDays([...weeklyRestDays, day]);
                              }
                            }}
                            style={{
                              padding: '6px 14px',
                              borderRadius: '8px',
                              fontSize: '12.5px',
                              fontWeight: 700,
                              cursor: 'pointer',
                              border: isSelected ? '1.5px solid #7c3aed' : '1px solid #cbd5e1',
                              background: isSelected ? '#7c3aed' : '#ffffff',
                              color: isSelected ? '#ffffff' : '#475569',
                              boxShadow: isSelected ? '0 2px 6px rgba(124, 58, 237, 0.25)' : 'none',
                              transition: 'all 0.15s ease'
                            }}
                          >
                            {isSelected ? '✓ ' : ''}{day}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* ── قسم تعيين نظام الدخول للموظف ── */}
              <div
                style={{
                  gridColumn: 'span 2',
                  marginTop: '10px',
                  padding: '16px',
                  background: 'var(--primary-tint)',
                  borderRadius: '12px',
                  border: '1px solid var(--primary-dark)'
                }}
              >
                <h4 style={{ margin: '0 0 8px 0', fontFamily: 'Cairo', color: 'var(--primary-dark)' }}>
                  🔑 تعيين نظام الدخول والحساب للموظف
                </h4>
                <p style={{ margin: '0 0 12px 0', fontSize: '12.5px', color: 'var(--muted)' }}>
                  يستخدم الموظف الكود الموحد الخاص به وكلمة المرور لتسجيل الدخول إلى صفحة الموظف وبوابة الحضور والبصمة.
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div className="field">
                    <label>اسم المستخدم للدخول (كود الموظف)</label>
                    <input
                      type="text"
                      value={code}
                      readOnly
                      style={{ background: 'var(--surface)', fontWeight: 'bold' }}
                    />
                  </div>

                  <div className="field">
                    <label>كلمة المرور الخاصة بالمواصفة</label>
                    <input
                      type="text"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="كلمة المرور الخاصة بالموظف"
                      required
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: Financial & Work Schedule */}
          {activeTab === 'financial' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {Boolean(state?.orgSettings?.ownerModificationLocks?.lockEditSalary || state?.orgSettings?.ownerModificationLocks?.lockEditAllowances || state?.orgSettings?.ownerModificationLocks?.lockEditCutoffRules) && (
                <div style={{ background: '#fffbeb', border: '1.5px solid #fde68a', borderRadius: '10px', padding: '10px 14px', display: 'flex', alignItems: 'center', gap: '10px', color: '#92400e', fontSize: '13px', fontWeight: 700 }}>
                  <span style={{ fontSize: '18px' }}>🔒</span>
                  <span>تنبيه أمان المالك: تعديل الرواتب الأساسية أو البدلات أو دورة العمل محمي بقفل المالك. سيتطلب حفظ أي تعديل تصريحاً بكلمة مرور المالك.</span>
                </div>
              )}

              
              {/* ── كارت ملخص آخر زيادة في الأجر وسجل الزيادات والعلاوات ── */}
              {(() => {
                const sortedIncreases = [...salaryIncreases].sort((a, b) => (b.effectiveDate || b.date || '').localeCompare(a.effectiveDate || a.date || ''));
                const lastIncrease = sortedIncreases[0] || null;

                return (
                  <div
                    style={{
                      background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 50%, #ffffff 100%)',
                      border: '1.5px solid #a7f3d0',
                      borderRadius: '14px',
                      padding: '16px 18px',
                      boxShadow: '0 2px 6px rgba(16, 185, 129, 0.08)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '20px' }}>📈</span>
                        <h4 style={{ margin: 0, color: '#065f46', fontFamily: 'Cairo', fontSize: '15px', fontWeight: 800 }}>
                          سجل الزيادات والعلاوات (تاريخ ومعدل آخر زيادة)
                        </h4>
                        {lastIncrease && (
                          <span
                            style={{
                              background: lastIncrease.type === 'exceptional' ? '#f3e8ff' : '#dcfce7',
                              color: lastIncrease.type === 'exceptional' ? '#7e22ce' : '#15803d',
                              border: `1px solid ${lastIncrease.type === 'exceptional' ? '#d8b4fe' : '#86efac'}`,
                              padding: '2px 8px',
                              borderRadius: '6px',
                              fontSize: '11px',
                              fontWeight: 700
                            }}
                          >
                            {lastIncrease.type === 'exceptional' ? '⭐ زيادة استثنائية' : '🌱 زيادة سنوية دورية'}
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          onClick={() => handleOpenCertificateModal(lastIncrease || {
                            rateBefore: (branchesDetails && branchesDetails[0]?.salary !== undefined && branchesDetails[0]?.salary !== '')
                              ? branchesDetails[0].salary
                              : (editingEmp?.salary || 0),
                            rateAfter: (branchesDetails && branchesDetails[0]?.salary !== undefined && branchesDetails[0]?.salary !== '')
                              ? branchesDetails[0].salary
                              : (editingEmp?.salary || 0),
                            type: 'annual'
                          })}
                          style={{
                            background: '#ecfdf5',
                            color: '#065f46',
                            border: '1.5px solid #10b981',
                            borderRadius: '8px',
                            padding: '7px 12px',
                            fontSize: '12.5px',
                            fontWeight: 800,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            boxShadow: '0 1px 3px rgba(16, 185, 129, 0.2)'
                          }}
                          title="إصدار وطباعة شهادة زيادة راتب رسمية وإرسالها عبر الواتساب"
                        >
                          <span>📜</span>
                          <span>استخراج شهادة زيادة رسمية</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenIncreasesModal}
                          style={{
                            background: 'linear-gradient(135deg, #059669 0%, #047857 100%)',
                            color: '#ffffff',
                            border: 'none',
                            borderRadius: '8px',
                            padding: '7px 14px',
                            fontSize: '12.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            boxShadow: '0 2px 4px rgba(4, 120, 87, 0.2)',
                            transition: 'all 0.2s ease'
                          }}
                        >
                          <span>📋</span>
                          <span>{lastIncrease ? `سجل الزيادات والعلاوات (${salaryIncreases.length})` : '➕ إضافة زيادة / فتح السجل'}</span>
                        </button>
                      </div>
                    </div>

                    {lastIncrease ? (
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                          gap: '10px',
                          background: '#ffffff',
                          padding: '12px',
                          borderRadius: '10px',
                          border: '1px solid #d1fae5'
                        }}
                      >
                        <div style={{ textAlign: 'center' }}>
                          <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>📅 تاريخ آخر زيادة</div>
                          <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f766e', marginTop: '2px' }}>
                            {lastIncrease.effectiveDate || '—'}
                          </div>
                        </div>

                        <div style={{ textAlign: 'center' }}>
                          <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>📉 سعر الساعة قبل الزيادة</div>
                          <div style={{ fontSize: '14px', fontWeight: 800, color: '#64748b', marginTop: '2px' }}>
                            {fmt(lastIncrease.rateBefore)} ج.م / س
                          </div>
                        </div>

                        <div style={{ textAlign: 'center' }}>
                          <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>📈 سعر الساعة بعد الزيادة</div>
                          <div style={{ fontSize: '14px', fontWeight: 800, color: '#059669', marginTop: '2px' }}>
                            {fmt(lastIncrease.rateAfter)} ج.م / س
                          </div>
                        </div>

                        <div style={{ textAlign: 'center' }}>
                          <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>💹 مقدار الزيادة ونسبتها</div>
                          <div style={{ fontSize: '14px', fontWeight: 800, color: '#16a34a', marginTop: '2px' }}>
                            +{fmt((lastIncrease.rateAfter || 0) - (lastIncrease.rateBefore || 0))} ج.م
                            {lastIncrease.rateBefore > 0 && (
                              <span style={{ fontSize: '11.5px', color: '#059669', marginRight: '4px' }}>
                                (+{((((lastIncrease.rateAfter || 0) - (lastIncrease.rateBefore || 0)) / lastIncrease.rateBefore) * 100).toFixed(1)}%)
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: '12.5px', color: '#4b5563', padding: '6px 4px' }}>
                        ℹ️ لم يتم تسجيل أي زيادات سنوية أو استثنائية سابقة لهذا الموظف. يمكنك الضغط على زر <strong>(➕ إضافة زيادة / فتح السجل)</strong> لتوثيق زيادة جديدة وتطبيقها تلقائياً على سعر الساعة الحالي.
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Active Branches Financial Cards */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <h4 style={{ margin: 0, color: 'var(--primary-dark)', fontFamily: 'Cairo', fontSize: '15px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    🟢 بيانات وأجور الفروع المعين بها الموظف حالياً ({branchesDetails.filter(bd => bd.branchId).length})
                  </h4>
                  {state && (
                    <button
                      type="button"
                      onClick={() => setIsWhatIfOpen(true)}
                      style={{
                        background: '#f0fdfa',
                        color: '#0f766e',
                        border: '1.5px solid #0d9488',
                        borderRadius: '8px',
                        padding: '6px 12px',
                        fontSize: '12px',
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      🧪 محاكي الأثر على الدورة الحالية
                    </button>
                  )}
                </div>

                {branchesDetails.map((bd, idx) => {
                  const branchName = branches.find(b => b.id === bd.branchId)?.name || `فرع غير محدد (${idx + 1})`;
                  return (
                    <BranchWageModePanel
                      key={bd.id || idx}
                      bd={bd}
                      idx={idx}
                      branchName={branchName}
                      isPrimary={idx === 0}
                      isFloatingStaff={isFloatingStaff}
                      isManagement={isManagementJob(jobTitle, effectiveJobs)}
                      earliestBranchPunchDate={earliestPunchByBranch[String(bd.branchId || '').trim()] || ''}
                      activeCycle={activePayrollCycle}
                      globalHireDate={hireDate}
                      onChangeBranch={handleBranchRowChange}
                      onOpenWhatIf={state ? () => setIsWhatIfOpen(true) : null}
                    />
                  );
                })}
              </div>

              {/* Inactive / Archived Branches Financial Cards (Read-only + Permanent Delete) */}
              {archivedBranchesDetails.length > 0 && (
                <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '12px', padding: '12px 16px' }}>
                    <h4 style={{ margin: '0 0 4px 0', color: '#b45309', fontFamily: 'Cairo', fontSize: '14.5px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      🔒 رواتب الفروع السابقة (غير مرتبط بالموظف حالياً)
                    </h4>
                    <p style={{ margin: 0, fontSize: '12px', color: '#92400e', lineHeight: '1.6' }}>
                      تمت إزالة الموظف من هذه الفروع، لذلك فإن بيانات الراتب وساعات العمل محفوظة وموقوفة <strong>(غير قابلة للتعديل)</strong> ولا تدخل في احتساب المستحقات الحالية. عند إعادة تعيين الموظف بنفس الفرع سيتم تفعيل الراتب تلقائياً، أو يمكنك حذف هذا السجل نهائياً.
                    </p>
                  </div>

                  {archivedBranchesDetails.map((ab) => {
                    const branchName = ab.branchName || branches.find(b => String(b.id) === String(ab.branchId))?.name || 'فرع غير معروف';
                    const abPreview = computeBranchPreviewRates(ab);
                    const abIsFixed = ab.wageMode === 'fixed_salary';
                    const calcDailyRate = abPreview.dailyRate;
                    const calcDailyHourlyRate = abPreview.hourlyRate;
                    const calcMonthlySalary = abPreview.monthlySalary;

                    return (
                      <div
                        key={ab.id || ab.branchId}
                        style={{
                          background: '#f8fafc',
                          padding: '16px',
                          borderRadius: '12px',
                          border: '1.5px dashed #cbd5e1',
                          opacity: 0.96
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '16px' }}>🏢</span>
                            <h4 style={{ margin: 0, color: '#475569', fontFamily: 'Cairo', fontSize: '14px' }}>
                              {branchName}
                            </h4>
                            <span style={{ background: '#f1f5f9', color: '#64748b', padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 'bold', border: '1px solid #e2e8f0' }}>
                              🔒 غير نشط - للقراءة فقط
                            </span>
                            <span
                              style={{
                                background: abIsFixed ? '#ccfbf1' : '#e0f2fe',
                                color: abIsFixed ? '#0f766e' : '#0369a1',
                                padding: '3px 8px',
                                borderRadius: '6px',
                                fontSize: '11px',
                                fontWeight: 800,
                                border: `1px solid ${abIsFixed ? '#99f6e4' : '#bae6fd'}`
                              }}
                            >
                              {abIsFixed
                                ? `💼 راتب ثابت (${getFixedLogicBadgeLabel(ab.fixedSalaryConfig?.logicType)})`
                                : '⏱️ نظام الساعات'}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleDeleteArchivedBranch(ab.branchId)}
                            style={{
                              background: '#fef2f2',
                              color: '#dc2626',
                              border: '1px solid #fecaca',
                              padding: '6px 12px',
                              borderRadius: '8px',
                              fontSize: '12px',
                              fontWeight: 'bold',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              transition: 'all 0.2s ease'
                            }}
                            title="حذف سجل راتب هذا الفرع نهائياً"
                          >
                            🗑️ حذف الراتب نهائياً
                          </button>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '14px' }}>
                          <div className="field">
                            <label style={{ color: '#64748b', fontSize: '12px' }}>
                              {abIsFixed ? 'الراتب الثابت الأساسي (محفوظ)' : 'سعر الساعة الشهري (محفوظ)'}
                            </label>
                            <input
                              type="number"
                              value={ab.salary !== undefined ? ab.salary : ''}
                              disabled
                              readOnly
                              style={{
                                background: '#f1f5f9',
                                color: '#64748b',
                                borderColor: '#e2e8f0',
                                cursor: 'not-allowed',
                                fontWeight: 'bold'
                              }}
                            />
                          </div>

                          <div className="field">
                            <label style={{ color: '#64748b', fontSize: '12px' }}>ساعات العمل اليومية (محفوظة)</label>
                            <input
                              type="number"
                              value={ab.workHours || ab.workHoursPerDay || ''}
                              disabled
                              readOnly
                              style={{
                                background: '#f1f5f9',
                                color: '#64748b',
                                borderColor: '#e2e8f0',
                                cursor: 'not-allowed',
                                fontWeight: 'bold'
                              }}
                            />
                          </div>

                          <div className="field">
                            <label style={{ color: '#64748b', fontSize: '12px' }}>أيام العمل الشهرية (محفوظة)</label>
                            <input
                              type="number"
                              value={ab.workDays || ab.workDaysPerMonth || ''}
                              disabled
                              readOnly
                              style={{
                                background: '#f1f5f9',
                                color: '#64748b',
                                borderColor: '#e2e8f0',
                                cursor: 'not-allowed',
                                fontWeight: 'bold'
                              }}
                            />
                          </div>

                          <div className="field">
                            <label style={{ color: '#64748b', fontSize: '12px' }}>ساعات البريك (محفوظة)</label>
                            <input
                              type="number"
                              value={ab.breakHours !== undefined ? ab.breakHours : ''}
                              disabled
                              readOnly
                              style={{
                                background: '#f1f5f9',
                                color: '#64748b',
                                borderColor: '#e2e8f0',
                                cursor: 'not-allowed',
                                fontWeight: 'bold'
                              }}
                            />
                          </div>
                        </div>

                        <div style={{ marginTop: '10px', padding: '8px 12px', background: '#f1f5f9', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px', color: '#475569', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                          <span>📅 سعر اليوم المحفوظ: <strong>{calcDailyRate > 0 ? `${calcDailyRate.toLocaleString()} ج.م` : '0 ج.م'}</strong></span>
                          <span>💵 سعر الساعة: <strong>{calcDailyHourlyRate > 0 ? `${calcDailyHourlyRate.toLocaleString()} ج.م` : '0 ج.م'}</strong></span>
                          <span>💰 الراتب الأساسي: <strong>{calcMonthlySalary > 0 ? `${calcMonthlySalary.toLocaleString()} ج.م` : '0 ج.م'}</strong></span>
                          <span style={{ color: '#0284c7', fontWeight: 'bold' }}>ℹ️ لإعادة التفعيل: أضف الفرع للموظف</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* ── مركز البدلات الشهرية الثابتة والبدل اليومي حسب كل فرع (Branch Allowances Attribution Hub) ── */}
              {(() => {
                const isMgmt = isManagementJob(jobTitle, jobs);
                const safeIdx = branchesDetails[selectedAllowanceBranchIdx] ? selectedAllowanceBranchIdx : 0;
                const activeTargetBd = branchesDetails[safeIdx] || branchesDetails[0];
                const activeTargetName = branches.find(b => String(b.id) === String(activeTargetBd?.branchId))?.name || `فرع رقم ${safeIdx + 1}`;
                const targetAllow = normalizeBranchAllowancesHelper(activeTargetBd, null, { allowRootFallback: false });

                const baseMonthly = branchesDetails.reduce((acc, bd) => {
                  const previewRates = computeBranchPreviewRates(bd);
                  return acc + (previewRates.monthlySalary || 0);
                }, 0);

                const rolled = aggregateEmployeeAllowancesRollup(branchesDetails);
                const totalMgmt = isMgmt ? (rolled.managementAllowance || 0) : 0;
                const totalTrans = rolled.transportAllowance || 0;
                const totalExtra = rolled.extraAllowance || 0;
                const totalDailyRate = rolled.dailyAllowanceAmount || 0;
                const totalEstimatedCompensation = baseMonthly + totalMgmt + totalTrans + totalExtra;

                return (
                  <div style={{ background: '#f8fafc', padding: '18px', borderRadius: '14px', border: '1.5px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                      <div>
                        <h4 style={{ margin: 0, color: 'var(--primary-dark)', fontFamily: 'Cairo', display: 'flex', alignItems: 'center', gap: '8px' }}>
                          💵 البدلات الشهرية واليومية المنسوبة لكل فرع (تحديد تكلفة الفروع بدقة)
                        </h4>
                        <p style={{ margin: '3px 0 0 0', fontSize: '12.5px', color: 'var(--muted)' }}>
                          اختر الفرع المستهدف لإضافة البدل اليومي أو البدلات الثابتة إليه، لتُحمّل تكلفته بدقة في كشوف الرواتب والقيود المحاسبية للفرع.
                        </p>
                      </div>
                      {branchesDetails.length > 1 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff', padding: '6px 10px', borderRadius: '10px', border: '1.5px solid #0d9488' }}>
                          <span style={{ fontSize: '12px', fontWeight: 800, color: '#0f766e' }}>📍 الفرع المحدد للتعديل:</span>
                          <select
                            value={safeIdx}
                            onChange={(e) => setSelectedAllowanceBranchIdx(parseInt(e.target.value, 10) || 0)}
                            style={{ padding: '4px 10px', borderRadius: '7px', border: '1px solid #cbd5e1', fontWeight: 800, color: '#0f172a', background: '#f0fdfa' }}
                          >
                            {branchesDetails.map((b, bIdx) => {
                              const bLabel = branches.find(br => String(br.id) === String(b.branchId))?.name || `فرع (${bIdx + 1})`;
                              return (
                                <option key={b.id || bIdx} value={bIdx}>
                                  {bLabel}{bIdx === 0 && !isFloatingStaff ? ' (الرئيسي)' : ''}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      )}
                    </div>

                    {/* Multi-Branch Attribution Matrix Strip */}
                    {branchesDetails.length > 1 && (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '8px' }}>
                        {branchesDetails.map((b, bIdx) => {
                          const bLabel = branches.find(br => String(br.id) === String(b.branchId))?.name || `فرع (${bIdx + 1})`;
                          const ba = normalizeBranchAllowancesHelper(b, null, { allowRootFallback: false });
                          const isSelected = bIdx === safeIdx;
                          return (
                            <button
                              key={b.id || bIdx}
                              type="button"
                              onClick={() => setSelectedAllowanceBranchIdx(bIdx)}
                              style={{
                                textAlign: 'right',
                                padding: '9px 12px',
                                borderRadius: '10px',
                                border: isSelected ? '2px solid #0d9488' : '1px solid #cbd5e1',
                                background: isSelected ? '#f0fdfa' : '#ffffff',
                                cursor: 'pointer',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '4px'
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                                <span style={{ fontWeight: 800, fontSize: '12.5px', color: isSelected ? '#0f766e' : '#1e293b' }}>
                                  {isSelected ? '◉ ' : '○ '}{bLabel}
                                </span>
                                <span style={{ fontSize: '11px', fontWeight: 800, color: ba.fixedMonthlyAllowancesTotal + ba.dailyAllowanceRate > 0 ? '#059669' : '#64748b' }}>
                                  {fmt(ba.fixedMonthlyAllowancesTotal)} ج.م/ش + {fmt(ba.dailyAllowanceRate)}/ي
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
                      {/* 1. بدل إدارة */}
                      {isMgmt ? (
                        <div className="field" style={{ background: '#f0fdf4', padding: '12px', borderRadius: '10px', border: '1px solid #86efac' }}>
                          <label style={{ color: '#166534', fontWeight: 'bold' }}>
                            👔 بدل إدارة ({activeTargetName}) *
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={targetAllow.managementAllowance || 0}
                            onChange={(e) => updateBranchAllowancesByIdx(safeIdx, { managementAllowance: parseFloat(e.target.value) || 0 })}
                            placeholder="0"
                            style={{ background: '#fff', borderColor: '#86efac', fontWeight: 'bold', color: '#15803d' }}
                          />
                          <span style={{ fontSize: '11px', color: '#166534', marginTop: '4px', display: 'block' }}>
                            * يُنسب في التكلفة المحاسبية إلى فرع: {activeTargetName}.
                          </span>
                        </div>
                      ) : (
                        <div className="field" style={{ opacity: 0.6, background: '#f1f5f9', padding: '12px', borderRadius: '10px', border: '1px dashed #cbd5e1' }}>
                          <label style={{ color: '#64748b' }}>
                            👔 بدل إدارة
                          </label>
                          <input
                            type="text"
                            value="غير متاح (وظيفة غير إدارية)"
                            disabled
                            style={{ background: '#e2e8f0', color: '#64748b', cursor: 'not-allowed' }}
                          />
                          <span style={{ fontSize: '11px', color: '#64748b', marginTop: '4px', display: 'block' }}>
                            * يتاح فقط عند اختيار وظيفة إدارية في بيانات الوظيفة.
                          </span>
                        </div>
                      )}

                      {/* 2. بدل مواصلات */}
                      <div className="field" style={{ background: '#eff6ff', padding: '12px', borderRadius: '10px', border: '1px solid #bfdbfe' }}>
                        <label style={{ color: '#1e40af', fontWeight: 'bold' }}>
                          🚗 بدل مواصلات ({activeTargetName})
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={targetAllow.transportAllowance || 0}
                          onChange={(e) => updateBranchAllowancesByIdx(safeIdx, { transportAllowance: parseFloat(e.target.value) || 0 })}
                          placeholder="0"
                          style={{ background: '#fff', borderColor: '#bfdbfe', fontWeight: 'bold', color: '#1d4ed8' }}
                        />
                        <span style={{ fontSize: '11px', color: '#1e40af', marginTop: '4px', display: 'block' }}>
                          * يضاف شهرياً لمستحقات وتكلفة فرع: {activeTargetName}.
                        </span>
                      </div>
                    </div>

                    {/* 3. الأجور والبدلات الإضافية المخصصة للفرع المحدد */}
                    <div style={{ background: '#faf5ff', padding: '14px', borderRadius: '12px', border: '1px solid #e9d5ff', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                        <div>
                          <label style={{ color: '#6b21a8', fontWeight: 'bold', margin: 0, fontSize: '14px' }}>
                            🏷️ الأجور والبدلات المخصصة لفرع ({activeTargetName})
                          </label>
                          <p style={{ margin: '2px 0 0 0', fontSize: '11.5px', color: '#7e22ce' }}>
                            تُحمل جميع هذه البدلات على تكلفة فرع <strong>{activeTargetName}</strong>.
                          </p>
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => {
                            const nextList = [
                              ...(targetAllow.extraAllowances || []),
                              { id: `extra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, title: '', amount: 0 }
                            ];
                            updateBranchAllowancesByIdx(safeIdx, { extraAllowances: nextList });
                          }}
                          style={{
                            background: '#f3e8ff',
                            color: '#6b21a8',
                            border: '1px solid #d8b4fe',
                            fontWeight: 'bold',
                            fontSize: '12px',
                            padding: '4px 10px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}
                        >
                          ➕ إضافة أجر إضافي للفرع
                        </button>
                      </div>

                      {(targetAllow.extraAllowances || []).length === 0 ? (
                        <div style={{ textAlign: 'center', padding: '10px', background: '#fff', borderRadius: '8px', border: '1px dashed #d8b4fe', color: '#6b21a8', fontSize: '12.5px' }}>
                          لا توجد بدلات مخصصة مضافة لفرع <strong>{activeTargetName}</strong>.
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {targetAllow.extraAllowances.map((ea, idx) => (
                            <div key={ea.id || idx} style={{ display: 'flex', gap: '8px', alignItems: 'center', background: '#fff', padding: '8px 10px', borderRadius: '8px', border: '1px solid #e9d5ff' }}>
                              <div style={{ flex: 1 }}>
                                <input
                                  type="text"
                                  placeholder="مسمى الأجر (مثال: حافز تميز / بدل سكن / بدل مخاطر)"
                                  value={ea.title || ''}
                                  onChange={(e) => {
                                    const nextList = targetAllow.extraAllowances.map((item, k) =>
                                      k === idx ? { ...item, title: e.target.value } : item
                                    );
                                    updateBranchAllowancesByIdx(safeIdx, { extraAllowances: nextList });
                                  }}
                                  style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #d8b4fe', fontSize: '13px', background: '#faf5ff' }}
                                />
                              </div>
                              <div style={{ width: '160px' }}>
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  placeholder="القيمة ج.م"
                                  value={ea.amount}
                                  onChange={(e) => {
                                    const nextList = targetAllow.extraAllowances.map((item, k) =>
                                      k === idx ? { ...item, amount: parseFloat(e.target.value) || 0 } : item
                                    );
                                    updateBranchAllowancesByIdx(safeIdx, { extraAllowances: nextList });
                                  }}
                                  style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #d8b4fe', fontSize: '13px', fontWeight: 'bold', color: '#7e22ce', background: '#fff' }}
                                />
                              </div>
                              <button
                                type="button"
                                className="del-btn"
                                onClick={() => {
                                  const nextList = targetAllow.extraAllowances.filter((_, k) => k !== idx);
                                  updateBranchAllowancesByIdx(safeIdx, { extraAllowances: nextList });
                                }}
                                style={{ padding: '6px 10px', fontSize: '12px' }}
                                title="حذف هذا البند"
                              >
                                ✕
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* 4. البدل اليومي المرتبط ببصمة الدخول لفرع محدد */}
                    <div style={{ background: '#ecfdf5', padding: '16px', borderRadius: '12px', border: '1.5px solid #6ee7b7', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                        <div>
                          <label style={{ color: '#065f46', fontWeight: 'bold', margin: 0, fontSize: '14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span>📅</span>
                            <span>البدل اليومي المرتبط ببصمة دخول فرع ({activeTargetName})</span>
                          </label>
                          <p style={{ margin: '3px 0 0 0', fontSize: '12px', color: '#047857' }}>
                            يُحسب بضرب (أيام حضور الموظف ببصمة دخول في فرع {activeTargetName} × قيمة البدل اليومي للفرع)، وتُحمل تكلفته بالكامل على هذا الفرع.
                          </p>
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => {
                            const nextList = [
                              ...(targetAllow.dailyAllowances || []),
                              { id: `daily_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, title: 'بدل يومي', amount: 0 }
                            ];
                            updateBranchAllowancesByIdx(safeIdx, { dailyAllowances: nextList });
                          }}
                          style={{
                            background: '#d1fae5',
                            color: '#065f46',
                            border: '1px solid #a7f3d0',
                            fontWeight: 'bold',
                            fontSize: '12px',
                            padding: '4px 10px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}
                        >
                          ➕ إضافة بدل يومي للفرع
                        </button>
                      </div>

                      {(targetAllow.dailyAllowances || []).length === 0 ? (
                        <div style={{ textAlign: 'center', padding: '10px', background: '#fff', borderRadius: '8px', border: '1px dashed #6ee7b7', color: '#065f46', fontSize: '12.5px' }}>
                          لا يوجد بدل يومي مضاف لفرع <strong>{activeTargetName}</strong>. انقر <strong>(➕ إضافة بدل يومي للفرع)</strong> لإضافته.
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {targetAllow.dailyAllowances.map((da, idx) => (
                            <div key={da.id || idx} style={{ display: 'flex', gap: '8px', alignItems: 'center', background: '#fff', padding: '8px 10px', borderRadius: '8px', border: '1px solid #a7f3d0' }}>
                              <div style={{ flex: 1 }}>
                                <input
                                  type="text"
                                  placeholder="مسمى البدل اليومي (مثال: بدل مواصلات يومي / بدل وجبة)"
                                  value={da.title || ''}
                                  onChange={(e) => {
                                    const nextList = targetAllow.dailyAllowances.map((item, k) =>
                                      k === idx ? { ...item, title: e.target.value } : item
                                    );
                                    updateBranchAllowancesByIdx(safeIdx, { dailyAllowances: nextList });
                                  }}
                                  style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #6ee7b7', fontSize: '13px', background: '#f0fdf4' }}
                                />
                              </div>
                              <div style={{ width: '170px', position: 'relative', display: 'flex', alignItems: 'center' }}>
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  placeholder="0"
                                  value={da.amount}
                                  onChange={(e) => {
                                    const nextList = targetAllow.dailyAllowances.map((item, k) =>
                                      k === idx ? { ...item, amount: parseFloat(e.target.value) || 0 } : item
                                    );
                                    updateBranchAllowancesByIdx(safeIdx, { dailyAllowances: nextList });
                                  }}
                                  style={{ width: '100%', padding: '7px 10px', paddingLeft: '55px', borderRadius: '6px', border: '1px solid #6ee7b7', fontSize: '13px', fontWeight: 'bold', color: '#047857', background: '#fff' }}
                                />
                                <span style={{ position: 'absolute', left: '8px', fontSize: '10.5px', color: '#059669', fontWeight: 'bold', pointerEvents: 'none' }}>ج.م / يوم</span>
                              </div>
                              <button
                                type="button"
                                className="del-btn"
                                onClick={() => {
                                  const nextList = targetAllow.dailyAllowances.filter((_, k) => k !== idx);
                                  updateBranchAllowancesByIdx(safeIdx, { dailyAllowances: nextList });
                                }}
                                style={{ padding: '6px 10px', fontSize: '12px' }}
                                title="حذف هذا البدل اليومي"
                              >
                                ✕
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      <div style={{ fontSize: '11.5px', color: '#065f46', background: 'rgba(255,255,255,0.7)', padding: '6px 10px', borderRadius: '6px', border: '1px dashed #6ee7b7', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>💡</span>
                        <span>
                          <strong>معدل البدل اليومي في {activeTargetName}:</strong> {fmt(targetAllow.dailyAllowanceRate)} ج.م/يوم • إجمالي معدل البدل اليومي بكل الفروع: <strong>{fmt(totalDailyRate)} ج.م/يوم</strong>
                        </span>
                      </div>
                    </div>

                    {/* Live Total Compensation Card */}
                    <div style={{ background: '#0f766e', color: '#fff', padding: '12px 16px', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                      <div style={{ display: 'flex', gap: '14px', fontSize: '13px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <span>الأساسي: <strong>{baseMonthly.toLocaleString()} ج.م</strong></span>
                        {totalMgmt > 0 && <span>+ بدل إدارة: <strong>+{totalMgmt.toLocaleString()} ج.م</strong></span>}
                        {totalTrans > 0 && <span>+ بدل مواصلات: <strong>+{totalTrans.toLocaleString()} ج.م</strong></span>}
                        {totalExtra > 0 && <span>+ بدلات إضافية: <strong>+{totalExtra.toLocaleString()} ج.م</strong></span>}
                        {totalDailyRate > 0 && (
                          <span style={{ background: 'rgba(255,255,255,0.18)', padding: '2px 8px', borderRadius: '6px' }}>
                            📅 بدل يومي: <strong>{fmt(totalDailyRate)} ج.م/يوم</strong>
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '14px', fontWeight: 'bold', background: 'rgba(255,255,255,0.2)', padding: '6px 12px', borderRadius: '8px' }}>
                        💰 إجمالي الاستحقاق الشهري الثابت التقديري: {totalEstimatedCompensation.toLocaleString()} ج.م
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* TAB 4: Documents & Attachments */}
          {activeTab === 'documents' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)' }}>
                * يمكنك إرفاق مستندات الموظف (صور أو ملفات PDF) ومعاينتها في أي وقت. لا يشترط تواجدها لحفظ الملف.
              </p>

              {/* Add Custom Document Form */}
              <div style={{ display: 'flex', gap: '10px', background: 'var(--primary-tint)', padding: '12px', borderRadius: '12px' }}>
                <input
                  type="text"
                  placeholder="اسم مستند جديد (مثال: فيش وتشبيه / شهادة المعاملة)"
                  value={newDocTitle}
                  onChange={(e) => setNewDocTitle(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button type="button" className="btn btn-start" onClick={handleAddCustomDocument}>
                  ➕ إضافة مستند
                </button>
              </div>

              {/* Documents Table */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {documents.map((doc) => (
                  <div
                    key={doc.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '12px 16px',
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      borderRadius: '12px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 'bold', color: 'var(--text)' }}>📄 {doc.title}</span>
                      {doc.fileName && (
                        <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
                          ({doc.fileName})
                        </span>
                      )}
                      {doc.driveViewLink && (
                        <a
                          href={doc.driveViewLink}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            fontSize: '11px',
                            background: 'rgba(52, 168, 83, 0.12)',
                            color: '#15803d',
                            padding: '2px 8px',
                            borderRadius: '6px',
                            fontWeight: 'bold',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            textDecoration: 'none'
                          }}
                          title="عرض المستند على Google Drive"
                        >
                          ☁️ محفوظ بدرايف ↗
                        </a>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <label className="btn btn-ghost" style={{ cursor: 'pointer', fontSize: '12px' }}>
                        {doc.fileUrl ? '🔄 استبدال' : '📤 رفع مستند'}
                        <input
                          type="file"
                          accept="image/*,application/pdf"
                          style={{ display: 'none' }}
                          onChange={(e) => handleDocFileUpload(e, doc.id)}
                        />
                      </label>

                      {doc.fileUrl && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ fontSize: '12px', color: 'var(--primary)' }}
                          onClick={() => setPreviewDoc(doc)}
                        >
                          👁️ معاينة
                        </button>
                      )}

                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ fontSize: '12px', color: '#dc2626', padding: '4px 8px' }}
                        title="حذف المستند"
                        onClick={() => handleDeleteDocument(doc.id)}
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Actions - Sticky Frosted Glass Footer */}
          <div className="modal-actions-pro">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={onClose}
              style={{ padding: '8px 18px', fontSize: '13px', borderRadius: '8px' }}
            >
              إلغاء وتراجع
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '12px', color: 'var(--muted)', fontWeight: 600 }}>
                {activeTab === 'personal'
                  ? 'التبويب: البيانات الشخصية (1 من 4)'
                  : activeTab === 'job'
                  ? 'التبويب: بيانات الوظيفة (2 من 4)'
                  : activeTab === 'financial'
                  ? 'التبويب: المالية وساعات العمل (3 من 4)'
                  : 'التبويب: المستندات والوثائق (4 من 4)'}
              </span>
              <button
                type="submit"
                className="btn btn-start"
                disabled={isSaving}
                style={{
                  minWidth: '175px',
                  padding: '9px 24px',
                  fontWeight: 800,
                  borderRadius: '8px',
                  fontSize: '13.5px',
                  opacity: isSaving ? 0.75 : 1,
                  cursor: isSaving ? 'not-allowed' : 'pointer'
                }}
              >
                {isSaving ? '⏳ جاري الحفظ والتأمين...' : '💾 حفظ ملف الموظف'}
              </button>
            </div>
          </div>
        </form>

        {/* Inner Document Preview Modal */}
        {previewDoc && (
          <div className="modal-overlay" style={{ zIndex: 1100 }}>
            <div className="doc-preview-modal-body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <h4 style={{ margin: 0, fontFamily: 'Cairo' }}>👁️ معاينة: {previewDoc.title}</h4>
                <button type="button" className="del-btn" onClick={() => setPreviewDoc(null)}>
                  ✖ إغلاق
                </button>
              </div>

              {previewDoc.fileType === 'pdf' ? (
                <iframe src={previewDoc.fileUrl} className="doc-preview-frame" title="PDF Preview" />
              ) : (
                <img src={previewDoc.fileUrl} alt={previewDoc.title} className="doc-preview-frame" />
              )}
            </div>
          </div>
        )}

        {/* Inner Salary Increases Management Modal */}
        {showIncreasesModal && (
          <div className="modal-overlay" style={{ zIndex: 100000, background: 'rgba(15, 23, 42, 0.75)', backdropFilter: 'blur(5px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
            <div
              className="modal-card fade-in"
              style={{
                maxWidth: '1240px',
                width: '96%',
                maxHeight: '92vh',
                overflowY: 'auto',
                borderRadius: '16px',
                border: '2px solid #059669',
                padding: '24px 28px',
                background: '#ffffff',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)'
              }}
            >
              {/* Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '2px solid #e2e8f0', paddingBottom: '16px', marginBottom: '20px' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: '#065f46', display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '24px' }}>📈</span>
                    <span>سجل الزيادات والعلاوات والترقيات المالية — {name || currentEmp?.name || 'الموظف'}</span>
                  </h3>
                  <div style={{ fontSize: '12.5px', color: '#64748b', marginTop: '5px', display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
                    <span>كود الموظف: <strong style={{ color: '#0f172a' }}>{code || currentEmp?.code || '—'}</strong></span>
                    <span>الوظيفة: <strong style={{ color: '#0f172a' }}>{jobTitle || currentEmp?.jobTitle || '—'}</strong></span>
                    <span>الفرع: <strong style={{ color: '#0f172a' }}>{(branches.find(b => b.id === branchesDetails?.[0]?.branchId)?.name) || currentEmp?.branchName || '—'}</strong></span>
                    <span>الهاتف: <strong style={{ color: '#0f172a' }}>{phone || phones?.[0]?.number || currentEmp?.phone || '—'}</strong></span>
                    <span>سعر الساعة الحالي: <strong style={{ color: '#059669' }}>{fmt(branchesDetails?.[0]?.salary || currentEmp?.salary || 0)} ج.م/س</strong></span>
                    <span>إجمالي الحركات: <strong style={{ color: '#065f46' }}>{salaryIncreases.length}</strong></span>
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setShowIncreasesModal(false)}
                  style={{ fontSize: '18px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '10px', width: '36px', height: '36px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#475569' }}
                  title="إغلاق النافذة"
                >
                  ✕
                </button>
              </div>

              {/* Section 1: Add New Increase Form */}
              <div
                style={{
                  background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)',
                  border: '1.5px solid #a7f3d0',
                  borderRadius: '14px',
                  padding: '18px 20px',
                  marginBottom: '22px',
                  boxShadow: '0 2px 8px rgba(5, 150, 105, 0.05)'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                  <h4 style={{ margin: 0, fontSize: '15px', fontWeight: 900, color: '#065f46', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>➕</span> تسجيل زيادة أو علاوة جديدة واعتمادها بالمنظومة
                  </h4>
                  <span style={{ fontSize: '11.5px', color: '#059669', fontWeight: 700 }}>
                    💡 يتم تحديث سعر الساعة تلقائياً بكشوف المرتبات فور الاعتماد
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr 1fr 1.1fr', gap: '14px', marginBottom: '12px' }}>
                  {/* Increase Type */}
                  <div className="field">
                    <label style={{ fontWeight: 800, fontSize: '12px', marginBottom: '5px', display: 'block', color: '#1e293b' }}>
                      نوع وطبيعة الزيادة:
                    </label>
                    <select
                      value={newRaiseType}
                      onChange={(e) => setNewRaiseType(e.target.value)}
                      style={{ width: '100%', height: '40px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontWeight: 700, fontSize: '12.5px', background: '#ffffff', padding: '0 8px' }}
                    >
                      <option value="annual">🌱 زيادة سنوية دورية</option>
                      <option value="exceptional">⭐ زيادة استثنائية لكفاءة وتميز</option>
                      <option value="adjustment">⚖️ تعديل هيكلي ومواءمة أجور</option>
                    </select>
                  </div>

                  {/* Decision Date */}
                  <div className="field">
                    <label style={{ fontWeight: 800, fontSize: '12px', marginBottom: '5px', display: 'block', color: '#1e293b' }}>
                      تاريخ صدور القرار:
                    </label>
                    <input
                      type="date"
                      value={newRaiseDecisionDate}
                      onChange={(e) => setNewRaiseDecisionDate(e.target.value)}
                      style={{ width: '100%', height: '40px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontWeight: 700, fontSize: '12.5px', background: '#ffffff', padding: '0 8px' }}
                      required
                    />
                  </div>

                  {/* Effective Date */}
                  <div className="field">
                    <label style={{ fontWeight: 800, fontSize: '12px', marginBottom: '5px', display: 'block', color: '#047857' }}>
                      تاريخ سريان التطبيق: *
                    </label>
                    <input
                      type="date"
                      value={newRaiseDate}
                      onChange={(e) => setNewRaiseDate(e.target.value)}
                      style={{ width: '100%', height: '40px', borderRadius: '8px', border: '1.5px solid #059669', fontWeight: 800, fontSize: '12.5px', background: '#ffffff', padding: '0 8px' }}
                      required
                    />
                  </div>

                  {/* Rate Before */}
                  <div className="field">
                    <label style={{ fontWeight: 800, fontSize: '12px', marginBottom: '5px', display: 'block', color: '#475569' }}>
                      السعر قبل الزيادة:
                    </label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <input
                        type="number"
                        step="any"
                        value={newRaiseRateBefore}
                        onChange={(e) => setNewRaiseRateBefore(e.target.value)}
                        placeholder="650"
                        style={{ width: '100%', height: '40px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontWeight: 800, fontSize: '13px', paddingLeft: '44px', paddingRight: '10px', background: '#ffffff' }}
                      />
                      <span style={{ position: 'absolute', left: '10px', fontSize: '11px', color: '#64748b', fontWeight: 700 }}>ج.م/س</span>
                    </div>
                  </div>

                  {/* Rate After */}
                  <div className="field">
                    <label style={{ fontWeight: 800, fontSize: '12px', marginBottom: '5px', display: 'block', color: '#065f46' }}>
                      السعر الجديد المعتمد: *
                    </label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <input
                        type="number"
                        step="any"
                        value={newRaiseRateAfter}
                        onChange={(e) => setNewRaiseRateAfter(e.target.value)}
                        placeholder="750"
                        required
                        style={{ width: '100%', height: '40px', borderRadius: '8px', border: '2px solid #059669', fontWeight: 900, fontSize: '14px', paddingLeft: '44px', paddingRight: '10px', background: '#ffffff', color: '#065f46' }}
                      />
                      <span style={{ position: 'absolute', left: '10px', fontSize: '11px', color: '#059669', fontWeight: 800 }}>ج.م/س</span>
                    </div>
                  </div>
                </div>

                {/* Notes & Justification */}
                <div>
                  <label style={{ fontWeight: 800, fontSize: '12px', marginBottom: '5px', display: 'block', color: '#1e293b' }}>
                    البيان وملاحظات الاعتماد ومبررات القرار:
                  </label>
                  <input
                    type="text"
                    value={newRaiseNotes}
                    onChange={(e) => setNewRaiseNotes(e.target.value)}
                    placeholder="مثال: زيادة التقييم السنوي لعام 2026 / علاوة ترقية استثنائية لجهود ممتازة بالإشراف"
                    style={{ width: '100%', height: '38px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '13px', padding: '0 12px', background: '#ffffff' }}
                  />
                </div>

                {/* Live Diff Preview & Action Button */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginTop: '14px', paddingTop: '12px', borderTop: '1px dashed #a7f3d0' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '13.5px' }}>
                    {parseFloat(newRaiseRateAfter) > 0 ? (
                      <span style={{ color: '#065f46', fontWeight: 800, background: '#ffffff', padding: '6px 14px', borderRadius: '8px', border: '1px solid #a7f3d0' }}>
                        صافي الفرق بالساعة: <strong>+{fmt((parseFloat(newRaiseRateAfter) || 0) - (parseFloat(newRaiseRateBefore) || 0))} ج.م</strong>
                        {parseFloat(newRaiseRateBefore) > 0 && (
                          <span style={{ color: '#059669', marginRight: '8px', fontWeight: 900 }}>
                            (+{((((parseFloat(newRaiseRateAfter) || 0) - (parseFloat(newRaiseRateBefore) || 0)) / (parseFloat(newRaiseRateBefore) || 1)) * 100).toFixed(1)}%)
                          </span>
                        )}
                      </span>
                    ) : (
                      <span style={{ fontSize: '12px', color: '#64748b' }}>أدخل سعر الساعة بعد الزيادة لحساب صافي الفارق ونسبة الترقية الحية تلقائياً</span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={handleAddNewRaise}
                    style={{
                      background: 'linear-gradient(135deg, #059669 0%, #047857 100%)',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '10px',
                      padding: '10px 24px',
                      fontWeight: 900,
                      fontSize: '13.5px',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      boxShadow: '0 4px 10px rgba(4, 120, 87, 0.25)'
                    }}
                  >
                    <span>💾</span>
                    <span>اعتماد الزيادة وتحديث سعر الساعة الحالي</span>
                  </button>
                </div>
              </div>

              {/* Section 2: Historical Increases Table */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>📜</span> السجل التاريخي لحركات الزيادات والعلاوات والترقيات المالية
                  </h4>
                  <span style={{ fontSize: '12.5px', background: '#f1f5f9', color: '#334155', padding: '3px 12px', borderRadius: '8px', fontWeight: 800, border: '1px solid #e2e8f0' }}>
                    {salaryIncreases.length} حركة مسجلة ومعتمدة
                  </span>
                </div>

                {salaryIncreases.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '36px 20px', background: '#f8fafc', borderRadius: '12px', border: '1.5px dashed #cbd5e1', color: '#64748b', fontSize: '13.5px' }}>
                    <div style={{ fontSize: '36px', marginBottom: '8px' }}>📋</div>
                    لا توجد زيادات سنوية أو استثنائية مسجلة لهذا الموظف حتى الآن. استخدم النموذج أعلاه لتسجيل أول زيادة.
                  </div>
                ) : (
                  <div style={{ overflowX: 'auto', borderRadius: '10px', border: '1.5px solid #e2e8f0' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                      <thead>
                        <tr style={{ background: '#f8fafc', color: '#334155', borderBottom: '2px solid #cbd5e1', fontWeight: 900 }}>
                          <th style={{ padding: '10px 8px', width: '36px' }}>#</th>
                          <th style={{ padding: '10px 12px', textAlign: 'right' }}>نوع وطبيعة الزيادة</th>
                          <th style={{ padding: '10px 10px' }}>تاريخ القرار</th>
                          <th style={{ padding: '10px 10px' }}>تاريخ التطبيق</th>
                          <th style={{ padding: '10px 10px' }}>السعر قبل</th>
                          <th style={{ padding: '10px 10px' }}>السعر بعد</th>
                          <th style={{ padding: '10px 12px' }}>الفارق والنسبة</th>
                          <th style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'normal', minWidth: '180px' }}>البيان والملاحظات</th>
                          <th style={{ padding: '10px 8px', width: '90px' }}>الشهادة الرسمية</th>
                          <th style={{ padding: '10px 8px', width: '45px' }}>حذف</th>
                        </tr>
                      </thead>
                      <tbody>
                        {salaryIncreases.map((inc, idx) => {
                          const diff = (inc.rateAfter || 0) - (inc.rateBefore || 0);
                          const pct = inc.percentage !== undefined ? inc.percentage : (inc.rateBefore > 0 ? (((diff) / inc.rateBefore) * 100).toFixed(1) : 0);
                          const typeBadge = inc.type === 'exceptional' ? (
                            <span style={{ background: '#f3e8ff', color: '#7e22ce', border: '1px solid #d8b4fe', padding: '3px 9px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                              ⭐ زيادة استثنائية
                            </span>
                          ) : (inc.type === 'adjustment' ? (
                            <span style={{ background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '3px 9px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                              ⚖️ تعديل هيكلي
                            </span>
                          ) : (
                            <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', padding: '3px 9px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                              🌱 زيادة سنوية
                            </span>
                          ));

                          return (
                            <tr key={inc.id || idx} style={{ borderBottom: '1px solid #e2e8f0', background: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                              <td style={{ padding: '10px 8px', color: '#64748b', fontWeight: 700 }}>{idx + 1}</td>
                              <td style={{ padding: '10px 12px', textAlign: 'right' }}>{typeBadge}</td>
                              <td style={{ padding: '10px 10px', fontWeight: 700, color: '#475569' }}>
                                {inc.decisionDate || inc.issueDate || inc.effectiveDate || '—'}
                              </td>
                              <td style={{ padding: '10px 10px', fontWeight: 800, color: '#0f766e' }}>
                                {inc.effectiveDate || inc.date || '—'}
                              </td>
                              <td style={{ padding: '10px 10px', color: '#64748b', fontWeight: 700 }}>
                                {fmt(inc.rateBefore)} ج.م
                              </td>
                              <td style={{ padding: '10px 10px', color: '#059669', fontWeight: 900, fontSize: '13px' }}>
                                {fmt(inc.rateAfter)} ج.م
                              </td>
                              <td style={{ padding: '10px 12px', fontWeight: 800, color: '#16a34a' }}>
                                +{fmt(diff)} ج.م
                                {parseFloat(pct) > 0 && (
                                  <span style={{ fontSize: '11px', color: '#059669', marginRight: '5px', fontWeight: 900 }}>
                                    (+{pct}%)
                                  </span>
                                )}
                              </td>
                              <td style={{ padding: '10px 14px', textAlign: 'right', fontSize: '12px', color: '#334155', whiteSpace: 'normal' }}>
                                {inc.notes || '—'}
                              </td>
                              <td style={{ padding: '10px 8px' }}>
                                <button
                                  type="button"
                                  onClick={() => handleOpenCertificateModal(inc)}
                                  title="استخراج وطباعة وإرسال شهادة زيادة راتب رسمية معتمدة"
                                  style={{
                                    background: 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)',
                                    color: '#065f46',
                                    border: '1.5px solid #10b981',
                                    borderRadius: '8px',
                                    padding: '5px 12px',
                                    cursor: 'pointer',
                                    fontSize: '11.5px',
                                    fontWeight: 900,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    boxShadow: '0 1px 3px rgba(16, 185, 129, 0.2)'
                                  }}
                                >
                                  <span>📜</span>
                                  <span>شهادة</span>
                                </button>
                              </td>
                              <td style={{ padding: '10px 8px' }}>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveRaise(inc.id)}
                                  title="حذف هذا السجل"
                                  style={{
                                    background: '#fee2e2',
                                    color: '#dc2626',
                                    border: '1px solid #fca5a5',
                                    borderRadius: '6px',
                                    padding: '4px 8px',
                                    cursor: 'pointer',
                                    fontSize: '12px'
                                  }}
                                >
                                  🗑️
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '20px', paddingTop: '14px', borderTop: '1.5px solid #e2e8f0' }}>
                <div style={{ fontSize: '12px', color: '#64748b' }}>
                  جميع التعديلات يتم حفظها تلقائياً بملف الموظف عند النقر على "حفظ بيانات الموظف".
                </div>
                <button
                  type="button"
                  onClick={() => setShowIncreasesModal(false)}
                  style={{
                    background: '#f1f5f9',
                    color: '#334155',
                    border: '1.5px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '8px 24px',
                    fontWeight: 800,
                    fontSize: '13px',
                    cursor: 'pointer'
                  }}
                >
                  إغلاق النافذة
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── نافذة استخراج شهادة زيادة الراتب وإرسالها بالواتساب ── */}
        {isCertModalOpen && (
          <SalaryIncreaseCertificateModal
            isOpen={isCertModalOpen}
            onClose={() => {
              setIsCertModalOpen(false);
              setCertModalIncreaseRecord(null);
            }}
            employee={{
              ...currentEmp,
              id: currentEmp?.id || editingEmp?.id || 'emp_temp',
              name: name || currentEmp?.name || 'الموظف',
              displayName: name || currentEmp?.displayName || currentEmp?.name || 'الموظف',
              code: code || currentEmp?.code || '',
              jobTitle: jobTitle || currentEmp?.jobTitle || '',
              phone: phone || phones?.[0]?.number || currentEmp?.phone || '',
              branchName: (branches.find(b => b.id === branchesDetails?.[0]?.branchId)?.name) || currentEmp?.branchName || '',
              salaryIncreases,
              lastIncrease: certModalIncreaseRecord || salaryIncreases[0] || currentEmp?.lastIncrease,
              rateBefore: certModalIncreaseRecord?.rateBefore !== undefined ? certModalIncreaseRecord.rateBefore : (branchesDetails?.[0]?.salary || currentEmp?.salary || 0),
              rateAfter: certModalIncreaseRecord?.rateAfter !== undefined ? certModalIncreaseRecord.rateAfter : (branchesDetails?.[0]?.salary || currentEmp?.salary || 0),
              salary: (branchesDetails && branchesDetails[0]?.salary !== undefined && branchesDetails[0]?.salary !== '')
                ? branchesDetails[0].salary
                : currentEmp?.salary
            }}
            allEmployees={allEmployees}
            increaseRecord={certModalIncreaseRecord}
            orgSettings={state?.orgSettings || {}}
            state={state}
            showToast={showToast}
          />
        )}

        {/* ── محاكي الأثر المالي للدورة الحالية (What-If Simulator) ── */}
        {isWhatIfOpen && state && (
          <WhatIfSalarySimulatorModal
            isOpen={isWhatIfOpen}
            onClose={() => setIsWhatIfOpen(false)}
            state={state}
            editingEmp={currentEmp}
            initialMonthStr={activePayrollCycle}
            simulatedEmployee={buildSimulatedEmployeeForWhatIf({
              editingEmp: currentEmp,
              branchesDetails: branchesDetails.map((bd) => {
                const isMgmt = isManagementJob(jobTitle, jobs);
                const normAllow = normalizeBranchAllowancesHelper(bd, null, { allowRootFallback: false });
                return {
                  ...bd,
                  allowances: {
                    ...normAllow,
                    managementAllowance: isMgmt ? normAllow.managementAllowance : 0,
                    hasExplicitConfig: true
                  }
                };
              }),
              archivedBranchesDetails,
              branches,
              orgSettings: state?.orgSettings || {},
              overrides: {
                jobTitle: jobTitle.trim(),
                isFloatingStaff: Boolean(isFloatingStaff),
                noMonthlySchedule: Boolean(noMonthlySchedule),
                weeklyRestDays: Array.isArray(weeklyRestDays) && weeklyRestDays.length > 0 ? weeklyRestDays : ['الجمعة'],
                hireDate,
                status
              }
            })}
          />
        )}
      </div>
    </div>
  );
}
