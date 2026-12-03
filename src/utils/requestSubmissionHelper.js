/**
 * requestSubmissionHelper.js
 * وحدة إرسال الطلبات الموحدة فائقة السرعة والموثوقية لجميع شاشات النظام وبوابة الموظف
 * تدمج بين:
 * 1. 0ms Optimistic UI لتحديث الواجهة فورياً
 * 2. الإرسال الذري المباشر السحابي عبر POST /api/requests/submit (< 200ms)
 * 3. الإدراج في صندوق الإرسال المحلي التزايدي (Transactional Outbox & IndexedDB)
 * 4. البث الفوري لكافة التبويبات والشاشات عبر BroadcastChannel
 * 5. المزامنة الاحتياطية الآمنة عبر saveState
 */

import { apiSubmitRequestAtomic } from './apiClient';
import { enqueueNewRequest } from './syncEngine';
import { broadcastStateChange } from './offlineSync';
import { normalizeState } from './formatters';
import { isPayrollPeriodFrozenForDate, validateDatesInActiveCycle } from './periodEngine';

export async function dispatchEmployeeRequest({
  request,
  notification = null,
  specificArrayKey = null, // 'leaveRequests' | 'permissionRequests' | 'loans' | 'shiftSwaps' | 'resignationRequests'
  collectionKey = null,
  state,
  setState,
  saveState = null,
  showToast = null,
  successMessage = null,
  successToastMessage = null,
  notifyAdmin = null,
  bypassCycleCheck = false
}) {
  if (!request || !request.id) {
    throw new Error('Invalid request payload: missing request or request.id');
  }

  // 1. فحص ما إذا كانت الفترة تقع ضمن دورة رواتب مجمدة رسمياً من الإدارة العليا
  const targetDate = request.startDate || request.date || request.endDate || request.createdAt?.slice(0, 10) || new Date().toISOString().slice(0, 10);
  const freezeCheck = isPayrollPeriodFrozenForDate(targetDate, state?.orgSettings || {});

  if (freezeCheck.isFrozen) {
    const errorMsg = `⚠️ لا يمكن إرسال الطلب: دورة رواتب شهر (${freezeCheck.month}) مغلقة ومجمدة رسمياً من الإدارة العليا.`;
    if (typeof showToast === 'function') {
      showToast(errorMsg);
    }
    return { success: false, error: errorMsg, isFrozen: true };
  }

  // 2. فحص التحقق من وقوع كافة تواريخ الطلب داخل دورة الشهر السارية للموظف
  if (!bypassCycleCheck) {
    const cycleCheck = validateDatesInActiveCycle(request, state?.orgSettings || {});
    if (!cycleCheck.isValid) {
      if (typeof showToast === 'function') {
        showToast(cycleCheck.errorMsg);
      }
      return {
        success: false,
        error: cycleCheck.errorMsg,
        isOutsideCycle: true,
        invalidDate: cycleCheck.invalidDate,
        cycleRange: cycleCheck.cycleRange
      };
    }
  }

  const reqBranchId = request.branchId || request.branch_id || null;
  const targetKey = specificArrayKey || collectionKey || null;
  const toastMsg = successMessage || successToastMessage || null;

  // 1. تحديث الحالة المحلية فورياً (0ms Optimistic UI)
  const updatedRequests = [request, ...(state.requests || []).filter((r) => r && r.id !== request.id)];
  let updatedSpecific = null;
  if (targetKey && Array.isArray(state[targetKey])) {
    updatedSpecific = [request, ...(state[targetKey] || []).filter((r) => r && r.id !== request.id)];
  }

  let newNotifs = [];
  if (Array.isArray(notification)) {
    newNotifs = notification.filter(Boolean);
  } else if (notification && typeof notification === 'object') {
    newNotifs = [notification];
  }
  const notifIds = new Set(newNotifs.map((n) => n.id));
  const updatedNotifications = [
    ...newNotifs,
    ...(state.notifications || []).filter((n) => n && !notifIds.has(n.id))
  ];

  const updatedState = normalizeState({
    ...state,
    requests: updatedRequests,
    ...(targetKey && updatedSpecific ? { [targetKey]: updatedSpecific } : {}),
    notifications: updatedNotifications,
    _requestsUpdatedAt: new Date().toISOString()
  });

  // تحديث واجهة المستخدم فوراً
  if (typeof setState === 'function') {
    setState(updatedState);
  }

  // بث التحديث لكافة التبويبات الأخرى المفتوحة في المتصفح أو التطبيق
  try {
    broadcastStateChange(updatedState);
  } catch {}

  if (toastMsg && typeof showToast === 'function') {
    showToast(toastMsg);
  }

  try {
    if (typeof notifyAdmin === 'function') {
      notifyAdmin(updatedState);
    }
  } catch {}

  // 2. إرسال ذري فوري ومباشر للسيرفر السحابي (< 200ms)
  let atomicSuccess = false;
  try {
    const atomicRes = await apiSubmitRequestAtomic(request, notification);
    if (atomicRes?.success) {
      atomicSuccess = true;
      console.log('✅ [Dispatch] تم استلام وحفظ الطلب ذرياً في السيرفر السحابي:', request.id);
    }
  } catch (err) {
    if (err?.isClientRejection || err?.status === 403 || err?.status === 422) {
      // رفض منطقي صارم من السيرفر (مثل استنفاد الرصيد أو عدم الصلاحية): تراجع فوري عن الإضافة المتفائلة
      if (typeof setState === 'function') {
        setState(state);
      }
      try {
        broadcastStateChange(state);
      } catch {}
      if (typeof showToast === 'function') {
        showToast(`⛔ ${err.message}`);
      }
      return {
        success: false,
        rejectedByServer: true,
        status: err.status,
        code: err.code,
        error: err.message
      };
    }
    console.warn('⚠️ [Dispatch] تعثر الإرسال الذري السريع، سيتم الاعتماد على طابور الإرسال التزايدي:', err.message);
  }

  // 3. إدراج في صندوق الإرسال المحلي التزايدي (Transactional Outbox) لضمان عدم فقدان الطلب تحت أي ظرف
  try {
    await enqueueNewRequest(request, reqBranchId);
  } catch (err) {
    console.warn('⚠️ [Dispatch] تعثر إدراج الطلب في Outbox:', err.message);
  }

  // 4. مزامنة الحالة الكاملة الاحتياطية (فقط إذا فشل الإرسال الذري السريع لحماية السيرفر من الازدحام)
  if (!atomicSuccess && typeof saveState === 'function') {
    saveState(updatedState).catch((err) => {
      console.warn('⚠️ [Dispatch] Fallback full save notice:', err.message);
    });
  }

  return {
    success: true,
    requestId: request.id,
    atomicSuccess,
    updatedState
  };
}
