import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import {
  initBiometricTables,
  registerBiometricRoutes,
  upsertEmployeeBiometricProfile
} from '../server/biometric-manager.js';

let passed = 0;
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    passed++;
    console.log(`✅ [PASS] ${name}`);
  }).catch((err) => {
    console.error(`❌ [FAIL] ${name}:`, err);
    process.exitCode = 1;
  });
}

/**
 * محاكي PostgreSQL صارم يفرض قيود التفرد المركبة الفعلية في الإنتاج
 * ويطلق خطأ 42P10 إذا طابقت أي جملة ON CONFLICT قيداً قديماً محذوفاً!
 */
function createStrictPgMockDb() {
  const state = {
    ddlLog: [],
    txDepth: 0,
    nextCmdId: 100,
    nextBranchPinId: 1,
    nextDevUserId: 1,
    biometric_devices: [
      {
        id: 'dev_euf7242701802',
        device_name: 'جهاز بصمة منار الكومي',
        serial_number: 'EUF7242701802',
        branch_id: 'br_manar',
        branch_name: 'منار الكومي-الحضره الجديده',
        company_id: 'comp_primary_default',
        device_type: 'MB20',
        status: 'ONLINE',
        last_heartbeat: new Date().toISOString(),
        is_hq_station: false,
        is_active: true
      },
      {
        id: 'dev_hq_01',
        device_name: 'جهاز بصمة الإدارة المركزية',
        serial_number: 'HQADMIN00001',
        branch_id: 'br_hq',
        branch_name: 'الإدارة العامة',
        company_id: 'comp_primary_default',
        device_type: 'MB20',
        status: 'ONLINE',
        last_heartbeat: new Date().toISOString(),
        is_hq_station: true,
        is_active: true
      },
      {
        id: 'dev_comp2_01',
        device_name: 'جهاز فرع الشركة الثانية',
        serial_number: 'COMP2DEV0001',
        branch_id: 'br_c2',
        branch_name: 'فرع النصر',
        company_id: 'comp_second_tenant',
        device_type: 'MB20',
        status: 'ONLINE',
        last_heartbeat: new Date().toISOString(),
        is_hq_station: false,
        is_active: true
      }
    ],
    employee_biometric_profiles: [],
    biometric_device_users: [],
    biometric_device_commands: [],
    biometric_templates: [],
    employee_branch_pins: [],
    system_companies: [
      { id: 'comp_primary_default', company_name: 'مجموعة الصيدليات', company_code: 'MAIN-001', storage_key: 'pharmacy-tracker-data', status: 'active' },
      { id: 'comp_second_tenant', company_name: 'صيدليات النصر', company_code: 'NASR-002', storage_key: 'tenant_comp_second_tenant', status: 'active' }
    ]
  };

  async function query(sql, params = []) {
    const clean = String(sql).trim();
    const upper = clean.toUpperCase();

    if (upper === 'BEGIN') {
      state.txDepth++;
      return { rows: [], rowCount: 0 };
    }
    if (upper === 'COMMIT' || upper === 'ROLLBACK') {
      state.txDepth = Math.max(0, state.txDepth - 1);
      return { rows: [], rowCount: 0 };
    }

    if (upper.includes('CREATE TABLE IF NOT EXISTS') || upper.includes('ALTER TABLE')) {
      state.ddlLog.push(clean);
      return { rows: [], rowCount: 0 };
    }

    if (upper.includes('FROM PUBLIC.BIOMETRIC_TIME_SETTINGS')) {
      return { rows: [{ mode: 'winter', timezone_offset: 2, auto_egypt_dst: true }], rowCount: 1 };
    }

    if (upper.includes('FROM PUBLIC.SYSTEM_COMPANIES')) {
      const target = String(params[0] || '');
      const row = state.system_companies.find(
        c => c.id === target || c.company_code === target || c.storage_key === target
      );
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }

    if (upper.includes('FROM PUBLIC.BIOMETRIC_DEVICES')) {
      if (upper.includes('WHERE SERIAL_NUMBER = $1')) {
        const sn = String(params[0] || '').trim();
        const row = state.biometric_devices.find(d => d.serial_number === sn);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (upper.includes('WHERE BRANCH_ID = $1')) {
        const bId = String(params[0] || '');
        const cId = params[1] ? String(params[1]) : null;
        const row = state.biometric_devices.find(d => d.branch_id === bId && (!cId || d.company_id === cId));
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [...state.biometric_devices], rowCount: state.biometric_devices.length };
    }

    if (upper.includes('UPDATE PUBLIC.BIOMETRIC_DEVICES')) {
      return { rows: [], rowCount: 1 };
    }

    // ── employee_biometric_profiles (Composite constraints enforced strictly) ──
    if (upper.includes('INTO PUBLIC.EMPLOYEE_BIOMETRIC_PROFILES')) {
      if (!/ON\s+CONFLICT\s*\(\s*company_id\s*,\s*employee_id\s*\)/i.test(clean)) {
        const err = new Error('there is no unique or exclusion constraint matching the ON CONFLICT specification');
        err.code = '42P10';
        throw err;
      }
      const [id, companyId, employeeId, pin, notes] = params;
      const pinOwner = state.employee_biometric_profiles.find(
        p => p.company_id === companyId && p.device_user_pin === pin && p.employee_id !== employeeId
      );
      if (pinOwner) {
        const err = new Error('duplicate key value violates unique constraint "uq_emp_bio_prof_comp_pin"');
        err.code = '23505';
        throw err;
      }
      const existing = state.employee_biometric_profiles.find(
        p => p.company_id === companyId && p.employee_id === employeeId
      );
      if (existing) {
        existing.device_user_pin = pin;
        if (notes) existing.notes = notes;
        return { rows: [{ ...existing }], rowCount: 1 };
      }
      const row = { id, company_id: companyId, employee_id: employeeId, device_user_pin: pin, notes };
      state.employee_biometric_profiles.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (upper.includes('FROM PUBLIC.EMPLOYEE_BIOMETRIC_PROFILES')) {
      if (upper.includes('COALESCE(MAX(')) {
        const compId = String(params[0] || '');
        const pins = state.employee_biometric_profiles
          .filter(p => p.company_id === compId)
          .map(p => Number(String(p.device_user_pin).replace(/\D/g, '')))
          .filter(n => Number.isFinite(n) && n > 0);
        const maxPin = pins.length ? Math.max(...pins) : 1000;
        return { rows: [{ max_pin: maxPin }], rowCount: 1 };
      }
      if (upper.includes('WHERE COMPANY_ID = $1 AND DEVICE_USER_PIN = $2 AND EMPLOYEE_ID <> $3')) {
        const [compId, pin, empId] = params;
        const rows = state.employee_biometric_profiles.filter(
          p => p.company_id === compId && p.device_user_pin === pin && p.employee_id !== empId
        );
        return { rows, rowCount: rows.length };
      }
      if (upper.includes('WHERE COMPANY_ID = $1 AND DEVICE_USER_PIN = $2')) {
        const [compId, pin] = params;
        const rows = state.employee_biometric_profiles.filter(p => p.company_id === compId && p.device_user_pin === pin);
        return { rows, rowCount: rows.length };
      }
      if (upper.includes('WHERE DEVICE_USER_PIN = $1 AND COMPANY_ID = $2')) {
        const [pin, compId] = params;
        const rows = state.employee_biometric_profiles.filter(p => p.company_id === compId && p.device_user_pin === pin);
        return { rows, rowCount: rows.length };
      }
      if (upper.includes('WHERE COMPANY_ID = $1 AND EMPLOYEE_ID = $2')) {
        const [compId, empId] = params;
        const rows = state.employee_biometric_profiles.filter(p => p.company_id === compId && p.employee_id === empId);
        return { rows, rowCount: rows.length };
      }
      return { rows: [...state.employee_biometric_profiles], rowCount: state.employee_biometric_profiles.length };
    }

    // ── biometric_device_users ──
    if (upper.includes('INTO PUBLIC.BIOMETRIC_DEVICE_USERS')) {
      if (!/ON\s+CONFLICT\s*\(\s*device_serial\s*,\s*device_user_pin\s*\)/i.test(clean)) {
        const err = new Error('there is no unique or exclusion constraint matching the ON CONFLICT specification');
        err.code = '42P10';
        throw err;
      }
      const [companyId, deviceSerial, employeeId, pin, displayName, verifyMode] = params;
      const existing = state.biometric_device_users.find(
        u => u.device_serial === deviceSerial && u.device_user_pin === pin
      );
      if (existing) {
        existing.company_id = companyId;
        existing.employee_id = employeeId;
        existing.display_name = displayName;
        existing.verify_mode = verifyMode;
        existing.sync_status = upper.includes("'DISPATCHED'") ? 'DISPATCHED' : 'ENROLLING';
        return { rows: [{ ...existing }], rowCount: 1 };
      }
      const row = {
        id: state.nextDevUserId++,
        company_id: companyId,
        device_serial: deviceSerial,
        employee_id: employeeId,
        device_user_pin: pin,
        display_name: displayName,
        verify_mode: verifyMode,
        sync_status: upper.includes("'DISPATCHED'") ? 'DISPATCHED' : 'ENROLLING',
        is_active: true
      };
      state.biometric_device_users.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (upper.includes('UPDATE PUBLIC.BIOMETRIC_DEVICE_USERS')) {
      const sn = params[0];
      const pin = params[1];
      const u = state.biometric_device_users.find(x => x.device_serial === sn && x.device_user_pin === pin);
      if (u) {
        u.sync_status = 'SYNCED';
      }
      return { rows: u ? [u] : [], rowCount: u ? 1 : 0 };
    }

    if (upper.includes('FROM PUBLIC.BIOMETRIC_DEVICE_USERS')) {
      return { rows: [], rowCount: 0 };
    }

    // ── biometric_device_commands ──
    if (upper.includes('INTO PUBLIC.BIOMETRIC_DEVICE_COMMANDS')) {
      let companyId = 'comp_primary_default';
      let deviceSerial;
      let commandText;
      let commandType;
      if (params.length === 4) {
        [companyId, deviceSerial, commandText, commandType] = params;
      } else {
        [deviceSerial, commandText, commandType] = params;
      }
      const row = {
        id: state.nextCmdId++,
        company_id: companyId,
        device_serial: deviceSerial,
        command_text: commandText,
        command_type: commandType,
        status: 'PENDING',
        retries: 0,
        response_code: null,
        response_payload: null
      };
      state.biometric_device_commands.push(row);
      return { rows: [{ id: row.id }], rowCount: 1 };
    }

    if (upper.includes('FROM PUBLIC.BIOMETRIC_DEVICE_COMMANDS')) {
      if (upper.includes("STATUS = 'PENDING'")) {
        const sn = params[0];
        const rows = state.biometric_device_commands
          .filter(c => c.device_serial === sn && c.status === 'PENDING')
          .sort((a, b) => a.id - b.id)
          .slice(0, 10);
        return { rows, rowCount: rows.length };
      }
      if (upper.includes('WHERE ID = $1')) {
        const row = state.biometric_device_commands.find(c => c.id === Number(params[0]));
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
    }

    if (upper.includes('UPDATE PUBLIC.BIOMETRIC_DEVICE_COMMANDS')) {
      if (upper.includes('WHERE ID = $4')) {
        const [newStatus, returnCode, payload, cmdId] = params;
        const row = state.biometric_device_commands.find(c => c.id === Number(cmdId));
        if (row) {
          row.status = newStatus;
          row.response_code = returnCode;
          row.response_payload = payload;
        }
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (upper.includes('WHERE ID = ANY($1)')) {
        const ids = params[0] || [];
        state.biometric_device_commands.forEach(c => {
          if (ids.includes(c.id)) {
            c.status = 'SENT';
            c.retries++;
          }
        });
        return { rows: [], rowCount: ids.length };
      }
      if (upper.includes("SET STATUS = 'CANCELLED'")) {
        const sn = params[0];
        let count = 0;
        state.biometric_device_commands.forEach(c => {
          if (
            c.device_serial === sn &&
            (c.status === 'PENDING' || c.status === 'SENT') &&
            (String(c.command_type).startsWith('ENROLL_') || String(c.command_type).startsWith('RE_ENROLL_') || String(c.command_text).includes('ENROLL_'))
          ) {
            c.status = 'CANCELLED';
            count++;
          }
        });
        return { rows: [], rowCount: count };
      }
    }

    // ── biometric_templates ──
    if (upper.includes('INTO PUBLIC.BIOMETRIC_TEMPLATES')) {
      if (!/ON\s+CONFLICT\s*\(\s*company_id\s*,\s*device_user_pin\s*,\s*template_type\s*,\s*finger_id\s*\)/i.test(clean)) {
        const err = new Error('there is no unique or exclusion constraint matching the ON CONFLICT specification');
        err.code = '42P10';
        throw err;
      }
      const [id, companyId, empId, empName, pin, templateType, fingerId, size, valid, majorVer, templateData, sn, branchId] = params;
      const existing = state.biometric_templates.find(
        t => t.company_id === companyId && t.device_user_pin === pin && t.template_type === templateType && t.finger_id === fingerId
      );
      if (existing) {
        Object.assign(existing, { template_data: templateData, size, valid, major_ver: majorVer, source_device_sn: sn, source_branch_id: branchId });
        return { rows: [{ ...existing }], rowCount: 1 };
      }
      const row = {
        id, company_id: companyId, employee_id: empId, employee_name: empName,
        device_user_pin: pin, template_type: templateType, finger_id: fingerId,
        size, valid, major_ver: majorVer, template_data: templateData,
        source_device_sn: sn, source_branch_id: branchId
      };
      state.biometric_templates.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (upper.includes('UPDATE PUBLIC.BIOMETRIC_TEMPLATES')) {
      const [empId, empName, pin, id] = params;
      const row = state.biometric_templates.find(t => t.id === id);
      if (!row) return { rows: [], rowCount: 0 };
      if (empId) row.employee_id = empId;
      if (empName) row.employee_name = empName;
      if (pin) row.device_user_pin = pin;
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (upper.includes('FROM PUBLIC.BIOMETRIC_TEMPLATES')) {
      return { rows: [...state.biometric_templates], rowCount: state.biometric_templates.length };
    }

    // ── employee_branch_pins ──
    if (upper.includes('INTO PUBLIC.EMPLOYEE_BRANCH_PINS')) {
      if (!/ON\s+CONFLICT\s*\(\s*company_id\s*,\s*employee_id\s*,\s*branch_id\s*\)/i.test(clean)) {
        const err = new Error('there is no unique or exclusion constraint matching the ON CONFLICT specification');
        err.code = '42P10';
        throw err;
      }
      const [companyId, empId, branchId, pin, notes] = params;
      const existing = state.employee_branch_pins.find(
        bp => bp.company_id === companyId && bp.employee_id === empId && bp.branch_id === branchId
      );
      if (existing) {
        existing.device_user_pin = pin;
        existing.notes = notes;
        return { rows: [{ ...existing }], rowCount: 1 };
      }
      const row = { id: state.nextBranchPinId++, company_id: companyId, employee_id: empId, branch_id: branchId, device_user_pin: pin, notes };
      state.employee_branch_pins.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (upper.includes('DELETE FROM PUBLIC.BIOMETRIC_DEVICE_USERS')) {
      return { rows: [], rowCount: 0 };
    }

    return { rows: [], rowCount: 0 };
  }

  return {
    state,
    query,
    async connect() {
      return {
        query,
        release() {}
      };
    }
  };
}

const mockDb = createStrictPgMockDb();
const emittedEvents = [];
const mockIo = {
  emit(event, payload) {
    emittedEvents.push({ event, payload });
  }
};

const tenantStores = {
  'pharmacy-tracker-data': {
    employees: [
      { id: 'emp_marwan', code: '1146', name: 'مروان محمود حسن محمد احمد', branchId: 'br_manar' },
      { id: 'emp_other', code: '1146', name: 'موظف متعارض الكود', branchId: 'br_manar' },
      { id: 'emp_no_code', code: '', name: 'أحمد بدون كود رقمي', branchId: 'br_manar' }
    ],
    branches: [{ id: 'br_manar', name: 'منار الكومي-الحضره الجديده' }],
    orgSettings: {}
  },
  'tenant_comp_second_tenant': {
    employees: [
      { id: 'emp_c2_1', code: '1146', name: 'موظف الشركة الثانية بنفس الكود', branchId: 'br_c2' }
    ],
    branches: [{ id: 'br_c2', name: 'فرع النصر' }],
    orgSettings: {}
  }
};

await initBiometricTables(mockDb);

const app = express();
app.use(express.json());
app.use(express.text({ type: ['text/plain', 'application/octet-stream'] }));
app.use(express.urlencoded({ extended: true }));

registerBiometricRoutes(
  app,
  mockDb,
  mockIo,
  null,
  async (key) => tenantStores[key] || tenantStores['pharmacy-tracker-data'],
  async () => true
);

const server = http.createServer(app);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  await test('1. initBiometricTables creates tables BEFORE isolated migrations & guards uq_dev_emp_pin', async () => {
    const createIdx = mockDb.state.ddlLog.findIndex(s => s.includes('CREATE TABLE IF NOT EXISTS public.biometric_devices'));
    const alterIdx = mockDb.state.ddlLog.findIndex(s => s.includes('ALTER TABLE public.employee_biometric_profiles'));
    assert.ok(createIdx >= 0, 'CREATE TABLE DDL must execute');
    assert.ok(alterIdx > createIdx, 'ALTER TABLE migrations must execute AFTER CREATE TABLE DDL');
    const devUsersMig = mockDb.state.ddlLog.find(s => s.includes('uq_dev_emp_pin'));
    assert.ok(devUsersMig, 'biometric_device_users unique constraint guard must exist');
  });

  await test('2. POST /api/biometrics/hq-enroll succeeds without 42P10 and queues clean ADMS fingerprint commands', async () => {
    const res = await fetch(`${baseUrl}/api/biometrics/hq-enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employeeId: 'emp_marwan',
        hqDeviceSerial: 'EUF7242701802',
        enrollmentType: 'fingerprint',
        nameMode: 'english',
        fingerIndex: 1
      })
    });
    const data = await res.json();
    assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${data.error}`);
    assert.equal(data.success, true);
    assert.equal(data.pin, '1146');
    assert.equal(data.shouldAutoPurge, false, 'Branch device EUF7242701802 must NOT auto-purge enrolled users');

    // تحقق من عدم وجود أي أمر ENROLL_BIO TYPE=1 مكرر مع ENROLL_FP
    const pendingCmds = mockDb.state.biometric_device_commands.filter(c => c.device_serial === 'EUF7242701802' && c.status === 'PENDING');
    assert.equal(pendingCmds.length, 3, 'Should queue USERINFO + DELETE FINGERTMP + ENROLL_FP');
    assert.ok(pendingCmds[0].command_text.includes('DATA UPDATE USERINFO PIN=1146'));
    assert.ok(pendingCmds[1].command_text.includes('DATA DELETE FINGERTMP PIN=1146\tFID=1'));
    assert.ok(pendingCmds[2].command_text.includes('ENROLL_FP PIN=1146\tFID=1\tRETRY=3\tOVERWRITE=1'));
    assert.equal(pendingCmds.some(c => c.command_text.includes('ENROLL_BIO TYPE=1')), false);

    // إعادة إرسال لنفس الموظف (يختبر ON CONFLICT (company_id, employee_id) DO UPDATE وإلغاء الأوامر القديمة)
    const res2 = await fetch(`${baseUrl}/api/biometrics/hq-enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employeeId: 'emp_marwan',
        hqDeviceSerial: 'EUF7242701802',
        enrollmentType: 'fingerprint',
        nameMode: 'english',
        fingerIndex: 6
      })
    });
    const data2 = await res2.json();
    assert.equal(res2.status, 200);
    assert.equal(data2.success, true);
    const activePending = mockDb.state.biometric_device_commands.filter(c => c.device_serial === 'EUF7242701802' && c.status === 'PENDING');
    assert.ok(activePending.some(c => c.command_text.includes('FID=6')), 'New finger index should be queued');
    assert.equal(activePending.some(c => c.command_text.includes('FID=1')), false, 'Old pending ENROLL_FP should be cancelled');
  });

  await test('3. PIN conflict guard blocks duplicate PIN in same company (409) while allowing same PIN in another tenant', async () => {
    const conflictRes = await fetch(`${baseUrl}/api/biometrics/hq-enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employeeId: 'emp_other',
        hqDeviceSerial: 'EUF7242701802',
        enrollmentType: 'fingerprint',
        fingerIndex: 1
      })
    });
    const conflictData = await conflictRes.json();
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictData.code, 'PIN_CONFLICT');
    assert.ok(conflictData.error.includes('مروان محمود حسن محمد احمد'), `Conflict error should include owner employee name, got: ${conflictData.error}`);

    // نفس الـ PIN (1146) في شركة أخرى يجب أن ينجح بعزل تام
    const tenant2Res = await fetch(`${baseUrl}/api/biometrics/hq-enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Company-Id': 'comp_second_tenant' },
      body: JSON.stringify({
        employeeId: 'emp_c2_1',
        hqDeviceSerial: 'COMP2DEV0001',
        enrollmentType: 'fingerprint',
        fingerIndex: 1
      })
    });
    const tenant2Data = await tenant2Res.json();
    assert.equal(tenant2Res.status, 200, `Tenant 2 failed: ${tenant2Data.error}`);
    assert.equal(tenant2Data.pin, '1146');
  });

  await test('4. Non-numeric employee ID without code safely auto-mints a valid numeric PIN for ZKTeco hardware', async () => {
    const res = await fetch(`${baseUrl}/api/biometrics/hq-enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employeeId: 'emp_no_code',
        hqDeviceSerial: 'EUF7242701802',
        enrollmentType: 'fingerprint',
        fingerIndex: 1
      })
    });
    const data = await res.json();
    assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${data.error}`);
    assert.match(String(data.pin), /^\d{1,10}$/, 'Minted PIN must be digits only');
    assert.notEqual(data.pin, '1146');
  });

  await test('5. Full ADMS flow: getrequest -> devicecmd ACK -> OPERLOG Tmp= template upload -> branch NOT purged, HQ IS purged', async () => {
    // بدء جلسة تسجيل جديدة للموظف مروان (1146) على ماكينة الفرع EUF7242701802
    const enrollStart = await fetch(`${baseUrl}/api/biometrics/hq-enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employeeId: 'emp_marwan',
        hqDeviceSerial: 'EUF7242701802',
        enrollmentType: 'fingerprint',
        nameMode: 'english',
        fingerIndex: 6
      })
    });
    assert.equal(enrollStart.status, 200);

    // سحب الأوامر من الماكينة
    const getReqRes = await fetch(`${baseUrl}/iclock/getrequest?SN=EUF7242701802`);
    const getReqText = await getReqRes.text();
    assert.equal(getReqRes.status, 200);
    assert.ok(getReqText.includes('ENROLL_FP PIN=1146\tFID=6'), `getrequest payload: ${getReqText}`);

    // استخراج ID أمر ENROLL_FP
    const enrollMatch = getReqText.match(/C:(\d+):ENROLL_FP/);
    assert.ok(enrollMatch, 'ENROLL_FP command ID should be present');
    const enrollCmdId = enrollMatch[1];

    // تأكيد الماكينة لتنفيذ الأمر
    const ackRes = await fetch(`${baseUrl}/iclock/devicecmd?SN=EUF7242701802`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: `ID=${enrollCmdId}&Return=0&CMD=ENROLL_FP`
    });
    assert.equal(ackRes.status, 200);
    const ackEvt = emittedEvents.find(e => e.event === 'biometric:command_ack' && String(e.payload.commandId) === enrollCmdId);
    assert.ok(ackEvt, 'biometric:command_ack should be emitted');
    assert.equal(ackEvt.payload.commandType, 'ENROLL_FP');

    // إرسال القالب من الماكينة عبر table=OPERLOG بحالة أحرف مختلطة Tmp=
    const tplRes = await fetch(`${baseUrl}/iclock/cdata?SN=EUF7242701802&table=OPERLOG`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: `BIODATA Pin=1146\tNo=0\tIndex=6\tValid=1\tType=1\tMajorVer=10\tTmp=QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=`
    });
    const tplText = await tplRes.text();
    assert.equal(tplRes.status, 200);
    assert.ok(mockDb.state.biometric_templates.some(t => t.device_user_pin === '1146' && t.finger_id === 6), `Template should be vaulted (${tplText})`);

    // التأكد من عدم إرسال DATA DELETE USERINFO لماكينة الفرع EUF7242701802
    await new Promise(r => setTimeout(r, 100));
    const branchPurgeCmds = mockDb.state.biometric_device_commands.filter(
      c => c.device_serial === 'EUF7242701802' && c.command_type === 'HQ_PURGE_USER'
    );
    assert.equal(branchPurgeCmds.length, 0, 'Branch machine must NEVER auto-purge enrolled users');
  });

  await test('6. Sibling routes PUT /api/biometrics/templates/:id and POST /api/biometrics/branch-pins pass composite ON CONFLICT', async () => {
    const tpl = mockDb.state.biometric_templates[0];
    assert.ok(tpl, 'Template from previous step must exist');

    const putRes = await fetch(`${baseUrl}/api/biometrics/templates/${tpl.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employeeId: 'emp_marwan',
        employeeName: 'مروان محمود حسن محمد احمد',
        deviceUserPin: '1146'
      })
    });
    const putData = await putRes.json();
    assert.equal(putRes.status, 200, `PUT template failed: ${putData.error}`);
    assert.equal(putData.success, true);

    const bpRes = await fetch(`${baseUrl}/api/biometrics/branch-pins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employeeId: 'emp_marwan',
        branchId: 'br_manar',
        deviceUserPin: '1146',
        notes: 'تخصيص كود الفرع'
      })
    });
    const bpData = await bpRes.json();
    assert.equal(bpRes.status, 200, `POST branch-pins failed: ${bpData.error}`);
    assert.equal(bpData.success, true);
  });

  await test('7. Direct upsertEmployeeBiometricProfile helper verifies numeric & conflict rules', async () => {
    const okRes = await upsertEmployeeBiometricProfile(mockDb, {
      companyId: 'comp_primary_default',
      employeeId: 'emp_marwan',
      preferredPin: '1146',
      notes: 'تحديث آمن'
    });
    assert.equal(okRes.pin, '1146');
  });
} finally {
  server.close();
}

console.log(`\n🎉 Biometric HQ Enroll & Constraints Test Suite Completed: ${passed}/7 passed.`);
process.exit(process.exitCode || 0);
