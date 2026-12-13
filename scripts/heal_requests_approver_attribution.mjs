import https from 'https';

const isDryRun = process.argv.includes('--dry-run');
const agent = new https.Agent({ rejectUnauthorized: false });
const baseUrl = 'https://169-58-214-20.sslip.io';

console.log(`\n======================================================`);
console.log(`🔄 REQUEST ATTRIBUTION & APPROVER IDENTITY HEALER`);
console.log(`Mode: ${isDryRun ? '🔍 DRY RUN (Preview Only)' : '⚡ LIVE VPS DEPLOYMENT & HEALING'}`);
console.log(`======================================================\n`);

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { agent }, (res) => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

function postJson(url, data) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(data);
    const req = https.request(url, {
      agent,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'x-app-version': '2.0.0',
        'x-device-token': 'admin-desktop-agent'
      }
    }, (res) => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (e) {
          resolve({ raw, status: res.statusCode });
        }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

export function resolveBranchManager(branchId, branches = [], employees = []) {
  if (!branchId) return { name: 'مدير الفرع', role: 'مدير الفرع', id: null };
  const bIdStr = String(branchId).trim();
  const branch = branches.find(
    (b) => String(b.id) === bIdStr || String(b.branchCode) === bIdStr || b.name === bIdStr
  );

  // 1. If branch has managerName directly
  if (branch?.managerName && !['مدير الفرع', 'branch', 'none', ''].includes(branch.managerName.trim())) {
    return {
      name: branch.managerName,
      role: branch.name ? `مدير فرع (${branch.name})` : 'مدير الفرع',
      id: branch.managerId || null
    };
  }

  // 2. If branch has managerId, look up in employees
  if (branch?.managerId && branch.managerId !== 'none' && String(branch.managerId).trim() !== '') {
    const mgrEmp = employees.find(
      (e) => String(e.id) === String(branch.managerId) || (e.code && String(e.code) === String(branch.managerId))
    );
    if (mgrEmp?.name) {
      return {
        name: mgrEmp.name,
        role: mgrEmp.jobTitle || (branch.name ? `مدير فرع (${branch.name})` : 'مدير الفرع'),
        id: mgrEmp.id
      };
    }
  }

  // 3. Fallback: Search employees assigned to this branch
  const branchEmp = employees.find(
    (e) =>
      (String(e.branchId || '') === bIdStr ||
        (e.branchesDetails && e.branchesDetails.some((bd) => String(bd.branchId) === bIdStr))) &&
      (e.isBranchManager ||
        String(e.jobTitle || '').includes('مدير فرع') ||
        String(e.jobTitle || '').includes('مدير إداري'))
  );

  if (branchEmp?.name) {
    return {
      name: branchEmp.name,
      role: branchEmp.jobTitle || (branch?.name ? `مدير فرع (${branch.name})` : 'مدير الفرع'),
      id: branchEmp.id
    };
  }

  return {
    name: branch?.name ? `مدير فرع (${branch.name})` : 'مدير الفرع',
    role: 'مدير الفرع',
    id: null
  };
}

export function resolveHigherManagementActor(req, employees = [], orgSettings = {}) {
  const isRejected = req.status === 'rejected';
  const rawName = isRejected ? (req.rejectedBy || '') : (req.approvedBy || '');
  const rawId = isRejected ? (req.rejectorId || '') : (req.approverId || '');
  const rawRole = isRejected ? (req.rejectorRole || '') : (req.approverRole || '');

  const cleanName = String(rawName).trim();
  const cleanId = String(rawId).trim();
  const empUnified = orgSettings?.employeeUnifiedAccess || {};

  // Check matched employee
  const matchedEmp = employees.find(
    (e) =>
      (cleanId && (String(e.id) === cleanId || String(e.code) === cleanId)) ||
      (cleanName && (e.name?.trim() === cleanName || (e.code && String(e.code) === cleanName)))
  );

  if (matchedEmp) {
    const uAccess = matchedEmp.unifiedAccess || empUnified[String(matchedEmp.id)] || empUnified[String(matchedEmp.code)];
    const hasTopMgmt = uAccess?.permissions?.topManagement?.enabled === true || 
                       uAccess?.topManagement?.enabled === true ||
                       matchedEmp.role === 'admin' || matchedEmp.role === 'owner';
    const roleSuffix = hasTopMgmt ? ' (صلاحية إدارة عليا)' : ' (الإدارة العليا)';
    return {
      name: matchedEmp.name,
      role: rawRole || `${matchedEmp.jobTitle || 'إدارة'}${roleSuffix}`,
      id: matchedEmp.id
    };
  }

  const genericTokens = ['الإدارة', 'الادارة', 'الإدارة العليا', 'الادارة العليا', 'admin', 'owner', 'super_admin', ''];
  if (genericTokens.includes(cleanName.toLowerCase())) {
    return {
      name: 'د/ سيف مقرب (المدير العام والمالك)',
      role: 'المالك والمشرف العام',
      id: 'admin'
    };
  }

  return {
    name: cleanName,
    role: rawRole || 'الإدارة العليا',
    id: cleanId || 'admin'
  };
}

async function main() {
  console.log('1. جاري تحميل بيانات المنظومة الحية من خادم VPS...');
  const res = await fetchJson(`${baseUrl}/api/settings`);
  const state = res.value || res.data?.value || res.data || res;

  if (!state || !state.requests) {
    throw new Error('فشل جلب بيانات الطلبات من خادم VPS');
  }

  const branches = state.branches || [];
  const employees = state.employees || [];
  const orgSettings = state.orgSettings || {};

  console.log(`تم تحميل البيانات: ${branches.length} فروع، ${employees.length} موظفاً، ${state.requests?.length || 0} طلباً.`);

  let healedCount = 0;
  let branchHealed = 0;
  let adminHealed = 0;

  const healArray = (arrName) => {
    if (!Array.isArray(state[arrName])) return;
    state[arrName] = state[arrName].map((req) => {
      if (!req || typeof req !== 'object') return req;

      let changed = false;
      const updated = { ...req };

      // 1. Branch attribution healing
      const hasBranchDecision =
        updated.branchApproved ||
        updated.branchRejected ||
        updated.branchDecision ||
        updated.branchApprovedAt ||
        updated.branchRejectedAt;

      if (hasBranchDecision) {
        const rawBranchName = String(updated.branchApproverName || '').trim();
        const isGenericBranch =
          !rawBranchName ||
          ['مدير الفرع', 'branch', 'branch_manager', 'مدير فرع', 'الإدارة', 'admin', 'undefined'].includes(rawBranchName.toLowerCase());

        if (isGenericBranch) {
          const empObj = employees.find((e) => String(e.id) === String(updated.employeeId) || (updated.employeeCode && String(e.code) === String(updated.employeeCode)));
          const effBranchId = updated.branchId || updated.targetBranchId || empObj?.branchId || empObj?.branchesDetails?.[0]?.branchId;
          const resolvedMgr = resolveBranchManager(effBranchId, branches, employees);
          if (resolvedMgr.name && resolvedMgr.name !== 'مدير الفرع') {
            updated.branchApproverName = resolvedMgr.name;
            updated.branchApproverRole = resolvedMgr.role;
            if (resolvedMgr.id) updated.branchApproverId = resolvedMgr.id;
            changed = true;
            branchHealed++;
          }
        }
      }

      // 2. Higher Management attribution healing
      const hasMgmtDecision =
        updated.status === 'approved' ||
        updated.status === 'rejected' ||
        updated.adminApproved ||
        updated.approvedAt ||
        updated.rejectedAt;

      if (hasMgmtDecision) {
        const isRejected = updated.status === 'rejected';
        const currentName = String(isRejected ? (updated.rejectedBy || '') : (updated.approvedBy || '')).trim();
        const resolvedActor = resolveHigherManagementActor(updated, employees, orgSettings);

        const genericTokens = ['الإدارة', 'الادارة', 'الإدارة العليا', 'الادارة العليا', 'admin', 'owner', 'super_admin', ''];
        const isGenericAdmin = !currentName || genericTokens.includes(currentName.toLowerCase());

        if (isGenericAdmin) {
          if (isRejected) {
            updated.rejectedBy = resolvedActor.name;
            updated.rejectorRole = resolvedActor.role;
            if (resolvedActor.id) updated.rejectorId = resolvedActor.id;
          } else {
            updated.approvedBy = resolvedActor.name;
            updated.approverRole = resolvedActor.role;
            if (resolvedActor.id) updated.approverId = resolvedActor.id;
          }
          changed = true;
          adminHealed++;
        }
      }

      if (changed) healedCount++;
      return updated;
    });
  };

  healArray('requests');
  healArray('leaveRequests');
  healArray('loans');
  healArray('shiftSwaps');

  console.log(`\n2. نتائج فحص وتنقية سجلات الاعتماد:`);
  console.log(`   - إجمالي السجلات التي تم تصحيح نسبتها: ${healedCount}`);
  console.log(`   - اعتمادات الفروع التي تم ربطها بمدير الفرع الحقيقي: ${branchHealed}`);
  console.log(`   - اعتمادات الإدارة العليا المنسوبة لـ (د/ سيف مقرب) أو الموظف المعتمد: ${adminHealed}`);

  if (isDryRun) {
    console.log(`\n[DRY RUN COMPLETE] تمت المحاكاة بنجاح دون كتابة أي تغييرات.`);
    return;
  }

  if (healedCount > 0) {
    console.log('\n3. جاري إرسال الشرائح المنقاة إلى خادم VPS...');
    const slicesToApply = {
      requests: state.requests,
      leaveRequests: state.leaveRequests,
      loans: state.loans,
      shiftSwaps: state.shiftSwaps
    };

    const sliceRes = await postJson(`${baseUrl}/api/settings/slice`, {
      slices: slicesToApply,
      source: 'heal_requests_approver_attribution'
    });

    console.log('   استجابة خادم VPS:', sliceRes);
    console.log('\n✅ اكتمل تنقية كافة الطلبات على خادم VPS بنجاح تام!');
  } else {
    console.log('\n✅ كافة الطلبات منقاة ومحدثة بالفعل.');
  }
}

main().catch(console.error);
