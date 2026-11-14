import fs from 'fs';

// -------------------------------------------------------------
// 1. server/biometric-manager.js
// -------------------------------------------------------------
let bioCode = fs.readFileSync('server/biometric-manager.js', 'utf8');

// Replace real-time auto-heuristic request generator
const oldBioTarget1 = `          // 📋 إدراج أو تحديث طلب "تعديل بصمه جهاز البصمه" في قائمة الطلبات (Requests)
          const existingPendingReqIdx = currentRequests.findIndex(r => 
            r && (r.type === 'device_punch_mapping' || r.type === 'تعديل بصمه جهاز البصمه') && 
            r.status === 'pending' && 
            String(r.pin) === String(pin) && 
            r.deviceSerial === sn && 
            r.date === datePart
          );

          const reqData = {
            id: existingPendingReqIdx >= 0 ? currentRequests[existingPendingReqIdx].id : \`req_dev_punch_\${sn}_\${pin}_\${punchEpoch || Date.now()}\`,
            type: 'device_punch_mapping',
            title: 'تعديل بصمه جهاز البصمه',
            subTitle: \`بصمة جهاز غير معرفة: PIN \${pin} - جهاز \${devObj?.device_name || sn}\`,
            employeeId: candidateEmp?.id || null,
            employeeName: candidateEmp?.name || 'موظف غير محدد (كشف ذكي)',
            employeeCode: candidateEmp?.code || null,
            branchId: physicalBranchId || devObj?.branch_id || null,
            branchName: physicalBranchName || devObj?.branch_name || 'فرع غير محدد',
            deviceSerial: sn,
            deviceName: devObj?.device_name || sn,
            pin: String(pin),
            punchTime: \`\${datePart} \${timePart}\`,
            date: datePart,
            time: timePart,
            verifyType,
            candidateEmployee: candidateEmp ? {
              id: candidateEmp.id,
              name: candidateEmp.name,
              code: candidateEmp.code,
              branchId: candidateEmp.branchId,
              confidence: candidateConfidence,
              reason: candidateReason,
              suggestedAction: candidateAction
            } : null,
            status: 'pending',
            createdAt: existingPendingReqIdx >= 0 ? currentRequests[existingPendingReqIdx].createdAt : new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };

          if (existingPendingReqIdx >= 0) {
            currentRequests[existingPendingReqIdx] = reqData;
          } else {
            currentRequests.unshift(reqData);
          }

          // بث تنبيه فوري للإدارة لربط الـ PIN بالموظف
          io.emit('request:created', reqData);
          io.emit('requests:updated', currentRequests);
          io.emit('biometric:unmapped_punch', {
            serialNumber: sn,
            pin,
            dateTime: \`\${datePart} \${timePart}\`,
            verifyType,
            deviceName: devObj?.device_name || sn,
            candidateEmployee: reqData.candidateEmployee
          });

          processedCount++;
          continue;`;

const newBioTarget1 = `          // تم إيقاف توليد طلبات "تعديل بصمة جهاز البصمة" تلقائياً
          io.emit('biometric:unmapped_punch', {
            serialNumber: sn,
            pin,
            dateTime: \`\${datePart} \${timePart}\`,
            verifyType,
            deviceName: devObj?.device_name || sn
          });

          processedCount++;
          continue;`;

const normalize = s => s.replace(/\r\n/g, '\n');

let normBio = normalize(bioCode);
if (normBio.includes(normalize(oldBioTarget1))) {
  normBio = normBio.replace(normalize(oldBioTarget1), normalize(newBioTarget1));
  console.log('biometric-manager.js: Realtime generator decommissioned');
} else {
  console.warn('biometric-manager.js: Target 1 not matched');
}

// Replace scanUnmappedPunches block
const oldScanBlock = `        // تحقق من عدم وجود طلب مسبق لهذا الـ PIN والجهاز والتاريخ
        const exists = currentRequests.some(r =>
          r && (r.type === 'device_punch_mapping' || r.type === 'تعديل بصمه جهاز البصمه') &&
          String(r.pin) === pin &&
          r.deviceSerial === sn &&
          r.date === punchDate
        );
        if (exists) continue;

        // Auto-Heuristic
        const branchEmployees = employees.filter(e =>
          e && (
            String(e.branchId) === String(branchId) ||
            (Array.isArray(e.branches) && e.branches.some(b => String(b) === String(branchId))) ||
            e.isFloating ||
            String(e.branchId) === 'floating' ||
            String(e.branchId) === 'all'
          )
        );

        let candidateEmp = null;
        let candidateConfidence = 'low';
        let candidateReason = 'لا يوجد موظف متطابق تلقائياً في الفرع';
        let candidateAction = 'check_out';

        // 1. هل الموظف نشط حالياً بالفرع بدون انصراف؟ (أعلى ثقة)
        const activeCand = branchEmployees.find(e => {
          const keys = [e.id, String(e.id), e.code ? String(e.code) : null].filter(Boolean);
          return keys.some(k => currentActiveShifts[k]);
        });

        if (activeCand) {
          const actKey = [activeCand.id, String(activeCand.id), activeCand.code ? String(activeCand.code) : null].find(k => currentActiveShifts[k]);
          const actShift = currentActiveShifts[actKey];
          candidateEmp = activeCand;
          candidateConfidence = 'high';
          candidateReason = \`الموظف لديه وردية عمل نشطة حالياً في نفس الفرع بدأت الساعة \${actShift?.timeIn || '—'} بدون تسجيل انصراف\`;
          candidateAction = 'check_out';
        } else {
          // 2. فحص كود الموظف
          const codeCand = branchEmployees.find(e => String(e.code) === pin || String(e.code).endsWith(pin));
          if (codeCand) {
            candidateEmp = codeCand;
            candidateConfidence = 'high';
            candidateReason = \`تطابق رقم PIN الماكينة (\${pin}) مع كود الموظف (\${codeCand.code})\`;
            candidateAction = 'check_in';
          }
        }

        const newReq = {
          id: \`req_dev_punch_\${sn}_\${pin}_\${pDate.getTime()}_\${Math.random().toString(36).slice(2, 6)}\`,
          type: 'device_punch_mapping',
          title: 'تعديل بصمه جهاز البصمه',
          subTitle: \`بصمة جهاز غير معرفة: PIN \${pin} - جهاز \${row.device_name || sn}\`,
          employeeId: candidateEmp?.id || null,
          employeeName: candidateEmp?.name || 'موظف غير محدد (كشف ذكي)',
          employeeCode: candidateEmp?.code || null,
          branchId: branchId || null,
          branchName: branchName,
          deviceSerial: sn,
          deviceName: row.device_name || sn,
          pin: pin,
          punchTime: \`\${punchDate} \${punchTime}\`,
          date: punchDate,
          time: punchTime,
          verifyType: row.verify_type || 'FINGERPRINT',
          candidateEmployee: candidateEmp ? {
            id: candidateEmp.id,
            name: candidateEmp.name,
            code: candidateEmp.code,
            branchId: candidateEmp.branchId,
            confidence: candidateConfidence,
            reason: candidateReason,
            suggestedAction: candidateAction
          } : null,
          status: 'pending',
          createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        currentRequests.unshift(newReq);
        stateChanged = true;
        createdCount++;`;

const newScanBlock = `        // تم إيقاف توليد طلبات تعديل بصمة جهاز البصمة (الكشف الذكي) نهائياً
        continue;`;

if (normBio.includes(normalize(oldScanBlock))) {
  normBio = normBio.replace(normalize(oldScanBlock), normalize(newScanBlock));
  console.log('biometric-manager.js: scanUnmappedPunches generator decommissioned');
} else {
  console.warn('biometric-manager.js: Target 2 not matched');
}

fs.writeFileSync('server/biometric-manager.js', normBio, 'utf8');

// -------------------------------------------------------------
// 2. src/hooks/useRealtimeSync.js
// -------------------------------------------------------------
let syncCode = fs.readFileSync('src/hooks/useRealtimeSync.js', 'utf8');
let normSync = normalize(syncCode);

// A) Throttle polling interval from 3500 to 15000
const oldPollingLine = 'let delay = customDelay !== null ? customDelay : (isSocketLive ? 45000 : (isVisible ? 3500 : 25000));';
const newPollingLine = 'let delay = customDelay !== null ? customDelay : (isSocketLive ? 45000 : (isVisible ? 15000 : 30000));';
if (normSync.includes(oldPollingLine)) {
  normSync = normSync.replace(oldPollingLine, newPollingLine);
  console.log('useRealtimeSync.js: Polling throttled to 15000ms');
}

// B) Optimize preserveRecentEntities with index map
const oldPreserveBlock = `        const remoteMap = new Map((remoteList || []).map(r => [String(r?.[idField] || ''), r]));
        const res = [...(remoteList || [])];

        const TERMINAL_STATUSES = new Set(['approved', 'rejected', 'paid', 'partial', 'cancelled', 'completed', 'waived']);

        for (const loc of recents) {
          const locId = String(loc?.[idField] || '');
          if (!locId || allDeletedIds.has(locId)) continue;
          if (!remoteMap.has(locId)) {
            res.unshift(loc);
          } else {
            const rem = remoteMap.get(locId);
            const remTime = new Date(rem?.updatedAt || rem?.approvedAt || rem?.rejectedAt || rem?.branchApprovedAt || rem?.branchRejectedAt || rem?.decided_at || rem?.createdAt || rem?.editedAt || 0).getTime();
            const locTime = new Date(loc?.updatedAt || loc?.approvedAt || loc?.rejectedAt || loc?.branchApprovedAt || loc?.branchRejectedAt || loc?.decided_at || loc?.createdAt || loc?.editedAt || 0).getTime();

            // 🛡️ حصانة القرارات الباتة (Terminal Status Immunity):
            // القرار المحلي المعتمد أو المرفوض يحظى بحصانة قطعية من الارتداد لحالة معلقة بسبب كاش سحابي متأخر
            const isLocTerminal = TERMINAL_STATUSES.has(String(loc.status || '').toLowerCase()) || loc.adminApproved === true;
            const isRemTerminal = TERMINAL_STATUSES.has(String(rem.status || '').toLowerCase()) || rem.adminApproved === true;

            const hasLocBranch = Boolean(loc.branchApproved || loc.branchRejected || loc.branchDecision === 'approved' || loc.branchDecision === 'rejected');
            const hasRemBranch = Boolean(rem.branchApproved || rem.branchRejected || rem.branchDecision === 'approved' || rem.branchDecision === 'rejected');

            const shouldLocalWin = (isLocTerminal && !isRemTerminal) ||
              (hasLocBranch && !hasRemBranch && !isRemTerminal) ||
              (locTime > remTime);
            if (shouldLocalWin) {
              const idx = res.findIndex(r => String(r?.[idField] || '') === locId);
              if (idx >= 0) res[idx] = loc;
            }
          }
        }
        return res;`;

const newPreserveBlock = `        const remoteMap = new Map((remoteList || []).map(r => [String(r?.[idField] || ''), r]));
        const res = [...(remoteList || [])];
        const resIndexMap = new Map(res.map((r, i) => [String(r?.[idField] || ''), i]));

        const TERMINAL_STATUSES = new Set(['approved', 'rejected', 'paid', 'partial', 'cancelled', 'completed', 'waived']);

        for (const loc of recents) {
          const locId = String(loc?.[idField] || '');
          if (!locId || allDeletedIds.has(locId)) continue;
          if (!remoteMap.has(locId)) {
            res.unshift(loc);
          } else {
            const rem = remoteMap.get(locId);
            const remTime = new Date(rem?.updatedAt || rem?.approvedAt || rem?.rejectedAt || rem?.branchApprovedAt || rem?.branchRejectedAt || rem?.decided_at || rem?.createdAt || rem?.editedAt || 0).getTime();
            const locTime = new Date(loc?.updatedAt || loc?.approvedAt || loc?.rejectedAt || loc?.branchApprovedAt || loc?.branchRejectedAt || loc?.decided_at || loc?.createdAt || loc?.editedAt || 0).getTime();

            // 🛡️ حصانة القرارات الباتة (Terminal Status Immunity):
            // القرار المحلي المعتمد أو المرفوض يحظى بحصانة قطعية من الارتداد لحالة معلقة بسبب كاش سحابي متأخر
            const isLocTerminal = TERMINAL_STATUSES.has(String(loc.status || '').toLowerCase()) || loc.adminApproved === true;
            const isRemTerminal = TERMINAL_STATUSES.has(String(rem.status || '').toLowerCase()) || rem.adminApproved === true;

            const hasLocBranch = Boolean(loc.branchApproved || loc.branchRejected || loc.branchDecision === 'approved' || loc.branchDecision === 'rejected');
            const hasRemBranch = Boolean(rem.branchApproved || rem.branchRejected || rem.branchDecision === 'approved' || rem.branchDecision === 'rejected');

            const shouldLocalWin = (isLocTerminal && !isRemTerminal) ||
              (hasLocBranch && !hasRemBranch && !isRemTerminal) ||
              (locTime > remTime);
            if (shouldLocalWin) {
              const idx = resIndexMap.get(locId);
              if (idx !== undefined && idx >= 0) res[idx] = loc;
            }
          }
        }
        return res;`;

if (normSync.includes(normalize(oldPreserveBlock))) {
  normSync = normSync.replace(normalize(oldPreserveBlock), normalize(newPreserveBlock));
  console.log('useRealtimeSync.js: preserveRecentEntities optimized to O(1) index map');
}

fs.writeFileSync('src/hooks/useRealtimeSync.js', normSync, 'utf8');

// -------------------------------------------------------------
// 3. src/components/requests/RequestsModule.jsx
// -------------------------------------------------------------
let reqCode = fs.readFileSync('src/components/requests/RequestsModule.jsx', 'utf8');
let normReq = normalize(reqCode);

// Add currentPage and PAGE_SIZE state
const searchTarget = `  const [searchQuery, setSearchQuery] = useState('');`;
const replacementState = `  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 50;

  useEffect(() => {
    setCurrentPage(1);
  }, [inboxTab, filterType, filterStatus, filterEmp, filterBranch, searchQuery]);`;

if (normReq.includes(searchTarget) && !normReq.includes('const [currentPage, setCurrentPage]')) {
  normReq = normReq.replace(searchTarget, replacementState);
  console.log('RequestsModule.jsx: Added currentPage and PAGE_SIZE state');
}

// Exclude device_punch_mapping in filteredRequests
const filterTarget = `  const filteredRequests = useMemo(() => {
    return requests.filter((r) => {
      if (!r) return false;`;

const filterReplacement = `  const filteredRequests = useMemo(() => {
    return requests.filter((r) => {
      if (!r) return false;
      // استبعاد طلبات تعديل بصمة جهاز البصمة (الكشف الذكي) نهائياً
      if (r.type === 'device_punch_mapping' || r.type === 'تعديل بصمه جهاز البصمه' || r.type === 'تعديل بصمة جهاز البصمة' || (r.id && String(r.id).startsWith('req_dev_punch_'))) {
        return false;
      }`;

if (normReq.includes(filterTarget)) {
  normReq = normReq.replace(filterTarget, filterReplacement);
  console.log('RequestsModule.jsx: Excluded device_punch_mapping in filteredRequests');
}

// Calculate paginatedRequests
const memoEndTarget = `  }, [requests, filterType, filterEmp, filterBranch, searchQuery, state.employees, filterDate, filterMode, customFrom, customTo, filterFn]);`;
const memoEndReplacement = `  }, [requests, filterType, filterEmp, filterBranch, searchQuery, state.employees, filterDate, filterMode, customFrom, customTo, filterFn]);

  const totalPages = Math.max(1, Math.ceil(filteredRequests.length / PAGE_SIZE));
  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);
  const paginatedRequests = useMemo(() => {
    const start = (safeCurrentPage - 1) * PAGE_SIZE;
    return filteredRequests.slice(start, start + PAGE_SIZE);
  }, [filteredRequests, safeCurrentPage, PAGE_SIZE]);`;

if (normReq.includes(memoEndTarget) && !normReq.includes('paginatedRequests = useMemo')) {
  normReq = normReq.replace(memoEndTarget, memoEndReplacement);
  console.log('RequestsModule.jsx: Added paginatedRequests calculation');
}

// Map paginatedRequests instead of filteredRequests
normReq = normReq.replace(
  `{filteredRequests.length === 0 ? (
              <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>لا توجد طلبات تطابق خيارات التصفية.</td></tr>
            ) : (
              filteredRequests.map((req) => {`,
  `{filteredRequests.length === 0 ? (
              <tr><td colSpan="7" style={{ textAlign: 'center', color: 'var(--muted)', padding: '24px' }}>لا توجد طلبات تطابق خيارات التصفية.</td></tr>
            ) : (
              paginatedRequests.map((req) => {`
);

// Add pagination bar below table
const tableCloseTarget = `          </tbody>
        </table>
      </div>`;

const tableCloseReplacement = `          </tbody>
        </table>
      </div>

      {/* ── شريط التنقل بين الصفحات لمنع تجمد الواجهة (Pagination Bar) ── */}
      {filteredRequests.length > PAGE_SIZE && (
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '12px 18px',
          background: 'var(--surface, #ffffff)',
          borderTop: '1px solid var(--border, #e2e8f0)',
          borderRadius: '0 0 12px 12px',
          flexWrap: 'wrap',
          gap: '12px',
          marginTop: '4px'
        }}>
          <div style={{ fontSize: '13px', color: 'var(--text-secondary, #64748b)', fontWeight: 600 }}>
            عرض {((safeCurrentPage - 1) * PAGE_SIZE) + 1} إلى {Math.min(safeCurrentPage * PAGE_SIZE, filteredRequests.length)} من إجمالي {filteredRequests.length} طلب
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={safeCurrentPage <= 1}
              onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
              style={{ padding: '6px 14px', fontSize: '13px', fontWeight: 700, cursor: safeCurrentPage <= 1 ? 'not-allowed' : 'pointer' }}
            >
              ◀ السابق
            </button>
            <span style={{ fontSize: '13px', fontWeight: 800, color: 'var(--text, #0f172a)', padding: '0 8px' }}>
              صفحة {safeCurrentPage} من {totalPages}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={safeCurrentPage >= totalPages}
              onClick={() => setCurrentPage(prev => Math.min(totalPages, prev + 1))}
              style={{ padding: '6px 14px', fontSize: '13px', fontWeight: 700, cursor: safeCurrentPage >= totalPages ? 'not-allowed' : 'pointer' }}
            >
              التالي ▶
            </button>
          </div>
        </div>
      )}`;

if (normReq.includes(tableCloseTarget) && !normReq.includes('شريط التنقل بين الصفحات')) {
  normReq = normReq.replace(tableCloseTarget, tableCloseReplacement);
  console.log('RequestsModule.jsx: Added Pagination Bar component');
}

// Remove option for device_punch_mapping in filterType dropdown
const oldOption = `<option value="device_punch_mapping">📟 تعديل بصمه جهاز البصمه (كشف ذكي)</option>`;
if (normReq.includes(oldOption)) {
  normReq = normReq.replace(oldOption, '');
  console.log('RequestsModule.jsx: Removed device_punch_mapping option');
}

fs.writeFileSync('src/components/requests/RequestsModule.jsx', normReq, 'utf8');
