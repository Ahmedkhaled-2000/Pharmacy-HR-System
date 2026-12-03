import { syncAllEmployeesPermissionsAndLateness } from '../utils/latePenaltyEngine.js';
import { buildCycleDataPartition } from '../utils/payrollPartitionEngine.js';

/**
 * ⚡ Web Worker معزول لمزامنة الأذونات والتأخيرات عند الإقلاع بدون تجميد الخيط الرئيسي
 */
self.onmessage = (event) => {
  const { jobId, stateSnapshot } = event?.data || {};
  if (!stateSnapshot) return;

  try {
    const partition = buildCycleDataPartition(stateSnapshot, null);
    const pState = partition ? { ...stateSnapshot, _payrollPartition: partition } : stateSnapshot;
    const synced = syncAllEmployeesPermissionsAndLateness(pState);
    self.postMessage({
      type: 'done',
      jobId,
      lateIncidents: synced?.lateIncidents || stateSnapshot.lateIncidents || [],
      shifts: synced?.shifts || stateSnapshot.shifts || [],
      requests: synced?.requests || stateSnapshot.requests || [],
      notifications: synced?.notifications || stateSnapshot.notifications || []
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId,
      error: err?.message || 'Lateness worker sync error'
    });
  }
};
