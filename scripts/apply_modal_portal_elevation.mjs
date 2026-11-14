import fs from 'fs';

// 1. ConfirmDialogModal.jsx
let confirmCode = fs.readFileSync('src/components/common/ConfirmDialogModal.jsx', 'utf8');
if (!confirmCode.includes("import { createPortal } from 'react-dom';")) {
  confirmCode = confirmCode.replace(
    /import React, \{ useEffect \} from 'react';/,
    "import React, { useEffect } from 'react';\nimport { createPortal } from 'react-dom';"
  );
}

confirmCode = confirmCode.replace(
  /return \(\s*<div\s+style=\{\{/m,
  'const modalMarkup = (\n    <div\n      className="supreme-confirm-modal modal-backdrop"\n      style={{'
);

confirmCode = confirmCode.replace(/zIndex:\s*999999,/, 'zIndex: 10000005,');

if (!confirmCode.includes('createPortal(modalMarkup')) {
  confirmCode = confirmCode.replace(
    /\s*<\/div>\s*<\/div>\s*\);\s*\}\s*$/m,
    '\n      </div>\n    </div>\n  );\n\n  if (typeof document !== \'undefined\' && document.body) {\n    return createPortal(modalMarkup, document.body);\n  }\n  return modalMarkup;\n}'
  );
}
fs.writeFileSync('src/components/common/ConfirmDialogModal.jsx', confirmCode, 'utf8');
console.log('ConfirmDialogModal updated. Portal present:', confirmCode.includes('createPortal(modalMarkup'));

// 2. OwnerOverrideModal.jsx
let ownerCode = fs.readFileSync('src/components/common/OwnerOverrideModal.jsx', 'utf8');
if (!ownerCode.includes("import { createPortal } from 'react-dom';")) {
  ownerCode = ownerCode.replace(
    /import React, \{ useState, useEffect \} from 'react';/,
    "import React, { useState, useEffect } from 'react';\nimport { createPortal } from 'react-dom';"
  );
}

ownerCode = ownerCode.replace(
  /return \(\s*<div\s+className="modal-backdrop central-modal-backdrop"\s+style=\{\{\s*zIndex:\s*2500,/m,
  'const modalMarkup = (\n    <div\n      className="modal-backdrop central-modal-backdrop supreme-override-modal"\n      style={{\n        zIndex: 10000005,'
);

if (!ownerCode.includes('createPortal(modalMarkup')) {
  ownerCode = ownerCode.replace(
    /\s*<\/div>\s*<\/div>\s*\);\s*\}\s*$/m,
    '\n      </div>\n    </div>\n  );\n\n  if (typeof document !== \'undefined\' && document.body) {\n    return createPortal(modalMarkup, document.body);\n  }\n  return modalMarkup;\n}'
  );
}
fs.writeFileSync('src/components/common/OwnerOverrideModal.jsx', ownerCode, 'utf8');
console.log('OwnerOverrideModal updated. Portal present:', ownerCode.includes('createPortal(modalMarkup'));

// 3. AttendancePunchesModal.jsx
let punchesCode = fs.readFileSync('src/components/attendance/AttendancePunchesModal.jsx', 'utf8');

// Update handleApproveAllPendingOvertime to chain showConfirm smoothly with executeWithOwnerGuard
const oldApproveBlock = `    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveOvertime',
        actionTitle: \`اعتماد كافة الساعات الإضافية المعلقة للموظف (\${employee.name})\`,
        actionDetails: \`إجمالي الساعات المعلقة: \${totalPendingOtHours.toFixed(2)} س لعدد \${pendingPunches.length} وردية\`,
        onExecute: performApproveAll
      });
    } else {
      const isConfirmed = await showConfirm({
        title: 'اعتماد كافة الساعات الإضافية المعلقة',
        message: \`هل تريد اعتماد جميع الساعات الإضافية المعلقة (\${totalPendingOtHours.toFixed(2)} ساعة) لـ \${pendingPunches.length} وردية للموظف (\${employee.name}) وتثبيتها في كشف الرواتب؟\`,
        confirmText: 'تأكيد واعتماد الكل',
        cancelText: 'إلغاء',
        type: 'success',
        icon: '⭐'
      });
      if (isConfirmed) {
        await performApproveAll();
      }
    }`;

const newApproveBlock = `    const proceedWithApproval = async () => {
      if (showConfirm) {
        const isConfirmed = await showConfirm({
          title: 'اعتماد كافة الساعات الإضافية المعلقة',
          message: \`هل تريد اعتماد جميع الساعات الإضافية المعلقة (\${totalPendingOtHours.toFixed(2)} ساعة) لـ \${pendingPunches.length} وردية للموظف (\${employee.name}) وتثبيتها في كشف الرواتب؟\`,
          confirmText: 'تأكيد واعتماد الكل',
          cancelText: 'إلغاء',
          type: 'success',
          icon: '⭐'
        });
        if (!isConfirmed) return;
      }
      await performApproveAll();
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveOvertime',
        actionTitle: \`اعتماد كافة الساعات الإضافية المعلقة للموظف (\${employee.name})\`,
        actionDetails: \`إجمالي الساعات المعلقة: \${totalPendingOtHours.toFixed(2)} س لعدد \${pendingPunches.length} وردية\`,
        onExecute: proceedWithApproval
      });
    } else {
      await proceedWithApproval();
    }`;

const oldRejectBlock = `    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveOvertime',
        actionTitle: \`رفض كافة الساعات الإضافية للموظف (\${employee.name})\`,
        actionDetails: \`إجمالي الساعات المعلقة المراد رفضها: \${totalPendingOtHours.toFixed(2)} س\`,
        onExecute: performRejectAll
      });
    } else {
      const isConfirmed = await showConfirm({
        title: 'رفض كافة الساعات الإضافية المعلقة',
        message: \`هل تريد رفض جميع الساعات الإضافية المعلقة (\${totalPendingOtHours.toFixed(2)} ساعة) لـ \${pendingPunches.length} وردية للموظف (\${employee.name}) واستبعادها من الحساب المالي؟\`,
        confirmText: 'تأكيد ورفض الكل',
        cancelText: 'إلغاء',
        type: 'danger',
        icon: '🚫'
      });
      if (isConfirmed) {
        await performRejectAll();
      }
    }`;

const newRejectBlock = `    const proceedWithRejection = async () => {
      if (showConfirm) {
        const isConfirmed = await showConfirm({
          title: 'رفض كافة الساعات الإضافية المعلقة',
          message: \`هل تريد رفض جميع الساعات الإضافية المعلقة (\${totalPendingOtHours.toFixed(2)} ساعة) لـ \${pendingPunches.length} وردية للموظف (\${employee.name}) واستبعادها من الحساب المالي؟\`,
          confirmText: 'تأكيد ورفض الكل',
          cancelText: 'إلغاء',
          type: 'danger',
          icon: '🚫'
        });
        if (!isConfirmed) return;
      }
      await performRejectAll();
    };

    if (executeWithOwnerGuard) {
      executeWithOwnerGuard({
        lockKey: 'lockApproveOvertime',
        actionTitle: \`رفض كافة الساعات الإضافية للموظف (\${employee.name})\`,
        actionDetails: \`إجمالي الساعات المعلقة المراد رفضها: \${totalPendingOtHours.toFixed(2)} س\`,
        onExecute: proceedWithRejection
      });
    } else {
      await proceedWithRejection();
    }`;

// normalize CRLF / LF for replacement
const normalize = (str) => str.replace(/\r\n/g, '\n');
let normPunches = normalize(punchesCode);
if (normPunches.includes(normalize(oldApproveBlock))) {
  normPunches = normPunches.replace(normalize(oldApproveBlock), normalize(newApproveBlock));
  console.log('AttendancePunchesModal approve block chained successfully');
} else {
  console.log('Approve block target not found');
}

if (normPunches.includes(normalize(oldRejectBlock))) {
  normPunches = normPunches.replace(normalize(oldRejectBlock), normalize(newRejectBlock));
  console.log('AttendancePunchesModal reject block chained successfully');
} else {
  console.log('Reject block target not found');
}

fs.writeFileSync('src/components/attendance/AttendancePunchesModal.jsx', normPunches, 'utf8');
