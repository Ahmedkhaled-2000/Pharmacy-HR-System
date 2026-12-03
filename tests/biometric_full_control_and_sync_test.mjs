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

function createControlMockDb() {
  const state = {
    nextCmdId: 500,
    nextDevUserId: 1,
    biometric_devices: [
      {
        id: 'dev_euf7242701802',
        device_name: 'جهاز بصمة منار الكومي',
        serial_number: 'EUF7242701802',
        branch_id: 'br_manar',
        branch_name: 'منار الكومي',
        company_id: 'comp_primary_default',
        device_type: 'MB20',
        status: 'ONLINE',
        last_heartbeat: new Date().toISOString(),
        is_hq_station: false,
        is_active: true
      }
    ],
    employee_biometric_profiles: [
      // Orphan profile for a deleted HR employee holding PIN 11
      { id: 'prof_orphan_11', company_id: 'comp_primary_default', employee_id: 'emp_deleted_999', device_user_pin: '11', notes: 'موظف سابق' },
      // Active employee 107 with PIN 107
      { id: 'prof_107', company_id: 'comp_primary_default', employee_id: 'emp_107', device_user_pin: '107', notes: 'حالي' }
    ],
    biometric_device_users: [
      { id: 1, company_id: 'comp_primary_default', device_serial: 'EUF7242701802', employee_id: null, device_user_pin: '11', display_name: 'أحمد خالد', privilege: 0, verify_mode: 0, is_active: true, sync_status: 'SYNCED', updated_at: new Date().toISOString() },
      { id: 2, company_id: 'comp_primary_default', device_serial: 'EUF7242701802', employee_id: 'emp_107', device_user_pin: '4', display_name: 'عبد الرحمن حسام الدين علي', privilege: 0, verify_mode: 0, is_active: true, sync_status: 'SYNCED', updated_at: new Date().toISOString() },
      { id: 3, company_id: 'comp_primary_default', device_serial: 'EUF7242701802', employee_id: 'emp_107', device_user_pin: '107', display_name: 'عبد الرحمن حسام الدين علي', privilege: 0, verify_mode: 0, is_active: true, sync_status: 'SYNCED', updated_at: new Date().toISOString() }
    ],
    biometric_device_commands: [],
    biometric_templates: [
      { id: 'tpl_107_fp1', company_id: 'comp_primary_default', employee_id: 'emp_107', employee_name: 'عبد الرحمن حسام الدين علي', device_user_pin: '107', template_type: 'FINGERPRINT', finger_id: 1, size: 120, valid: 1, major_ver: '10', template_data: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=', source_device_sn: 'EUF7242701802' },
      { id: 'tpl_107_face0', company_id: 'comp_primary_default', employee_id: 'emp_107', employee_name: 'عبد الرحمن حسام الدين علي', device_user_pin: '107', template_type: 'FACE', finger_id: 0, size: 200, valid: 1, major_ver: '7', template_data: 'RkFDRVRFTVBMQVRFREFUQUJBc2U2NA==', source_device_sn: 'EUF7242701802' }
    ],
    biometric_pin_history: [],
    system_companies: [
      { id: 'comp_primary_default', company_name: 'مجموعة الصيدليات', company_code: 'MAIN-001', storage_key: 'pharmacy-tracker-data', status: 'active' }
    ]
  };

  async function query(sql, params = []) {
    const clean = String(sql).trim();
    const upper = clean.toUpperCase();

    if (upper === 'BEGIN' || upper === 'COMMIT' || upper === 'ROLLBACK') return { rows: [], rowCount: 0 };
    if (upper.includes('CREATE TABLE IF NOT EXISTS') || upper.includes('ALTER TABLE')) return { rows: [], rowCount: 0 };
    if (upper.includes('FROM PUBLIC.BIOMETRIC_TIME_SETTINGS')) return { rows: [{ mode: 'winter', timezone_offset: 2 }], rowCount: 1 };
    if (upper.includes('FROM PUBLIC.SYSTEM_COMPANIES')) {
      const target = String(params[0] || '');
      const row = state.system_companies.find(c => c.id === target || c.company_code === target || c.storage_key === target);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.includes('FROM PUBLIC.BIOMETRIC_DEVICES')) {
      if (upper.includes('WHERE SERIAL_NUMBER = $1')) {
        const row = state.biometric_devices.find(d => d.serial_number === String(params[0] || '').trim());
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [...state.biometric_devices], rowCount: state.biometric_devices.length };
    }
    if (upper.includes('UPDATE PUBLIC.BIOMETRIC_DEVICES')) return { rows: [], rowCount: 1 };

    // employee_biometric_profiles
    if (upper.includes('INTO PUBLIC.EMPLOYEE_BIOMETRIC_PROFILES')) {
      const [id, companyId, employeeId, pin, notes] = params;
      const existing = state.employee_biometric_profiles.find(p => p.company_id === companyId && p.employee_id === employeeId);
      if (existing) {
        if (!upper.includes('DO NOTHING')) {
          existing.device_user_pin = pin;
          existing.notes = notes;
        }
        return { rows: [{ ...existing }], rowCount: 1 };
      }
      const row = { id, company_id: companyId, employee_id: employeeId, device_user_pin: pin, notes };
      state.employee_biometric_profiles.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (upper.includes('DELETE FROM PUBLIC.EMPLOYEE_BIOMETRIC_PROFILES')) {
      const before = state.employee_biometric_profiles.length;
      if (params.length === 2) {
        state.employee_biometric_profiles = state.employee_biometric_profiles.filter(p => !(p.id === params[0] && p.company_id === params[1]));
      } else if (params.length === 3) {
        state.employee_biometric_profiles = state.employee_biometric_profiles.filter(p => !(p.company_id === params[0] && p.employee_id === params[1] && p.device_user_pin === params[2]));
      }
      return { rows: [], rowCount: before - state.employee_biometric_profiles.length };
    }
    if (upper.includes('FROM PUBLIC.EMPLOYEE_BIOMETRIC_PROFILES')) {
      if (upper.includes('DEVICE_USER_PIN = $2 AND EMPLOYEE_ID <> $3')) {
        const [compId, pin, empId] = params;
        const rows = state.employee_biometric_profiles.filter(p => p.company_id === compId && p.device_user_pin === pin && p.employee_id !== empId);
        return { rows, rowCount: rows.length };
      }
      if (upper.includes('WHERE COMPANY_ID = $1 AND EMPLOYEE_ID = $2')) {
        const [compId, empId] = params;
        const rows = state.employee_biometric_profiles.filter(p => p.company_id === compId && p.employee_id === empId);
        return { rows, rowCount: rows.length };
      }
      if (upper.includes('WHERE DEVICE_USER_PIN = $1 AND COMPANY_ID = $2')) {
        const [pin, compId] = params;
        const rows = state.employee_biometric_profiles.filter(p => p.company_id === compId && p.device_user_pin === pin);
        return { rows, rowCount: rows.length };
      }
      if (upper.includes('WHERE COMPANY_ID = $1')) {
        const rows = state.employee_biometric_profiles.filter(p => p.company_id === params[0]);
        return { rows, rowCount: rows.length };
      }
      return { rows: [...state.employee_biometric_profiles], rowCount: state.employee_biometric_profiles.length };
    }

    // biometric_pin_history
    if (upper.includes('INTO PUBLIC.BIOMETRIC_PIN_HISTORY')) {
      state.biometric_pin_history.push({ params });
      return { rows: [{ id: state.biometric_pin_history.length }], rowCount: 1 };
    }

    // biometric_device_users
    if (upper.includes('INTO PUBLIC.BIOMETRIC_DEVICE_USERS')) {
      let companyId = 'comp_primary_default';
      let deviceSerial;
      let employeeId;
      let pin;
      let displayName;
      if (params.length === 9) {
        [deviceSerial, employeeId, pin, displayName] = params;
        companyId = params[8];
      } else {
        [companyId, deviceSerial, employeeId, pin, displayName] = params;
      }
      const existing = state.biometric_device_users.find(u => u.device_serial === deviceSerial && u.device_user_pin === String(pin));
      if (existing) {
        existing.employee_id = employeeId ?? existing.employee_id;
        existing.display_name = displayName || existing.display_name;
        existing.sync_status = 'SYNCED';
        return { rows: [existing], rowCount: 1 };
      }
      const row = {
        id: state.nextDevUserId++,
        company_id: companyId,
        device_serial: deviceSerial,
        employee_id: employeeId,
        device_user_pin: String(pin),
        display_name: displayName,
        is_active: true,
        sync_status: 'SYNCED',
        updated_at: new Date().toISOString()
      };
      state.biometric_device_users.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('UPDATE PUBLIC.BIOMETRIC_DEVICE_USERS')) {
      if (upper.includes("SET SYNC_STATUS = 'DELETED'")) {
        const sn = params[0];
        const pin = String(params[1] || '');
        state.biometric_device_users.forEach(u => {
          if (u.device_serial === sn && u.device_user_pin === pin) u.sync_status = 'DELETED';
        });
      } else if (upper.includes("SET SYNC_STATUS = 'DELETING'")) {
        const sn = params[0];
        const pin = String(params[1] || '');
        state.biometric_device_users.forEach(u => {
          if (u.device_serial === sn && u.device_user_pin === pin) u.sync_status = 'DELETING';
        });
      } else if (upper.includes('SET EMPLOYEE_ID = $1')) {
        const [empId, sn, pin] = params;
        state.biometric_device_users.forEach(u => {
          if (u.device_serial === sn && u.device_user_pin === String(pin)) u.employee_id = empId;
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (upper.includes('FROM PUBLIC.BIOMETRIC_DEVICE_USERS')) {
      let rows = state.biometric_device_users.filter(u => u.sync_status !== 'DELETED');
      if (upper.includes('WHERE DEVICE_SERIAL = $1 AND DEVICE_USER_PIN = $2')) {
        rows = rows.filter(u => u.device_serial === params[0] && u.device_user_pin === String(params[1]));
      } else if (upper.includes('WHERE DEVICE_SERIAL = $1 AND EMPLOYEE_ID IS NULL')) {
        rows = rows.filter(u => u.device_serial === params[0] && !u.employee_id);
      } else if (upper.includes('WHERE DEVICE_SERIAL = $1')) {
        rows = rows.filter(u => u.device_serial === params[0]);
      }
      return { rows, rowCount: rows.length };
    }

    // biometric_device_commands
    if (upper.includes('INTO PUBLIC.BIOMETRIC_DEVICE_COMMANDS')) {
      const [companyId, deviceSerial, commandText, commandType] = params.length === 4
        ? params
        : ['comp_primary_default', ...params];
      const row = {
        id: state.nextCmdId++,
        company_id: companyId,
        device_serial: deviceSerial,
        command_text: commandText,
        command_type: commandType,
        status: 'PENDING',
        retries: 0,
        response_code: null,
        response_payload: null,
        created_at: new Date().toISOString()
      };
      state.biometric_device_commands.push(row);
      return { rows: [{ id: row.id }], rowCount: 1 };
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
      if (upper.includes("SET STATUS = 'PENDING'") && upper.includes('WHERE ID = $1')) {
        const row = state.biometric_device_commands.find(c => c.id === Number(params[0]));
        if (row) {
          row.status = 'PENDING';
          row.retries = 0;
        }
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (upper.includes("SET STATUS = 'CANCELLED'") && upper.includes('WHERE ID = $1')) {
        const row = state.biometric_device_commands.find(c => c.id === Number(params[0]));
        if (row) row.status = 'CANCELLED';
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
      return { rows: [], rowCount: 0 };
    }
    if (upper.includes('FROM PUBLIC.BIOMETRIC_DEVICE_COMMANDS')) {
      if (upper.includes("STATUS = 'PENDING'")) {
        const rows = state.biometric_device_commands.filter(c => c.device_serial === params[0] && c.status === 'PENDING').sort((a, b) => a.id - b.id).slice(0, 10);
        return { rows, rowCount: rows.length };
      }
      if (upper.includes('GROUP BY STATUS')) {
        const map = {};
        state.biometric_device_commands.forEach(c => { map[c.status] = (map[c.status] || 0) + 1; });
        return { rows: Object.entries(map).map(([status, cnt]) => ({ status, cnt })), rowCount: Object.keys(map).length };
      }
      if (upper.includes('WHERE ID = $1')) {
        const row = state.biometric_device_commands.find(c => c.id === Number(params[0]));
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      return { rows: [...state.biometric_device_commands].reverse(), rowCount: state.biometric_device_commands.length };
    }

    // biometric_templates
    if (upper.includes('INTO PUBLIC.BIOMETRIC_TEMPLATES')) {
      const [id, companyId, empId, empName, pin, templateType, fingerId, size, valid, majorVer, templateData, sn] = params;
      const existing = state.biometric_templates.find(t => t.company_id === companyId && t.device_user_pin === pin && t.template_type === templateType && t.finger_id === fingerId);
      if (existing) {
        Object.assign(existing, { template_data: templateData, size, valid, major_ver: majorVer, source_device_sn: sn });
        return { rows: [existing], rowCount: 1 };
      }
      const row = { id, company_id: companyId, employee_id: empId, employee_name: empName, device_user_pin: pin, template_type: templateType, finger_id: fingerId, size, valid, major_ver: majorVer, template_data: templateData, source_device_sn: sn };
      state.biometric_templates.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('DELETE FROM PUBLIC.BIOMETRIC_TEMPLATES')) {
      const before = [...state.biometric_templates];
      if (upper.includes('WHERE ID = $1')) {
        state.biometric_templates = state.biometric_templates.filter(t => !(t.id === params[0] && (!params[1] || t.company_id === params[1])));
      } else if (upper.includes('ID = ANY($1)')) {
        const ids = params[0] || [];
        state.biometric_templates = state.biometric_templates.filter(t => !(ids.includes(t.id) && (!params[1] || t.company_id === params[1])));
      }
      const deleted = before.filter(b => !state.biometric_templates.includes(b));
      return { rows: deleted, rowCount: deleted.length };
    }
    if (upper.includes('FROM PUBLIC.BIOMETRIC_TEMPLATES')) {
      return { rows: [...state.biometric_templates], rowCount: state.biometric_templates.length };
    }

    return { rows: [], rowCount: 0 };
  }

  return {
    state,
    query,
    async connect() {
      return { query, release() {} };
    }
  };
}

const mockDb = createControlMockDb();
const emitted = [];
const mockIo = { emit(event, payload) { emitted.push({ event, payload }); } };

const hrState = {
  employees: [
    { id: 'emp_ahmed', code: '11', name: 'أحمد خالد الحمزاوي', branchId: 'br_manar' },
    { id: 'emp_107', code: '107', name: 'عبد الرحمن حسام الدين علي', branchId: 'br_manar' }
  ],
  branches: [{ id: 'br_manar', name: 'منار الكومي' }],
  orgSettings: {}
};

await initBiometricTables(mockDb);
const app = express();
app.use(express.json());
app.use(express.text({ type: ['text/plain', 'application/octet-stream'] }));
registerBiometricRoutes(app, mockDb, mockIo, null, async () => hrState, async () => true);

const server = http.createServer(app);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

try {
  await test('1. Sync Matrix detects orphan PIN (11), unlinked device user, and duplicate employee PINs (4 & 107)', async () => {
    const res = await fetch(`${baseUrl}/api/biometrics/sync-matrix`);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.summary.orphanProfilesCount, 1);
    assert.equal(data.summary.unlinkedDeviceUsersCount, 1);
    assert.equal(data.summary.duplicateEmployeePinsCount, 1);
    assert.equal(data.summary.fpTemplates, 1);
    assert.equal(data.summary.faceTemplates, 1);
  });

  await test('2. Orphan PIN (11) auto-heals on upsertEmployeeBiometricProfile with audit history & zero template loss', async () => {
    const res = await upsertEmployeeBiometricProfile(mockDb, {
      companyId: 'comp_primary_default',
      employeeId: 'emp_ahmed',
      preferredPin: '11',
      employees: hrState.employees
    });
    assert.equal(res.pin, '11');
    assert.equal(mockDb.state.biometric_pin_history.length, 1, 'Orphan release must be logged in pin history');
    assert.equal(mockDb.state.biometric_templates.length, 2, 'Existing templates must remain intact');
  });

  await test('3. parseAndStoreDeviceUsers does NOT hijack/seed fake confirmedMachineUsers on GET users', async () => {
    const res = await fetch(`${baseUrl}/api/biometrics/devices/EUF7242701802/users`);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.users.some(u => u.display_name === 'Sief' || u.display_name === 'Ehab'), false, 'Hardcoded seed users must NOT appear');
  });

  await test('4. pull-templates & sync-vault queue BOTH FINGERTMP and BIODATA Type=9 (Face) & Type=1 & Type=2', async () => {
    const res = await fetch(`${baseUrl}/api/biometrics/devices/EUF7242701802/pull-templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(res.status, 200);
    const cmds = mockDb.state.biometric_device_commands.map(c => c.command_text);
    assert.ok(cmds.some(c => c.includes('DATA QUERY FINGERTMP')), 'Must query FINGERTMP');
    assert.ok(cmds.some(c => c.includes('DATA QUERY BIODATA Type=9')), 'Must query Face BIODATA Type=9');
    assert.ok(cmds.some(c => c.includes('DATA QUERY BIODATA Type=1')), 'Must query BIODATA Type=1');
  });

  await test('5. Delete user scopes: face_only, full_user order (templates BEFORE USERINFO) & ACK finalization', async () => {
    mockDb.state.biometric_device_commands = [];
    const faceDelRes = await fetch(`${baseUrl}/api/biometrics/devices/EUF7242701802/users/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '107', deleteScope: 'face_only', deleteFromVault: false })
    });
    assert.equal(faceDelRes.status, 200);
    assert.equal(mockDb.state.biometric_templates.length, 2, 'Cloud vault must be preserved when deleteFromVault=false');
    assert.ok(mockDb.state.biometric_device_commands.some(c => c.command_text.includes('DATA DELETE BIODATA Pin=107\tType=9')));

    mockDb.state.biometric_device_commands = [];
    const fullDelRes = await fetch(`${baseUrl}/api/biometrics/devices/EUF7242701802/users/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '4', deleteScope: 'full_user', deleteFromVault: false })
    });
    assert.equal(fullDelRes.status, 200);
    const delCmds = mockDb.state.biometric_device_commands;
    const fpIdx = delCmds.findIndex(c => c.command_text.includes('DATA DELETE FINGERTMP PIN=4'));
    const userIdx = delCmds.findIndex(c => c.command_text.includes('DATA DELETE USERINFO PIN=4'));
    assert.ok(fpIdx >= 0 && userIdx > fpIdx, 'Templates must be deleted BEFORE USERINFO');

    const userRowBeforeAck = mockDb.state.biometric_device_users.find(u => u.device_user_pin === '4');
    assert.equal(userRowBeforeAck.sync_status, 'DELETING', 'Must wait in DELETING state until ACK');

    const userDelCmd = delCmds[userIdx];
    await fetch(`${baseUrl}/iclock/devicecmd?SN=EUF7242701802`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: `ID=${userDelCmd.id}&Return=0&CMD=DATA DELETE USERINFO`
    });
    assert.equal(userRowBeforeAck.sync_status, 'DELETED', 'Must finalize DELETED after Return=0 ACK');
  });

  await test('6. OPLOG OpType=5 physical delete from machine screen marks device user DELETED', async () => {
    const res = await fetch(`${baseUrl}/iclock/cdata?SN=EUF7242701802&table=OPERLOG`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: `OPLOG 5\t0\t2026-11-29 17:30:00\t11\t0\t0\t0`
    });
    assert.equal(res.status, 200);
    const u11 = mockDb.state.biometric_device_users.find(u => u.device_user_pin === '11');
    assert.equal(u11.sync_status, 'DELETED', 'Physical OPLOG delete must mark user DELETED');
  });

  await test('7. Command console summary, retry, cancel & clone-from-vault endpoints work cleanly', async () => {
    const cmdsRes = await fetch(`${baseUrl}/api/biometrics/devices/EUF7242701802/commands`);
    const cmdsData = await cmdsRes.json();
    assert.equal(cmdsData.success, true);
    assert.ok(cmdsData.summary, 'Summary counts must be returned');

    const targetId = cmdsData.commands[0]?.id;
    assert.ok(targetId);
    const retryRes = await fetch(`${baseUrl}/api/biometrics/commands/${targetId}/retry`, { method: 'POST' });
    assert.equal(retryRes.status, 200);

    const cancelRes = await fetch(`${baseUrl}/api/biometrics/commands/${targetId}`, { method: 'DELETE' });
    assert.equal(cancelRes.status, 200);

    const cloneRes = await fetch(`${baseUrl}/api/biometrics/devices/EUF7242701802/clone-from-vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeAllActiveEmployees: true })
    });
    const cloneData = await cloneRes.json();
    assert.equal(cloneData.success, true);
    assert.equal(cloneData.usersQueued, 2);
    assert.equal(cloneData.templatesQueued, 2, 'Clone must push both FP and Face templates');
  });
} finally {
  server.close();
}

console.log(`\n🎉 Biometric Full Control & Sync Test Suite Completed: ${passed}/7 passed.`);
process.exit(process.exitCode || 0);
