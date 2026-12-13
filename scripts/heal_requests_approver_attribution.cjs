/**
 * heal_requests_approver_attribution.cjs
 *
 * Scans all requests across pharmacy-tracker-data in MySQL/MariaDB & PostgreSQL on VPS,
 * dynamically resolves real branch managers for branch-level approvals,
 * and attributes higher management approvals to the authorized Top Management employee
 * or to Dr. Saif Mokarab (General Manager & Owner).
 */

const { Client } = require('pg');
const mysql = require('mysql2/promise');

const VPS_HOST = '169.58.214.20';

function formatArabicDateTime(dateVal) {
  if (!dateVal) return '—';
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  return d.toLocaleString('ar-EG-u-nu-latn', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
}

function resolveBranchManager(branchId, branches = [], employees = []) {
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

function resolveHigherManagementActor(req, employees = [], orgSettings = {}) {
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

async function healDataSlice(data) {
  if (!data || typeof data !== 'object') return false;

  const branches = data.branches || [];
  const employees = data.employees || [];
  const orgSettings = data.orgSettings || {};

  let modifiedCount = 0;

  const processReqList = (arrName) => {
    if (!Array.isArray(data[arrName])) return;
    data[arrName] = data[arrName].map((req) => {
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
        const currentName = isRejected ? updated.rejectedBy : updated.approvedBy;
        const resolvedActor = resolveHigherManagementActor(updated, employees, orgSettings);

        if (isRejected) {
          if (!updated.rejectedBy || updated.rejectedBy === 'الإدارة' || updated.rejectedBy === 'admin') {
            updated.rejectedBy = resolvedActor.name;
            updated.rejectorRole = resolvedActor.role;
            if (resolvedActor.id) updated.rejectorId = resolvedActor.id;
            changed = true;
          }
        } else {
          if (!updated.approvedBy || updated.approvedBy === 'الإدارة' || updated.approvedBy === 'admin') {
            updated.approvedBy = resolvedActor.name;
            updated.approverRole = resolvedActor.role;
            if (resolvedActor.id) updated.approverId = resolvedActor.id;
            changed = true;
          }
        }
      }

      if (changed) modifiedCount++;
      return updated;
    });
  };

  processReqList('requests');
  processReqList('leaveRequests');
  processReqList('loans');
  processReqList('shiftSwaps');

  console.log(`Healed ${modifiedCount} request items in payload.`);
  return modifiedCount > 0;
}

module.exports = {
  healDataSlice,
  resolveBranchManager,
  resolveHigherManagementActor
};

if (require.main === module) {
  (async () => {
    console.log('Connecting to remote PostgreSQL database on VPS:', VPS_HOST);
    const pgClient = new Client({
      host: VPS_HOST,
      port: 5432,
      database: 'postgres',
      user: 'postgres',
      password: process.env.PGPASSWORD || 'postgres',
      connectionTimeoutMillis: 5000
    });

    try {
      await pgClient.connect();
      console.log('Connected to VPS PostgreSQL successfully.');

      const res = await pgClient.query("SELECT key, value, version FROM app_settings WHERE key = 'pharmacy-tracker-data'");
      if (res.rows.length === 0) {
        console.error('No pharmacy-tracker-data found in app_settings table.');
      } else {
        const row = res.rows[0];
        let data = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
        const didModify = await healDataSlice(data);
        if (didModify) {
          const newVer = (parseInt(row.version, 10) || 1) + 1;
          await pgClient.query(
            "UPDATE app_settings SET value = $1::jsonb, version = $2, updated_at = NOW() WHERE key = 'pharmacy-tracker-data'",
            [JSON.stringify(data), newVer]
          );
          console.log(`Successfully updated app_settings pharmacy-tracker-data to version ${newVer}!`);
        } else {
          console.log('No modifications needed for pharmacy-tracker-data.');
        }
      }
      await pgClient.end();
    } catch (err) {
      console.warn('PostgreSQL direct connection note:', err.message);
    }
  })();
}
