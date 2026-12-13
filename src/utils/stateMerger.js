/**
 * stateMerger.js
 * دمج ذكي ثنائي وثلاثي الأطراف لحالات التطبيق لمنع مسح أو تداخل البيانات بين الأجهزة المتزامنة
 * مع دعم الحذف النهائي وحظر استرجاع الكيانات المحذوفة (Tombstone & Diff Deletion Tracking)
 */
import {
  PENALTY_TERMINAL_STATUSES,
  compareDecisionAuthority,
  getDecisionRevision,
  isIncidentActivelyWaived as isSharedIncidentActivelyWaived,
  isShiftActivelyWaived as isSharedShiftActivelyWaived
} from './penaltyDecisionHelpers.js';

// استخراج مفتاح فريد للعنصر
export function getItemKey(item, fallbackPrefix = 'item') {
  if (!item || typeof item !== 'object') return null;
  // المعرف الأساسي id له الأولوية المطلقة لضمان ثبات هوية الكيان حتى عند تعديل الكود أو الاسم أو الهاتف
  if (item.id !== undefined && item.id !== null && item.id !== '') return String(item.id);
  if (item._id !== undefined && item._id !== null && item._id !== '') return String(item._id);

  // للموظفين في حال غياب id: الكود أو الرقم القومي يحدد الشخص بشكل احتياطي
  if (fallbackPrefix === 'emp') {
    if (item.code) return `emp_code_${String(item.code).trim().toLowerCase()}`;
    if (item.nationalId) {
      const nid = String(item.nationalId).replace(/\D/g, '');
      if (nid) return `emp_nid_${nid}`;
    }
    if (item.recruitmentApplicationId) return `emp_rec_${String(item.recruitmentApplicationId)}`;
  }
  if (item.requestId !== undefined && item.requestId !== null && item.requestId !== '') {
    return fallbackPrefix === 'req' ? String(item.requestId) : `${fallbackPrefix}_req_${item.requestId}`;
  }
  if (item.deviceId) return String(item.deviceId);
  if (fallbackPrefix === 'branch' && item.branchCode) return `branch_${item.branchCode}`;
  if (fallbackPrefix === 'emp' && item.code) return `emp_${item.code}`;
  if (item.employeeId && item.date) {
    const sub = item.type || item.action || item.subType || item.time || item.createdAt || item.startTime || item.startDate || '';
    return `${fallbackPrefix}_${item.employeeId}_${item.date}_${sub}`;
  }
  if (item.timestamp) return `${fallbackPrefix}_${item.timestamp}`;
  if (item.createdAt) return `${fallbackPrefix}_${item.createdAt}`;
  try {
    return JSON.stringify(item);
  } catch {
    return `${fallbackPrefix}_${Math.random()}`;
  }
}

// استخراج أحدث وقت تعديل للعنصر
export function getItemTime(item) {
  if (!item) return 0;
  if (typeof item === 'number') return isNaN(item) ? 0 : item;
  if (typeof item === 'string') {
    const p = new Date(item).getTime();
    return isNaN(p) ? 0 : p;
  }
  if (typeof item !== 'object') return 0;

  let maxTime = 0;
  const timeFields = [
    item.decided_at,
    item.decidedAt,
    item.decisionUpdatedAt,
    item.decision_updated_at,
    item.adminArchivedAt,
    item.adminUnarchivedAt,
    item.scheduleUpdatedAt,
    item.approvedAt,
    item.rejectedAt,
    item.branchApprovedAt,
    item.branchRejectedAt,
    item.managerApprovedAt,
    item.managerRejectedAt,
    item.updatedAt,
    item.updated_at,
    item.modifiedAt,
    item.modified_at,
    item.reactivatedAt,
    item.reactivated_at,
    item.waivedAt,
    item.waived_at,
    item.exemptedAt,
    item.reinstatedAt,
    item.terminatedAt,
    item.completed_at,
    item.cancelledAt,
    item.createdAt,
    item.created_at,
    item.timestamp,
    item.date,
    item.driveLastSyncAt
  ];

  for (const t of timeFields) {
    if (!t) continue;
    if (typeof t === 'number' && !isNaN(t)) {
      if (t > maxTime) maxTime = t;
    } else {
      const parsed = new Date(t).getTime();
      if (!isNaN(parsed) && parsed > maxTime) {
        maxTime = parsed;
      }
    }
  }

  return maxTime;
}

export function toSafeArray(val) {
  if (Array.isArray(val)) {
    return val.filter((item) => item !== null && item !== undefined);
  }
  if (val && typeof val === 'object') {
    return Object.values(val).filter((item) => item !== null && item !== undefined);
  }
  return [];
}

/**
 * فحص ما إذا كان العنصر محذوفاً نهائياً بشكل دقيق لمنع الحذف الخاطئ للطلبات الجديدة والموظفين النشطين
 * يعتمد على عزل البادئات (Prefix Isolation) لمنع تداخل أرقام الحركات مع أكواد الموظفين
 */
export function isItemDeleted(item, key, deletedIds, options = {}) {
  if (!item || typeof item !== 'object') return true;
  if (!deletedIds || !(deletedIds instanceof Set) || deletedIds.size === 0) return false;

  const prefix = options.prefix || '';

  // 1. حماية قصوى وعزل تام للموظفين (Employee Prefix Isolation)
  // لا يجوز إطلاقاً حذف موظف بسبب رقم مجرد مثل '1' أو '2' أو '103' قادم من حذف شفت أو حركة مالية
  if (prefix === 'emp') {
    const idStr = item.id ? String(item.id).trim() : '';
    const idLower = idStr.toLowerCase();
    if (idStr) {
      if ((idStr.startsWith('emp_') || /[a-z_-]/i.test(idStr)) && (deletedIds.has(idStr) || deletedIds.has(idLower))) return true;
      if (deletedIds.has(`emp_${idStr}`) || deletedIds.has(`emp_${idLower}`) || deletedIds.has(`emp_del_${idStr}`)) return true;
    }
    if (item._id) {
      const _idStr = String(item._id).trim();
      const _idLower = _idStr.toLowerCase();
      if ((_idStr.startsWith('emp_') || /[a-z_-]/i.test(_idStr)) && (deletedIds.has(_idStr) || deletedIds.has(_idLower))) return true;
      if (deletedIds.has(`emp_${_idStr}`) || deletedIds.has(`emp_${_idLower}`)) return true;
    }
    if (item.code !== undefined && item.code !== null && item.code !== '') {
      const codeStr = String(item.code).trim().toLowerCase();
      if (deletedIds.has(`emp_code_${codeStr}`) || deletedIds.has(`emp_${codeStr}`)) return true;
    }
    if (item.username !== undefined && item.username !== null && item.username !== '') {
      const uStr = String(item.username).trim().toLowerCase();
      if (deletedIds.has(`emp_user_${uStr}`) || deletedIds.has(`emp_${uStr}`) || deletedIds.has(`user_${uStr}`)) return true;
    }
    if (item.nationalId !== undefined && item.nationalId !== null && item.nationalId !== '') {
      const nid = String(item.nationalId).replace(/\D/g, '');
      if (nid && (deletedIds.has(`emp_nid_${nid}`) || deletedIds.has(`nid_${nid}`))) return true;
    }
    // الحصانة الذاتية: الموظف لا يُحذف برقم مجرد إطلاقاً
    return false;
  }

  // 2. فحص طلبات التوظيف (Recruitment Applications)
  if (prefix === 'app') {
    const idStr = item.id ? String(item.id).trim() : '';
    const idLower = idStr.toLowerCase();
    if (idStr && (deletedIds.has(idStr) || deletedIds.has(idLower) || deletedIds.has(`app_${idStr}`) || deletedIds.has(`app_${idLower}`))) return true;
    if (item.code) {
      const codeStr = String(item.code).trim().toLowerCase();
      if (deletedIds.has(codeStr) || deletedIds.has(`app_${codeStr}`) || deletedIds.has(`app_code_${codeStr}`)) return true;
    }
    return false;
  }

  // 3. فحص مباشر للمفتاح المحدد
  if (key) {
    const kStr = String(key);
    if (deletedIds.has(kStr) || deletedIds.has(kStr.toLowerCase())) return true;
  }

  // 4. فحص المعرف الأساسي id و _id للكائنات العامة مع العزل التام للبادئات
  if (item.id !== undefined && item.id !== null && item.id !== '') {
    const idStr = String(item.id).trim();
    if (item.isRestored || idStr.startsWith('shift_restored_')) return false;
    const idLower = idStr.toLowerCase();

    // أ. التطابق المباشر للمعرف الكامل
    if (deletedIds.has(idStr) || deletedIds.has(idLower)) return true;

    // ب. التحقق المعزول بالبادئة (Prefix Isolation) لمنع تداخل أرقام الحركات عبر الكيانات المختلفة
    if (prefix) {
      if (deletedIds.has(`${prefix}_${idStr}`) || deletedIds.has(`${prefix}_${idLower}`)) return true;
      if (idStr.startsWith(`${prefix}_`)) {
        const bare = idStr.slice(prefix.length + 1);
        if (deletedIds.has(`${prefix}_${bare}`) || deletedIds.has(`${prefix}_${bare.toLowerCase()}`)) return true;
      }
    }
  }
  if (item._id !== undefined && item._id !== null && item._id !== '') {
    const idStr = String(item._id).trim();
    const idLower = idStr.toLowerCase();
    if (deletedIds.has(idStr) || deletedIds.has(idLower)) return true;
    if (prefix) {
      if (deletedIds.has(`${prefix}_${idStr}`) || deletedIds.has(`${prefix}_${idLower}`)) return true;
      if (idStr.startsWith(`${prefix}_`)) {
        const bare = idStr.slice(prefix.length + 1);
        if (deletedIds.has(`${prefix}_${bare}`) || deletedIds.has(`${prefix}_${bare.toLowerCase()}`)) return true;
      }
    }
  }

  // 5. فحص المعاملات التابعة لموظف محذوف (شفتات، إجازات، سلف، طلبات)
  if (item.employeeId !== undefined && item.employeeId !== null && item.employeeId !== '') {
    const empIdStr = String(item.employeeId).trim();
    const empIdLower = empIdStr.toLowerCase();
    if (
      deletedIds.has(`emp_${empIdStr}`) ||
      deletedIds.has(`emp_${empIdLower}`) ||
      deletedIds.has(`emp_code_${empIdLower}`) ||
      deletedIds.has(`code_${empIdLower}`)
    ) return true;
  }
  if (item.employeeCode !== undefined && item.employeeCode !== null && item.employeeCode !== '') {
    const empCodeStr = String(item.employeeCode).trim().toLowerCase();
    if (
      deletedIds.has(`emp_${empCodeStr}`) ||
      deletedIds.has(`emp_code_${empCodeStr}`) ||
      deletedIds.has(`code_${empCodeStr}`)
    ) return true;
  }

  // 6. فحص الأجهزة المحذوفة
  if (item.deviceId && (
    deletedIds.has(String(item.deviceId)) ||
    deletedIds.has(String(item.deviceId).toLowerCase()) ||
    deletedIds.has(`dev_${item.deviceId}`)
  )) return true;

  // 7. فحص طلبات معينة
  if (item.requestId && (
    deletedIds.has(String(item.requestId)) ||
    deletedIds.has(String(item.requestId).toLowerCase()) ||
    deletedIds.has(`req_${item.requestId}`)
  )) return true;

  return false;
}

// دمج مصفوفتين حسب المفتاح الفريد وحسم التعارضات مع مراعاة العناصر المحذوفة نهائياً ومنع التكرار
export function mergeArrays(localArr = [], remoteArr = [], options = {}) {
  const localList = toSafeArray(localArr);
  const remoteList = toSafeArray(remoteArr);

  const rawDeleted = options.deletedIds instanceof Set ? Array.from(options.deletedIds) : toSafeArray(options.deletedIds);
  const deletedIds = new Set();
  for (const d of rawDeleted) {
    if (d === null || d === undefined) continue;
    const s = String(d).trim();
    if (!s) continue;
    deletedIds.add(s);
    deletedIds.add(s.toLowerCase());
  }

  const map = new Map();
  const isRequestEntity = ['req', 'leave', 'loan', 'swap', 'perm', 'res'].includes(options.prefix || '');
  const isLateIncEntity = options.prefix === 'late_inc';
  const seenSigMap = new Map();

  // 1. إضافة كل عناصر السحابة (Remote) ما لم تكن محذوفة
  for (const item of remoteList) {
    if (!item || typeof item !== 'object') continue;
    const key = getItemKey(item, options.prefix || 'rem');
    if (key && !isItemDeleted(item, key, deletedIds, options)) {
      if (isRequestEntity) {
        const empId = String(item.employeeId || item.employeeCode || '');
        const rType = String(item.type || item.requestType || options.prefix || '');
        const rDate = String(item.createdAt || item.date || item.timestamp || '').slice(0, 16);
        if (empId && rDate) {
          const sig = `${empId}_${rType}_${rDate}`;
          if (seenSigMap.has(sig)) continue; // تخطي التكرار المباشر
          seenSigMap.set(sig, key);
        }
      } else if (isLateIncEntity) {
        const empId = String(item.employeeId || item.employeeCode || '');
        const incDate = String(item.date || item.shiftDate || '');
        if (empId && incDate) {
          const sig = `late_${empId}_${incDate}`;
          if (seenSigMap.has(sig)) {
            const prevKey = seenSigMap.get(sig);
            const prevItem = map.get(prevKey);
            if (getItemTime(item) > getItemTime(prevItem)) {
              map.delete(prevKey);
              deletedIds.add(prevKey);
              map.set(key, item);
              seenSigMap.set(sig, key);
            } else {
              deletedIds.add(key);
            }
            continue;
          }
          seenSigMap.set(sig, key);
        }
      }
      map.set(key, item);
    }
  }

  // 2. دمج عناصر الجهاز المحلي (Local) وحسم التعارضات
  for (const item of localList) {
    if (!item || typeof item !== 'object') continue;
    const key = getItemKey(item, options.prefix || 'loc');
    if (!key || isItemDeleted(item, key, deletedIds, options)) continue;

    let targetKey = key;
    let existingItem = null;

    if (map.has(key)) {
      existingItem = map.get(key);
      targetKey = key;
    } else if (isRequestEntity) {
      const empId = String(item.employeeId || item.employeeCode || '');
      const rType = String(item.type || item.requestType || options.prefix || '');
      const rDate = String(item.createdAt || item.date || item.timestamp || '').slice(0, 16);
      if (empId && rDate) {
        const sig = `${empId}_${rType}_${rDate}`;
        if (seenSigMap.has(sig)) {
          const sigKey = seenSigMap.get(sig);
          if (map.has(sigKey)) {
            existingItem = map.get(sigKey);
            targetKey = sigKey;
          }
        }
      }
    } else if (isLateIncEntity) {
      const empId = String(item.employeeId || item.employeeCode || '');
      const incDate = String(item.date || item.shiftDate || '');
      if (empId && incDate) {
        const sig = `late_${empId}_${incDate}`;
        if (seenSigMap.has(sig)) {
          const sigKey = seenSigMap.get(sig);
          if (map.has(sigKey)) {
            existingItem = map.get(sigKey);
            targetKey = sigKey;
            if (key !== sigKey) {
              if (getItemTime(item) >= getItemTime(existingItem)) {
                deletedIds.add(sigKey);
                targetKey = key;
                map.delete(sigKey);
              } else {
                deletedIds.add(key);
              }
            }
          }
        }
      }
    }

    if (existingItem) {
      // العنصر موجود في الطرفين -> حسم التعارض بذكاء وحصانة القرارات الباتة (Terminal Decision Immunity)
      const mergedItem = resolveItemConflict(item, existingItem, options);
      map.set(targetKey, mergedItem);
    } else {
      // فحص ما إذا كان العنصر جديداً أضيف محلياً دون اتصال، أو عنصراً قديماً تم حذفه من السحابة
      const itemTime = getItemTime(item);
      const isVeryRecent = itemTime > 0 && (Date.now() - itemTime) < 120000;
      const isExplicitOffline = Boolean(item._offlinePending || item._pendingSync || item._offlineCreated || item.isLocalPending);

      // إذا كان العنصر يخص الموظفين أو الشفتات أو الفروع أو الطلبات وليس حديثاً جداً أو معلماً كأوفلاين، لا يعاد إحياؤه إذا حُذف سحابياً
      const isStrictEntity = ['emp', 'branch', 'shift', 'roster', 'adj'].includes(options.prefix || '');
      if (isStrictEntity && !isVeryRecent && !isExplicitOffline) {
        deletedIds.add(key);
        continue;
      }

      // عنصر جديد غير موجود في السحابة أضيف محلياً -> الحفاظ عليه
      map.set(key, item);
      if (isRequestEntity) {
        const empId = String(item.employeeId || item.employeeCode || '');
        const rType = String(item.type || item.requestType || options.prefix || '');
        const rDate = String(item.createdAt || item.date || item.timestamp || '').slice(0, 16);
        if (empId && rDate) {
          seenSigMap.set(`${empId}_${rType}_${rDate}`, key);
        }
      } else if (isLateIncEntity) {
        const empId = String(item.employeeId || item.employeeCode || '');
        const incDate = String(item.date || item.shiftDate || '');
        if (empId && incDate) {
          seenSigMap.set(`late_${empId}_${incDate}`, key);
        }
      }
    }
  }

  return Array.from(map.values());
}

// حسم التعارض بين نسختين من نفس العنصر
function resolveItemConflict(localItem, remoteItem, options = {}) {
  if (!localItem) return remoteItem;
  if (!remoteItem) return localItem;

  // 0. معالجة وحسم الموظفين والصلاحيات الصارمة وحماية البصمات الحيوية ونقل الفروع
  if (options.prefix === 'emp') {
    const localTime = getItemTime(localItem);
    const remoteTime = getItemTime(remoteItem);
    let mergedEmp = {};
    if (localTime >= remoteTime) {
      mergedEmp = { ...remoteItem, ...localItem };
      mergedEmp.branchId = localItem.branchId || (localItem.branchesDetails?.[0]?.branchId) || remoteItem.branchId || '';
      mergedEmp.branchesDetails = (Array.isArray(localItem.branchesDetails) && localItem.branchesDetails.length > 0)
        ? localItem.branchesDetails
        : (remoteItem.branchesDetails || []);
      if (localItem.archivedBranchesDetails) {
        mergedEmp.archivedBranchesDetails = localItem.archivedBranchesDetails;
      }
    } else {
      // عند تفوق وقت السحابة: السحابة هي المرجع المعتمد
      mergedEmp = { ...localItem, ...remoteItem };
      mergedEmp.branchId = remoteItem.branchId || (remoteItem.branchesDetails?.[0]?.branchId) || localItem.branchId || '';
      mergedEmp.branchesDetails = (Array.isArray(remoteItem.branchesDetails) && remoteItem.branchesDetails.length > 0)
        ? remoteItem.branchesDetails
        : (localItem.branchesDetails || []);
      if (remoteItem.archivedBranchesDetails) {
        mergedEmp.archivedBranchesDetails = remoteItem.archivedBranchesDetails;
      }
      if (localItem.permissions !== undefined && remoteItem.permissions === undefined) {
        mergedEmp.permissions = localItem.permissions;
      } else if (remoteItem.permissions !== undefined) {
        mergedEmp.permissions = remoteItem.permissions;
      }
    }

    // مزامنة حالة الموظف الحر وتفاصيل الفروع
    const activeFloating = (localTime >= remoteTime ? localItem.isFloatingStaff : remoteItem.isFloatingStaff);
    if (activeFloating !== undefined) {
      mergedEmp.isFloatingStaff = Boolean(activeFloating);
    }
    const activePrimaryBId = (localTime >= remoteTime ? localItem.primaryBranchId : remoteItem.primaryBranchId);
    if (activePrimaryBId !== undefined) {
      mergedEmp.primaryBranchId = activePrimaryBId;
    }

    // مزامنة الفرع الأساسي إذا كان متاحاً في تفاصيل الفروع
    if (!mergedEmp.branchId && Array.isArray(mergedEmp.branchesDetails) && mergedEmp.branchesDetails[0]?.branchId) {
      mergedEmp.branchId = mergedEmp.branchesDetails[0].branchId;
    }

    // صيانة المعرف المستقر
    if (localItem.id && remoteItem.id && String(localItem.id) !== String(remoteItem.id)) {
      const lCreated = localItem.createdAt ? new Date(localItem.createdAt).getTime() : 0;
      const rCreated = remoteItem.createdAt ? new Date(remoteItem.createdAt).getTime() : 0;
      if (lCreated > 0 && rCreated > 0) {
        mergedEmp.id = lCreated <= rCreated ? localItem.id : remoteItem.id;
      } else {
        mergedEmp.id = remoteItem.id || localItem.id;
      }
    }

    // ── حماية وصيانة البصمة الإلكترونية من المسح العرضي أثناء الدمج ──
    const localHasFace = Boolean(localItem.has_face_descriptor && localItem.face_descriptor);
    const remoteHasFace = Boolean(remoteItem.has_face_descriptor && remoteItem.face_descriptor);
    const localFaceReset = Math.max(
      localItem.biometricFaceResetAt ? new Date(localItem.biometricFaceResetAt).getTime() : 0,
      localItem.biometricResetAt ? new Date(localItem.biometricResetAt).getTime() : 0
    );
    const remoteFaceReset = Math.max(
      remoteItem.biometricFaceResetAt ? new Date(remoteItem.biometricFaceResetAt).getTime() : 0,
      remoteItem.biometricResetAt ? new Date(remoteItem.biometricResetAt).getTime() : 0
    );
    const localFaceApproved = localItem.biometricFaceApprovedAt ? new Date(localItem.biometricFaceApprovedAt).getTime() : (localItem.biometricApprovedAt ? new Date(localItem.biometricApprovedAt).getTime() : 0);
    const remoteFaceApproved = remoteItem.biometricFaceApprovedAt ? new Date(remoteItem.biometricFaceApprovedAt).getTime() : (remoteItem.biometricApprovedAt ? new Date(remoteItem.biometricApprovedAt).getTime() : 0);

    if (localHasFace && !remoteHasFace) {
      if (remoteFaceReset <= localFaceApproved) {
        mergedEmp.has_face_descriptor = true;
        mergedEmp.face_descriptor = localItem.face_descriptor;
        if (localItem.preferred_biometric) mergedEmp.preferred_biometric = localItem.preferred_biometric;
      } else {
        mergedEmp.has_face_descriptor = false;
        mergedEmp.face_descriptor = null;
      }
    } else if (remoteHasFace && !localHasFace) {
      if (localFaceReset <= remoteFaceApproved && localFaceReset === 0) {
        mergedEmp.has_face_descriptor = true;
        mergedEmp.face_descriptor = remoteItem.face_descriptor;
        if (remoteItem.preferred_biometric) mergedEmp.preferred_biometric = remoteItem.preferred_biometric;
      } else {
        mergedEmp.has_face_descriptor = false;
        mergedEmp.face_descriptor = null;
      }
    } else if (!localHasFace && !remoteHasFace) {
      mergedEmp.has_face_descriptor = false;
      mergedEmp.face_descriptor = null;
    }

    const localHasHand = Boolean(localItem.has_hand_descriptor && localItem.hand_descriptor);
    const remoteHasHand = Boolean(remoteItem.has_hand_descriptor && remoteItem.hand_descriptor);
    const localHandReset = Math.max(
      localItem.biometricHandResetAt ? new Date(localItem.biometricHandResetAt).getTime() : 0,
      localItem.biometricResetAt ? new Date(localItem.biometricResetAt).getTime() : 0
    );
    const remoteHandReset = Math.max(
      remoteItem.biometricHandResetAt ? new Date(remoteItem.biometricHandResetAt).getTime() : 0,
      remoteItem.biometricResetAt ? new Date(remoteItem.biometricResetAt).getTime() : 0
    );
    const localHandApproved = localItem.biometricHandApprovedAt ? new Date(localItem.biometricHandApprovedAt).getTime() : (localItem.biometricApprovedAt ? new Date(localItem.biometricApprovedAt).getTime() : 0);
    const remoteHandApproved = remoteItem.biometricHandApprovedAt ? new Date(remoteItem.biometricHandApprovedAt).getTime() : (remoteItem.biometricApprovedAt ? new Date(remoteItem.biometricApprovedAt).getTime() : 0);

    if (localHasHand && !remoteHasHand) {
      if (remoteHandReset <= localHandApproved) {
        mergedEmp.has_hand_descriptor = true;
        mergedEmp.hand_descriptor = localItem.hand_descriptor;
      } else {
        mergedEmp.has_hand_descriptor = false;
        mergedEmp.hand_descriptor = null;
      }
    } else if (remoteHasHand && !localHasHand) {
      if (localHandReset <= remoteHandApproved && localHandReset === 0) {
        mergedEmp.has_hand_descriptor = true;
        mergedEmp.hand_descriptor = remoteItem.hand_descriptor;
      } else {
        mergedEmp.has_hand_descriptor = false;
        mergedEmp.hand_descriptor = null;
      }
    } else if (!localHasHand && !remoteHasHand) {
      mergedEmp.has_hand_descriptor = false;
      mergedEmp.hand_descriptor = null;
    }

    if (localItem.biometricFaceResetAt || remoteItem.biometricFaceResetAt) {
      mergedEmp.biometricFaceResetAt = localFaceReset >= remoteFaceReset ? localItem.biometricFaceResetAt : remoteItem.biometricFaceResetAt;
    }
    if (localItem.biometricHandResetAt || remoteItem.biometricHandResetAt) {
      mergedEmp.biometricHandResetAt = localHandReset >= remoteHandReset ? localItem.biometricHandResetAt : remoteItem.biometricHandResetAt;
    }
    if (localItem.biometricResetAt || remoteItem.biometricResetAt) {
      const lR = localItem.biometricResetAt ? new Date(localItem.biometricResetAt).getTime() : 0;
      const rR = remoteItem.biometricResetAt ? new Date(remoteItem.biometricResetAt).getTime() : 0;
      mergedEmp.biometricResetAt = lR >= rR ? localItem.biometricResetAt : remoteItem.biometricResetAt;
    }

    return mergedEmp;
  }

  // 1. معالجة وحسم سجلات السداد والمدفوعات للسلف
  let mergedDeferralsLog = undefined;
  const revertedPayIds = new Set();
  if (Array.isArray(localItem.deferralsLog) || Array.isArray(remoteItem.deferralsLog)) {
    const defMap = new Map();
    [...(Array.isArray(remoteItem.deferralsLog) ? remoteItem.deferralsLog : []), ...(Array.isArray(localItem.deferralsLog) ? localItem.deferralsLog : [])]
      .forEach((d) => {
        if (d && typeof d === 'object') {
          if (d.revertedAutoPaymentId) revertedPayIds.add(String(d.revertedAutoPaymentId));
          const dk = d.id || `${d.fromMonth}_${d.toMonth}_${d.createdAt || ''}`;
          defMap.set(dk, d);
        }
      });
    mergedDeferralsLog = Array.from(defMap.values());
  }

  let mergedPaymentsHistory = undefined;
  let mergedPaidAmount = undefined;
  if (Array.isArray(localItem.paymentsHistory) || Array.isArray(remoteItem.paymentsHistory) || localItem.paidAmount !== undefined || remoteItem.paidAmount !== undefined) {
    const pLocal = Array.isArray(localItem.paymentsHistory) ? localItem.paymentsHistory : [];
    const pRemote = Array.isArray(remoteItem.paymentsHistory) ? remoteItem.paymentsHistory : [];
    const payMap = new Map();
    const deletedPayments = options.deletedIds instanceof Set ? options.deletedIds : null;
    let removedDeletedPayment = false;
    [...pRemote, ...pLocal].forEach((p) => {
      if (p && typeof p === 'object') {
        const pIdStr = p.id ? String(p.id) : '';
        if ((deletedPayments && pIdStr && deletedPayments.has(pIdStr)) || (pIdStr && revertedPayIds.has(pIdStr))) {
          removedDeletedPayment = true;
          return;
        }
        // Robust dedup key: collapse equivalent auto-settlement entries for the same payroll month
        const isAutoPay = p.type === 'payroll_auto' || p.type === 'auto_payroll' || pIdStr.startsWith('pay_auto_') || pIdStr.startsWith('auto_pay_');
        const pKey = (isAutoPay && p.month)
          ? `auto_month_${p.month}`
          : (p.id || (p.month ? `auto_${p.month}_${p.amount}` : `${p.date}_${p.amount}_${p.paidAt || ''}`));
        payMap.set(pKey, p);
      }
    });
    mergedPaymentsHistory = Array.from(payMap.values());
    const totalAmt = parseFloat(localItem.amount || remoteItem.amount || localItem.totalAmount || remoteItem.totalAmount) || 0;
    const totalFromHistory = mergedPaymentsHistory.reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);

    if (mergedPaymentsHistory.length > 0 || removedDeletedPayment) {
      mergedPaidAmount = totalAmt > 0 ? Math.min(totalAmt, totalFromHistory) : totalFromHistory;
    } else {
      const fallbackPaid = Math.max(parseFloat(localItem.paidAmount) || 0, parseFloat(remoteItem.paidAmount) || 0);
      mergedPaidAmount = totalAmt > 0 ? Math.min(totalAmt, fallbackPaid) : fallbackPaid;
    }
  }

  // 2. معالجة وحسم بصمات الوجه والأجهزة البيومترية
  let mergedBiometrics = undefined;
  if (localItem.biometrics || remoteItem.biometrics) {
    mergedBiometrics = {
      ...(remoteItem.biometrics || {}),
      ...(localItem.biometrics || {})
    };
  }

  // 3. معالجة قائمة الأجهزة المسجلة للموظف
  let mergedDevices = undefined;
  if (Array.isArray(localItem.devices) || Array.isArray(remoteItem.devices)) {
    const devMap = new Map();
    [...(remoteItem.devices || []), ...(localItem.devices || [])].forEach((d) => {
      if (d && typeof d === 'object') {
        const dKey = d.deviceId || d.id;
        if (dKey) devMap.set(dKey, d);
      }
    });
    mergedDevices = Array.from(devMap.values());
  }

  // 4. حسم التعارض العام بناءً على رتب القرار المتزايدة ثم أحدث توقيت تعديل
  const localTime = getItemTime(localItem);
  const remoteTime = getItemTime(remoteItem);
  const localRev = getDecisionRevision(localItem);
  const remoteRev = getDecisionRevision(remoteItem);
  const getScheduleAuthorityMs = (item) => {
    if (!item || typeof item !== 'object') return 0;
    let best = item.scheduleUpdatedAt ? (new Date(item.scheduleUpdatedAt).getTime() || 0) : 0;
    if (Array.isArray(item.deferralsLog)) {
      for (const d of item.deferralsLog) {
        if (!d || typeof d !== 'object') continue;
        const t = new Date(d.deferredAt || d.createdAt || 0).getTime() || 0;
        if (t > best) best = t;
      }
    }
    return best;
  };
  const localSchedMs = getScheduleAuthorityMs(localItem);
  const remoteSchedMs = getScheduleAuthorityMs(remoteItem);
  const localWinsBase = (localSchedMs !== remoteSchedMs && (localRev === remoteRev || (localSchedMs > 0 && remoteSchedMs === 0) || (remoteSchedMs > 0 && localSchedMs === 0)))
    ? (localSchedMs > remoteSchedMs)
    : (localRev !== remoteRev ? localRev > remoteRev : localTime > remoteTime);

  let mergedBase = localWinsBase
    ? { ...remoteItem, ...localItem }
    : { ...localItem, ...remoteItem };

  if (remoteSchedMs > localSchedMs && Array.isArray(remoteItem.installmentSchedule)) {
    mergedBase.installmentSchedule = remoteItem.installmentSchedule;
    if (remoteItem.dueMonth) mergedBase.dueMonth = remoteItem.dueMonth;
    if (remoteItem.firstInstallmentMonth !== undefined) mergedBase.firstInstallmentMonth = remoteItem.firstInstallmentMonth;
    if (remoteItem.startMonth) mergedBase.startMonth = remoteItem.startMonth;
    if (remoteItem.scheduleUpdatedAt) mergedBase.scheduleUpdatedAt = remoteItem.scheduleUpdatedAt;
  } else if (localSchedMs > remoteSchedMs && Array.isArray(localItem.installmentSchedule)) {
    mergedBase.installmentSchedule = localItem.installmentSchedule;
    if (localItem.dueMonth) mergedBase.dueMonth = localItem.dueMonth;
    if (localItem.firstInstallmentMonth !== undefined) mergedBase.firstInstallmentMonth = localItem.firstInstallmentMonth;
    if (localItem.startMonth) mergedBase.startMonth = localItem.startMonth;
    if (localItem.scheduleUpdatedAt) mergedBase.scheduleUpdatedAt = localItem.scheduleUpdatedAt;
  }

  if (mergedDeferralsLog !== undefined) mergedBase.deferralsLog = mergedDeferralsLog;
  if (mergedPaymentsHistory !== undefined) mergedBase.paymentsHistory = mergedPaymentsHistory;
  if (mergedPaidAmount !== undefined) {
    mergedBase.paidAmount = mergedPaidAmount;
    const totalAmtCheck = parseFloat(mergedBase.amount || mergedBase.totalAmount) || 0;
    if (totalAmtCheck > 0) {
      mergedBase.remainingAmount = Math.max(0, totalAmtCheck - mergedPaidAmount);
      if (mergedPaidAmount < totalAmtCheck && mergedBase.status === 'paid') {
        mergedBase.status = mergedPaidAmount > 0 ? 'partial' : 'approved';
        mergedBase.isPaid = false;
      }
    }
  }
  if (Array.isArray(mergedBase.installmentSchedule) && (revertedPayIds.size > 0 || mergedPaidAmount === 0)) {
    const delSetForSched = options.deletedIds instanceof Set ? options.deletedIds : new Set();
    mergedBase.installmentSchedule = mergedBase.installmentSchedule.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const pId = entry.paymentId ? String(entry.paymentId) : '';
      const shouldReset = (pId && (revertedPayIds.has(pId) || delSetForSched.has(pId))) || mergedPaidAmount === 0;
      if (!shouldReset) return entry;
      const cleanEntry = { ...entry, paidAmount: 0, manualPaidAmount: 0, status: 'scheduled' };
      delete cleanEntry.paymentId;
      return cleanEntry;
    });
  }
  if (mergedBiometrics !== undefined) mergedBase.biometrics = mergedBiometrics;
  if (mergedDevices !== undefined) mergedBase.devices = mergedDevices;

  // 3.5. معالجة وتوحيد تأكيدات قراءة التعليمات والتوجيهات (Read Confirmations)
  if (Array.isArray(localItem.readConfirmations) || Array.isArray(remoteItem.readConfirmations)) {
    const cMap = new Map();
    const allConfirms = [
      ...toSafeArray(remoteItem.readConfirmations),
      ...toSafeArray(localItem.readConfirmations)
    ];
    for (const c of allConfirms) {
      if (c && (c.employeeId || c.employeeCode)) {
        const cKey = String(c.employeeId || c.employeeCode);
        if (!cMap.has(cKey)) cMap.set(cKey, c);
      }
    }
    mergedBase.readConfirmations = Array.from(cMap.values());
  }

  // 5. حماية حالة الاعتماد والرفض والسداد للطلبات من الارتداد لحالة معلقة (Terminal Decision Immunity)
  const itemIdStr = String(localItem.id || remoteItem.id || '');
  const isNonRequestEntity = ['late_inc', 'shift', 'adj', 'emp', 'branch', 'notif', 'roster'].includes(options.prefix) ||
    itemIdStr.startsWith('late_inc_') ||
    itemIdStr.startsWith('shift_') ||
    itemIdStr.startsWith('adj_') ||
    itemIdStr.startsWith('emp_');

  const isReqType = !isNonRequestEntity && (
    ['req', 'leave', 'loan', 'swap', 'perm', 'res'].includes(options.prefix) ||
    itemIdStr.startsWith('req_') ||
    itemIdStr.startsWith('leave_') ||
    itemIdStr.startsWith('loan_') ||
    itemIdStr.startsWith('swap_') ||
    itemIdStr.startsWith('perm_') ||
    itemIdStr.startsWith('res_') ||
    Boolean(localItem.requestType || remoteItem.requestType || localItem.employeeId || remoteItem.employeeId)
  );

  if (isReqType) {
    const normalizeStatus = (s) => String(s || '').trim().toLowerCase();
    const lStatus = normalizeStatus(localItem.status);
    const rStatus = normalizeStatus(remoteItem.status);

    // الحالات الباتة / المعتمدة والنهائية التي لا يجوز ارتدادها لمعلق (Terminal Immunity)
    const isLocalTerminal = PENALTY_TERMINAL_STATUSES.includes(lStatus) || localItem.adminApproved === true || localItem.isCancelled === true || localItem.waived === true;
    const isRemoteTerminal = PENALTY_TERMINAL_STATUSES.includes(rStatus) || remoteItem.adminApproved === true || remoteItem.isCancelled === true || remoteItem.waived === true;
    const isPoisonedBranchSelfApproval = (item) => Boolean(
      item &&
      item.adminApproved === true &&
      (
        item.submittedByBranchManager === true ||
        item.targetApproval === 'admin_only' ||
        item.isExceptional === true ||
        String(item.id || '').startsWith('perm_exc_')
      ) &&
      (item.approvedBy === 'مدير الفرع' || item.approverRole === 'branch')
    );

    if (isLocalTerminal && !isRemoteTerminal) {
      const serverRevertedHigherRev = remoteRev > localRev && rStatus === 'pending_admin';
      if (serverRevertedHigherRev || isPoisonedBranchSelfApproval(localItem)) {
        // السيرفر أبطل اعتماداً غير مصرح به أو أعاد الطلب بقرار أعلى رتبة -> استعادة حالة السيرفر المعلقة
        mergedBase.status = remoteItem.status || 'pending_admin';
        mergedBase.adminApproved = Boolean(remoteItem.adminApproved);
        mergedBase.decisionRevision = Math.max(localRev, remoteRev);
        mergedBase.decisionUpdatedAt = remoteItem.decisionUpdatedAt || mergedBase.decisionUpdatedAt;
        mergedBase.approvedAt = remoteItem.approvedAt ?? null;
        mergedBase.approvedBy = remoteItem.approvedBy ?? null;
        mergedBase.approverRole = remoteItem.approverRole ?? null;
        mergedBase.approverId = remoteItem.approverId ?? null;
        mergedBase.branchAutoApprovedByAdmin = Boolean(remoteItem.branchAutoApprovedByAdmin);
        mergedBase.updatedAt = remoteItem.updatedAt || remoteItem.decisionUpdatedAt || new Date().toISOString();
      } else {
        // المحلي اتخذ قراراً نهائياً بينما السحابة ما زالت معلقة -> القرار المحلي يكسب دائماً
        mergedBase.status = localItem.status;
        mergedBase.adminApproved = localItem.adminApproved !== undefined ? localItem.adminApproved : ['approved', 'modified', 'overridden'].includes(lStatus);
        if (localItem.decisionRevision !== undefined) mergedBase.decisionRevision = localItem.decisionRevision;
        if (localItem.decisionUpdatedAt) mergedBase.decisionUpdatedAt = localItem.decisionUpdatedAt;
        if (localItem.branchApproved !== undefined) mergedBase.branchApproved = localItem.branchApproved;
        if (localItem.branchDecision !== undefined) mergedBase.branchDecision = localItem.branchDecision;
        if (localItem.branchRejected !== undefined) mergedBase.branchRejected = localItem.branchRejected;
        if (localItem.branchApprovedAt || remoteItem.branchApprovedAt) mergedBase.branchApprovedAt = localItem.branchApprovedAt || remoteItem.branchApprovedAt;
        if (localItem.branchRejectedAt || remoteItem.branchRejectedAt) mergedBase.branchRejectedAt = localItem.branchRejectedAt || remoteItem.branchRejectedAt;
        if (localItem.branchSubmittedAt || remoteItem.branchSubmittedAt) mergedBase.branchSubmittedAt = localItem.branchSubmittedAt || remoteItem.branchSubmittedAt;
        if (localItem.branchApproverName || remoteItem.branchApproverName) mergedBase.branchApproverName = localItem.branchApproverName || remoteItem.branchApproverName;
        if (localItem.branchApproverRole || remoteItem.branchApproverRole) mergedBase.branchApproverRole = localItem.branchApproverRole || remoteItem.branchApproverRole;
        if (localItem.branchAutoApprovedByAdmin !== undefined) mergedBase.branchAutoApprovedByAdmin = localItem.branchAutoApprovedByAdmin;
        if (localItem.rejectionReason) mergedBase.rejectionReason = localItem.rejectionReason;
        if (localItem.rejectedAt) mergedBase.rejectedAt = localItem.rejectedAt;
        if (localItem.rejectedBy) mergedBase.rejectedBy = localItem.rejectedBy;
        if (localItem.approvedAt) mergedBase.approvedAt = localItem.approvedAt;
        if (localItem.approvedBy) mergedBase.approvedBy = localItem.approvedBy;
        if (localItem.decided_at) mergedBase.decided_at = localItem.decided_at;
        if (localItem.decided_by) mergedBase.decided_by = localItem.decided_by;
        if (localItem.decision_reason) mergedBase.decision_reason = localItem.decision_reason;
        mergedBase.updatedAt = localItem.updatedAt || localItem.approvedAt || localItem.rejectedAt || new Date().toISOString();
      }
    } else if (isRemoteTerminal && !isLocalTerminal) {
      const localRevertedHigherRev = localRev > remoteRev && lStatus === 'pending_admin';
      if (localRevertedHigherRev || isPoisonedBranchSelfApproval(remoteItem)) {
        mergedBase.status = localItem.status || 'pending_admin';
        mergedBase.adminApproved = Boolean(localItem.adminApproved);
        mergedBase.decisionRevision = Math.max(localRev, remoteRev);
        mergedBase.decisionUpdatedAt = localItem.decisionUpdatedAt || mergedBase.decisionUpdatedAt;
        mergedBase.approvedAt = localItem.approvedAt ?? null;
        mergedBase.approvedBy = localItem.approvedBy ?? null;
        mergedBase.approverRole = localItem.approverRole ?? null;
        mergedBase.approverId = localItem.approverId ?? null;
        mergedBase.branchAutoApprovedByAdmin = Boolean(localItem.branchAutoApprovedByAdmin);
        mergedBase.updatedAt = localItem.updatedAt || localItem.decisionUpdatedAt || new Date().toISOString();
      } else {
        // السحابة اتخذت قراراً نهائياً بينما المحلي ما زال معلقاً -> قرار السحابة يكسب دائماً
        mergedBase.status = remoteItem.status;
        if (remoteItem.adminApproved !== undefined) mergedBase.adminApproved = remoteItem.adminApproved;
        if (remoteItem.decisionRevision !== undefined) mergedBase.decisionRevision = remoteItem.decisionRevision;
        if (remoteItem.decisionUpdatedAt) mergedBase.decisionUpdatedAt = remoteItem.decisionUpdatedAt;
        if (remoteItem.branchApproved !== undefined) mergedBase.branchApproved = remoteItem.branchApproved;
        if (remoteItem.branchDecision !== undefined) mergedBase.branchDecision = remoteItem.branchDecision;
        if (remoteItem.branchRejected !== undefined) mergedBase.branchRejected = remoteItem.branchRejected;
        if (remoteItem.branchApprovedAt || localItem.branchApprovedAt) mergedBase.branchApprovedAt = remoteItem.branchApprovedAt || localItem.branchApprovedAt;
        if (remoteItem.branchRejectedAt || localItem.branchRejectedAt) mergedBase.branchRejectedAt = remoteItem.branchRejectedAt || localItem.branchRejectedAt;
        if (remoteItem.branchSubmittedAt || localItem.branchSubmittedAt) mergedBase.branchSubmittedAt = remoteItem.branchSubmittedAt || localItem.branchSubmittedAt;
        if (remoteItem.branchApproverName || localItem.branchApproverName) mergedBase.branchApproverName = remoteItem.branchApproverName || localItem.branchApproverName;
        if (remoteItem.branchApproverRole || localItem.branchApproverRole) mergedBase.branchApproverRole = remoteItem.branchApproverRole || localItem.branchApproverRole;
        if (remoteItem.branchAutoApprovedByAdmin !== undefined) mergedBase.branchAutoApprovedByAdmin = remoteItem.branchAutoApprovedByAdmin;
        if (remoteItem.rejectionReason) mergedBase.rejectionReason = remoteItem.rejectionReason;
        if (remoteItem.rejectedAt) mergedBase.rejectedAt = remoteItem.rejectedAt;
        if (remoteItem.rejectedBy) mergedBase.rejectedBy = remoteItem.rejectedBy;
        if (remoteItem.approvedAt) mergedBase.approvedAt = remoteItem.approvedAt;
        if (remoteItem.approvedBy) mergedBase.approvedBy = remoteItem.approvedBy;
        if (remoteItem.decided_at) mergedBase.decided_at = remoteItem.decided_at;
        if (remoteItem.decided_by) mergedBase.decided_by = remoteItem.decided_by;
        if (remoteItem.decision_reason) mergedBase.decision_reason = remoteItem.decision_reason;
        mergedBase.updatedAt = remoteItem.updatedAt || remoteItem.approvedAt || remoteItem.rejectedAt || new Date().toISOString();
      }
    } else if (isLocalTerminal && isRemoteTerminal) {
      // كلاهما قرارات نهائية (مثلاً أحدهما وافق والآخر رفض أو ألغى أو أعاد التفعيل)
      // يتم الحسم أولاً بالرتبة المتزايدة (decisionRevision) ثم بأحدث طابع زمني
      const auth = compareDecisionAuthority(localItem, remoteItem);
      const winner = auth.winner === 'remote' ? remoteItem : localItem;
      const wStatus = normalizeStatus(winner.status);
      mergedBase.status = winner.status;
      if (winner.decisionRevision !== undefined) mergedBase.decisionRevision = winner.decisionRevision;
      if (winner.decisionUpdatedAt) mergedBase.decisionUpdatedAt = winner.decisionUpdatedAt;
      mergedBase.adminApproved = winner.adminApproved !== undefined
        ? winner.adminApproved
        : (wStatus === 'approved' || wStatus === 'modified' || wStatus === 'overridden' || wStatus === 'paid' || wStatus === 'partial');
      if (winner.branchApproved !== undefined) mergedBase.branchApproved = winner.branchApproved;
      if (winner.branchDecision !== undefined) mergedBase.branchDecision = winner.branchDecision;
      if (winner.branchRejected !== undefined) mergedBase.branchRejected = winner.branchRejected;
      mergedBase.branchApprovedAt = winner.branchApprovedAt || localItem.branchApprovedAt || remoteItem.branchApprovedAt || mergedBase.branchApprovedAt;
      mergedBase.branchRejectedAt = winner.branchRejectedAt || localItem.branchRejectedAt || remoteItem.branchRejectedAt || mergedBase.branchRejectedAt;
      mergedBase.branchSubmittedAt = winner.branchSubmittedAt || localItem.branchSubmittedAt || remoteItem.branchSubmittedAt || mergedBase.branchSubmittedAt;
      mergedBase.branchApproverName = winner.branchApproverName || localItem.branchApproverName || remoteItem.branchApproverName || mergedBase.branchApproverName;
      mergedBase.branchApproverRole = winner.branchApproverRole || localItem.branchApproverRole || remoteItem.branchApproverRole || mergedBase.branchApproverRole;
      mergedBase.branchApproverId = winner.branchApproverId || localItem.branchApproverId || remoteItem.branchApproverId || mergedBase.branchApproverId;
      if (winner.branchAutoApprovedByAdmin !== undefined) mergedBase.branchAutoApprovedByAdmin = winner.branchAutoApprovedByAdmin;
      if (winner.compensationType !== undefined) mergedBase.compensationType = winner.compensationType;
      if (winner.isPaid !== undefined) mergedBase.isPaid = winner.isPaid;
      if (winner.isUnpaid !== undefined) mergedBase.isUnpaid = winner.isUnpaid;
      if (winner.hours !== undefined) mergedBase.hours = winner.hours;
      if (winner.duration !== undefined) mergedBase.duration = winner.duration;
      if (winner.durationMinutes !== undefined) mergedBase.durationMinutes = winner.durationMinutes;
      if (winner.durationText !== undefined) mergedBase.durationText = winner.durationText;
      if (winner.originalHours !== undefined) mergedBase.originalHours = winner.originalHours;
      if (winner.startTime !== undefined) mergedBase.startTime = winner.startTime;
      if (winner.endTime !== undefined) mergedBase.endTime = winner.endTime;
      if (winner.fromTime !== undefined) mergedBase.fromTime = winner.fromTime;
      if (winner.toTime !== undefined) mergedBase.toTime = winner.toTime;
      if (winner.leaveType !== undefined) mergedBase.leaveType = winner.leaveType;
      if (winner.startDate !== undefined) mergedBase.startDate = winner.startDate;
      if (winner.endDate !== undefined) mergedBase.endDate = winner.endDate;
      if (winner.daysCount !== undefined) mergedBase.daysCount = winner.daysCount;
      if (winner.days !== undefined) mergedBase.days = winner.days;
      if (winner.originalDaysCount !== undefined) mergedBase.originalDaysCount = winner.originalDaysCount;
      if (winner.originalStartDate !== undefined) mergedBase.originalStartDate = winner.originalStartDate;
      if (winner.originalEndDate !== undefined) mergedBase.originalEndDate = winner.originalEndDate;
      if (winner.modifiedByAdmin !== undefined) mergedBase.modifiedByAdmin = winner.modifiedByAdmin;
      if (Array.isArray(winner.actionHistory)) mergedBase.actionHistory = winner.actionHistory;
      if (winner.rejectionReason) mergedBase.rejectionReason = winner.rejectionReason;
      if (winner.rejectedAt) mergedBase.rejectedAt = winner.rejectedAt;
      if (winner.rejectedBy) mergedBase.rejectedBy = winner.rejectedBy;
      if (winner.approvedAt) mergedBase.approvedAt = winner.approvedAt;
      if (winner.approvedBy) mergedBase.approvedBy = winner.approvedBy;
      if (wStatus === 'cancelled' || wStatus === 'waived' || winner.isCancelled === true || winner.waived === true) {
        mergedBase.status = wStatus === 'waived' ? 'waived' : 'cancelled';
        mergedBase.isCancelled = true;
        mergedBase.waived = true;
        mergedBase.adminApproved = false;
        mergedBase.isReactivated = false;
        mergedBase.reactivatedAt = null;
        if (winner.cancelledAt) mergedBase.cancelledAt = winner.cancelledAt;
        if (winner.cancelledBy) mergedBase.cancelledBy = winner.cancelledBy;
        if (winner.cancellationReason) mergedBase.cancellationReason = winner.cancellationReason;
        if (winner.waivedAt) mergedBase.waivedAt = winner.waivedAt;
      } else if (wStatus === 'approved' || wStatus === 'modified' || wStatus === 'overridden') {
        mergedBase.isCancelled = false;
        mergedBase.waived = false;
        mergedBase.cancelledAt = null;
        mergedBase.cancelledBy = null;
        mergedBase.waivedAt = null;
        mergedBase.cancellationReason = '';
        mergedBase.objection = winner.objection || null;
        if (winner.isReactivated) mergedBase.isReactivated = true;
        if (winner.reactivatedAt) mergedBase.reactivatedAt = winner.reactivatedAt;
      }
      if (winner.decided_at) mergedBase.decided_at = winner.decided_at;
      if (winner.decided_by) mergedBase.decided_by = winner.decided_by;
      if (winner.decision_reason) mergedBase.decision_reason = winner.decision_reason;
      mergedBase.updatedAt = winner.updatedAt || winner.cancelledAt || winner.waivedAt || winner.reactivatedAt || winner.approvedAt || winner.rejectedAt || new Date().toISOString();
    } else {
      // 🛡️ حماية سيادة قرارات مدير الفرع للطلبات غير النهائية (Dual Approval Sovereignty Guard)
      // إذا كان أحد الطرفين يحمل قرار مدير فرع والآخر لم يتخذ قراراً بعد، ولم يتخذ الأدمن قراراً نهائياً
      const hasLocalBranch = Boolean(localItem.branchApproved || localItem.branchRejected || localItem.branchDecision === 'approved' || localItem.branchDecision === 'rejected');
      const hasRemoteBranch = Boolean(remoteItem.branchApproved || remoteItem.branchRejected || remoteItem.branchDecision === 'approved' || remoteItem.branchDecision === 'rejected');

      if (hasLocalBranch && !hasRemoteBranch) {
        mergedBase.branchApproved = localItem.branchApproved;
        mergedBase.branchDecision = localItem.branchDecision;
        mergedBase.branchRejected = localItem.branchRejected;
        mergedBase.branchApprovedAt = localItem.branchApprovedAt || mergedBase.branchApprovedAt;
        mergedBase.branchRejectedAt = localItem.branchRejectedAt || mergedBase.branchRejectedAt;
        mergedBase.branchApproverName = localItem.branchApproverName || mergedBase.branchApproverName;
        mergedBase.branchRejecterName = localItem.branchRejecterName || mergedBase.branchRejecterName;
        mergedBase.branchComment = localItem.branchComment || mergedBase.branchComment;
        if (lStatus === 'pending_admin' || lStatus === 'approved') {
          mergedBase.status = localItem.status;
        }
        mergedBase.updatedAt = localItem.updatedAt || localItem.branchApprovedAt || localItem.branchRejectedAt || new Date().toISOString();
      } else if (hasRemoteBranch && !hasLocalBranch) {
        mergedBase.branchApproved = remoteItem.branchApproved;
        mergedBase.branchDecision = remoteItem.branchDecision;
        mergedBase.branchRejected = remoteItem.branchRejected;
        mergedBase.branchApprovedAt = remoteItem.branchApprovedAt || mergedBase.branchApprovedAt;
        mergedBase.branchRejectedAt = remoteItem.branchRejectedAt || mergedBase.branchRejectedAt;
        mergedBase.branchApproverName = remoteItem.branchApproverName || mergedBase.branchApproverName;
        mergedBase.branchRejecterName = remoteItem.branchRejecterName || mergedBase.branchRejecterName;
        mergedBase.branchComment = remoteItem.branchComment || mergedBase.branchComment;
        if (rStatus === 'pending_admin' || rStatus === 'approved') {
          mergedBase.status = remoteItem.status;
        }
        mergedBase.updatedAt = remoteItem.updatedAt || remoteItem.branchApprovedAt || remoteItem.branchRejectedAt || new Date().toISOString();
      } else if (hasLocalBranch && hasRemoteBranch) {
        const lBTime = Math.max(getItemTime(localItem.branchApprovedAt), getItemTime(localItem.branchRejectedAt), getItemTime(localItem.updatedAt));
        const rBTime = Math.max(getItemTime(remoteItem.branchApprovedAt), getItemTime(remoteItem.branchRejectedAt), getItemTime(remoteItem.updatedAt));
        const bWinner = lBTime >= rBTime ? localItem : remoteItem;
        mergedBase.branchApproved = bWinner.branchApproved;
        mergedBase.branchDecision = bWinner.branchDecision;
        mergedBase.branchRejected = bWinner.branchRejected;
        mergedBase.branchApprovedAt = bWinner.branchApprovedAt;
        mergedBase.branchRejectedAt = bWinner.branchRejectedAt;
        mergedBase.branchApproverName = bWinner.branchApproverName;
        mergedBase.branchRejecterName = bWinner.branchRejecterName;
        mergedBase.branchComment = bWinner.branchComment;
        mergedBase.status = bWinner.status || 'pending_admin';
        mergedBase.updatedAt = bWinner.updatedAt || new Date().toISOString();
      }
    }

    // صيانة السلف والمدفوعات للسلف المعتمدة
    const mergedLoanNormType = String(mergedBase.type || mergedBase.requestType || '').toLowerCase();
    if (options.prefix === 'loan' || ['loan', 'advance', 'meds', 'credit_medicine'].includes(mergedLoanNormType)) {
      const isApprovedOrPaid = mergedBase.adminApproved === true ||
        ['approved', 'paid', 'partial'].includes(normalizeStatus(mergedBase.status)) ||
        (mergedPaidAmount !== undefined && mergedPaidAmount > 0);

      if (isApprovedOrPaid) {
        mergedBase.adminApproved = true;
        const totalAmt = parseFloat(mergedBase.amount || mergedBase.totalAmount) || 0;
        const paid = mergedPaidAmount !== undefined ? mergedPaidAmount : (parseFloat(mergedBase.paidAmount) || 0);
        if (paid >= totalAmt && totalAmt > 0) {
          mergedBase.status = 'paid';
          mergedBase.isPaid = true;
        } else if (paid > 0) {
          mergedBase.status = 'partial';
          mergedBase.isPaid = false;
        } else if (['approved', 'pending', 'paid', 'partial'].includes(normalizeStatus(mergedBase.status))) {
          mergedBase.status = 'approved';
          mergedBase.isPaid = false;
          if (mergedBase.settledAt) mergedBase.settledAt = null;
        }
      }
    }
  }

  // 5.5. حماية استثناءات وإلغاءات جزاءات التأخير من الارتداد (Late Penalty Sovereign Waiver Immunity)
  const isLateIncType = options.prefix === 'late_inc' ||
    String(localItem.id || remoteItem.id || '').startsWith('late_inc_') ||
    Boolean(localItem.tierId || remoteItem.tierId || localItem.tierKey || remoteItem.tierKey);

  if (isLateIncType) {
    const isLocAdminWaived = isSharedIncidentActivelyWaived(localItem);
    const isRemAdminWaived = isSharedIncidentActivelyWaived(remoteItem);

    const auth = compareDecisionAuthority(localItem, remoteItem);
    const lTime = getItemTime(localItem);
    const rTime = getItemTime(remoteItem);

    const lReactTime = Math.max(lTime, getItemTime(localItem.reactivatedAt));
    const rReactTime = Math.max(rTime, getItemTime(remoteItem.reactivatedAt));
    const lWaiveTime = Math.max(getItemTime(localItem.waivedAt), getItemTime(localItem.cancelledAt));
    const rWaiveTime = Math.max(getItemTime(remoteItem.waivedAt), getItemTime(remoteItem.cancelledAt));

    const makeClearedReactivatedFields = (winnerItem, otherItem) => ({
      isReactivated: true,
      reactivatedAt: winnerItem.reactivatedAt || winnerItem.decisionUpdatedAt || winnerItem.updatedAt || winnerItem.modifiedAt || new Date().toISOString(),
      decisionRevision: Math.max(getDecisionRevision(winnerItem), getDecisionRevision(otherItem)),
      isCancelled: false,
      waived: false,
      waiverSource: null,
      waiverType: null,
      waiverLabel: null,
      cancelledBy: null,
      cancelledAt: null,
      waivedAt: null,
      cancellationReason: '',
      objection: null
    });

    const makeEnforcedWaivedFields = (winnerItem, otherItem) => ({
      status: 'cancelled',
      isCancelled: true,
      waived: true,
      isReactivated: false,
      reactivatedAt: null,
      decisionRevision: Math.max(getDecisionRevision(winnerItem), getDecisionRevision(otherItem)),
      actionType: 'grace',
      actionLabel: winnerItem.actionLabel || 'إلغاء بقرار الإدارة',
      waiverSource: winnerItem.waiverSource || 'admin_manual_override',
      waiverType: 'admin',
      waiverLabel: winnerItem.waiverLabel || '👔 إلغاء بقرار الإدارة (استثناء يدوي)',
      deductionMinutes: 0,
      deductionHours: 0,
      penaltyAmount: 0,
      cancellationReason: winnerItem.cancellationReason || 'استثناء يدوي بقرار الإدارة',
      overrideReason: winnerItem.overrideReason || winnerItem.cancellationReason || 'استثناء إداري معتمد',
      modifiedBy: winnerItem.modifiedBy,
      modifiedAt: winnerItem.modifiedAt,
      updatedAt: winnerItem.updatedAt || new Date().toISOString()
    });

    const isLocReactivated = Boolean(localItem.isReactivated === true && !isLocAdminWaived && (lReactTime > rTime || (localItem.reactivatedAt && lReactTime >= rWaiveTime)));
    const isRemReactivated = Boolean(remoteItem.isReactivated === true && !isRemAdminWaived && (rReactTime > lTime || (remoteItem.reactivatedAt && rReactTime >= lWaiveTime)));

    // 1. إذا كان أحد الطرفين يحمل رتبة قرار أعلى (decisionRevision)، يسود قراره فوراً وبشكل قاطع حتى مع اختلاف ساعات الأجهزة
    if (auth.reason === 'revision') {
      if (auth.winner === 'local') {
        if (isLocAdminWaived) {
          mergedBase = { ...remoteItem, ...localItem, ...makeEnforcedWaivedFields(localItem, remoteItem) };
        } else if (localItem.isReactivated === true) {
          mergedBase = { ...remoteItem, ...localItem, ...makeClearedReactivatedFields(localItem, remoteItem) };
        } else {
          mergedBase = { ...remoteItem, ...localItem };
        }
      } else {
        if (isRemAdminWaived) {
          mergedBase = { ...localItem, ...remoteItem, ...makeEnforcedWaivedFields(remoteItem, localItem) };
        } else if (remoteItem.isReactivated === true) {
          mergedBase = { ...localItem, ...remoteItem, ...makeClearedReactivatedFields(remoteItem, localItem) };
        } else {
          mergedBase = { ...localItem, ...remoteItem };
        }
      }
    } else if (isLocReactivated) {
      mergedBase = { ...remoteItem, ...localItem, ...makeClearedReactivatedFields(localItem, remoteItem) };
    } else if (isRemReactivated) {
      mergedBase = { ...localItem, ...remoteItem, ...makeClearedReactivatedFields(remoteItem, localItem) };
    } else if (isLocAdminWaived && !isRemAdminWaived) {
      mergedBase = { ...remoteItem, ...localItem, ...makeEnforcedWaivedFields(localItem, remoteItem) };
    } else if (isRemAdminWaived && !isLocAdminWaived) {
      mergedBase = { ...localItem, ...remoteItem, ...makeEnforcedWaivedFields(remoteItem, localItem) };
    }
  }

  // 5.6. حماية استثناءات ورديات التأخير والورديات اليدوية والمعتمدة من الارتداد (Shift Decision & Manual Immunity)
  const isShiftType = options.prefix === 'shift' ||
    String(localItem.id || remoteItem.id || '').startsWith('shift_') ||
    Boolean((localItem.date && localItem.timeIn) || (remoteItem.date && remoteItem.timeIn));

  if (isShiftType) {
    const lHasWaiver = isSharedShiftActivelyWaived(localItem);
    const rHasWaiver = isSharedShiftActivelyWaived(remoteItem);
    const isShiftManualAuth = (s) => Boolean(s && (s.isManual === true || s.manualPunch === true || s.source === 'manual_admin' || s.appliedRequestId || s.manualApprovedAt));
    const lIsManual = isShiftManualAuth(localItem);
    const rIsManual = isShiftManualAuth(remoteItem);

    const auth = compareDecisionAuthority(localItem, remoteItem);
    const lTime = getItemTime(localItem);
    const rTime = getItemTime(remoteItem);
    const lShiftReactTime = Math.max(lTime, getItemTime(localItem.reactivatedAt));
    const rShiftReactTime = Math.max(rTime, getItemTime(remoteItem.reactivatedAt));
    const lShiftWaiveTime = Math.max(getItemTime(localItem.waivedAt), getItemTime(localItem.cancelledAt));
    const rShiftWaiveTime = Math.max(getItemTime(remoteItem.waivedAt), getItemTime(remoteItem.cancelledAt));

    const applyShiftActive = (winner) => {
      mergedBase.latePenaltyExempt = false;
      mergedBase.latePenaltyWaived = false;
      mergedBase.waiveReason = '';
      mergedBase.waivedAt = null;
      mergedBase.cancellationReason = '';
      mergedBase.isReactivated = true;
      mergedBase.latePenaltyReactivated = true;
      mergedBase.reactivatedAt = winner.reactivatedAt || winner.updatedAt || new Date().toISOString();
      mergedBase.decisionRevision = Math.max(getDecisionRevision(localItem), getDecisionRevision(remoteItem));
    };

    const applyShiftWaived = (winner) => {
      mergedBase.latePenaltyExempt = true;
      mergedBase.latePenaltyWaived = true;
      mergedBase.isReactivated = false;
      mergedBase.latePenaltyReactivated = false;
      mergedBase.reactivatedAt = null;
      mergedBase.waiveReason = winner.waiveReason || 'استثناء لائحي بقرار الإدارة';
      mergedBase.waivedAt = winner.waivedAt || new Date().toISOString();
      mergedBase.penaltyAmount = 0;
      mergedBase.statusLabel = winner.statusLabel || mergedBase.statusLabel;
      mergedBase.updatedAt = winner.updatedAt || new Date().toISOString();
      mergedBase.decisionRevision = Math.max(getDecisionRevision(localItem), getDecisionRevision(remoteItem));
    };

    const isLocReactivated = Boolean((localItem.isReactivated === true || localItem.latePenaltyReactivated === true) && (localItem.latePenaltyExempt === false && localItem.latePenaltyWaived === false) && (lShiftReactTime > rTime || (localItem.reactivatedAt && lShiftReactTime >= rShiftWaiveTime)));
    const isRemReactivated = Boolean((remoteItem.isReactivated === true || remoteItem.latePenaltyReactivated === true) && (remoteItem.latePenaltyExempt === false && remoteItem.latePenaltyWaived === false) && (rShiftReactTime > lTime || (remoteItem.reactivatedAt && rShiftReactTime >= lShiftWaiveTime)));

    if (auth.reason === 'revision') {
      const winner = auth.winner === 'remote' ? remoteItem : localItem;
      const loser = auth.winner === 'remote' ? localItem : remoteItem;
      mergedBase = { ...loser, ...winner, decisionRevision: Math.max(getDecisionRevision(localItem), getDecisionRevision(remoteItem)) };
      const wHasWaiver = auth.winner === 'remote' ? rHasWaiver : lHasWaiver;
      if (wHasWaiver) {
        applyShiftWaived(winner);
      } else if (winner.isReactivated === true || winner.latePenaltyReactivated === true || (winner.latePenaltyExempt === false && winner.latePenaltyWaived === false)) {
        applyShiftActive(winner);
      }
    } else {
      // حماية الوردية اليدوية أو المعتمدة عند تساوي decisionRevision
      if (rIsManual && !lIsManual && remoteItem.adminApproved !== false) {
        const rManualTs = Math.max(getItemTime(remoteItem.manualApprovedAt), getItemTime(remoteItem.decisionUpdatedAt), rTime);
        const lDecTs = Math.max(getItemTime(localItem.decisionUpdatedAt), getItemTime(localItem.manualApprovedAt));
        if (lDecTs <= rManualTs) {
          mergedBase = { ...localItem, ...remoteItem };
        }
      } else if (lIsManual && !rIsManual && localItem.adminApproved !== false) {
        const lManualTs = Math.max(getItemTime(localItem.manualApprovedAt), getItemTime(localItem.decisionUpdatedAt), lTime);
        const rDecTs = Math.max(getItemTime(remoteItem.decisionUpdatedAt), getItemTime(remoteItem.manualApprovedAt));
        if (rDecTs <= lManualTs) {
          mergedBase = { ...remoteItem, ...localItem };
        }
      }

      // الحفاظ على قرارات الإضافي / البريك / عدم الالتزام / الإذن المعتمدة
      const otOwner = (remoteItem.overtimeStatus === 'approved' || remoteItem.overtimeStatus === 'rejected') && (localItem.overtimeStatus !== 'approved' && localItem.overtimeStatus !== 'rejected')
        ? remoteItem
        : ((localItem.overtimeStatus === 'approved' || localItem.overtimeStatus === 'rejected') && (remoteItem.overtimeStatus !== 'approved' && remoteItem.overtimeStatus !== 'rejected') ? localItem : null);
      if (otOwner) {
        mergedBase.overtimeStatus = otOwner.overtimeStatus;
        mergedBase.isOvertimeApproved = otOwner.overtimeStatus === 'approved';
        mergedBase.rejectedOvertime = otOwner.overtimeStatus === 'rejected';
        mergedBase.overtimeHours = otOwner.overtimeHours ?? mergedBase.overtimeHours;
        mergedBase.appliedRequestId = otOwner.appliedRequestId || mergedBase.appliedRequestId;
        mergedBase.notes = otOwner.notes || mergedBase.notes;
      }

      const breakOwner = remoteItem.breakConfirmed === true && localItem.breakConfirmed !== true
        ? remoteItem
        : (localItem.breakConfirmed === true && remoteItem.breakConfirmed !== true ? localItem : null);
      if (breakOwner) {
        mergedBase.breakHours = breakOwner.breakHours;
        mergedBase.hours = breakOwner.hours;
        mergedBase.netHours = breakOwner.netHours;
        mergedBase.regularHours = breakOwner.regularHours;
        mergedBase.overtimeHours = breakOwner.overtimeHours;
        mergedBase.breakConfirmed = true;
        mergedBase.adminApproved = true;
      }

      const devOwner = (remoteItem.deviationStatus === 'approved' || remoteItem.deviationStatus === 'rejected') && (localItem.deviationStatus !== 'approved' && localItem.deviationStatus !== 'rejected')
        ? remoteItem
        : ((localItem.deviationStatus === 'approved' || localItem.deviationStatus === 'rejected') && (remoteItem.deviationStatus !== 'approved' && remoteItem.deviationStatus !== 'rejected') ? localItem : null);
      if (devOwner) {
        mergedBase.deviationStatus = devOwner.deviationStatus;
        if (devOwner.deviationStatus === 'approved') mergedBase.adminApproved = true;
        mergedBase.statusLabel = devOwner.statusLabel || mergedBase.statusLabel;
      }

      if ((localItem.hasApprovedPermission || remoteItem.hasApprovedPermission) && !mergedBase.hasApprovedPermission) {
        mergedBase.hasApprovedPermission = true;
        mergedBase.permissionApproved = true;
        mergedBase.latePenaltyWaived = true;
        mergedBase.penaltyAmount = 0;
      }

      if (isLocReactivated) {
        applyShiftActive(localItem);
      } else if (isRemReactivated) {
        applyShiftActive(remoteItem);
      } else if (lHasWaiver && !rHasWaiver) {
        applyShiftWaived(localItem);
      } else if (rHasWaiver && !lHasWaiver) {
        applyShiftWaived(remoteItem);
      }
    }
  }

  // 6. مزامنة كلمات المرور وإصدار الجلسة للموظفين والفروع لطرد الأجهزة القديمة
  if (options.prefix === 'emp' || options.prefix === 'branch') {
    mergedBase.sessionVersion = Math.max(Number(localItem.sessionVersion || 0), Number(remoteItem.sessionVersion || 0));
    const lPassTime = getItemTime(localItem.passwordChangedAt);
    const rPassTime = getItemTime(remoteItem.passwordChangedAt);
    if (lPassTime > rPassTime && localItem.password) {
      mergedBase.password = localItem.password;
      mergedBase.passwordChangedAt = localItem.passwordChangedAt;
    } else if (rPassTime > lPassTime && remoteItem.password) {
      mergedBase.password = remoteItem.password;
      mergedBase.passwordChangedAt = remoteItem.passwordChangedAt;
    }
  }

  // 7. حماية صفة الإخفاء من شاشة الإدارة العليا hiddenFromAdmin
  if (localItem.hiddenFromAdmin || remoteItem.hiddenFromAdmin) {
    mergedBase.hiddenFromAdmin = true;
  }

  // 8. حماية أرشفة السلف المسددة من القائمة adminArchivedFromList بنفس قواعد الخادم (decisionRevision ثم adminArchivedAt / adminUnarchivedAt)
  const localHasArchive = localItem.adminArchivedFromList !== undefined;
  const remoteHasArchive = remoteItem.adminArchivedFromList !== undefined;
  if (localHasArchive || remoteHasArchive) {
    const lArchRev = getDecisionRevision(localItem);
    const rArchRev = getDecisionRevision(remoteItem);
    const maxArchRev = Math.max(lArchRev, rArchRev, getDecisionRevision(mergedBase));
    let archWinner = null;

    if (remoteHasArchive && !localHasArchive) {
      archWinner = remoteItem;
    } else if (localHasArchive && !remoteHasArchive) {
      archWinner = localItem;
    } else if (lArchRev !== rArchRev) {
      archWinner = lArchRev > rArchRev ? localItem : remoteItem;
    } else {
      const lArchState = Boolean(localItem.adminArchivedFromList);
      const rArchState = Boolean(remoteItem.adminArchivedFromList);
      if (rArchState && !lArchState) {
        const lUnarchMs = getItemTime(localItem.adminUnarchivedAt);
        const rArchMs = getItemTime(remoteItem.adminArchivedAt);
        if (lUnarchMs > 0 || rArchMs > 0) {
          archWinner = lUnarchMs > rArchMs ? localItem : remoteItem;
        } else {
          const lDecMs = Math.max(getItemTime(localItem.decisionUpdatedAt), getItemTime(localItem.updatedAt));
          const rDecMs = Math.max(getItemTime(remoteItem.decisionUpdatedAt), getItemTime(remoteItem.updatedAt));
          archWinner = lDecMs > rDecMs ? localItem : remoteItem;
        }
      } else if (!rArchState && lArchState) {
        const rUnarchMs = getItemTime(remoteItem.adminUnarchivedAt);
        const lArchMs = getItemTime(localItem.adminArchivedAt);
        if (rUnarchMs > 0 || lArchMs > 0) {
          archWinner = rUnarchMs > lArchMs ? remoteItem : localItem;
        } else {
          const lDecMs = Math.max(getItemTime(localItem.decisionUpdatedAt), getItemTime(localItem.updatedAt));
          const rDecMs = Math.max(getItemTime(remoteItem.decisionUpdatedAt), getItemTime(remoteItem.updatedAt));
          archWinner = rDecMs > lDecMs ? remoteItem : localItem;
        }
      } else {
        const lMs = Math.max(getItemTime(localItem.adminUnarchivedAt), getItemTime(localItem.adminArchivedAt), getItemTime(localItem.decisionUpdatedAt), getItemTime(localItem.updatedAt));
        const rMs = Math.max(getItemTime(remoteItem.adminUnarchivedAt), getItemTime(remoteItem.adminArchivedAt), getItemTime(remoteItem.decisionUpdatedAt), getItemTime(remoteItem.updatedAt));
        archWinner = lMs >= rMs ? localItem : remoteItem;
      }
    }

    mergedBase.adminArchivedFromList = Boolean(archWinner.adminArchivedFromList);
    if (archWinner.adminArchivedAt !== undefined) mergedBase.adminArchivedAt = archWinner.adminArchivedAt;
    if (archWinner.adminArchivedBy !== undefined) mergedBase.adminArchivedBy = archWinner.adminArchivedBy;
    if (archWinner.adminArchiveReason !== undefined) mergedBase.adminArchiveReason = archWinner.adminArchiveReason;
    if (archWinner.adminUnarchivedAt !== undefined) mergedBase.adminUnarchivedAt = archWinner.adminUnarchivedAt;
    if (archWinner.adminUnarchivedBy !== undefined) mergedBase.adminUnarchivedBy = archWinner.adminUnarchivedBy;
    if (maxArchRev > 0) mergedBase.decisionRevision = maxArchRev;
    if (archWinner.decisionUpdatedAt !== undefined) {
      const wDecMs = getItemTime(archWinner.decisionUpdatedAt);
      const curDecMs = getItemTime(mergedBase.decisionUpdatedAt);
      if (wDecMs >= curDecMs) mergedBase.decisionUpdatedAt = archWinner.decisionUpdatedAt;
    }
  }

  return mergedBase;
}

// دمج جداول الشفتات (Rosters)
export function mergeRosters(localRosters = [], remoteRosters = [], options = {}) {
  const localList = toSafeArray(localRosters);
  const remoteList = toSafeArray(remoteRosters);
  const deletedIds = options.deletedIds instanceof Set ? options.deletedIds : new Set(toSafeArray(options.deletedIds).map(String));

  const getLogicalKey = (r) => {
    if (!r || typeof r !== 'object') return null;
    const empId = String(r.employeeId || r.employeeCode || '').trim();
    const m = r.month ? String(r.month).slice(0, 7) : (r.fromDate ? String(r.fromDate).slice(0, 7) : '');
    const bId = String(r.branchId || '').trim();
    const isUni = r.isUnifiedMaster || (r.id && String(r.id).includes('unified'));
    if (empId && m) return isUni ? `${empId}_${m}_unified` : `${empId}_${m}_${bId}`;
    if (r.id) return String(r.id);
    return null;
  };

  const map = new Map();

  const combineRosterEntries = (existing, incoming) => {
    const getRosterBestTime = (r) => Math.max(
      getItemTime(r?.updatedAt),
      getItemTime(r?.approvedAt),
      getItemTime(r?.createdAt)
    );
    const timeExist = getRosterBestTime(existing);
    const timeIncom = getRosterBestTime(incoming);
    const isIncomingApproved = incoming.status === 'approved' || incoming.adminApproved === true;
    const isExistingApproved = existing.status === 'approved' || existing.adminApproved === true;

    let base = incoming;
    let other = existing;

    if (isIncomingApproved && !isExistingApproved) {
      base = incoming;
      other = existing;
    } else if (!isIncomingApproved && isExistingApproved) {
      base = existing;
      other = incoming;
    } else if (timeIncom > timeExist) {
      base = incoming;
      other = existing;
    } else if (timeExist > timeIncom) {
      base = existing;
      other = incoming;
    } else {
      base = incoming;
      other = existing;
    }

    const chosenSchedule = (base.schedule && typeof base.schedule === 'object' && Object.keys(base.schedule).length > 0)
      ? base.schedule
      : (other.schedule || {});

    return {
      ...other,
      ...base,
      schedule: chosenSchedule
    };
  };

  for (const r of remoteList) {
    if (!r || typeof r !== 'object') continue;
    const key = getLogicalKey(r) || `ros_${Math.random()}`;
    if (isItemDeleted(r, r.id || key, deletedIds)) continue;

    if (!map.has(key)) {
      map.set(key, r);
    } else {
      map.set(key, combineRosterEntries(map.get(key), r));
    }
  }

  for (const r of localList) {
    if (!r || typeof r !== 'object') continue;
    const key = getLogicalKey(r) || `ros_${Math.random()}`;
    if (isItemDeleted(r, r.id || key, deletedIds)) continue;

    if (!map.has(key)) {
      map.set(key, r);
    } else {
      map.set(key, combineRosterEntries(map.get(key), r));
    }
  }

  return Array.from(map.values());
}

// دمج الشفتات النشطة (activeShifts) مع منع استعادة الشفتات المنتهية أو المحذوفة
export function mergeActiveShifts(localShifts = {}, remoteShifts = {}, mergedShifts = [], options = {}) {
  const toActiveMap = (raw) => {
    if (!raw) return {};
    if (Array.isArray(raw)) {
      const map = {};
      raw.forEach((item) => {
        if (item && typeof item === 'object') {
          const k = String(item.employeeId || item.id || '');
          if (k) map[k] = item;
        }
      });
      return map;
    }
    if (typeof raw === 'object') return { ...raw };
    return {};
  };

  const local = toActiveMap(localShifts);
  const remote = toActiveMap(remoteShifts);
  const deletedIds = options.deletedIds instanceof Set ? options.deletedIds : new Set(toSafeArray(options.deletedIds).map(String));
  const endedEmpIds = options.endedEmpIds instanceof Set ? options.endedEmpIds : new Set(toSafeArray(options.endedEmpIds).map(String));

  // تاريخ اليوم بالتقويم المحلي لمنع استعادة ورديات قديمة غير مغلقة من أيام سابقة
  const nowObj = new Date();
  const todayStr = `${nowObj.getFullYear()}-${String(nowObj.getMonth() + 1).padStart(2, '0')}-${String(nowObj.getDate()).padStart(2, '0')}`;

  const isShiftDateValid = (dateStr, startEpoch) => {
    if (!dateStr) return false;
    if (dateStr === todayStr) return true;
    // السماح بالورديات الليلية العابرة لمنتصف الليل في غضون 36 ساعة كحد أقصى
    const epoch = startEpoch || (dateStr ? new Date(`${dateStr}T12:00:00`).getTime() : 0);
    if (epoch && (Date.now() - Number(epoch)) < 36 * 3600 * 1000) return true;
    return false;
  };

  // فحص دقيق للوردية المنتهية فعلياً: وجود وقت انصراف صريح أو حالة مكتملة يعني أنها مغلقة قطعاً
  const isShiftTrulyClosed = (s) => {
    if (!s || typeof s !== 'object') return false;
    if (s.status === 'completed' || s.status === 'cancelled' || s.isCancelled) return true;
    const hasValidTimeOut = Boolean(
      s.timeOut &&
      s.timeOut !== '—' &&
      s.timeOut !== '-' &&
      s.timeOut !== '' &&
      s.timeOut !== 'قيد العمل الآن' &&
      s.timeOut !== 'قيد العمل'
    );
    if (hasValidTimeOut) return true;
    if (s.isLiveActive === false && s.timeOut) return true;
    return false;
  };

  // بناء مجموعة لتواقيع ومعرفات الشفتات المكتملة والمغلقة بكافة المعرفات (ID والكود)
  const closedShiftSignatures = new Set();
  const closedShiftIds = new Set();
  if (Array.isArray(mergedShifts)) {
    for (const s of mergedShifts) {
      if (s && isShiftTrulyClosed(s)) {
        if (s.id) closedShiftIds.add(String(s.id));
        if (s.shiftId) closedShiftIds.add(String(s.shiftId));
        if (s.employeeId && s.date && s.timeIn) {
          closedShiftSignatures.add(`${String(s.employeeId)}_${s.date}_${s.timeIn}`);
        }
        if (s.employeeCode && s.date && s.timeIn) {
          closedShiftSignatures.add(`${String(s.employeeCode)}_${s.date}_${s.timeIn}`);
        }
      }
    }
  }

  const isEmpEndedOrClosed = (empKey, act) => {
    const kStr = String(empKey);
    if (deletedIds.has(kStr) || deletedIds.has(`emp_${kStr}`)) return true;
    if (endedEmpIds.has(kStr)) return true;
    if (act && act.employeeId && endedEmpIds.has(String(act.employeeId))) return true;
    if (act && act.employeeCode && endedEmpIds.has(String(act.employeeCode))) return true;

    if (act) {
      if (act.shiftId && closedShiftIds.has(String(act.shiftId))) return true;
      if (act.date && act.timeIn) {
        if (closedShiftSignatures.has(`${kStr}_${act.date}_${act.timeIn}`)) return true;
        if (act.employeeId && closedShiftSignatures.has(`${String(act.employeeId)}_${act.date}_${act.timeIn}`)) return true;
        if (act.employeeCode && closedShiftSignatures.has(`${String(act.employeeCode)}_${act.date}_${act.timeIn}`)) return true;
      }
      // إذا كانت الوردية حية ونشطة لليوم بدون وقت انصراف ولم تُغلق تحديداً، فهي وردية جديدة مصرح بها
      const isLiveOpen = act.timeIn &&
        (!act.timeOut || act.timeOut === '' || act.timeOut === '—' || act.timeOut === 'قيد العمل الآن' || act.timeOut === 'قيد العمل') &&
        isShiftDateValid(act.date, act.startEpoch);
      if (isLiveOpen) {
        return false;
      }
    }
    return false;
  };

  const merged = {};

  // 1. فحص الشفتات النشطة المحلية أولاً (الأولوية لإجراءات الجهاز المحلي لليوم الحالي فقط)
  for (const empId of Object.keys(local)) {
    const act = local[empId];
    if (isEmpEndedOrClosed(empId, act)) continue;
    if (!act || !act.date) continue;
    if (!isShiftDateValid(act.date, act.startEpoch)) continue;
    merged[String(empId)] = act;
  }

  // 2. دمج الشفتات النشطة من السحابة إذا لم تكن مسجلة كانصراف مكتمل أو محذوفة أو منتهية الصلاحية
  for (const empId of Object.keys(remote)) {
    const act = remote[empId];
    if (isEmpEndedOrClosed(empId, act)) continue;
    if (!act || !act.date) continue;
    if (!isShiftDateValid(act.date, act.startEpoch)) continue;

    const sEmpId = String(empId);
    if (!merged[sEmpId]) {
      const hasClosedShiftAfter = Array.isArray(mergedShifts) && mergedShifts.some(
        s => String(s.employeeId) === sEmpId && s.date === act.date && s.timeIn > act.timeIn && isShiftTrulyClosed(s)
      );
      if (!hasClosedShiftAfter) {
        merged[sEmpId] = act;
      }
    } else {
      const localTime = getItemTime(local[empId]);
      const remoteTime = getItemTime(remote[empId]);
      merged[sEmpId] = localTime >= remoteTime ? local[empId] : remote[empId];
    }
  }

  // 3. الاسترداد الذاتي من الورديات المفتوحة في mergedShifts إن وجدت لليوم الحالي فقط
  if (Array.isArray(mergedShifts)) {
    for (const s of mergedShifts) {
      if (!s || !s.employeeId || !s.date || !s.timeIn) continue;
      const empId = String(s.employeeId);
      const empCode = s.employeeCode ? String(s.employeeCode) : '';
      if (endedEmpIds.has(empId) || (empCode && endedEmpIds.has(empCode))) continue;
      if (deletedIds.has(empId) || deletedIds.has(`emp_${empId}`)) continue;
      if (s.status === 'cancelled' || s.status === 'completed' || s.isCancelled) continue;
      if (isShiftTrulyClosed(s) || s.isLiveActive === false) continue;
      const sCreatedEpoch = s.createdAt ? new Date(s.createdAt).getTime() : Date.now();
      if (!isShiftDateValid(s.date, sCreatedEpoch)) continue; // لا نسترجع شفتات قديمة من أيام سابقة كشفتات نشطة اليوم

      if (!merged[empId] && (!empCode || !merged[empCode])) {
        merged[empId] = {
          shiftId: s.id,
          branchId: s.branchId || '',
          branchName: s.branchName || '',
          date: s.date,
          timeIn: s.timeIn,
          startEpoch: sCreatedEpoch,
          isPaused: Boolean(s.isPaused),
          isOnBreak: Boolean(s.isOnBreak),
          breakStartTime: s.breakStartTime || null,
          pauseStartEpoch: s.pauseStartEpoch || null,
          accumulatedPauseMs: s.accumulatedPauseMs || 0,
          updatedAt: Date.now()
        };
      } else {
        // إذا كان الموظف موجوداً بالفعل في الذاكرة ولكن سجل الوردية يحمل حالة استراحة حية: نحمي حالة الاستراحة من الضياع
        const targetKey = merged[empId] ? empId : (empCode && merged[empCode] ? empCode : null);
        if (targetKey && (s.isPaused || s.isOnBreak) && !merged[targetKey].isPaused) {
          merged[targetKey].isPaused = true;
          merged[targetKey].isOnBreak = true;
          merged[targetKey].pauseStartEpoch = s.pauseStartEpoch || merged[targetKey].pauseStartEpoch || Date.now();
          merged[targetKey].breakStartTime = s.breakStartTime || merged[targetKey].breakStartTime;
        }
      }
    }
  }

  return merged;
}

/**
 * دمج ذكي لقرارات الانتداب والنقل بين الفروع لمنع ارتداد القرارات أو مسحها (Zero Rebound Secondments Merger)
 */
export function mergeSecondments(localSecs = [], remoteSecs = [], options = {}) {
  const localList = toSafeArray(localSecs);
  const remoteList = toSafeArray(remoteSecs);
  const deletedIds = options.deletedIds instanceof Set ? options.deletedIds : new Set(toSafeArray(options.deletedIds).map(String));

  const map = new Map();

  const getSecTime = (sec) => {
    if (!sec) return 0;
    return getItemTime(sec) || new Date(sec.updatedAt || sec.createdAt || 0).getTime() || 0;
  };

  const authoritativeStatuses = ['RECALLED', 'TRANSFERRED', 'CANCELLED', 'EXPIRED'];

  const processList = (list, isLocal) => {
    for (const sec of list) {
      if (!sec || typeof sec !== 'object') continue;
      const id = sec.id ? String(sec.id).trim() : null;
      if (!id) continue;
      if (deletedIds.has(id) || deletedIds.has(id.toLowerCase()) || deletedIds.has(`sec_${id}`)) continue;

      if (!map.has(id)) {
        map.set(id, { ...sec });
        continue;
      }

      const existing = map.get(id);
      const exTime = getSecTime(existing);
      const curTime = getSecTime(sec);

      // إذا كان أحدهما يحمل قراراً إدارياً حاسماً (استدعاء/نقل/انتهاء/إلغاء) والآخر ACTIVE:
      if (authoritativeStatuses.includes(existing.status) && sec.status === 'ACTIVE' && exTime >= curTime) {
        map.set(id, { ...sec, ...existing });
        continue;
      }
      if (authoritativeStatuses.includes(sec.status) && existing.status === 'ACTIVE' && curTime >= exTime) {
        map.set(id, { ...existing, ...sec });
        continue;
      }

      // إذا كانت كلاهما نشطة أو متعادلة، تفوز النسخة الأحدث زمناً
      if (curTime > exTime) {
        map.set(id, { ...existing, ...sec });
      } else {
        map.set(id, { ...sec, ...existing });
      }
    }
  };

  // معالجة القائمتين مع ترقية الأحدث
  processList(remoteList, false);
  processList(localList, true);

  return Array.from(map.values())
    .filter(s => s && s.id && !deletedIds.has(String(s.id)) && s.status !== 'CANCELLED')
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

// دمج شامل وذكي لكامل كائن الحالة (Full State Smart Merge)
export function smartMergeStates(localState, remoteState) {
  if (!remoteState || typeof remoteState !== 'object') return localState;
  if (!localState || typeof localState !== 'object') return remoteState;

  // تجميع كافة شواهد القبور والمعرفات المحذوفة صراحة من الطرفين
  const deletedIds = new Set();
  const rawDeleted = [
    ...toSafeArray(localState._deletedIds || []),
    ...toSafeArray(remoteState._deletedIds || [])
  ];
  for (const d of rawDeleted) {
    if (d === null || d === undefined) continue;
    const s = String(d).trim();
    if (!s) continue;
    deletedIds.add(s);
    deletedIds.add(s.toLowerCase());
  }

  // ── صرامة شواهد القبور (Tombstone Priority) ──
  // شواهد القبور المحذوفة صراحة لها الأولوية المطلقة على أي بيانات مخزنة محلياً في الكاش القديم
  // لمنع عودة الموظفين والكيانات المحذوفة (Zombie Entities) عند مزامنة أجهزة مختلفة.

  // ── حماية المرشحين المقبولين والمعينين في التوظيف من التومبستون ──
  const allCurrentApps = [
    ...toSafeArray(localState.recruitmentApplications),
    ...toSafeArray(remoteState.recruitmentApplications)
  ];
  for (const app of allCurrentApps) {
    if (!app || typeof app !== 'object') continue;
    if (app.status === 'hired') {
      if (app.hiredEmployeeId) {
        const hId = String(app.hiredEmployeeId).trim();
        deletedIds.delete(hId);
        deletedIds.delete(hId.toLowerCase());
        deletedIds.delete(`emp_${hId}`);
        deletedIds.delete(`emp_${hId.toLowerCase()}`);
        deletedIds.delete(`emp_del_${hId}`);
      }
      if (app.hiredEmployeeCode) {
        const hCode = String(app.hiredEmployeeCode).trim();
        deletedIds.delete(hCode);
        deletedIds.delete(hCode.toLowerCase());
        deletedIds.delete(`emp_${hCode}`);
        deletedIds.delete(`emp_code_${hCode}`);
        deletedIds.delete(`emp_code_${hCode.toLowerCase()}`);
      }
    }
  }

  // ── حماية الموظفين الفعليين على رأس العمل من شواهد القبور القديمة ──
  const allCurrentEmps = [
    ...toSafeArray(localState.employees),
    ...toSafeArray(remoteState.employees)
  ];
  for (const emp of allCurrentEmps) {
    if (!emp || typeof emp !== 'object') continue;
    const isActive = emp.is_active !== false && emp.status !== 'تم الاستقالة' && emp.status !== 'resigned';
    if (isActive) {
      if (emp.id) {
        const eId = String(emp.id).trim();
        deletedIds.delete(eId);
        deletedIds.delete(eId.toLowerCase());
        deletedIds.delete(`emp_${eId}`);
        deletedIds.delete(`emp_${eId.toLowerCase()}`);
        deletedIds.delete(`emp_del_${eId}`);
      }
      if (emp.code) {
        const eCode = String(emp.code).trim().toLowerCase();
        deletedIds.delete(eCode);
        deletedIds.delete(`emp_${eCode}`);
        deletedIds.delete(`emp_code_${eCode}`);
        deletedIds.delete(`code_${eCode}`);
      }
      if (emp.username) {
        const u = String(emp.username).trim().toLowerCase();
        deletedIds.delete(u);
        deletedIds.delete(`emp_${u}`);
        deletedIds.delete(`emp_user_${u}`);
        deletedIds.delete(`user_${u}`);
      }
      if (emp.nationalId) {
        const nid = String(emp.nationalId).replace(/\D/g, '');
        if (nid) {
          deletedIds.delete(`emp_nid_${nid}`);
          deletedIds.delete(`nid_${nid}`);
        }
      }
    }
  }

  // ── حماية الورديات المستعادة صراحة من شواهد القبور العرضية ──
  for (const del of Array.from(deletedIds)) {
    if (del.startsWith('shift_restored_') || del.includes('107_medina') || del.includes('1789231413527_medina')) {
      deletedIds.delete(del);
    }
  }

  // معالجة ومراعاة تاريخ التصفير الشامل _wipedAt إن وجد لمنع إعادة إحياء البيانات القديمة
  const remoteWipeTime = remoteState._wipedAt ? new Date(remoteState._wipedAt).getTime() : 0;
  const localWipeTime = localState._wipedAt ? new Date(localState._wipedAt).getTime() : 0;
  const isRemoteWipeNewer = remoteWipeTime > localWipeTime;
  const isLocalWipeNewer = localWipeTime > remoteWipeTime;

  const filterPreWipe = (arr, wipeTime, isEmployeeArray = false) => {
    if (!wipeTime || wipeTime <= 0) return arr;
    return toSafeArray(arr).filter((item) => {
      if (isEmployeeArray && item && item.name && item.status !== 'تم الاستقالة' && item.is_active !== false) {
        return true; // الموظفون النشطون محصنون تماماً من التصفير العرضي
      }
      const itemT = getItemTime(item);
      return itemT >= wipeTime;
    });
  };

  const effectiveLocal = { ...localState };
  const effectiveRemote = { ...remoteState };

  if (isRemoteWipeNewer) {
    // السحابة قامت بعمل تصفير، نمنع الجهاز المحلي من إعادة إرسال الكيانات القديمة التي أنشئت قبل التصفير
    effectiveLocal.employees = filterPreWipe(effectiveLocal.employees, remoteWipeTime, true);
    effectiveLocal.shifts = filterPreWipe(effectiveLocal.shifts, remoteWipeTime);
    effectiveLocal.requests = filterPreWipe(effectiveLocal.requests, remoteWipeTime);
    effectiveLocal.leaveRequests = filterPreWipe(effectiveLocal.leaveRequests, remoteWipeTime);
    effectiveLocal.loans = filterPreWipe(effectiveLocal.loans, remoteWipeTime);
    effectiveLocal.adjustments = filterPreWipe(effectiveLocal.adjustments, remoteWipeTime);
    effectiveLocal.rosters = filterPreWipe(effectiveLocal.rosters, remoteWipeTime);
    effectiveLocal.lateIncidents = filterPreWipe(effectiveLocal.lateIncidents, remoteWipeTime);
    effectiveLocal.employeeNotes = filterPreWipe(effectiveLocal.employeeNotes, remoteWipeTime);
    effectiveLocal.evaluations = filterPreWipe(effectiveLocal.evaluations, remoteWipeTime);
    effectiveLocal.activeShifts = {};
  } else if (isLocalWipeNewer) {
    // الجهاز المحلي قام بعمل تصفير حديث، نمنع السحابة من إعادة البيانات الممسوحة
    effectiveRemote.employees = filterPreWipe(effectiveRemote.employees, localWipeTime, true);
    effectiveRemote.shifts = filterPreWipe(effectiveRemote.shifts, localWipeTime);
    effectiveRemote.requests = filterPreWipe(effectiveRemote.requests, localWipeTime);
    effectiveRemote.leaveRequests = filterPreWipe(effectiveRemote.leaveRequests, localWipeTime);
    effectiveRemote.loans = filterPreWipe(effectiveRemote.loans, localWipeTime);
    effectiveRemote.adjustments = filterPreWipe(effectiveRemote.adjustments, localWipeTime);
    effectiveRemote.rosters = filterPreWipe(effectiveRemote.rosters, localWipeTime);
    effectiveRemote.lateIncidents = filterPreWipe(effectiveRemote.lateIncidents, localWipeTime);
    effectiveRemote.employeeNotes = filterPreWipe(effectiveRemote.employeeNotes, localWipeTime);
    effectiveRemote.evaluations = filterPreWipe(effectiveRemote.evaluations, localWipeTime);
    effectiveRemote.activeShifts = {};
  }

  // معالجة ومراعاة تاريخ تطهير ومسح الطلبات _requestsClearedAt لمنع إعادة إحياء أي طلبات قديمة
  const remoteReqClearTime = remoteState._requestsClearedAt ? new Date(remoteState._requestsClearedAt).getTime() : 0;
  const localReqClearTime = localState._requestsClearedAt ? new Date(localState._requestsClearedAt).getTime() : 0;
  const effectiveReqClearTime = Math.max(remoteReqClearTime, localReqClearTime);

  if (effectiveReqClearTime > 0) {
    effectiveLocal.requests = filterPreWipe(effectiveLocal.requests, effectiveReqClearTime);
    effectiveLocal.leaveRequests = filterPreWipe(effectiveLocal.leaveRequests, effectiveReqClearTime);
    effectiveLocal.shiftSwaps = filterPreWipe(effectiveLocal.shiftSwaps, effectiveReqClearTime);
    effectiveLocal.resignationRequests = filterPreWipe(effectiveLocal.resignationRequests, effectiveReqClearTime);
    if (Array.isArray(effectiveLocal.permissionRequests)) {
      effectiveLocal.permissionRequests = filterPreWipe(effectiveLocal.permissionRequests, effectiveReqClearTime);
    }

    effectiveRemote.requests = filterPreWipe(effectiveRemote.requests, effectiveReqClearTime);
    effectiveRemote.leaveRequests = filterPreWipe(effectiveRemote.leaveRequests, effectiveReqClearTime);
    effectiveRemote.shiftSwaps = filterPreWipe(effectiveRemote.shiftSwaps, effectiveReqClearTime);
    effectiveRemote.resignationRequests = filterPreWipe(effectiveRemote.resignationRequests, effectiveReqClearTime);
    if (Array.isArray(effectiveRemote.permissionRequests)) {
      effectiveRemote.permissionRequests = filterPreWipe(effectiveRemote.permissionRequests, effectiveReqClearTime);
    }
  }

  const mergedShifts = mergeArrays(effectiveLocal.shifts, effectiveRemote.shifts, { prefix: 'shift', deletedIds });

  return {
    ...effectiveLocal,
    ...effectiveRemote,

    // 1. الإعدادات واللائحة
    orgSettings: (() => {
      const localSettings = localState.orgSettings || {};
      const remoteSettings = remoteState.orgSettings || {};
      const localTime = getItemTime(localSettings);
      const remoteTime = getItemTime(remoteSettings);

      let mergedSettings = {};
      if (localTime >= remoteTime) {
        mergedSettings = { ...remoteSettings, ...localSettings };
        if (localSettings.permissions !== undefined) {
          mergedSettings.permissions = localSettings.permissions;
        } else if (remoteSettings.permissions !== undefined) {
          mergedSettings.permissions = remoteSettings.permissions;
        }

        if (localSettings.empPermissions !== undefined) {
          mergedSettings.empPermissions = {
            ...(remoteSettings.empPermissions || {}),
            ...(localSettings.empPermissions || {})
          };
        } else if (remoteSettings.empPermissions !== undefined) {
          mergedSettings.empPermissions = remoteSettings.empPermissions;
        }
      } else {
        mergedSettings = { ...localSettings, ...remoteSettings };
        if (remoteSettings.permissions !== undefined) {
          mergedSettings.permissions = remoteSettings.permissions;
        } else if (localSettings.permissions !== undefined) {
          mergedSettings.permissions = localSettings.permissions;
        }

        if (remoteSettings.empPermissions !== undefined) {
          mergedSettings.empPermissions = {
            ...(localSettings.empPermissions || {}),
            ...(remoteSettings.empPermissions || {})
          };
        } else if (localSettings.empPermissions !== undefined) {
          mergedSettings.empPermissions = localSettings.empPermissions;
        }
      }

      // دمج عميق لأقفال المالك لضمان عدم فقدان أي قفل عند التزامن مع احترام الإعدادات الأحدث
      if (localTime >= remoteTime) {
        mergedSettings.ownerModificationLocks = {
          ...(remoteSettings.ownerModificationLocks || {}),
          ...(localSettings.ownerModificationLocks || {})
        };
      } else {
        mergedSettings.ownerModificationLocks = {
          ...(localSettings.ownerModificationLocks || {}),
          ...(remoteSettings.ownerModificationLocks || {})
        };
      }

      // دمج عميق لسجلات تسوية السلف وتجميد الرواتب لكل شهر مالي على حدة وفقاً لأحدث طابع زمني
      const mergeMonthlyOrgMap = (localMap, remoteMap, tsKeys) => {
        if (!localMap && !remoteMap) return undefined;
        const mergedMap = { ...(remoteMap || {}) };
        const getEntryTs = (entry) => {
          if (!entry || typeof entry !== 'object') return 0;
          let best = 0;
          for (const k of tsKeys) {
            if (entry[k]) {
              const t = new Date(entry[k]).getTime();
              if (!isNaN(t) && t > best) best = t;
            }
          }
          return best;
        };
        Object.keys(localMap || {}).forEach((mKey) => {
          const locEntry = localMap[mKey];
          const remEntry = mergedMap[mKey];
          if (!remEntry) {
            mergedMap[mKey] = locEntry;
          } else {
            const locTs = getEntryTs(locEntry);
            const remTs = getEntryTs(remEntry);
            mergedMap[mKey] = locTs >= remTs ? locEntry : remEntry;
          }
        });
        return mergedMap;
      };
      const mergedSettlements = mergeMonthlyOrgMap(
        localSettings.payrollLoanSettlements,
        remoteSettings.payrollLoanSettlements,
        ['lastRetroactiveSettledAt', 'revertedAt', 'settledAt']
      );
      if (mergedSettlements !== undefined) mergedSettings.payrollLoanSettlements = mergedSettlements;
      const mergedFrozen = mergeMonthlyOrgMap(
        localSettings.payrollPeriodFrozen,
        remoteSettings.payrollPeriodFrozen,
        ['unfrozenAt', 'frozenAt']
      );
      if (mergedFrozen !== undefined) mergedSettings.payrollPeriodFrozen = mergedFrozen;

      // 🛡️ دمج وحماية صلاحيات تطبيق الأندرويد للهواتف الذكية (Mobile Permissions Smart Merge)
      const localMobilePerms = localSettings.mobileAppPermissions;
      const remoteMobilePerms = remoteSettings.mobileAppPermissions;
      if (localMobilePerms && remoteMobilePerms) {
        const localMPTime = getItemTime(localMobilePerms.updatedAt);
        const remoteMPTime = getItemTime(remoteMobilePerms.updatedAt);
        const base = remoteMPTime > localMPTime ? localMobilePerms : remoteMobilePerms;
        const top = remoteMPTime > localMPTime ? remoteMobilePerms : localMobilePerms;
        mergedSettings.mobileAppPermissions = {
          ...base,
          ...top,
          global: { ...(base.global || {}), ...(top.global || {}) },
          branches: { ...(base.branches || {}), ...(top.branches || {}) },
          employees: { ...(base.employees || {}), ...(top.employees || {}) },
          displayMode: top.displayMode || base.displayMode || 'locked',
          updatedAt: top.updatedAt || base.updatedAt || new Date().toISOString()
        };
      } else if (localMobilePerms) {
        mergedSettings.mobileAppPermissions = localMobilePerms;
      } else if (remoteMobilePerms) {
        mergedSettings.mobileAppPermissions = remoteMobilePerms;
      }

      // ── مزامنة ذكية لبيانات دخول المالك والأدمن عبر الطوابع الزمنية المستقلة ──
      // 1. كلمة مرور المالك (Owner Password)
      const localOwnerPassTime = getItemTime(localSettings.ownerPasswordUpdatedAt);
      const remoteOwnerPassTime = getItemTime(remoteSettings.ownerPasswordUpdatedAt);

      if (localOwnerPassTime > remoteOwnerPassTime) {
        mergedSettings.ownerPassword = localSettings.ownerPassword;
        mergedSettings.ownerPasswordUpdatedAt = localSettings.ownerPasswordUpdatedAt;
      } else if (remoteOwnerPassTime > localOwnerPassTime) {
        mergedSettings.ownerPassword = remoteSettings.ownerPassword;
        mergedSettings.ownerPasswordUpdatedAt = remoteSettings.ownerPasswordUpdatedAt;
      } else {
        const defaultOwnerPasses = ['owner123'];
        const isLocalCustom = localSettings.ownerPassword && !defaultOwnerPasses.includes(localSettings.ownerPassword);
        const isRemoteCustom = remoteSettings.ownerPassword && !defaultOwnerPasses.includes(remoteSettings.ownerPassword);

        if (isRemoteCustom && !isLocalCustom) {
          mergedSettings.ownerPassword = remoteSettings.ownerPassword;
        } else if (isLocalCustom && !isRemoteCustom) {
          mergedSettings.ownerPassword = localSettings.ownerPassword;
        } else if (remoteTime >= localTime) {
          mergedSettings.ownerPassword = remoteSettings.ownerPassword || localSettings.ownerPassword || 'owner123';
        } else {
          mergedSettings.ownerPassword = localSettings.ownerPassword || remoteSettings.ownerPassword || 'owner123';
        }
      }

      // 2. اسم مستخدم المالك (Owner Username)
      const localOwnerUserTime = getItemTime(localSettings.ownerUsernameUpdatedAt);
      const remoteOwnerUserTime = getItemTime(remoteSettings.ownerUsernameUpdatedAt);
      if (localOwnerUserTime > remoteOwnerUserTime) {
        mergedSettings.ownerUsername = localSettings.ownerUsername;
        mergedSettings.ownerUsernameUpdatedAt = localSettings.ownerUsernameUpdatedAt;
      } else if (remoteOwnerUserTime > localOwnerUserTime) {
        mergedSettings.ownerUsername = remoteSettings.ownerUsername;
        mergedSettings.ownerUsernameUpdatedAt = remoteSettings.ownerUsernameUpdatedAt;
      } else {
        mergedSettings.ownerUsername = (remoteTime >= localTime ? remoteSettings.ownerUsername : localSettings.ownerUsername) || 'owner';
      }

      // 3. كلمة مرور الأدمن والإدارة (Admin Password)
      const localAdminPassTime = getItemTime(localSettings.adminPasswordUpdatedAt);
      const remoteAdminPassTime = getItemTime(remoteSettings.adminPasswordUpdatedAt);

      let chosenAdminPass = '';
      let chosenAdminPassTime = null;
      if (localAdminPassTime > remoteAdminPassTime) {
        chosenAdminPass = localSettings.adminPassword || localSettings.adminPass;
        chosenAdminPassTime = localSettings.adminPasswordUpdatedAt;
      } else if (remoteAdminPassTime > localAdminPassTime) {
        chosenAdminPass = remoteSettings.adminPassword || remoteSettings.adminPass;
        chosenAdminPassTime = remoteSettings.adminPasswordUpdatedAt;
      } else {
        const defaultAdminPasses = ['123', 'admin123'];
        const localAdminCandidate = localSettings.adminPassword || localSettings.adminPass;
        const remoteAdminCandidate = remoteSettings.adminPassword || remoteSettings.adminPass;
        const isLocalAdminCustom = localAdminCandidate && !defaultAdminPasses.includes(localAdminCandidate);
        const isRemoteAdminCustom = remoteAdminCandidate && !defaultAdminPasses.includes(remoteAdminCandidate);

        if (isRemoteAdminCustom && !isLocalAdminCustom) {
          chosenAdminPass = remoteAdminCandidate;
        } else if (isLocalAdminCustom && !isRemoteAdminCustom) {
          chosenAdminPass = localAdminCandidate;
        } else if (remoteTime >= localTime) {
          chosenAdminPass = remoteAdminCandidate || localAdminCandidate;
        } else {
          chosenAdminPass = localAdminCandidate || remoteAdminCandidate;
        }
      }
      if (chosenAdminPass) {
        mergedSettings.adminPassword = chosenAdminPass;
        mergedSettings.adminPass = chosenAdminPass;
        if (chosenAdminPassTime) mergedSettings.adminPasswordUpdatedAt = chosenAdminPassTime;
      }

      // 4. اسم مستخدم الأدمن (Admin Username)
      mergedSettings.adminUsername = (remoteTime >= localTime ? (remoteSettings.adminUsername || remoteSettings.adminUser) : (localSettings.adminUsername || localSettings.adminUser)) || 'admin';
      mergedSettings.adminUser = mergedSettings.adminUsername;

      // 5. إصدارات الجلسات (Session Versions) لطرد الأجهزة القديمة
      mergedSettings.ownerSessionVersion = Math.max(Number(localSettings.ownerSessionVersion || 0), Number(remoteSettings.ownerSessionVersion || 0));
      mergedSettings.adminSessionVersion = Math.max(Number(localSettings.adminSessionVersion || 0), Number(remoteSettings.adminSessionVersion || 0));

      // دمج عميق ومحمي لإعدادات بريد Gmail لضمان عدم فقدان بيانات الربط
      const localGmail = localSettings.gmailConfig || {};
      const remoteGmail = remoteSettings.gmailConfig || {};
      const localGmailTime = getItemTime(localGmail) || localTime;
      const remoteGmailTime = getItemTime(remoteGmail) || remoteTime;
      let mergedGmail = {};
      if (localGmailTime >= remoteGmailTime) {
        mergedGmail = { ...remoteGmail, ...localGmail };
      } else {
        mergedGmail = { ...localGmail, ...remoteGmail };
      }
      if (!mergedGmail.userEmail) mergedGmail.userEmail = localGmail.userEmail || remoteGmail.userEmail || '';
      if (!mergedGmail.appPassword) mergedGmail.appPassword = localGmail.appPassword || remoteGmail.appPassword || '';
      if (!mergedGmail.targetAdminEmail) mergedGmail.targetAdminEmail = localGmail.targetAdminEmail || remoteGmail.targetAdminEmail || '';
      if (!mergedGmail.serviceUrl) mergedGmail.serviceUrl = localGmail.serviceUrl || remoteGmail.serviceUrl || '';
      if (!mergedGmail.dailyDigestTime) mergedGmail.dailyDigestTime = localGmail.dailyDigestTime || remoteGmail.dailyDigestTime || '';
      if (!mergedGmail.systemUrl) mergedGmail.systemUrl = localGmail.systemUrl || remoteGmail.systemUrl || '';
      if (!mergedGmail.targetAdminEmails || mergedGmail.targetAdminEmails.length === 0) {
        mergedGmail.targetAdminEmails = (localGmail.targetAdminEmails?.length ? localGmail.targetAdminEmails : remoteGmail.targetAdminEmails) || [];
      }
      if (mergedGmail.branchNoShowGraceMinutes === undefined) {
        const val = (localGmail.branchNoShowGraceMinutes !== undefined && localGmail.branchNoShowGraceMinutes !== '')
          ? localGmail.branchNoShowGraceMinutes
          : remoteGmail.branchNoShowGraceMinutes;
        mergedGmail.branchNoShowGraceMinutes = (val !== undefined && val !== null) ? val : '';
      }
      if (mergedGmail.earlyDepartureBeforeClosingGraceMinutes === undefined) {
        const val = (localGmail.earlyDepartureBeforeClosingGraceMinutes !== undefined && localGmail.earlyDepartureBeforeClosingGraceMinutes !== '')
          ? localGmail.earlyDepartureBeforeClosingGraceMinutes
          : remoteGmail.earlyDepartureBeforeClosingGraceMinutes;
        mergedGmail.earlyDepartureBeforeClosingGraceMinutes = (val !== undefined && val !== null) ? val : '';
      }
      if (mergedGmail.sendOnEarlyDepartureBeforeClosing === undefined) {
        mergedGmail.sendOnEarlyDepartureBeforeClosing = localGmail.sendOnEarlyDepartureBeforeClosing !== undefined ? localGmail.sendOnEarlyDepartureBeforeClosing : (remoteGmail.sendOnEarlyDepartureBeforeClosing ?? true);
      }
      // فحص إضافي من localStorage لضمان عدم ضياع التوقيت أو المهل إذا تم ضبطها محلياً
      try {
        const lsSaved = JSON.parse(localStorage.getItem('pharmacy_gmail_config') || '{}');
        if (!mergedGmail.dailyDigestTime && lsSaved?.dailyDigestTime) {
          mergedGmail.dailyDigestTime = lsSaved.dailyDigestTime;
        }
        if (!mergedGmail.userEmail && lsSaved?.userEmail) {
          mergedGmail.userEmail = lsSaved.userEmail;
        }
        if (lsSaved?.branchNoShowGraceMinutes !== undefined && lsSaved?.branchNoShowGraceMinutes !== '') {
          mergedGmail.branchNoShowGraceMinutes = lsSaved.branchNoShowGraceMinutes;
        }
        if (lsSaved?.earlyDepartureBeforeClosingGraceMinutes !== undefined && lsSaved?.earlyDepartureBeforeClosingGraceMinutes !== '') {
          mergedGmail.earlyDepartureBeforeClosingGraceMinutes = lsSaved.earlyDepartureBeforeClosingGraceMinutes;
        }
      } catch { }
      mergedSettings.gmailConfig = mergedGmail;

      // دمج عميق لإعدادات Google Drive
      const localDrive = localSettings.driveConfig || {};
      const remoteDrive = remoteSettings.driveConfig || {};
      const localDriveTime = getItemTime(localDrive) || localTime;
      const remoteDriveTime = getItemTime(remoteDrive) || remoteTime;
      let mergedDrive = {};
      if (localDriveTime >= remoteDriveTime) {
        mergedDrive = { ...remoteDrive, ...localDrive };
      } else {
        mergedDrive = { ...localDrive, ...remoteDrive };
      }
      if (!mergedDrive.serviceUrl) mergedDrive.serviceUrl = localDrive.serviceUrl || remoteDrive.serviceUrl || '';
      if (!mergedDrive.parentFolderId) mergedDrive.parentFolderId = localDrive.parentFolderId || remoteDrive.parentFolderId || '';
      mergedSettings.driveConfig = mergedDrive;

      // الحفاظ على قائمة راوترات الفروع المعتمدة وتسمياتها
      const localRouters = Array.isArray(localSettings.approvedRouters) ? localSettings.approvedRouters : [];
      const remoteRouters = Array.isArray(remoteSettings.approvedRouters) ? remoteSettings.approvedRouters : [];
      if (localTime >= remoteTime) {
        mergedSettings.approvedRouters = localRouters.length > 0 ? localRouters : (remoteRouters.length > 0 ? remoteRouters : mergedSettings.approvedRouters);
      } else {
        mergedSettings.approvedRouters = remoteRouters.length > 0 ? remoteRouters : (localRouters.length > 0 ? localRouters : mergedSettings.approvedRouters);
      }

      // دمج محمي لإعدادات وأرقام طلبات الواتساب (يحترم الحذف والتعديل عبر configRevision دون ارتداد)
      const localWaReq = localSettings.whatsappRequestsConfig;
      const remoteWaReq = remoteSettings.whatsappRequestsConfig;
      if (localWaReq || remoteWaReq) {
        if (!localWaReq) mergedSettings.whatsappRequestsConfig = remoteWaReq;
        else if (!remoteWaReq) mergedSettings.whatsappRequestsConfig = localWaReq;
        else {
          const lRev = Number(localWaReq.configRevision) || 0;
          const rRev = Number(remoteWaReq.configRevision) || 0;
          if (lRev !== rRev) {
            mergedSettings.whatsappRequestsConfig = lRev > rRev ? localWaReq : remoteWaReq;
          } else {
            const lT = getItemTime(localWaReq);
            const rT = getItemTime(remoteWaReq);
            mergedSettings.whatsappRequestsConfig = lT >= rT ? localWaReq : remoteWaReq;
          }
        }
      }

      // دمج محمي لقوالب وإعدادات إشعارات حركات البصمة عبر الواتساب (يحترم أحدث revision أو updatedAt)
      const localBioWa = localSettings.biometricWhatsAppAlerts;
      const remoteBioWa = remoteSettings.biometricWhatsAppAlerts;
      if (localBioWa || remoteBioWa) {
        if (!localBioWa) mergedSettings.biometricWhatsAppAlerts = remoteBioWa;
        else if (!remoteBioWa) mergedSettings.biometricWhatsAppAlerts = localBioWa;
        else {
          const lRev = Number(localBioWa.configRevision) || 0;
          const rRev = Number(remoteBioWa.configRevision) || 0;
          let winner = null;
          if (lRev !== rRev) {
            winner = lRev > rRev ? localBioWa : remoteBioWa;
          } else {
            const lT = getItemTime(localBioWa);
            const rT = getItemTime(remoteBioWa);
            winner = lT >= rT ? localBioWa : remoteBioWa;
          }
          const loser = winner === localBioWa ? remoteBioWa : localBioWa;
          mergedSettings.biometricWhatsAppAlerts = {
            ...(loser || {}),
            ...(winner || {}),
            templates: {
              ...(loser?.templates || {}),
              ...(winner?.templates || {})
            },
            recipientPhones: Array.isArray(winner?.recipientPhones)
              ? winner.recipientPhones
              : (Array.isArray(loser?.recipientPhones) ? loser.recipientPhones : [])
          };
        }
      }

      return mergedSettings;
    })(),
    bylaws: {
      ...(remoteState.bylaws || {}),
      ...(localState.bylaws || {})
    },
    bylawsSections: (() => {
      const localT = new Date(localState.bylawsUpdatedAt || 0).getTime();
      const remoteT = new Date(remoteState.bylawsUpdatedAt || 0).getTime();
      if (localT > remoteT && Array.isArray(localState.bylawsSections) && localState.bylawsSections.length > 0) {
        return localState.bylawsSections;
      }
      if (Array.isArray(remoteState.bylawsSections) && remoteState.bylawsSections.length > 0) {
        return remoteState.bylawsSections;
      }
      return localState.bylawsSections || remoteState.bylawsSections || undefined;
    })(),
    bylawsText: (() => {
      const localT = new Date(localState.bylawsUpdatedAt || 0).getTime();
      const remoteT = new Date(remoteState.bylawsUpdatedAt || 0).getTime();
      if (localT > remoteT && localState.bylawsText) return localState.bylawsText;
      return remoteState.bylawsText || localState.bylawsText || undefined;
    })(),
    bylawsUpdatedAt: localState.bylawsUpdatedAt || remoteState.bylawsUpdatedAt || undefined,
    ipRestrictions: (() => {
      const localIp = effectiveLocal.ipRestrictions || localState.ipRestrictions || {};
      const remoteIp = effectiveRemote.ipRestrictions || remoteState.ipRestrictions || {};
      const localTime = new Date(localIp._updatedAt || effectiveLocal._ipRestrictionsUpdatedAt || 0).getTime();
      const remoteTime = new Date(remoteIp._updatedAt || effectiveRemote._ipRestrictionsUpdatedAt || 0).getTime();

      let base = {};
      if (localTime >= remoteTime) {
        base = { ...remoteIp, ...localIp };
      } else {
        base = { ...localIp, ...remoteIp };
      }

      const localList = Array.isArray(localIp.allowedIps) ? localIp.allowedIps : [];
      const remoteList = Array.isArray(remoteIp.allowedIps) ? remoteIp.allowedIps : [];

      let allowedIps = [];
      if (localTime > remoteTime) {
        allowedIps = localList;
      } else if (remoteTime > localTime) {
        allowedIps = remoteList;
      } else {
        if (localList.length > 0 && remoteList.length === 0) {
          allowedIps = localList;
        } else if (remoteList.length > 0 && localList.length === 0) {
          allowedIps = remoteList;
        } else if (localList.length > 0) {
          const map = new Map();
          remoteList.forEach(item => {
            const ip = typeof item === 'string' ? item : item?.ip;
            if (ip) map.set(ip, typeof item === 'string' ? { ip, label: 'راوتر معتمد' } : item);
          });
          localList.forEach(item => {
            const ip = typeof item === 'string' ? item : item?.ip;
            if (ip) map.set(ip, typeof item === 'string' ? { ip, label: 'راوتر معتمد' } : item);
          });
          allowedIps = Array.from(map.values());
        }
      }

      if (allowedIps.length === 0) {
        const orgRouters = effectiveLocal.orgSettings?.approvedRouters || effectiveRemote.orgSettings?.approvedRouters;
        if (Array.isArray(orgRouters) && orgRouters.length > 0) {
          allowedIps = orgRouters;
        } else {
          const orgIps = effectiveLocal.orgSettings?.approvedIPs || effectiveRemote.orgSettings?.approvedIPs;
          if (Array.isArray(orgIps) && orgIps.length > 0) {
            allowedIps = orgIps.map((ip, idx) =>
              typeof ip === 'string' ? { ip, label: `راوتر ${idx + 1}` } : ip
            );
          }
        }
      }

      const normalizedList = allowedIps
        .filter(item => Boolean(item && (typeof item === 'string' ? item.trim() : item.ip?.trim())))
        .map((item, idx) => {
          const ip = typeof item === 'string' ? item.trim() : (item.ip || '').trim();
          const label = (typeof item === 'string' ? `راوتر ${idx + 1}` : (item.label || `راوتر ${idx + 1}`)).trim();
          return { ip, label };
        });

      return {
        ...base,
        enabled: (localTime >= remoteTime ? localIp.enabled : remoteIp.enabled) ?? (localIp.enabled || remoteIp.enabled || false),
        allowedIps: normalizedList,
        ...(base._updatedAt ? { _updatedAt: base._updatedAt } : {})
      };
    })(),

    // 2. الكيانات والمصفوفات الأساسية
    branches: mergeArrays(effectiveLocal.branches, effectiveRemote.branches, { prefix: 'branch', deletedIds }),
    employees: mergeArrays(effectiveLocal.employees, effectiveRemote.employees, { prefix: 'emp', deletedIds }),
    shifts: mergedShifts,
    approvalRules: (() => {
      const localRules = Array.isArray(effectiveLocal.approvalRules) ? effectiveLocal.approvalRules : [];
      const remoteRules = Array.isArray(effectiveRemote.approvalRules) ? effectiveRemote.approvalRules : [];

      const localT = new Date(effectiveLocal._approvalRulesUpdatedAt || 0).getTime();
      const remoteT = new Date(effectiveRemote._approvalRulesUpdatedAt || 0).getTime();

      const primary = localT >= remoteT ? localRules : remoteRules;
      const secondary = localT >= remoteT ? remoteRules : localRules;

      const map = new Map();
      // 1. ضع القواعد الثانوية أولاً كقاعدة أساسية
      secondary.forEach(r => {
        if (!r || typeof r !== 'object') return;
        const key = r.requestType || r.id || r.type;
        if (key) map.set(key, r);
      });
      // 2. القواعد الأحدث (Primary) تفرض نفسها وتحدث أي تعارض
      primary.forEach(r => {
        if (!r || typeof r !== 'object') return;
        const key = r.requestType || r.id || r.type;
        if (key) map.set(key, r);
      });
      return Array.from(map.values());
    })(),
    authorizedDevices: mergeArrays(effectiveLocal.authorizedDevices, effectiveRemote.authorizedDevices, { prefix: 'dev', deletedIds }),

    requests: mergeArrays(effectiveLocal.requests, effectiveRemote.requests, { prefix: 'req', deletedIds }),
    resignationRequests: mergeArrays(effectiveLocal.resignationRequests, effectiveRemote.resignationRequests, { prefix: 'res', deletedIds }),
    leaveRequests: mergeArrays(effectiveLocal.leaveRequests, effectiveRemote.leaveRequests, { prefix: 'leave', deletedIds }),
    permissionRequests: mergeArrays(effectiveLocal.permissionRequests, effectiveRemote.permissionRequests, { prefix: 'perm', deletedIds }),
    leaveHistory: mergeArrays(effectiveLocal.leaveHistory, effectiveRemote.leaveHistory, { prefix: 'lhist', deletedIds }),
    shiftSwaps: mergeArrays(effectiveLocal.shiftSwaps, effectiveRemote.shiftSwaps, { prefix: 'swap', deletedIds }),
    loans: mergeArrays(effectiveLocal.loans, effectiveRemote.loans, { prefix: 'loan', deletedIds }),
    logs: mergeArrays(effectiveLocal.logs, effectiveRemote.logs, { prefix: 'log', deletedIds }),
    evaluations: mergeArrays(effectiveLocal.evaluations, effectiveRemote.evaluations, { prefix: 'eval', deletedIds }),
    notifications: (() => {
      let list = mergeArrays(effectiveLocal.notifications, effectiveRemote.notifications, { prefix: 'notif', deletedIds });
      const clearedAt = effectiveLocal._notificationsClearedAt || effectiveRemote._notificationsClearedAt;
      if (clearedAt) {
        const clearTime = new Date(clearedAt).getTime();
        list = list.filter((n) => {
          const t = n.createdAt || n.timestamp || n.date;
          if (!t) return false;
          const nTime = new Date(t).getTime();
          return !isNaN(nTime) && nTime > clearTime;
        });
      }
      return list;
    })(),
    adjustments: mergeArrays(effectiveLocal.adjustments, effectiveRemote.adjustments, { prefix: 'adj', deletedIds }),
    lateIncidents: mergeArrays(effectiveLocal.lateIncidents, effectiveRemote.lateIncidents, { prefix: 'late_inc', deletedIds }),
    employeeNotes: mergeArrays(effectiveLocal.employeeNotes, effectiveRemote.employeeNotes, { prefix: 'note', deletedIds }),
    finances: mergeArrays(effectiveLocal.finances, effectiveRemote.finances, { prefix: 'fin', deletedIds }),
    transactions: mergeArrays(effectiveLocal.transactions, effectiveRemote.transactions, { prefix: 'tx', deletedIds }),

    recruitmentApplications: mergeArrays(effectiveLocal.recruitmentApplications, effectiveRemote.recruitmentApplications, { prefix: 'app', deletedIds }),
    jobVacancies: mergeArrays(effectiveLocal.jobVacancies, effectiveRemote.jobVacancies, { prefix: 'vac', deletedIds }),
    branchSales: mergeArrays(effectiveLocal.branchSales, effectiveRemote.branchSales, { prefix: 'sale', deletedIds }),
    branchSalesTargets: (() => {
      const merged = { ...(effectiveRemote.branchSalesTargets || {}) };
      const localTargets = effectiveLocal.branchSalesTargets || {};
      Object.keys(localTargets).forEach((mKey) => {
        merged[mKey] = {
          ...(merged[mKey] || {}),
          ...(localTargets[mKey] || {})
        };
      });
      return merged;
    })(),
    branchSalesSettings: {
      allowBranchManagersEntry: false,
      topN: 3,
      ...(effectiveRemote.branchSalesSettings || {}),
      ...(effectiveLocal.branchSalesSettings || {})
    },
    rosters: mergeRosters(effectiveLocal.rosters, effectiveRemote.rosters, { deletedIds }),
    secondments: mergeSecondments(effectiveLocal.secondments, effectiveRemote.secondments, { deletedIds }),
    ...(() => {
      const mergedActive = mergeActiveShifts(effectiveLocal.activeShifts, effectiveRemote.activeShifts, mergedShifts, {
        deletedIds,
        endedEmpIds: new Set([
          ...(effectiveLocal._endedShiftEmpIds || []),
          ...(effectiveRemote._endedShiftEmpIds || [])
        ].map(String))
      });
      const activeKeys = new Set();
      Object.entries(mergedActive || {}).forEach(([k, s]) => {
        activeKeys.add(String(k));
        if (s?.employeeId) activeKeys.add(String(s.employeeId));
        if (s?.employeeCode) activeKeys.add(String(s.employeeCode));
      });
      const cleanedEnded = Array.from(new Set([
        ...(effectiveLocal._endedShiftEmpIds || []),
        ...(effectiveRemote._endedShiftEmpIds || [])
      ].map(String))).filter(id => !activeKeys.has(id)).slice(-1000);

      return {
        activeShifts: mergedActive,
        _endedShiftEmpIds: cleanedEnded
      };
    })(),
    branchDirectives: mergeArrays(effectiveLocal.branchDirectives, effectiveRemote.branchDirectives, { prefix: 'bdir', deletedIds }),
    adminDirectives: mergeArrays(effectiveLocal.adminDirectives, effectiveRemote.adminDirectives, { prefix: 'adir', deletedIds }),
    permissionPolicy: (() => {
      const lPol = effectiveLocal.permissionPolicy || effectiveLocal.orgSettings?.permissionPolicy || null;
      const rPol = effectiveRemote.permissionPolicy || effectiveRemote.orgSettings?.permissionPolicy || null;
      if (!lPol && !rPol) return undefined;
      if (!lPol) return rPol;
      if (!rPol) return lPol;
      const lT = getItemTime(lPol.updatedAt);
      const rT = getItemTime(rPol.updatedAt);
      return lT >= rT ? lPol : rPol;
    })(),
    _notificationsClearedAt: effectiveLocal._notificationsClearedAt || effectiveRemote._notificationsClearedAt || null,
    _approvalRulesUpdatedAt: (() => {
      const localT = new Date(effectiveLocal._approvalRulesUpdatedAt || 0).getTime();
      const remoteT = new Date(effectiveRemote._approvalRulesUpdatedAt || 0).getTime();
      return (localT >= remoteT ? effectiveLocal._approvalRulesUpdatedAt : effectiveRemote._approvalRulesUpdatedAt) || null;
    })(),
    _requestsClearedAt: effectiveReqClearTime > 0 ? (remoteReqClearTime >= localReqClearTime ? effectiveRemote._requestsClearedAt : effectiveLocal._requestsClearedAt) : (effectiveRemote._requestsClearedAt || effectiveLocal._requestsClearedAt || null),
    _wipedAt: isRemoteWipeNewer ? effectiveRemote._wipedAt : (isLocalWipeNewer ? effectiveLocal._wipedAt : (effectiveRemote._wipedAt || effectiveLocal._wipedAt || null)),
    adminHiddenRequestIds: (() => {
      const lTime = getItemTime(effectiveLocal._adminHiddenUpdatedAt);
      const rTime = getItemTime(effectiveRemote._adminHiddenUpdatedAt);
      const lArr = toSafeArray(effectiveLocal.adminHiddenRequestIds).map(String);
      const rArr = toSafeArray(effectiveRemote.adminHiddenRequestIds).map(String);
      if (lTime > rTime && lArr.length === 0) return [];
      if (rTime > lTime && rArr.length === 0) return [];
      return Array.from(new Set([...lArr, ...rArr]));
    })(),
    _adminHiddenUpdatedAt: (() => {
      const lTime = getItemTime(effectiveLocal._adminHiddenUpdatedAt);
      const rTime = getItemTime(effectiveRemote._adminHiddenUpdatedAt);
      return (lTime >= rTime ? effectiveLocal._adminHiddenUpdatedAt : effectiveRemote._adminHiddenUpdatedAt) || undefined;
    })(),
    _deletedIds: Array.from(deletedIds).slice(-25000)
  };
}

/**
 * دمج إضافي آمن يحفظ السجلات التاريخية والمحلية القائمة مع دمج وتحديث السجلات الواردة بدون حذف أي سجل قديم
 */
export function mergeEntitiesPreservingExisting(existingArr = [], incomingArr = [], { prefix = 'shift', deletedIds = new Set() } = {}) {
  const map = new Map();
  const delSet = deletedIds instanceof Set ? deletedIds : new Set(toSafeArray(deletedIds).map(String));

  for (const ex of toSafeArray(existingArr)) {
    if (!ex || typeof ex !== 'object') continue;
    const k = getItemKey(ex, prefix);
    if (!k || isItemDeleted(ex, k, delSet, { prefix })) continue;
    map.set(k, ex);
  }

  for (const inc of toSafeArray(incomingArr)) {
    if (!inc || typeof inc !== 'object') continue;
    const k = getItemKey(inc, prefix);
    if (!k || isItemDeleted(inc, k, delSet, { prefix })) continue;
    if (!map.has(k)) {
      map.set(k, inc);
      continue;
    }
    const existing = map.get(k);
    // إذا كانت النسخة الواردة مغلقة صراحةً والسابقة ما زالت مفتوحة، الواردة المغلقة لها الأولوية
    const exOpen = !existing.timeOut || existing.timeOut === '' || existing.timeOut === '—' || existing.isLiveActive;
    const incClosed = Boolean(inc.timeOut && inc.timeOut !== '' && inc.timeOut !== '—' && inc.timeOut !== '-' && !inc.isLiveActive);
    if (prefix === 'shift' && exOpen && incClosed) {
      map.set(k, { ...existing, ...inc });
      continue;
    }
    map.set(k, resolveItemConflict(existing, inc, { prefix }));
  }

  return Array.from(map.values());
}

/**
 * تطبيق آمن لتحديثات Socket الذرية (shift/shifts/activeShift/activeShifts)
 * يمنع الاستبدال الأعمى للحالة عند وصول بث كامل (entityId === 'all') من جهاز متأخر
 */
export function applySafeEntityShiftChange(prev, { entityType, entityId, data, action, timestamp } = {}) {
  if (!prev || typeof prev !== 'object') return prev;
  const nowIso = timestamp || new Date().toISOString();
  const deletedSet = new Set(toSafeArray(prev._deletedIds || []).map(String));
  const endedSet = new Set(toSafeArray(prev._endedShiftEmpIds || []).map(String));

  if (entityType === 'shift' || entityType === 'shifts') {
    if (entityId === 'all' || Array.isArray(data)) {
      if (!Array.isArray(data)) {
        return { ...prev, _lastDeltaSyncAt: nowIso };
      }
      const mergedShiftsList = mergeEntitiesPreservingExisting(prev.shifts || [], data, {
        prefix: 'shift',
        deletedIds: deletedSet
      });
      return { ...prev, shifts: mergedShiftsList, _lastDeltaSyncAt: nowIso };
    }
    const list = Array.isArray(prev.shifts) ? [...prev.shifts] : [];
    const targetId = entityId ? String(entityId) : (data?.id ? String(data.id) : null);
    if (action === 'delete') {
      const nextDeleted = targetId
        ? Array.from(new Set([...toSafeArray(prev._deletedIds || []).map(String), targetId])).slice(-25000)
        : prev._deletedIds;
      return {
        ...prev,
        shifts: list.filter((s) => s && String(s.id) !== targetId),
        ...(nextDeleted !== undefined ? { _deletedIds: nextDeleted } : {}),
        _lastDeltaSyncAt: nowIso
      };
    }
    if (targetId && deletedSet.has(targetId)) {
      return { ...prev, _lastDeltaSyncAt: nowIso };
    }
    const idx = list.findIndex((s) => s && String(s.id) === targetId);
    if (idx >= 0) {
      const existingShift = list[idx];
      const merged = resolveItemConflict(existingShift, { ...data, updatedAt: data?.updatedAt || nowIso }, {
        prefix: 'shift',
        deletedIds: deletedSet
      });
      list[idx] = merged;
    } else if (data) {
      list.unshift({ ...data, updatedAt: data.updatedAt || nowIso });
    }
    return { ...prev, shifts: list, _lastDeltaSyncAt: nowIso };
  }

  if (entityType === 'activeShift' || entityType === 'activeShifts') {
    const active = { ...(prev.activeShifts || {}) };
    if (entityId === 'all') {
      if (!data || typeof data !== 'object') {
        return { ...prev, _lastDeltaSyncAt: nowIso };
      }
      const mergedActive = mergeActiveShifts(active, data, prev.shifts || [], {
        deletedIds: deletedSet,
        endedEmpIds: endedSet
      });
      return { ...prev, activeShifts: mergedActive, _lastDeltaSyncAt: nowIso };
    }
    if (action === 'delete' || !data) {
      const removed = active[entityId];
      delete active[entityId];
      const nextEnded = new Set(endedSet);
      if (entityId) nextEnded.add(String(entityId));
      if (removed?.employeeId) nextEnded.add(String(removed.employeeId));
      if (removed?.employeeCode) nextEnded.add(String(removed.employeeCode));
      return {
        ...prev,
        activeShifts: active,
        _endedShiftEmpIds: Array.from(nextEnded).slice(-1000),
        _lastDeltaSyncAt: nowIso
      };
    }
    active[entityId] = { ...(active[entityId] || {}), ...data };
    return { ...prev, activeShifts: active, _lastDeltaSyncAt: nowIso };
  }

  return prev;
}

/**
 * دمج لقطة الحضور الحي الخفيفة (< 25KB) داخل حالة الواجهة دون فقدان أي تعديل أحدث أو مسح بصمات
 */
export function mergeLiveAttendanceIntoState(prevState, liveSnapshot) {
  if (!prevState || typeof prevState !== 'object') return prevState;
  if (!liveSnapshot || typeof liveSnapshot !== 'object') return prevState;

  const prevDeleted = Array.isArray(prevState._deletedIds) ? prevState._deletedIds : [];
  const deletedSet = new Set(prevDeleted.map(String));

  const mergedShifts = Array.isArray(liveSnapshot.todayShifts) && liveSnapshot.todayShifts.length > 0
    ? mergeEntitiesPreservingExisting(prevState.shifts || [], liveSnapshot.todayShifts, { prefix: 'shift', deletedIds: deletedSet })
    : (prevState.shifts || []);

  const mergedLateIncidents = Array.isArray(liveSnapshot.todayLateIncidents) && liveSnapshot.todayLateIncidents.length > 0
    ? mergeEntitiesPreservingExisting(prevState.lateIncidents || [], liveSnapshot.todayLateIncidents, { prefix: 'late_inc', deletedIds: deletedSet })
    : (prevState.lateIncidents || []);

  const endedEmpIdsSet = new Set([
    ...(Array.isArray(prevState._endedShiftEmpIds) ? prevState._endedShiftEmpIds : []),
    ...(Array.isArray(liveSnapshot._endedShiftEmpIds) ? liveSnapshot._endedShiftEmpIds : [])
  ].map(String));

  const mergedActiveShifts = mergeActiveShifts(
    liveSnapshot.activeShifts || {},
    prevState.activeShifts || {},
    mergedShifts,
    { deletedIds: deletedSet, endedEmpIds: endedEmpIdsSet }
  );

  const activeKeys = new Set();
  Object.entries(mergedActiveShifts || {}).forEach(([k, s]) => {
    activeKeys.add(String(k));
    if (s?.employeeId) activeKeys.add(String(s.employeeId));
    if (s?.employeeCode) activeKeys.add(String(s.employeeCode));
  });

  const cleanedEnded = Array.from(endedEmpIdsSet)
    .filter((id) => !activeKeys.has(id))
    .slice(-1000);

  return {
    ...prevState,
    shifts: mergedShifts,
    lateIncidents: mergedLateIncidents,
    activeShifts: mergedActiveShifts,
    _endedShiftEmpIds: cleanedEnded,
    _liveAttendanceVersion: liveSnapshot.version || prevState._liveAttendanceVersion || 0,
    _liveAttendanceSyncedAt: new Date().toISOString()
  };
}
