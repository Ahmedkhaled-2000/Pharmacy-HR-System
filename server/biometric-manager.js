/**
 * server/biometric-manager.js
 * ══════════════════════════════════════════════════════════════════════════════
 * 🚀 محرك إدارة واستقبال أجهزة البصمة الحيوية (Native ADMS / Cloud Push Engine)
 * يدعم بروتوكولات ZKTeco (MB20 / iClock / Face / Fingerprint) بشكل مباشر
 * دون الحاجة لأي برامج وسيطة، وبأعلى سرعة معالجة لحظية (< 20ms).
 * ══════════════════════════════════════════════════════════════════════════════
 */

if (typeof process !== 'undefined' && process.env) {
  process.env.TZ = 'Africa/Cairo';
}

import express from 'express';
import net from 'net';
import falconSentinel from './error-sentinel.js';
import { sendThroughGatewayWithOutbox } from './whatsapp-outbox.js';
import {
  getEgyptParts,
  getEgyptDate,
  getEgyptTime,
  getEgyptTimeWithSeconds,
  getEgyptDateTime,
  parseEgyptTimeToEpoch,
  parseDevicePunchEpoch,
  calculatePunchMinutesDiff
} from './egypt-time.js';
import {
  evaluateShiftFixedHoursDeficit,
  resolveEffectiveWagePolicyServer,
  resolveBranchDetailForEmployeeServer,
  getPayrollMonthForDateServer
} from './fixed-salary-helpers.js';

export function isBranchMatch(candidate, branch) {
  if (!candidate || !branch) return false;
  if (typeof branch === 'string') {
    return String(candidate).trim().toLowerCase() === branch.trim().toLowerCase();
  }
  const candStr = (typeof candidate === 'object' && candidate !== null)
    ? String(candidate.id || candidate.branchId || candidate.code || candidate.name || '').trim()
    : String(candidate).trim();
  if (!candStr) return false;
  const candLower = candStr.toLowerCase();
  const bId = String(branch.id || branch.branchId || '').trim();
  const bCode = String(branch.code || branch.branchCode || '').trim();
  const bName = String(branch.name || branch.branchName || '').trim();

  if (bId && (candStr === bId || candLower === bId.toLowerCase())) return true;
  if (bCode && (candStr === bCode || candLower === bCode.toLowerCase())) return true;
  if (bName && candLower === bName.toLowerCase()) return true;
  return false;
}

/**
 * ⚡ فاحص الاتصال المباشر عبر بروتوكول ZK TCP Socket المباشر (Port 4370)
 * للماكينات على نفس الشبكة المحلية أو عبر Site-to-Site VPN
 */
export async function probeZkDirectTcp(ipAddress, port = 4370, timeoutMs = 1500) {
  if (!ipAddress || ipAddress === '127.0.0.1' || ipAddress.startsWith('10.0.0.') || !/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ipAddress)) {
    return { accessible: false, reason: 'Invalid or local IP' };
  }
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ accessible: true, ip: ipAddress, port });
    });

    socket.on('timeout', () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ accessible: false, reason: 'Timeout' });
    });

    socket.on('error', (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ accessible: false, reason: err.message });
    });

    try {
      socket.connect(port, ipAddress);
    } catch (e) {
      if (!settled) {
        settled = true;
        resolve({ accessible: false, reason: e.message });
      }
    }
  });
}

export {
  getEgyptDate,
  getEgyptTime,
  getEgyptTimeWithSeconds,
  getEgyptDateTime,
  parseEgyptTimeToEpoch,
  parseDevicePunchEpoch,
  calculatePunchMinutesDiff
};

const STORAGE_KEY = 'pharmacy-tracker-data';
let globalDb = null;
const hqPendingEnrollments = new Map();

/**
 * 🏛️ محرك استبانة وعزل سياق المؤسسة والشركة سحابياً (Multi-Tenant SaaS Company Context Resolver)
 * يضمن عزل كل مؤسسة ببياناتها وموظفيها وقوالب بصماتها دون أي تداخل حتى لو تشابهت أكواد الموظفين
 */
export async function resolveCompanyContext(companyIdOrStorageKey, dbInstance = globalDb) {
  let targetCompId = companyIdOrStorageKey || 'comp_primary_default';
  let storageKey = 'pharmacy-tracker-data';
  let companyName = 'مجموعة الصيدليات';
  let companyCode = 'MAIN-001';
  let isSuspended = false;

  if (targetCompId === 'pharmacy-tracker-data') {
    targetCompId = 'comp_primary_default';
  }

  const db = dbInstance || globalDb;
  if (db) {
    try {
      const q = await db.query(
        `SELECT id, company_name, company_code, storage_key, status 
         FROM public.system_companies 
         WHERE id = $1 OR company_code = $1 OR storage_key = $1 
         LIMIT 1`,
        [targetCompId]
      );
      if (q.rows && q.rows.length > 0) {
        const row = q.rows[0];
        targetCompId = row.id;
        storageKey = row.storage_key || (targetCompId === 'comp_primary_default' ? 'pharmacy-tracker-data' : `tenant_${targetCompId}`);
        companyName = row.company_name || 'مجموعة الصيدليات';
        companyCode = row.company_code || 'MAIN-001';
        isSuspended = (row.status === 'suspended');
      } else if (String(targetCompId).startsWith('tenant_')) {
        storageKey = targetCompId;
      }
    } catch (e) {
      // Fallback seamlessly to primary defaults
    }
  }

  return {
    companyId: targetCompId,
    storageKey,
    companyName,
    companyCode,
    isSuspended
  };
}

/**
 * 📟 استخراج هوية المؤسسة المالكة لجهاز البصمة اعتماداً على السيريال نمبر الفريد للماكينة (Device Hardware SN)
 */
export async function getCompanyIdFromDevice(sn, dbInstance = globalDb) {
  if (!sn) return 'comp_primary_default';
  const db = dbInstance || globalDb;
  if (!db) return 'comp_primary_default';
  try {
    const res = await db.query(
      'SELECT company_id FROM public.biometric_devices WHERE serial_number = $1 LIMIT 1',
      [sn]
    );
    if (res.rows && res.rows.length > 0 && res.rows[0].company_id) {
      return res.rows[0].company_id;
    }
  } catch (e) {
    // Graceful fallback
  }
  return 'comp_primary_default';
}

/**
 * 🛡️ فاحص واستخراج ترويسات المؤسسة من طلبات الـ HTTP
 */
export function getBiometricTenantContext(req) {
  const auth = (typeof req.user === 'object' && req.user) || null;
  const headerCompId = req.headers?.['x-company-id'];
  const headerTenantKey = req.headers?.['x-tenant-key'] || req.headers?.['x-storage-key'];
  const queryCompId = req.query?.company_id;
  const bodyCompId = req.body?.companyId || req.body?.company_id;

  const companyId = headerCompId || queryCompId || bodyCompId || auth?.company_id || 'comp_primary_default';
  const storageKey = headerTenantKey || (companyId === 'comp_primary_default' ? 'pharmacy-tracker-data' : `tenant_${companyId}`);
  const isSuperAdmin = Boolean(auth?.role === 'developer' || auth?.role === 'super_admin' || auth?.is_dev === true);

  return { companyId, storageKey, isSuperAdmin };
}

// ⏰ إعدادات ونطاق توقيت أجهزة البصمة الحيوية (Biometric Clock & Time Engine)
export let activeBiometricTimeZoneOffset = 2; // التوقيت الشتوي الافتراضي (UTC+2)
export let activeBiometricTimeMode = 'winter'; // 'winter' | 'summer' | 'custom'
export let activeBiometricTimeConfig = {
  mode: 'winter',
  timezone_offset: 2,
  auto_egypt_dst: true,
  scheduled_enabled: false,
  scheduled_datetime: null,
  scheduled_mode: 'winter',
  scheduled_device_sn: 'ALL',
  scheduled_custom_datetime: null,
  scheduled_executed: false,
  scheduled_last_run: null,
  whatsapp_phone: '',
  whatsapp_notify_on_sync: true,
  auto_drift_correction: true,
  drift_threshold_seconds: 120
};

export async function loadBiometricTimeSettings(db) {
  if (!db) return;
  try {
    const res = await db.query('SELECT * FROM public.biometric_time_settings WHERE id = $1 LIMIT 1', ['default']);
    if (res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      activeBiometricTimeZoneOffset = parseInt(r.timezone_offset, 10) || 2;
      activeBiometricTimeMode = r.mode || 'winter';
      activeBiometricTimeConfig = {
        mode: r.mode || 'winter',
        timezone_offset: activeBiometricTimeZoneOffset,
        auto_egypt_dst: r.auto_egypt_dst !== false,
        scheduled_enabled: Boolean(r.scheduled_enabled),
        scheduled_datetime: r.scheduled_datetime,
        scheduled_mode: r.scheduled_mode || 'winter',
        scheduled_device_sn: r.scheduled_device_sn || 'ALL',
        scheduled_custom_datetime: r.scheduled_custom_datetime || null,
        scheduled_executed: Boolean(r.scheduled_executed),
        scheduled_last_run: r.scheduled_last_run,
        whatsapp_phone: r.whatsapp_phone || '',
        whatsapp_notify_on_sync: r.whatsapp_notify_on_sync !== false,
        auto_drift_correction: r.auto_drift_correction !== false,
        drift_threshold_seconds: parseInt(r.drift_threshold_seconds, 10) || 120
      };
      console.log(`⏰ [Biometric Time Engine] تم تحميل إعدادات التوقيت: النمط=${activeBiometricTimeMode} (UTC+${activeBiometricTimeZoneOffset}) | هاتف واتساب=${activeBiometricTimeConfig.whatsapp_phone || 'غير محدد'}`);
    }
  } catch (err) {
    console.warn('[Biometric Time Settings Load Warn]:', err.message);
  }
}

export function queueTimeSyncCommand(serialNumber, dateTimeStr, tzOffset = 2) {
  const now = Date.now();
  // ⏰ إرسال صيغ أوامر التوقيت القياسية المتوافقة 100% مع كافة أجيال ZKTeco (MB20 / iClock / GreenLabel)
  // استخدام الفاصلة القياسية والخيارات المزدوجة لضمان تعديل ساعة الـ RTC الداخلية
  const cmd1 = `C:${now}:SET OPTIONS DateTime=${dateTimeStr},TimeZone=${tzOffset},~TimeZone=${tzOffset},ServerTZ=+0${tzOffset}00`;
  const cmd2 = `C:${now + 1}:SET OPTIONS ServerTime=${dateTimeStr}`;
  const cmd3 = `C:${now + 2}:RELOAD OPTIONS`;
  queueDeviceCommand(serialNumber, cmd1, 'TIME_SYNC');
  queueDeviceCommand(serialNumber, cmd2, 'TIME_SYNC_SERVERTIME');
  queueDeviceCommand(serialNumber, cmd3, 'TIME_SYNC_RELOAD');
}

export async function sendTimeSyncWhatsAppAlert({ deviceSerial, deviceName, branchName, targetDateTime, timeZoneLabel, customPhone }) {
  try {
    const phone = customPhone || activeBiometricTimeConfig?.whatsapp_phone;
    if (!phone) return false;
    const cDate = targetDateTime ? String(targetDateTime).slice(0, 10) : getEgyptDate();
    const cTime = targetDateTime ? String(targetDateTime).slice(11, 19) : getEgyptTimeWithSeconds();
    const tzText = timeZoneLabel || (activeBiometricTimeZoneOffset === 2 ? 'التوقيت الشتوي (GMT+2)' : 'التوقيت الصيفي (GMT+3)');
    const msg = `⏰ *إشعار تأكيد تحديث توقيت ماكينة البصمة* 🟢\n` +
      `━━━━━━━━━━━━━━━━━━━━━━\n` +
      `📟 *الجهاز:* ${deviceName || deviceSerial} (${deviceSerial})\n` +
      `🏢 *الفرع:* ${branchName || 'الفرع المعتمد'}\n` +
      `🕒 *الوقت الجديد بالماكينة:* ${cTime}\n` +
      `📅 *التاريخ:* ${cDate}\n` +
      `🌐 *النطاق الزمني:* ${tzText}\n` +
      `✅ *حالة الاستجابة:* تم استلام وتطبيق التوقيت بنجاح داخل الماكينة (Return Code: 0)\n` +
      `━━━━━━━━━━━━━━━━━━━━━━\n` +
      `🏛️ *منظومة أجهزة بصمة الوجه والإصبع (ZKTeco ADMS)*`;
    return await sendWhatsAppMessageDirect(phone, msg);
  } catch (err) {
    console.warn('[WhatsApp Time Alert Error]:', err.message);
    return false;
  }
}

export async function initBiometricTables(db) {
  if (!db) return;
  globalDb = db;
  try {
    const ddl = `
      -- 1. جدول أجهزة البصمة المتصلة بالسحابة
      CREATE TABLE IF NOT EXISTS public.biometric_devices (
          id VARCHAR(255) PRIMARY KEY,
          device_name VARCHAR(100) NOT NULL,
          serial_number VARCHAR(100) NOT NULL UNIQUE,
          branch_id VARCHAR(50) NULL,
          branch_name VARCHAR(100) NULL,
          ip_address VARCHAR(45) NULL,
          protocol VARCHAR(20) NOT NULL DEFAULT 'ADMS',
          status VARCHAR(20) NOT NULL DEFAULT 'ONLINE',
          last_heartbeat TIMESTAMPTZ NULL,
          firmware_version VARCHAR(50) NULL,
          device_type VARCHAR(50) DEFAULT 'MB20',
          is_hq_station BOOLEAN DEFAULT FALSE,
          is_active BOOLEAN DEFAULT TRUE,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          company_code VARCHAR(50) NULL,
          settings JSONB DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_biometric_dev_serial ON public.biometric_devices (serial_number);
      CREATE INDEX IF NOT EXISTS idx_biometric_dev_branch ON public.biometric_devices (branch_id);
      CREATE INDEX IF NOT EXISTS idx_biometric_dev_comp ON public.biometric_devices (company_id);

      -- 2. جدول سجلات البصمة الخام اللحظية (Immutable Event Stream)
      CREATE TABLE IF NOT EXISTS public.biometric_raw_punches (
          id BIGSERIAL PRIMARY KEY,
          device_serial VARCHAR(100) NOT NULL,
          device_user_pin VARCHAR(50) NOT NULL,
          punch_time TIMESTAMPTZ NOT NULL,
          verify_type VARCHAR(30) DEFAULT 'FINGERPRINT',
          raw_punch_state SMALLINT DEFAULT 0,
          employee_id VARCHAR(100) NULL,
          employee_name VARCHAR(255) NULL,
          branch_id VARCHAR(50) NULL,
          action_type VARCHAR(50) NULL,
          process_status VARCHAR(30) NOT NULL DEFAULT 'PROCESSED',
          process_notes TEXT NULL,
          raw_payload TEXT NULL,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_raw_punches_dev_time ON public.biometric_raw_punches (device_serial, punch_time DESC);
      CREATE INDEX IF NOT EXISTS idx_raw_punches_emp ON public.biometric_raw_punches (employee_id);
      CREATE INDEX IF NOT EXISTS idx_raw_punches_status ON public.biometric_raw_punches (process_status);
      CREATE INDEX IF NOT EXISTS idx_raw_punches_comp ON public.biometric_raw_punches (company_id, punch_time DESC);

      -- 3. جدول ربط بصمات وأرقام PIN الموظفين بالأجهزة (Scoped by Company)
      CREATE TABLE IF NOT EXISTS public.employee_biometric_profiles (
          id VARCHAR(255) PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          employee_id VARCHAR(100) NOT NULL,
          device_user_pin VARCHAR(50) NOT NULL,
          card_rfid VARCHAR(50) NULL,
          privilege VARCHAR(20) DEFAULT 'USER',
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_emp_bio_prof_comp_emp UNIQUE (company_id, employee_id),
          CONSTRAINT uq_emp_bio_prof_comp_pin UNIQUE (company_id, device_user_pin)
      );
      CREATE INDEX IF NOT EXISTS idx_emp_bio_pin ON public.employee_biometric_profiles (device_user_pin);
      CREATE INDEX IF NOT EXISTS idx_emp_bio_comp_pin ON public.employee_biometric_profiles (company_id, device_user_pin);

      -- 4. جدول خزنة القوالب البيومترية السحابية (Fingerprint / Face Biometric Vault Scoped by Company)
      CREATE TABLE IF NOT EXISTS public.biometric_templates (
          id VARCHAR(100) PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          employee_id VARCHAR(100) NULL,
          employee_name VARCHAR(255) NULL,
          device_user_pin VARCHAR(50) NOT NULL,
          template_type VARCHAR(30) NOT NULL DEFAULT 'FINGERPRINT',
          finger_id SMALLINT NOT NULL DEFAULT 0,
          size INT DEFAULT 0,
          valid SMALLINT DEFAULT 1,
          major_ver VARCHAR(20) DEFAULT '10',
          template_data TEXT NOT NULL,
          source_device_sn VARCHAR(100) NULL,
          source_branch_id VARCHAR(50) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_bio_tpl_tenant UNIQUE (company_id, device_user_pin, template_type, finger_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bio_tpl_pin ON public.biometric_templates (device_user_pin);
      CREATE INDEX IF NOT EXISTS idx_bio_tpl_emp ON public.biometric_templates (employee_id);
      CREATE INDEX IF NOT EXISTS idx_bio_tpl_comp ON public.biometric_templates (company_id, device_user_pin);

      -- 5. جدول سجلات ترحيل وتوزيع البصمات بين الفروع (Cross-Branch Dispatch Logs)
      CREATE TABLE IF NOT EXISTS public.biometric_dispatch_logs (
          id BIGSERIAL PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          employee_id VARCHAR(100) NULL,
          employee_name VARCHAR(255) NULL,
          device_user_pin VARCHAR(50) NOT NULL,
          target_device_serial VARCHAR(100) NOT NULL,
          target_branch_id VARCHAR(50) NULL,
          target_branch_name VARCHAR(100) NULL,
          included_biometrics BOOLEAN DEFAULT TRUE,
          templates_count INT DEFAULT 0,
          status VARCHAR(30) DEFAULT 'QUEUED',
          dispatched_by VARCHAR(100) DEFAULT 'ADMIN',
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_bio_disp_dev ON public.biometric_dispatch_logs (target_device_serial, created_at DESC);

      -- 6. جدول طابور أوامر أجهزة البصمة الدائم (Persistent Device Commands Queue)
      CREATE TABLE IF NOT EXISTS public.biometric_device_commands (
          id BIGSERIAL PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          device_serial VARCHAR(100) NOT NULL,
          command_text TEXT NOT NULL,
          command_type VARCHAR(50) NOT NULL DEFAULT 'USER_UPDATE',
          status VARCHAR(30) DEFAULT 'PENDING',
          retries INT DEFAULT 0,
          sent_at TIMESTAMPTZ,
          acknowledged_at TIMESTAMPTZ,
          response_code INT,
          response_payload TEXT,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_bio_cmds_dev_status ON public.biometric_device_commands (device_serial, status, id ASC);

      -- 7. جدول مستخدمي جهاز البصمة الفعليين المسجلين في ذاكرة الجهاز (Device Enrolled Users Registry)
      CREATE TABLE IF NOT EXISTS public.biometric_device_users (
          id BIGSERIAL PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          device_serial VARCHAR(100) NOT NULL,
          employee_id VARCHAR(100) NULL,
          device_user_pin VARCHAR(50) NOT NULL,
          display_name VARCHAR(150) NOT NULL,
          privilege INT DEFAULT 0, -- 0: User, 6: Admin, 14: SuperAdmin
          verify_mode INT DEFAULT 0, -- 0: Any, 1: FP only, 2: PW only, 3: FP+PW, 4: Face
          card_number VARCHAR(50) DEFAULT '',
          device_password VARCHAR(50) DEFAULT '',
          is_active BOOLEAN DEFAULT TRUE,
          sync_status VARCHAR(30) DEFAULT 'SYNCED',
          last_synced_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_dev_emp_pin UNIQUE (device_serial, device_user_pin)
      );
      CREATE INDEX IF NOT EXISTS idx_bio_dev_users_dev ON public.biometric_device_users (device_serial, is_active);
      CREATE INDEX IF NOT EXISTS idx_bio_dev_users_pin ON public.biometric_device_users (device_user_pin);
      CREATE INDEX IF NOT EXISTS idx_bio_dev_users_comp ON public.biometric_device_users (company_id, device_serial);

      -- 8. جدول أكواد الفروع المتعددة للموظف الواحد (Multi-Branch Multi-PIN Mapping Scoped by Company)
      CREATE TABLE IF NOT EXISTS public.employee_branch_pins (
          id BIGSERIAL PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          employee_id VARCHAR(100) NOT NULL,
          branch_id VARCHAR(100) NOT NULL,
          device_user_pin VARCHAR(50) NOT NULL,
          notes TEXT,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT uq_emp_branch_pin_comp UNIQUE (company_id, employee_id, branch_id)
      );
      CREATE INDEX IF NOT EXISTS idx_emp_branch_pin_lookup ON public.employee_branch_pins (device_user_pin, branch_id);
      CREATE INDEX IF NOT EXISTS idx_emp_branch_pin_comp ON public.employee_branch_pins (company_id, device_user_pin);

      -- 9. جدول قرارات وانتدابات ونقل الموظفين بين الفروع (Employee Secondments & Branch Transfers)
      CREATE TABLE IF NOT EXISTS public.employee_secondments (
          id VARCHAR(100) PRIMARY KEY,
          employee_id VARCHAR(100) NOT NULL,
          employee_code VARCHAR(50),
          employee_name VARCHAR(150),
          home_branch_id VARCHAR(100) NOT NULL,
          home_branch_name VARCHAR(150),
          target_branch_id VARCHAR(100) NOT NULL,
          target_branch_name VARCHAR(150),
          assignment_type VARCHAR(50) NOT NULL DEFAULT 'temporary',
          start_date DATE NOT NULL,
          end_date DATE NULL,
          schedule_type VARCHAR(50) DEFAULT 'variable',
          schedule JSONB NULL,
          hourly_rate NUMERIC(10, 2) DEFAULT 0.00,
          secondment_allowance NUMERIC(10, 2) DEFAULT 0.00,
          allowance_type VARCHAR(20) DEFAULT 'monthly',
          reason TEXT,
          notes TEXT,
          status VARCHAR(50) NOT NULL DEFAULT 'ACTIVE',
          biometric_synced BOOLEAN DEFAULT FALSE,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          recalled_at TIMESTAMPTZ NULL,
          recall_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_secondment_emp ON public.employee_secondments (employee_id, status);
      CREATE INDEX IF NOT EXISTS idx_secondment_target ON public.employee_secondments (target_branch_id, status);
      CREATE INDEX IF NOT EXISTS idx_secondment_dates ON public.employee_secondments (start_date, end_date);

      -- 10. جدول إعدادات وجدولة توقيت أجهزة البصمة (Biometric Time & Scheduled Sync Settings)
      CREATE TABLE IF NOT EXISTS public.biometric_time_settings (
          id VARCHAR(50) PRIMARY KEY DEFAULT 'default',
          mode VARCHAR(20) NOT NULL DEFAULT 'winter',
          timezone_offset INT NOT NULL DEFAULT 2,
          auto_egypt_dst BOOLEAN NOT NULL DEFAULT TRUE,
          scheduled_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          scheduled_datetime TIMESTAMPTZ NULL,
          scheduled_mode VARCHAR(20) DEFAULT 'winter',
          scheduled_device_sn VARCHAR(100) DEFAULT 'ALL',
          scheduled_custom_datetime VARCHAR(50) NULL,
          scheduled_executed BOOLEAN DEFAULT FALSE,
          scheduled_last_run TIMESTAMPTZ NULL,
          whatsapp_phone VARCHAR(50) NULL,
          whatsapp_notify_on_sync BOOLEAN DEFAULT TRUE,
          auto_drift_correction BOOLEAN DEFAULT TRUE,
          drift_threshold_seconds INT DEFAULT 120,
          created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );

      -- 11. جدول سجل تاريخ تغيير أرقام البصمة والترحيل الذري (Biometric PIN Migration & Audit Ledger)
      CREATE TABLE IF NOT EXISTS public.biometric_pin_history (
          id BIGSERIAL PRIMARY KEY,
          company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default',
          device_serial VARCHAR(100),
          employee_id VARCHAR(100),
          employee_name VARCHAR(255),
          old_pin VARCHAR(50) NOT NULL,
          new_pin VARCHAR(50) NOT NULL,
          changed_by VARCHAR(100) DEFAULT 'ADMIN',
          reason VARCHAR(255) DEFAULT 'User edited PIN on machine',
          replicated_devices TEXT[],
          templates_migrated INT DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_bio_pin_hist_emp ON public.biometric_pin_history (company_id, employee_id);
      CREATE INDEX IF NOT EXISTS idx_bio_pin_hist_old_pin ON public.biometric_pin_history (company_id, old_pin);
      CREATE INDEX IF NOT EXISTS idx_bio_pin_hist_new_pin ON public.biometric_pin_history (company_id, new_pin);

      INSERT INTO public.biometric_time_settings (id, mode, timezone_offset)
      VALUES ('default', 'winter', 2)
      ON CONFLICT (id) DO NOTHING;
    `;

    await db.query(ddl);

    // 🏛️ ترقية معزولة لكل جدول على حدة لضمان عدم تعطل أي قيد تفرد حتى في الجداول القديمة
    const isolatedMigrations = [
      {
        name: 'biometric_devices',
        sql: `
          ALTER TABLE public.biometric_devices ALTER COLUMN id TYPE VARCHAR(255);
          ALTER TABLE public.biometric_devices ADD COLUMN IF NOT EXISTS is_hq_station BOOLEAN DEFAULT FALSE;
          ALTER TABLE public.biometric_devices ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;
          ALTER TABLE public.biometric_devices ADD COLUMN IF NOT EXISTS company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default';
          ALTER TABLE public.biometric_devices ADD COLUMN IF NOT EXISTS company_code VARCHAR(50) NULL;
          ALTER TABLE public.biometric_devices ADD COLUMN IF NOT EXISTS last_att_stamp VARCHAR(50) NULL;
          ALTER TABLE public.biometric_devices ADD COLUMN IF NOT EXISTS last_op_stamp VARCHAR(50) NULL;
          ALTER TABLE public.biometric_devices ADD COLUMN IF NOT EXISTS last_photo_stamp VARCHAR(50) NULL;
          ALTER TABLE public.biometric_devices ADD COLUMN IF NOT EXISTS device_info JSONB DEFAULT '{}'::jsonb;
          UPDATE public.biometric_devices SET company_id = 'comp_primary_default' WHERE company_id IS NULL;
          CREATE INDEX IF NOT EXISTS idx_biometric_dev_comp ON public.biometric_devices (company_id);
          CREATE INDEX IF NOT EXISTS idx_biometric_dev_comp_sn ON public.biometric_devices (company_id, serial_number);
        `
      },
      {
        name: 'biometric_templates',
        sql: `
          ALTER TABLE public.biometric_templates ADD COLUMN IF NOT EXISTS employee_name VARCHAR(255) NULL;
          ALTER TABLE public.biometric_templates ADD COLUMN IF NOT EXISTS company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default';
          UPDATE public.biometric_templates SET company_id = 'comp_primary_default' WHERE company_id IS NULL;
          CREATE INDEX IF NOT EXISTS idx_bio_tpl_comp_pin ON public.biometric_templates (company_id, device_user_pin);
          DO $$ BEGIN
            ALTER TABLE public.biometric_templates DROP CONSTRAINT IF EXISTS uq_bio_tpl;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_bio_tpl_tenant') THEN
              ALTER TABLE public.biometric_templates ADD CONSTRAINT uq_bio_tpl_tenant UNIQUE (company_id, device_user_pin, template_type, finger_id);
            END IF;
          END $$;
        `
      },
      {
        name: 'employee_biometric_profiles',
        sql: `
          ALTER TABLE public.employee_biometric_profiles ALTER COLUMN id TYPE VARCHAR(255);
          ALTER TABLE public.employee_biometric_profiles ADD COLUMN IF NOT EXISTS company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default';
          UPDATE public.employee_biometric_profiles SET company_id = 'comp_primary_default' WHERE company_id IS NULL;
          CREATE INDEX IF NOT EXISTS idx_emp_bio_comp_pin ON public.employee_biometric_profiles (company_id, device_user_pin);
          DO $$ BEGIN
            ALTER TABLE public.employee_biometric_profiles DROP CONSTRAINT IF EXISTS employee_biometric_profiles_employee_id_key;
            ALTER TABLE public.employee_biometric_profiles DROP CONSTRAINT IF EXISTS employee_biometric_profiles_device_user_pin_key;
            DROP INDEX IF EXISTS idx_emp_bio_pin_unique;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_emp_bio_prof_comp_emp') THEN
              ALTER TABLE public.employee_biometric_profiles ADD CONSTRAINT uq_emp_bio_prof_comp_emp UNIQUE (company_id, employee_id);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_emp_bio_prof_comp_pin') THEN
              ALTER TABLE public.employee_biometric_profiles ADD CONSTRAINT uq_emp_bio_prof_comp_pin UNIQUE (company_id, device_user_pin);
            END IF;
          END $$;
        `
      },
      {
        name: 'biometric_raw_punches',
        sql: `
          ALTER TABLE public.biometric_raw_punches ADD COLUMN IF NOT EXISTS company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default';
          UPDATE public.biometric_raw_punches SET company_id = 'comp_primary_default' WHERE company_id IS NULL;
          CREATE INDEX IF NOT EXISTS idx_raw_punches_comp_time ON public.biometric_raw_punches (company_id, punch_time DESC);
          CREATE INDEX IF NOT EXISTS idx_raw_punches_comp_emp ON public.biometric_raw_punches (company_id, employee_id);
        `
      },
      {
        name: 'biometric_device_users',
        sql: `
          ALTER TABLE public.biometric_device_users ADD COLUMN IF NOT EXISTS company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default';
          UPDATE public.biometric_device_users SET company_id = 'comp_primary_default' WHERE company_id IS NULL;
          CREATE INDEX IF NOT EXISTS idx_bio_dev_users_comp ON public.biometric_device_users (company_id, device_serial);
          DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_dev_emp_pin')
               AND NOT EXISTS (
                 SELECT 1 FROM pg_indexes
                 WHERE schemaname = 'public' AND tablename = 'biometric_device_users'
                   AND indexdef ILIKE '%UNIQUE%(%device_serial%device_user_pin%)'
               ) THEN
              ALTER TABLE public.biometric_device_users ADD CONSTRAINT uq_dev_emp_pin UNIQUE (device_serial, device_user_pin);
            END IF;
          END $$;
        `
      },
      {
        name: 'employee_branch_pins',
        sql: `
          ALTER TABLE public.employee_branch_pins ADD COLUMN IF NOT EXISTS company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default';
          UPDATE public.employee_branch_pins SET company_id = 'comp_primary_default' WHERE company_id IS NULL;
          DO $$ BEGIN
            ALTER TABLE public.employee_branch_pins DROP CONSTRAINT IF EXISTS uq_emp_branch_pin;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_emp_branch_pin_comp') THEN
              ALTER TABLE public.employee_branch_pins ADD CONSTRAINT uq_emp_branch_pin_comp UNIQUE (company_id, employee_id, branch_id);
            END IF;
          END $$;
        `
      },
      {
        name: 'biometric_commands_and_logs',
        sql: `
          ALTER TABLE public.biometric_dispatch_logs ADD COLUMN IF NOT EXISTS company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default';
          ALTER TABLE public.biometric_device_commands ADD COLUMN IF NOT EXISTS company_id VARCHAR(50) NOT NULL DEFAULT 'comp_primary_default';
        `
      }
    ];

    for (const mig of isolatedMigrations) {
      try {
        await db.query(mig.sql);
      } catch (migErr) {
        console.warn(`[Biometric Auto-Migration Notice (${mig.name})]:`, migErr.message);
      }
    }

    // تحميل إعدادات التوقيت الحالية من قاعدة البيانات
    await loadBiometricTimeSettings(db);

    // تنظيف تلقائي فوري لأي مستخدمين وهميين ناتجين عن طوابع زمنية OPLOG السابقة
    try {
      await db.query(`DELETE FROM public.biometric_device_users WHERE device_user_pin LIKE '%:%' OR device_user_pin LIKE '%-%' OR device_user_pin !~ '^\\d+$'`);
    } catch (cleanErr) {
      // intentional: safe historical pin cleanup
    }

    console.log('📡 [Biometric Manager] جداول أجهزة البصمة، الخزنة البيومترية، سجل المستخدمين، والفروع المتعددة مفهرسة ومجهزة بنجاح.');
  } catch (err) {
    console.error('❌ [Biometric Init Tables Error]:', err.message);
  }
}

// ── محرك التحويل الصوتي الذكي للأسماء لشاشات أجهزة البصمة (Smart Transliteration) ───
export function transliterateArabicToEnglish(arabicText) {
  if (!arabicText || typeof arabicText !== 'string') return '';
  const text = arabicText.trim();
  // إذا كان النص بالفعل باللغة الإنجليزية أو أرقام فقط
  if (/^[A-Za-z0-9\s._-]+$/.test(text)) return text.slice(0, 24);

  const commonNames = {
    'احمد': 'Ahmed', 'أحمد': 'Ahmed', 'محمد': 'Mohamed', 'محمود': 'Mahmoud',
    'علي': 'Ali', 'على': 'Ali', 'عمر': 'Omar', 'عمرو': 'Amr', 'سيف': 'Sief',
    'ايهاب': 'Ehab', 'إيهاب': 'Ehab', 'شريف': 'Sherief', 'بلال': 'Belal',
    'عبدالرحمن': 'Abdelrahman', 'عبد الرحمن': 'Abdelrahman', 'عبدالله': 'Abdallah',
    'عبد الله': 'Abdallah', 'روان': 'Rawan', 'صبري': 'Sabry', 'ادهم': 'Adham',
    'أدهم': 'Adham', 'حسين': 'Hussein', 'خالد': 'Khaled', 'طه': 'Taha',
    'ابراهيم': 'Ibrahim', 'إبراهيم': 'Ibrahim', 'يوسف': 'Youssef', 'مصطفى': 'Mostafa',
    'سليم': 'Selim', 'السمان': 'Elsamman', 'حسن': 'Hassan', 'كريم': 'Karim',
    'طارق': 'Tarek', 'ياسر': 'Yasser', 'سامح': 'Sameh', 'وليد': 'Walid',
    'وائل': 'Wael', 'هاني': 'Hany', 'مروان': 'Marwan', 'زياد': 'Ziad'
  };

  const map = {
    'أ': 'A', 'إ': 'E', 'آ': 'Aa', 'ا': 'A', 'ب': 'B', 'ت': 'T', 'ث': 'Th',
    'ج': 'G', 'ح': 'H', 'خ': 'Kh', 'د': 'D', 'ذ': 'Z', 'ر': 'R', 'ز': 'Z',
    'س': 'S', 'ش': 'Sh', 'ص': 'S', 'ض': 'D', 'ط': 'T', 'ظ': 'Z', 'ع': 'A',
    'غ': 'Gh', 'ف': 'F', 'ق': 'Q', 'ك': 'K', 'ل': 'L', 'م': 'M', 'ن': 'N',
    'ه': 'H', 'و': 'W', 'ي': 'Y', 'ى': 'A', 'ة': 'a', 'ء': '', 'ئ': 'Y', 'ؤ': 'W'
  };

  const words = text.split(/\s+/);
  const translatedWords = words.map(w => {
    const cleanW = w.replace(/[ً-ْ]/g, '');
    if (commonNames[cleanW]) return commonNames[cleanW];
    let res = '';
    for (const char of cleanW) {
      res += map[char] || char;
    }
    return res;
  });

  return translatedWords.join(' ').replace(/[^a-zA-Z0-9\s._-]/g, '').trim().slice(0, 24);
}

// طابور طلبات المزامنة الشاملة لطوابع الجهاز (OpStamp Resync)
const deviceSyncStampRequests = new Map();
// تتبع جلسات الفحص الكامل لمستخدمي الماكينة لمطابقة المحذوفين (Full User Snapshot Reconciliation)
const pendingFullUserSyncSnapshots = new Map(); // sn => { startedAt, receivedPins: Set, timer, companyId }

// ── ذاكرة سريعة لحماية التكرار المتوتر بالزمن الفعلي الأصلي للبصمة ─────────────
const recentPunchDebounce = new Map(); // key: `emp_${employeeId}` => punchEpoch

export function isPunchDebounced(empId, punchEpoch, windowMs = 45000) {
  const key = `emp_${empId}`;
  const effectiveEpoch = Number(punchEpoch) || Date.now();
  const lastTime = recentPunchDebounce.get(key) || 0;
  return lastTime > 0 && Math.abs(effectiveEpoch - lastTime) < windowMs;
}

export function markPunchDebounced(empId, punchEpoch) {
  const key = `emp_${empId}`;
  const effectiveEpoch = Number(punchEpoch) || Date.now();
  recentPunchDebounce.set(key, effectiveEpoch);
  // تنظيف دوري للذاكرة المؤقتة كل 1000 مفتاح
  if (recentPunchDebounce.size > 1000) {
    const now = Date.now();
    for (const [k, ts] of recentPunchDebounce.entries()) {
      if (Math.abs(now - ts) > 3600000 * 24) recentPunchDebounce.delete(k);
    }
  }
}

export function clearPunchDebounce(empId) {
  recentPunchDebounce.delete(`emp_${empId}`);
}

function isDebounced(empId, punchEpoch, windowMs = 45000) {
  if (isPunchDebounced(empId, punchEpoch, windowMs)) {
    return true;
  }
  markPunchDebounced(empId, punchEpoch);
  return false;
}

/**
 * ⏱️ استخراج التاريخ والوقت الفعلي بتوقيت القاهرة من سجل البصمة الخام
 * يمنع تماماً ازدواج إزاحة التوقيت (+2 ساعة مرتين) عند تخزين توقيت القاهرة في عمود TIMESTAMPTZ بقاعدة بيانات UTC
 */
export function parseStoredRawPunchCairo(rawRow) {
  if (!rawRow || typeof rawRow !== 'object') {
    const nowParts = getEgyptParts(new Date());
    return { dateStr: nowParts.date, timeStr: nowParts.time, epoch: Date.now() };
  }

  const rawPayload = String(rawRow.raw_payload || '');
  const payloadMatch = rawPayload.match(/(\d{4}-\d{2}-\d{2})[\t\sT]+(\d{2}:\d{2})(?::(\d{2}))?/);
  if (payloadMatch) {
    const dateStr = payloadMatch[1];
    const timeStr = payloadMatch[2];
    const secStr = payloadMatch[3] || '00';
    return {
      dateStr,
      timeStr,
      epoch: parseEgyptTimeToEpoch(`${dateStr} ${timeStr}:${secStr}`)
    };
  }

  const rawPt = rawRow.punch_time;
  if (typeof rawPt === 'string' && /[+-]\d{2}:?\d{2}$/.test(rawPt.trim())) {
    const dt = new Date(rawPt);
    if (!Number.isNaN(dt.getTime())) {
      const parts = getEgyptParts(dt);
      return { dateStr: parts.date, timeStr: parts.time, epoch: dt.getTime() };
    }
  }

  const dt = rawPt instanceof Date ? rawPt : new Date(rawPt);
  if (!Number.isNaN(dt.getTime())) {
    // العمود TIMESTAMPTZ يخزن نص وقت القاهرة بدون إزاحة داخل UTC في جلسات Postgres=UTC
    const iso = dt.toISOString();
    const dateStr = iso.slice(0, 10);
    const timeStr = iso.slice(11, 16);
    const secStr = iso.slice(17, 19) || '00';
    return {
      dateStr,
      timeStr,
      epoch: parseEgyptTimeToEpoch(`${dateStr} ${timeStr}:${secStr}`)
    };
  }

  const fallback = getEgyptParts(new Date());
  return { dateStr: fallback.date, timeStr: fallback.time, epoch: Date.now() };
}

function isBiometricShiftClosed(s) {
  if (!s || typeof s !== 'object') return false;
  if (s.status === 'completed' || s.status === 'cancelled' || s.isCancelled) return true;
  return Boolean(
    s.timeOut &&
    s.timeOut !== '' &&
    s.timeOut !== '—' &&
    s.timeOut !== '-' &&
    s.timeOut !== 'قيد العمل الآن' &&
    s.timeOut !== 'قيد العمل' &&
    !s.isLiveActive
  );
}

export function isEmployeeShiftMatch(shift, possibleEmpKeys = []) {
  if (!shift || typeof shift !== 'object') return false;
  return possibleEmpKeys.some(k =>
    String(shift.employeeId || '') === String(k) ||
    (shift.employeeCode && String(shift.employeeCode) === String(k))
  );
}

export function getShiftStartEpoch(shift) {
  if (!shift || typeof shift !== 'object') return 0;
  const rawEp = Number(shift.startEpoch);
  if (Number.isFinite(rawEp) && rawEp > 0) return rawEp;
  const d = String(shift.actualPunchDate || shift.date || '').slice(0, 10);
  const t = String(shift.timeIn || '00:00').slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return 0;
  return parseEgyptTimeToEpoch(`${d} ${t}:00`);
}

export function isSafetyValveAutoClosedShift(shift) {
  if (!shift || typeof shift !== 'object') return false;
  if (shift.punchOutSource === 'biometric_device' || shift.punchOutDeviceSerial) return false;
  if (shift.autoClosedBySafetyValve === true) return true;
  const label = String(shift.statusLabel || '');
  const notes = `${String(shift.notes || '')} ${String(shift.note || '')}`;
  return (
    label.includes('صمام الأمان') ||
    notes.includes('أغلقت بواسطة صمام الأمان') ||
    notes.includes('أغلقت تلقائياً لتجاوز')
  );
}

export function stripSafetyValveNote(notesStr) {
  const cleaned = String(notesStr || '')
    .replace(/\s*\|?\s*\[أغلقت بواسطة صمام الأمان[^\]]*\]/g, '')
    .replace(/\s*\|?\s*\[أغلقت تلقائياً لتجاوز[^\]]*\]/g, '')
    .replace(/^\s*\|\s*/, '')
    .trim();
  return cleaned;
}

/**
 * 🛡️ التحقق مما إذا كانت بصمة حضور خام قد أُغلقت ورديتها فعلاً (عبر الإدارة أو الكشك أو اللمسة الواحدة)
 * لمنع استرداد بصمة منتهية وتحويل دخول اليوم التالي إلى انصراف خاطئ
 */
export function isRawCheckInAlreadyClosed({
  lastInDateStr,
  lastInTime,
  lastInEpoch,
  currentShifts = [],
  possibleEmpKeys = [],
  endedEmpIds = new Set()
}) {
  const keys = Array.isArray(possibleEmpKeys) ? possibleEmpKeys.map(String) : [];
  if (endedEmpIds instanceof Set && keys.some(k => endedEmpIds.has(k))) {
    return true;
  }

  const targetDate = String(lastInDateStr || '').slice(0, 10);
  const targetTime = String(lastInTime || '').slice(0, 5);
  const [tH, tM] = targetTime.split(':').map(Number);
  const targetMins = (!isNaN(tH) && !isNaN(tM)) ? (tH * 60 + tM) : null;

  return (Array.isArray(currentShifts) ? currentShifts : []).some(s => {
    if (!s || !isBiometricShiftClosed(s)) return false;
    const empMatches = keys.some(k =>
      String(s.employeeId || '') === k ||
      (s.employeeCode && String(s.employeeCode) === k)
    );
    if (!empMatches) return false;

    if (lastInEpoch && s.startEpoch && Math.abs(Number(s.startEpoch) - Number(lastInEpoch)) <= 5 * 60 * 1000) {
      return true;
    }

    const sDate = String(s.actualPunchDate || s.date || '').slice(0, 10);
    const sDateOp = String(s.date || '').slice(0, 10);
    if (sDate !== targetDate && sDateOp !== targetDate) return false;

    const sIn = String(s.timeIn || '').slice(0, 5);
    const [sH, sM] = sIn.split(':').map(Number);
    if (targetMins !== null && !isNaN(sH) && !isNaN(sM) && Math.abs((sH * 60 + sM) - targetMins) <= 15) {
      return true;
    }

    const sOut = String(s.timeOut || '').slice(0, 5);
    const sOutDate = String(s.timeOutDate || (sOut && sIn && sOut <= sIn ? getNextDateStr(sDateOp || sDate) : (sDateOp || sDate))).slice(0, 10);
    if (sOut && targetTime && targetDate) {
      const diffToOut = calculatePunchMinutesDiff(targetDate, targetTime, sOutDate, sOut);
      if (diffToOut >= 0 && diffToOut <= 18 * 60) {
        return true;
      }
    }
    return false;
  });
}

/**
 * 🛡️ تحديد ما إذا كانت بصمة الجهاز تقع ضمن نطاق وردية يدوية مغلقة أم أنها بداية وردية جديدة لاحقة (مثل الوردية الليلية)
 */
export function shouldGuardClosedManualShift({ existingShift, datePart, timePart }) {
  if (!existingShift || typeof existingShift !== 'object') return false;
  const isManualAdmin = Boolean(
    existingShift.isManual === true ||
    existingShift.manualPunch === true ||
    existingShift.source === 'manual_admin' ||
    existingShift.appliedRequestId
  );
  if (!isManualAdmin) return false;
  if (!existingShift.timeOut || existingShift.timeOut === '—' || existingShift.timeOut === 'قيد العمل الآن') {
    return false;
  }

  const exStartDate = String(existingShift.actualPunchDate || existingShift.date || datePart).slice(0, 10);
  const exIn = String(existingShift.timeIn || '00:00').slice(0, 5);
  const exOut = String(existingShift.timeOut || '').slice(0, 5);
  const exEndDate = String(
    existingShift.timeOutDate ||
    (exOut <= exIn ? getNextDateStr(exStartDate) : exStartDate)
  ).slice(0, 10);

  const minsFromStart = calculatePunchMinutesDiff(exStartDate, exIn, datePart, timePart);
  const minsAfterEnd = calculatePunchMinutesDiff(exEndDate, exOut, datePart, timePart);

  // نحمي الوردية اليدوية إذا كانت البصمة داخل نافذة الوردية أو خلال 90 دقيقة من نهايتها
  // أما إذا مر أكثر من 90 دقيقة على انتهائها (مثل وردية صباحية انتهت 09:20 ثم حضور ليلي 23:52) فهي وردية جديدة مشروعة
  return minsFromStart >= -60 && minsAfterEnd <= 90;
}

// ── طابور أوامر الأجهزة (Persistent + Memory Fallback Device Command Queue) ────
const deviceCommandQueues = new Map(); // key: serialNumber => Array of command strings

function normalizeAdmsCommandText(cmdString) {
  const trimmed = String(cmdString || '').trim();
  if (!trimmed) return '';
  if (/^C:[^:]+:/i.test(trimmed)) return trimmed;
  return `C:${Date.now()}:${trimmed}`;
}

export function queueDeviceCommand(serialNumber, cmdString, cmdType = 'USER_UPDATE', companyId = 'comp_primary_default') {
  if (!serialNumber || !cmdString) return;
  const normalizedCmd = normalizeAdmsCommandText(cmdString);

  // منع تكرار أوامر الفحص (CHECK/PING) أو إعادة التشغيل (REBOOT) في حال وجود أمر سابق معلق لم ينفذ بعد
  const isDedupedCheck = (cmdType === 'PING' || cmdType === 'DEVICE_CHECK' || normalizedCmd.includes(':CHECK'));
  const isDedupedReboot = (cmdType === 'REBOOT' || normalizedCmd.endsWith(':REBOOT'));
  if (isDedupedCheck || isDedupedReboot) {
    if (globalDb) {
      const sqlFilter = isDedupedReboot
        ? `(command_type = 'REBOOT' OR command_text LIKE '%:REBOOT')`
        : `(command_type IN ('PING', 'DEVICE_CHECK') OR command_text LIKE '%:CHECK')`;
      globalDb.query(
        `UPDATE public.biometric_device_commands 
         SET status = 'CANCELLED', acknowledged_at = CURRENT_TIMESTAMP 
         WHERE device_serial = $1 AND ${sqlFilter} AND status = 'PENDING'`,
        [serialNumber]
      ).catch(() => {});
    }
  }

  // 1. إضافة للذاكرة المؤقتة للاستجابة اللحظية مع تصفية الأوامر المكررة
  const list = deviceCommandQueues.get(serialNumber) || [];
  const filteredList = isDedupedCheck
    ? list.filter(c => !c.includes(':CHECK'))
    : (isDedupedReboot ? list.filter(c => !c.endsWith(':REBOOT')) : list);
  filteredList.push(normalizedCmd);
  deviceCommandQueues.set(serialNumber, filteredList);

  // 2. حفظ دائم في قاعدة البيانات لضمان عدم ضياع الأوامر عند إعادة تشغيل السيرفر
  if (globalDb) {
    globalDb.query(
      `INSERT INTO public.biometric_device_commands (company_id, device_serial, command_text, command_type, status)
       VALUES ($1, $2, $3, $4, 'PENDING')`,
      [companyId || 'comp_primary_default', serialNumber, normalizedCmd, cmdType]
    ).catch(e => console.warn('[Biometric Command Queue DB Error]:', e.message));
  }
}

/**
 * جدولة أمر جهاز بصمة بشكل متسلسل مضمون في PostgreSQL وإرجاع معرفه الحقيقي (DB ID)
 * تُستخدم للأوامر الحرجة (مثل التسجيل المركزي وإعادة التسجيل والحذف وسحب القوالب) لضمان عدم سباق الطابور
 */
export async function queueDeviceCommandAsync(
  serialNumber,
  cmdString,
  cmdType = 'USER_UPDATE',
  dbClient = globalDb,
  companyId = 'comp_primary_default'
) {
  if (!serialNumber || !cmdString) return null;
  const normalizedCmd = normalizeAdmsCommandText(cmdString);

  if (dbClient) {
    try {
      const res = await dbClient.query(
        `INSERT INTO public.biometric_device_commands (company_id, device_serial, command_text, command_type, status)
         VALUES ($1, $2, $3, $4, 'PENDING')
         RETURNING id`,
        [companyId || 'comp_primary_default', serialNumber, normalizedCmd, cmdType]
      );
      const insertedId = res?.rows?.[0]?.id || null;
      return insertedId;
    } catch (err) {
      console.warn('[Biometric Command Async Queue DB Error]:', err.message);
    }
  }

  // احتياطي فوري في الذاكرة فقط إذا تعذر الإدراج في قاعدة البيانات
  const list = deviceCommandQueues.get(serialNumber) || [];
  list.push(normalizedCmd);
  deviceCommandQueues.set(serialNumber, list);
  return null;
}

/**
 * دالة موحدة وآمنة لربط وتحديث الملف البيومتري للموظف (employee_biometric_profiles)
 * تحترم القيود المركبة (company_id, employee_id) و (company_id, device_user_pin)
 * وتحرر الأكواد اليتيمة لموظفين محذوفين من HR بأرشفة آمنة دون فقدان أي قوالب أو حركات
 */
export async function upsertEmployeeBiometricProfile(
  dbClient,
  { companyId = 'comp_primary_default', employeeId, preferredPin = null, notes = '', allowAutoMintPin = false, employees = [] }
) {
  if (!dbClient) throw new Error('Database client is required');
  const compId = String(companyId || 'comp_primary_default').trim() || 'comp_primary_default';
  const empId = String(employeeId || '').trim();
  if (!empId) throw new Error('معرف الموظف مطلوب لربط البصمة');

  // 1. فحص الملف الحالي للموظف داخل نفس المؤسسة
  const existingQ = await dbClient.query(
    `SELECT id, device_user_pin FROM public.employee_biometric_profiles
     WHERE company_id = $1 AND employee_id = $2
     LIMIT 1`,
    [compId, empId]
  );
  const existingPin = existingQ.rows?.[0]?.device_user_pin
    ? String(existingQ.rows[0].device_user_pin).trim()
    : '';

  let candidatePin = (preferredPin !== undefined && preferredPin !== null && String(preferredPin).trim() !== '')
    ? String(preferredPin).trim()
    : existingPin;

  // 2. التحقق من رقمية الـ PIN (أجهزة ZKTeco تقبل أرقاماً فقط حتى 10 خانات)
  const isValidNumericPin = (val) => /^\d{1,10}$/.test(String(val || '').trim()) && Number(val) > 0;

  if (!isValidNumericPin(candidatePin)) {
    if (isValidNumericPin(existingPin)) {
      candidatePin = existingPin;
    } else if (allowAutoMintPin) {
      const maxQ = await dbClient.query(
        `SELECT COALESCE(MAX(NULLIF(regexp_replace(device_user_pin, '\\D', '', 'g'), '')::bigint), 1000) AS max_pin
         FROM public.employee_biometric_profiles
         WHERE company_id = $1`,
        [compId]
      );
      let nextNum = Math.max(1001, Number(maxQ.rows?.[0]?.max_pin || 1000) + 1);
      for (let attempt = 0; attempt < 50; attempt++) {
        const tryPin = String(nextNum + attempt);
        const takenQ = await dbClient.query(
          `SELECT 1 FROM public.employee_biometric_profiles
           WHERE company_id = $1 AND device_user_pin = $2
           LIMIT 1`,
          [compId, tryPin]
        );
        const hrCodeTaken = Array.isArray(employees) && employees.some(
          e => String(e.id) !== empId && (String(e.code || '').trim() === tryPin || String(e.biometricPin || '').trim() === tryPin)
        );
        if ((!takenQ.rows || takenQ.rows.length === 0) && !hrCodeTaken) {
          candidatePin = tryPin;
          break;
        }
      }
    }
  }

  if (!isValidNumericPin(candidatePin)) {
    const err = new Error('رقم البصمة (PIN) للموظف غير صالح؛ يجب أن يكون رقماً صحيحاً (1-10 أرقام) بدون حروف');
    err.statusCode = 400;
    throw err;
  }

  // 3. التحقق الاستباقي من عدم حجز نفس الـ PIN لموظف آخر داخل نفس المؤسسة (حماية قيد uq_emp_bio_prof_comp_pin)
  const conflictQ = await dbClient.query(
    `SELECT id, employee_id, device_user_pin
     FROM public.employee_biometric_profiles
     WHERE company_id = $1 AND device_user_pin = $2 AND employee_id <> $3
     LIMIT 1`,
    [compId, candidatePin, empId]
  );
  if (conflictQ.rows && conflictQ.rows.length > 0) {
    const ownerEmpId = conflictQ.rows[0].employee_id;
    const hrEmployees = Array.isArray(employees) ? employees : [];
    const activeOwnerEmp = hrEmployees.find(e => String(e.id) === String(ownerEmpId));

    // إذا كان صاحب هذا الـ PIN غير موجود إطلاقاً في قائمة موظفي HR الحالية (سجل يتيم لموظف محذوف)،
    // نحرر الـ PIN بأمان مع أرشفته في biometric_pin_history دون مسح أي قوالب أو حركات تاريخية
    if (hrEmployees.length > 0 && !activeOwnerEmp) {
      try {
        await dbClient.query(
          `INSERT INTO public.biometric_pin_history
           (company_id, employee_id, employee_name, old_pin, new_pin, changed_by, reason)
           VALUES ($1, $2, $3, $4, $5, 'SYSTEM_AUTO', 'تحرير تلقائي لكود PIN يتيم لموظف غير موجود في HR')`,
          [compId, String(ownerEmpId), `موظف سابق (${ownerEmpId})`, candidatePin, candidatePin]
        );
      } catch { /* non-blocking audit */ }
      await dbClient.query(
        `DELETE FROM public.employee_biometric_profiles
         WHERE company_id = $1 AND employee_id = $2 AND device_user_pin = $3`,
        [compId, String(ownerEmpId), candidatePin]
      );
      console.log(`[Biometric Profile Auto-Heal] 🧹 تم تحرير الكود اليتيم (PIN: ${candidatePin}) من الموظف غير الموجود (${ownerEmpId}) لصالح (${empId})`);
    } else {
      let ownerName = activeOwnerEmp?.name || '';
      if (!ownerName) {
        try {
          const duQ = await dbClient.query(
            `SELECT display_name FROM public.biometric_device_users
             WHERE employee_id = $1 OR (device_user_pin = $2 AND (company_id = $3 OR company_id IS NULL))
             ORDER BY last_synced_at DESC NULLS LAST LIMIT 1`,
            [String(ownerEmpId), candidatePin, compId]
          );
          ownerName = duQ.rows?.[0]?.display_name || '';
        } catch {}
      }
      if (!ownerName) {
        try {
          const tplQ = await dbClient.query(
            `SELECT employee_name FROM public.biometric_templates
             WHERE company_id = $1 AND (employee_id = $2 OR device_user_pin = $3) AND employee_name IS NOT NULL
             LIMIT 1`,
            [compId, String(ownerEmpId), candidatePin]
          );
          ownerName = tplQ.rows?.[0]?.employee_name || '';
        } catch {}
      }
      if (!ownerName && hrEmployees.length > 0) {
        ownerName = hrEmployees.find(e => String(e.code || '').trim() === candidatePin || String(e.biometricPin || '').trim() === candidatePin)?.name || '';
      }

      const ownerLabel = ownerName ? `${ownerName} (${ownerEmpId})` : ownerEmpId;
      const conflictErr = new Error(
        `رقم البصمة (PIN: ${candidatePin}) محجوز بالفعل للموظف: ${ownerLabel} داخل نفس المؤسسة. يرجى تعديل كود الموظف أو فك ربطه من تبويب (ربط أرقام الموظفين PIN) أولاً لمنع تضارب البصمات.`
      );
      conflictErr.statusCode = 409;
      conflictErr.code = 'PIN_CONFLICT';
      conflictErr.ownerEmployeeId = ownerEmpId;
      conflictErr.ownerEmployeeName = ownerName || null;
      conflictErr.candidatePin = candidatePin;
      throw conflictErr;
    }
  }

  const rowId = existingQ.rows?.[0]?.id || `map_${compId}_${empId}_${Date.now()}`;
  const upsertQ = await dbClient.query(
    `INSERT INTO public.employee_biometric_profiles (id, company_id, employee_id, device_user_pin, notes, updated_at)
     VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
     ON CONFLICT (company_id, employee_id) DO UPDATE SET
       device_user_pin = EXCLUDED.device_user_pin,
       notes = COALESCE(NULLIF(EXCLUDED.notes, ''), public.employee_biometric_profiles.notes),
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [rowId, compId, empId, candidatePin, notes || '']
  );

  return {
    pin: candidatePin,
    profile: upsertQ.rows?.[0] || { id: rowId, company_id: compId, employee_id: empId, device_user_pin: candidatePin }
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// 💬 قوالب ومحرك إشعارات واتساب الذكي الموحد (Universal Attendance WhatsApp Engine)
// يدعم أجهزة البصمة MB20 وكشك البصمة الإلكترونية بمفاتيح تحكم وقوالب مستقلة
// ══════════════════════════════════════════════════════════════════════════════

const LEGACY_ATTENDANCE_TEMPLATES_WITHOUT_CODE = {
  admin_check_in: `🔔 *إشعار تسجيل حضور لحظي* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,
  employee_check_in: `👋 *مرحباً بك يا د/ {employee_name}* 🌟
━━━━━━━━━━━━━━━━━━━━━━
✅ *تم تسجيل حضورك بنجاح* 🟢
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
🧬 *طريقة التبصيم:* {verify_type}
━━━━━━━━━━━━━━━━━━━━━━
✨ نتمنى لك يوماً موفقاً ومثمراً مليئاً بالإنجاز والعطاء!
🏛️ _{company_name}_`,
  admin_check_out: `🔔 *إشعار تسجيل انصراف لحظي* 🔴
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
⏱️ *ساعات العمل:* {shift_hours}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,
  employee_check_out: `👋 *شكراً لك يا د/ {employee_name}* 🌟
━━━━━━━━━━━━━━━━━━━━━━
✅ *تم تسجيل انصرافك بنجاح* 🔴
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
⏱️ *إجمالي ساعات العمل:* {shift_hours}
━━━━━━━━━━━━━━━━━━━━━━
🌟 شكراً جزيلاً لجهودك وعطائك المتميز اليوم، ودمت بخير وسعادة!
🏛️ _{company_name}_`,
  admin_break_start: `☕ *إشعار بدء استراحة (Break Start)* 🟡
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *وقت البدء:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
📱 *المصدر:* كشك البصمة الإلكترونية الذكي
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,
  employee_break_start: `☕ *استراحة هنيئة يا د/ {employee_name}* 🌿
━━━━━━━━━━━━━━━━━━━━━━
⏸️ *تم تسجيل بدء استراحتك بنجاح*
🏢 *الفرع:* {branch_name}
🕒 *وقت الخروج للراحة:* {time}
━━━━━━━━━━━━━━━━━━━━━━
🌿 نرجو لك وقتاً طيباً لتجديد طاقتك والعودة بهمة ونشاط!
🏛️ _{company_name}_`,
  admin_break_end: `⚡ *إشعار انتهاء الاستراحة والعودة للعمل* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *وقت العودة:* {time} | {date}
⏱️ *مدة الاستراحة:* {break_duration}
📌 *الحركة:* {action_icon} {action}
📱 *المصدر:* كشك البصمة الإلكترونية الذكي
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,
  employee_break_end: `👋 *أهلاً بك مجدداً يا د/ {employee_name}* ⚡
━━━━━━━━━━━━━━━━━━━━━━
▶️ *تم تسجيل العودة واستئناف العمل بنجاح*
🏢 *الفرع:* {branch_name}
🕒 *وقت استئناف العمل:* {time}
⏱️ *مدة الاستراحة:* {break_duration}
━━━━━━━━━━━━━━━━━━━━━━
💪 طاقة متجددة وعمل موفق ومتميز بإذن الله!
🏛️ _{company_name}_`,
  open_shift_15h_warning: `⏰ *تنبيه أمان: وردية عمل مفتوحة تجاوزت 15 ساعة دون انصراف* ⚠️
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name}
🏢 *الفرع:* {branch_name}
🕒 *وقت وتاريخ الدخول:* {start_time} | {start_date}
⏳ *ساعات العمل المنقضية:* {elapsed_hours}
━━━━━━━━━━━━━━━━━━━━━━
⚠️ نرجو التكرم بالتأكد من تسجيل بصمة الانصراف أو إغلاق الوردية يدوياً منعاً للإغلاق التلقائي بصمام الأمان بعد 20 ساعة.
🏛️ _{company_name}_`
};

export const DEFAULT_ATTENDANCE_TEMPLATES = {
  admin_check_in: `🔔 *إشعار تسجيل حضور لحظي* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,

  employee_check_in: `👋 *مرحباً بك يا د/ {employee_name}* *(كود: {employee_code})* 🌟
━━━━━━━━━━━━━━━━━━━━━━
✅ *تم تسجيل حضورك بنجاح* 🟢
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
🧬 *طريقة التبصيم:* {verify_type}
━━━━━━━━━━━━━━━━━━━━━━
✨ نتمنى لك يوماً موفقاً ومثمراً مليئاً بالإنجاز والعطاء!
🏛️ _{company_name}_`,

  admin_check_out: `🔔 *إشعار تسجيل انصراف لحظي* 🔴
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
⏱️ *ساعات العمل:* {shift_hours}
🧬 *وسيلة التحقق:* {verify_type}
📟 *الجهاز / المصدر:* {device_name}
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,

  employee_check_out: `👋 *شكراً لك يا د/ {employee_name}* *(كود: {employee_code})* 🌟
━━━━━━━━━━━━━━━━━━━━━━
✅ *تم تسجيل انصرافك بنجاح* 🔴
🏢 *الفرع:* {branch_name}
🕒 *الوقت:* {time} | {date}
⏱️ *إجمالي ساعات العمل:* {shift_hours}
━━━━━━━━━━━━━━━━━━━━━━
🌟 شكراً جزيلاً لجهودك وعطائك المتميز اليوم، ودمت بخير وسعادة!
🏛️ _{company_name}_`,

  admin_break_start: `☕ *إشعار بدء استراحة (Break Start)* 🟡
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *وقت البدء:* {time} | {date}
📌 *الحركة:* {action_icon} {action}
📱 *المصدر:* كشك البصمة الإلكترونية الذكي
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,

  employee_break_start: `☕ *استراحة هنيئة يا د/ {employee_name}* *(كود: {employee_code})* 🌿
━━━━━━━━━━━━━━━━━━━━━━
⏸️ *تم تسجيل بدء استراحتك بنجاح*
🏢 *الفرع:* {branch_name}
🕒 *وقت الخروج للراحة:* {time}
━━━━━━━━━━━━━━━━━━━━━━
🌿 نرجو لك وقتاً طيباً لتجديد طاقتك والعودة بهمة ونشاط!
🏛️ _{company_name}_`,

  admin_break_end: `⚡ *إشعار انتهاء الاستراحة والعودة للعمل* 🟢
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *وقت العودة:* {time} | {date}
⏱️ *مدة الاستراحة:* {break_duration}
📌 *الحركة:* {action_icon} {action}
📱 *المصدر:* كشك البصمة الإلكترونية الذكي
━━━━━━━━━━━━━━━━━━━━━━
🏛️ _{company_name}_`,

  employee_break_end: `👋 *أهلاً بك مجدداً يا د/ {employee_name}* *(كود: {employee_code})* ⚡
━━━━━━━━━━━━━━━━━━━━━━
▶️ *تم تسجيل العودة واستئناف العمل بنجاح*
🏢 *الفرع:* {branch_name}
🕒 *وقت استئناف العمل:* {time}
⏱️ *مدة الاستراحة:* {break_duration}
━━━━━━━━━━━━━━━━━━━━━━
💪 طاقة متجددة وعمل موفق ومتميز بإذن الله!
🏛️ _{company_name}_`,

  device_offline: `⚠️ *تحذير: انقطاع اتصال جهاز بصمة (Device Offline)*
━━━━━━━━━━━━━━━━━━━━━━
📟 *الجهاز:* {device_name}
🏢 *الفرع:* {branch_name}
🔢 *الرقم التسلسلي:* {device_serial}
⏱️ *آخر ظهور (Ping):* {last_seen}
⏳ *مدة الانقطاع:* {offline_duration}
━━━━━━━━━━━━━━━━━━━━━━
⚠️ يُرجى فحص راوتر الإنترنت أو كابل الشبكة ومصدر كهرباء الجهاز بالفرع.
🏛️ _{company_name}_`,

  device_online: `🟢 *إشعار: عودة اتصال جهاز البصمة بالإنترنت (Device Online)*
━━━━━━━━━━━━━━━━━━━━━━
📟 *الجهاز:* {device_name}
🏢 *الفرع:* {branch_name}
🔢 *الرقم التسلسلي:* {device_serial}
🕒 *وقت العودة:* {time} | {date}
🌐 *عنوان IP:* {client_ip}
⏱️ *مزامنة التوقيت:* {time_sync_status}
━━━━━━━━━━━━━━━━━━━━━━
✅ تم استعادة الاتصال السحابي بالكامل وتأكيد نبض الماكينة.
🏛️ _{company_name}_`,

  reconciliation_report: `📊 *تقرير التسوية التلقائي بعد الاسترداد (Post-Recovery Reconciliation)*
━━━━━━━━━━━━━━━━━━━━━━
🏢 *الفرع:* {branch_name}
📟 *الجهاز:* {device_name}
🕒 *وقت المزامنة:* {sync_time} | {sync_date}
━━━━━━━━━━━━━━━━━━━━━━
📥 *إجمالي البصمات المستردة:* {total_punches} حركة
⏱️ *نطاق فترة التبصيم:* من {period_from} إلى {period_to}
🟢 *حركات الحضور:* {check_in_count}
🔴 *حركات الانصراف:* {check_out_count}
👥 *ملخص حركات الموظفين:*
{employees_summary}
━━━━━━━━━━━━━━━━━━━━━━
✅ تمت معالجة وتسوية كافة الورديات بنجاح بالترتيب الزمني الدقيق وحساب ساعات العمل تلقائياً دون أي تضارب.
🏛️ _{company_name}_`,

  open_shift_15h_warning: `⏰ *تنبيه أمان: وردية عمل مفتوحة تجاوزت 15 ساعة دون انصراف* ⚠️
━━━━━━━━━━━━━━━━━━━━━━
👤 *الموظف:* {employee_name} *(كود: {employee_code})*
🏢 *الفرع:* {branch_name}
🕒 *وقت وتاريخ الدخول:* {start_time} | {start_date}
⏳ *ساعات العمل المنقضية:* {elapsed_hours}
━━━━━━━━━━━━━━━━━━━━━━
⚠️ نرجو التكرم بالتأكد من تسجيل بصمة الانصراف أو إغلاق الوردية يدوياً منعاً للإغلاق التلقائي بصمام الأمان بعد 20 ساعة.
🏛️ _{company_name}_`
};

export function resolveBiometricTemplateWithUpgrade(customTemplates, key) {
  const rawCustom = customTemplates && typeof customTemplates === 'object' ? customTemplates[key] : null;
  if (!rawCustom || typeof rawCustom !== 'string' || !rawCustom.trim()) {
    return DEFAULT_ATTENDANCE_TEMPLATES[key];
  }
  const legacyDefault = LEGACY_ATTENDANCE_TEMPLATES_WITHOUT_CODE[key];
  if (legacyDefault && rawCustom.trim() === legacyDefault.trim()) {
    return DEFAULT_ATTENDANCE_TEMPLATES[key];
  }
  return rawCustom;
}

/**
 * دالة مساعدة لاستبدال المتغيرات الذكية في نصوص قوالب واتساب
 */
export function formatAttendanceAlert(template, vars = {}) {
  let text = String(template || '');
  for (const [k, v] of Object.entries(vars)) {
    const reg = new RegExp(`{${k}}`, 'g');
    text = text.replace(reg, v !== undefined && v !== null ? String(v) : '');
  }
  return text;
}

let _biometricOutboxDb = null;
let _biometricOutboxRedis = null;

export function setBiometricOutboxContext({ db = null, redis = null } = {}) {
  if (db) _biometricOutboxDb = db;
  if (redis) _biometricOutboxRedis = redis;
}

/**
 * دالة إرسال رسالة واتساب مباشرة وموحدة عبر خادم واتساب (مع حفظ تلقائي في Outbox عند الفشل)
 */
export async function sendWhatsAppMessageDirect(phone, message, options = {}) {
  if (!phone || (!message && !options.pdfHtml && !options.pdfBase64)) return false;
  let normalized = String(phone).replace(/\D/g, '');
  if (normalized.startsWith('01') && normalized.length === 11) {
    normalized = '2' + normalized;
  } else if (normalized.startsWith('1') && normalized.length === 10) {
    normalized = '20' + normalized;
  }
  if (normalized.length < 9) return false;

  const targetDb = options.db || _biometricOutboxDb;
  const targetRedis = options.redis || _biometricOutboxRedis;
  if (targetDb && !options.skipOutbox) {
    const out = await sendThroughGatewayWithOutbox({
      db: targetDb,
      redis: targetRedis,
      sessionId: options.sessionId || 'hr_main',
      strictSession: Boolean(options.strictSession),
      phone: normalized,
      recipientName: options.recipientName || null,
      message: message || '',
      pdfHtml: options.pdfHtml || null,
      pdfBase64: options.pdfBase64 || null,
      fileName: options.fileName || 'document.pdf',
      requirePdf: Boolean(options.requirePdf),
      cacheKey: options.cacheKey || null,
      sourceModule: options.sourceModule || 'biometric',
      dedupeKey: options.dedupeKey || null,
      priority: options.priority ?? 5,
      expiresInHours: options.expiresInHours ?? 12,
      metadata: options.metadata || {}
    });
    return Boolean(out?.success);
  }

  const waUrls = [
    'http://hr-whatsapp-server:3100/send',
    'http://127.0.0.1:3100/send'
  ];

  const payload = {
    sessionId: options.sessionId || 'hr_main',
    phone: normalized,
    message: message || '',
    ...(options.pdfHtml ? { pdfHtml: options.pdfHtml, fileName: options.fileName || 'document.pdf' } : {}),
    ...(options.pdfBase64 ? { pdfBase64: options.pdfBase64, fileName: options.fileName || 'document.pdf' } : {})
  };

  for (const waUrl of waUrls) {
    try {
      const resp = await fetch(waUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(options.pdfHtml ? 28000 : 5000)
      });
      if (resp.ok) return true;
      if (resp.status === 503 || (resp.status >= 400 && resp.status < 500)) {
        return false;
      }
    } catch {}
  }
  return false;
}

/**
 * دالة إرسال تنبيهات المراقبة الذكية للأجهزة (Watchdog & Offline/Online Alerts)
 */
export async function dispatchWatchdogWhatsAppAlert(alertType, vars, state) {
  try {
    const org = state?.orgSettings || {};
    const alertConfig = org.biometricWhatsAppAlerts || {};
    if (alertConfig.enabled === false || alertConfig.watchdogEnabled === false) return;

    const customTemplates = alertConfig.templates || {};
    const template = resolveBiometricTemplateWithUpgrade(customTemplates, alertType);
    if (!template) return;

    const message = formatAttendanceAlert(template, {
      ...vars,
      كود_الموظف: vars.employee_code || vars.كود_الموظف || '—',
      اسم_الموظف: vars.employee_name || vars.اسم_الموظف || '',
      الفرع: vars.branch_name || vars.الفرع || '',
      اسم_المؤسسة: vars.company_name || org.companyName || org.orgName || 'مجموعة الصيدليات',
      company_name: vars.company_name || org.companyName || org.orgName || 'مجموعة الصيدليات'
    });

    const candidatePhones = [];
    if (Array.isArray(alertConfig.watchdogRecipientPhones) && alertConfig.watchdogRecipientPhones.length > 0) {
      candidatePhones.push(...alertConfig.watchdogRecipientPhones);
    } else if (Array.isArray(alertConfig.recipientPhones) && alertConfig.recipientPhones.length > 0) {
      candidatePhones.push(...alertConfig.recipientPhones);
    } else {
      if (org.generalManagerPhone) candidatePhones.push(org.generalManagerPhone);
      if (org.adminPhone) candidatePhones.push(org.adminPhone);
      if (org.ownerPhone) candidatePhones.push(org.ownerPhone);
    }

    const uniquePhones = [...new Set(candidatePhones.map(p => String(p || '').replace(/\D/g, '')).filter(p => p.length >= 9))];
    for (const phone of uniquePhones) {
      const sent = await sendWhatsAppMessageDirect(phone, message);
      if (sent) {
        console.log(`[Watchdog WhatsApp] 📡 تم إرسال تنبيه (${alertType}) إلى ${phone}`);
      }
    }
  } catch (err) {
    console.warn('[Watchdog WhatsApp Alert Error]:', err.message);
  }
}

/**
 * دالة إرسال تقرير التسوية التلقائي بعد الاسترداد (Post-Recovery Reconciliation Report)
 */
export async function dispatchReconciliationWhatsAppAlert(vars, state) {
  try {
    const org = state?.orgSettings || {};
    const alertConfig = org.biometricWhatsAppAlerts || {};
    if (alertConfig.enabled === false || alertConfig.reconciliationEnabled === false) return;

    const customTemplates = alertConfig.templates || {};
    const template = customTemplates['reconciliation_report'] || DEFAULT_ATTENDANCE_TEMPLATES['reconciliation_report'];
    if (!template) return;

    const message = formatAttendanceAlert(template, {
      ...vars,
      company_name: vars.company_name || org.companyName || org.orgName || 'مجموعة الصيدليات'
    });

    const candidatePhones = [];
    if (Array.isArray(alertConfig.reconciliationRecipientPhones) && alertConfig.reconciliationRecipientPhones.length > 0) {
      candidatePhones.push(...alertConfig.reconciliationRecipientPhones);
    } else if (Array.isArray(alertConfig.recipientPhones) && alertConfig.recipientPhones.length > 0) {
      candidatePhones.push(...alertConfig.recipientPhones);
    } else {
      if (org.generalManagerPhone) candidatePhones.push(org.generalManagerPhone);
      if (org.adminPhone) candidatePhones.push(org.adminPhone);
      if (org.ownerPhone) candidatePhones.push(org.ownerPhone);
    }

    const uniquePhones = [...new Set(candidatePhones.map(p => String(p || '').replace(/\D/g, '')).filter(p => p.length >= 9))];
    for (const phone of uniquePhones) {
      const sent = await sendWhatsAppMessageDirect(phone, message);
      if (sent) {
        console.log(`[Reconciliation WhatsApp] 📊 تم إرسال تقرير التسوية إلى ${phone}`);
      }
    }
  } catch (err) {
    console.warn('[Reconciliation WhatsApp Alert Error]:', err.message);
  }
}

/**
 * دالة إرسال إشعارات واتساب الشاملة لحركات الحضور والانصراف والاستراحة
 * تدعم:
 * 1. مفتاح مستقل لماكينات البصمة MB20 (notifyBiometricDevices).
 * 2. مفتاح مستقل لكشك البصمة الإلكترونية (notifyKioskPunches).
 * 3. حارس أمني صارم: قوالب بدء الاستراحة وإنهاء الاستراحة تُرسل حصرياً وفقط إذا كانت البصمة من كشك البصمة!
 */
export async function sendUniversalAttendanceWhatsAppAlert(punchPayload, state) {
  try {
    if (!punchPayload || typeof punchPayload !== 'object') return;

    const org = state?.orgSettings || {};
    const alertConfig = org.biometricWhatsAppAlerts || {};
    if (alertConfig.enabled === false) return;

    // توحيد مسمى الحركة
    let action = String(punchPayload.actionType || 'check_in').toLowerCase();
    if (action === 'start_shift') action = 'check_in';
    if (action === 'stop_shift' || action === 'shift_end') action = 'check_out';
    if (action === 'pause_shift') action = 'break_start';
    if (action === 'resume_shift') action = 'break_end';

    // التحقق الدقيق مما إذا كانت البصمة صادرة من كشك البصمة الإلكترونية
    const isKiosk = Boolean(
      punchPayload.isKiosk ||
      punchPayload.source === 'kiosk' ||
      punchPayload.source === 'kiosk_photo' ||
      punchPayload.source === 'kiosk_offline' ||
      punchPayload.source === 'kiosk_biometric' ||
      punchPayload.punchSource === 'kiosk' ||
      punchPayload.punchSource === 'kiosk_photo' ||
      punchPayload.punchSource === 'kiosk_offline' ||
      punchPayload.punchSource === 'kiosk_biometric' ||
      String(punchPayload.verifyType || '').toUpperCase() === 'KIOSK'
    );

    // 🛡️ [الشرط الحاسم 2]: قوالب بدء الاستراحة وإنهاء الاستراحة ترسل فقط في حالة كشك البصمة حصراً
    if (action === 'break_start' || action === 'break_end') {
      if (!isKiosk) {
        console.log(`[WhatsApp Alert Guard] ⛔ تم حجب إشعار الاستراحة (${action}) لأن مصدر البصمة ليس كشك البصمة الإلكترونية (المصدر: ${punchPayload.source || punchPayload.punchSource || 'MB20'}).`);
        return;
      }
    }

    // 🧬 [الشرط الحاسم 1]: التحقق من مفتاح تفعيل ماكينات البصمة MB20 مقابل كشك البصمة
    if (isKiosk) {
      if (alertConfig.notifyKioskPunches === false) {
        console.log(`[Attendance WhatsApp] ⏸️ تخطي الإشعار: إشعارات كشك البصمة الإلكترونية معطلة في الإعدادات.`);
        return;
      }
    } else {
      // ماكينة البصمة الفعلية ZKTeco MB20
      if (alertConfig.notifyBiometricDevices === false) {
        console.log(`[Attendance WhatsApp] ⏸️ تخطي الإشعار: إشعارات جهاز البصمة MB20 معطلة في الإعدادات.`);
        return;
      }
    }

    // التحقق من مفاتيح الحركات الفردية
    if (action === 'check_in' && alertConfig.notifyCheckIn === false) return;
    if (action === 'check_out' && alertConfig.notifyCheckOut === false) return;
    if (action === 'break_start' && alertConfig.notifyBreakStart === false) return;
    if (action === 'break_end' && alertConfig.notifyBreakEnd === false) return;

    const waUrls = [
      'http://hr-whatsapp-server:3100/send',
      'http://127.0.0.1:3100/send'
    ];

    const actionIcons = {
      check_in: '🟢',
      check_out: '🔴',
      break_start: '🟡',
      break_end: '⚡'
    };

    const actionLabels = {
      check_in: 'تسجيل حضور (Check-In)',
      check_out: 'تسجيل انصراف (Check-Out)',
      break_start: 'بدء استراحة (Break-Start)',
      break_end: 'إنهاء استراحة وعودة للعمل (Break-End)'
    };

    let verifyArabic = isKiosk ? 'كشك البصمة الإلكترونية الذكي 📱' : 'بصمة الإصبع الحيوية (MB20) 🧬';
    const vt = String(punchPayload.verifyType || '').toUpperCase();
    if (vt === 'FACE') verifyArabic = 'بصمة الوجه الذكية (Face) 👤';
    else if (vt === 'PASSWORD' || vt === 'PASS') verifyArabic = 'كلمة المرور (PIN) 🔑';
    else if (vt === 'CARD' || vt === 'RFID') verifyArabic = 'كارت ذكي (RFID) 💳';
    else if (vt.includes('PHOTO')) verifyArabic = 'صورة حية وتوثيق كشك البصمة 📸';

    const employees = Array.isArray(state?.employees) ? state.employees : [];
    const emp = punchPayload.employeeId
      ? employees.find(e =>
          e && (
            String(e.id) === String(punchPayload.employeeId) ||
            (e.code && String(e.code) === String(punchPayload.employeeId)) ||
            (e.biometricPin && String(e.biometricPin) === String(punchPayload.employeeId)) ||
            (e.pin && String(e.pin) === String(punchPayload.employeeId))
          )
        )
      : null;

    const customTemplates = alertConfig.templates || {};
    const rawAdminOverride = customTemplates[`admin_${action}`] || (action === 'check_in' ? alertConfig.adminMessageTemplate : null);
    const adminTemplate = rawAdminOverride
      ? resolveBiometricTemplateWithUpgrade({ ...customTemplates, [`admin_${action}`]: rawAdminOverride }, `admin_${action}`)
      : DEFAULT_ATTENDANCE_TEMPLATES[`admin_${action}`];
    const empTemplate = resolveBiometricTemplateWithUpgrade(customTemplates, `employee_${action}`);

    const resolvedEmpName = punchPayload.employeeName || emp?.name || 'غير معرف';
    const resolvedEmpCode = String(punchPayload.employeeCode || emp?.code || punchPayload.biometricPin || '—');
    const resolvedBranchName = punchPayload.branchName || 'الفرع الرئيسي';
    const resolvedActionLabel = actionLabels[action] || action;
    const resolvedDeviceName = punchPayload.deviceName || punchPayload.deviceSerial || (isKiosk ? 'كشك البصمة الإلكترونية' : 'ZKTeco MB20');
    const resolvedCompanyName = org.companyName || org.orgName || 'مجموعة الصيدليات';
    const resolvedShiftHours = punchPayload.shiftHours || '—';
    const resolvedBreakDuration = punchPayload.breakDuration || '—';

    const templateVars = {
      employee_name: resolvedEmpName,
      employee_code: resolvedEmpCode,
      branch_name: resolvedBranchName,
      time: punchPayload.time || '',
      date: punchPayload.date || '',
      action: resolvedActionLabel,
      action_icon: actionIcons[action] || '📌',
      verify_type: verifyArabic,
      device_name: resolvedDeviceName,
      company_name: resolvedCompanyName,
      shift_hours: resolvedShiftHours,
      break_duration: resolvedBreakDuration,
      اسم_الموظف: resolvedEmpName,
      كود_الموظف: resolvedEmpCode,
      الفرع: resolvedBranchName,
      الوقت: punchPayload.time || '',
      التاريخ: punchPayload.date || '',
      الحركة: resolvedActionLabel,
      وسيلة_التحقق: verifyArabic,
      الجهاز: resolvedDeviceName,
      اسم_المؤسسة: resolvedCompanyName,
      ساعات_العمل: resolvedShiftHours,
      مدة_الاستراحة: resolvedBreakDuration
    };

    // ── 1. إرسال إشعار فوري لهاتف الموظف نفسه (إذا كان الخيار مفعلاً) ───────────
    if (alertConfig.notifyEmployee !== false && punchPayload.employeeId) {
      const rawEmpPhone = emp?.phone || emp?.mobile || emp?.phoneNumber || emp?.whatsApp || emp?.whatsapp || '';
      let empPhone = String(rawEmpPhone).replace(/\D/g, '');
      if (empPhone.startsWith('01') && empPhone.length === 11) {
        empPhone = '2' + empPhone;
      } else if (empPhone.startsWith('1') && empPhone.length === 10) {
        empPhone = '20' + empPhone;
      }

      if (empPhone.length >= 9 && empTemplate) {
        const empMsg = formatAttendanceAlert(empTemplate, {
          ...templateVars,
          employee_name: emp?.name || resolvedEmpName,
          اسم_الموظف: emp?.name || resolvedEmpName
        });

        const sentEmp = await sendWhatsAppMessageDirect(empPhone, empMsg, {
          sessionId: 'hr_main',
          recipientName: emp?.name || resolvedEmpName,
          sourceModule: 'attendance_employee',
          dedupeKey: `att_emp_${punchPayload.employeeId}_${action}_${punchPayload.date || ''}_${punchPayload.time || ''}`,
          priority: 4,
          expiresInHours: 8,
          metadata: { employeeId: punchPayload.employeeId, action, date: punchPayload.date, time: punchPayload.time }
        });
        if (sentEmp) {
          console.log(`[Attendance WhatsApp] 📲 تم إرسال إشعار (${action}) بنجاح إلى هاتف الموظف (${emp?.name || templateVars.employee_name} - ${empPhone})`);
        }
      }
    }

    // ── 2. إرسال إشعار لهواتف الإدارة العليا المسجلة ─────────────────────────────
    const candidatePhones = [];
    if (Array.isArray(alertConfig.recipientPhones) && alertConfig.recipientPhones.length > 0) {
      candidatePhones.push(...alertConfig.recipientPhones);
    } else {
      if (org.generalManagerPhone) candidatePhones.push(org.generalManagerPhone);
      if (org.adminPhone) candidatePhones.push(org.adminPhone);
      if (org.ownerPhone) candidatePhones.push(org.ownerPhone);
      if (Array.isArray(org.systemOwners)) {
        org.systemOwners.forEach(o => { if (o?.phone) candidatePhones.push(o.phone); });
      }
    }

    const uniquePhones = [...new Set(candidatePhones.map(p => String(p || '').replace(/\D/g, '')).filter(p => p.length >= 9))];
    if (uniquePhones.length > 0 && adminTemplate) {
      const adminMsg = formatAttendanceAlert(adminTemplate, templateVars);

      for (const rawPhone of uniquePhones) {
        let phone = rawPhone;
        if (phone.startsWith('01') && phone.length === 11) phone = '2' + phone;
        else if (phone.startsWith('1') && phone.length === 10) phone = '20' + phone;

        const sentAdmin = await sendWhatsAppMessageDirect(phone, adminMsg, {
          sessionId: 'hr_main',
          recipientName: 'الإدارة العليا',
          sourceModule: 'attendance_admin',
          dedupeKey: `att_adm_${punchPayload.employeeId || resolvedEmpName}_${action}_${punchPayload.date || ''}_${punchPayload.time || ''}_${phone}`,
          priority: 4,
          expiresInHours: 8,
          metadata: { employeeId: punchPayload.employeeId, action, date: punchPayload.date, time: punchPayload.time }
        });
        if (sentAdmin) {
          console.log(`[Attendance WhatsApp] 📲 تم إرسال إشعار (${action}) بنجاح إلى الإدارة العليا (${phone})`);
        }
      }
    }
  } catch (waErr) {
    console.warn('[Attendance WhatsApp Alert Warning]:', waErr.message);
  }
}

// الاسم المستعار للتوافق العكسي
export const sendBiometricWhatsAppAlert = sendUniversalAttendanceWhatsAppAlert;

/**
 * ⏱️ تنبيه استباقي عبر واتساب للاستراحات المفتوحة التي تجاوزت 180 دقيقة (3 ساعات)
 * يرسل تذكيراً مهذباً ومباشراً لهاتف الموظف لتسجيل العودة بكشك البصمة
 */
export async function sendBreakTimeoutWarningWhatsAppAlert({ employeeId, employeeName, branchId, branchName, breakDurationMins = 180, breakStartTime = '' }, state) {
  try {
    const org = state?.orgSettings || {};
    const alertConfig = org.biometricWhatsAppAlerts || {};
    if (alertConfig.enabled === false) return;

    const waUrls = [
      'http://hr-whatsapp-server:3100/send',
      'http://127.0.0.1:3100/send'
    ];

    const employees = Array.isArray(state?.employees) ? state.employees : [];
    const emp = employees.find(e => String(e.id) === String(employeeId) || (e.code && String(e.code) === String(employeeId)));
    const targetEmpName = emp?.name || employeeName || 'الموظف';
    const targetBranchName = branchName || (state?.branches || []).find(b => String(b.id) === String(branchId))?.name || 'الفرع';

    const rawEmpPhone = emp?.phone || emp?.mobile || emp?.phoneNumber || emp?.whatsApp || emp?.whatsapp || '';
    let empPhone = String(rawEmpPhone).replace(/\D/g, '');
    if (empPhone.startsWith('01') && empPhone.length === 11) {
      empPhone = '2' + empPhone;
    } else if (empPhone.startsWith('1') && empPhone.length === 10) {
      empPhone = '20' + empPhone;
    }

    const companyName = org.companyName || org.orgName || 'مجموعة الصيدليات';
    const warningMessage = 
`🔔 *تنبيه استراحة مفتوحة* ⏱️
━━━━━━━━━━━━━━━━━━
أهلاً بك د/ *${targetEmpName}*،
نود تذكيرك بأن استراحتك بفرع *${targetBranchName}* قد بدأت ${breakStartTime ? `في تمام *${breakStartTime}* و` : ''}مضت عليها *${breakDurationMins} دقيقة (3 ساعات)* دون تسجيل بصمة عودة بكشك البصمة.

يرجى التوجه إلى كشك البصمة وتسجيل *(عودة من الاستراحة)* لضمان دقة ساعات عملك وعدم تأثر احتساب الوردية 🟢.

🏢 *${companyName}*`;

    if (empPhone.length >= 9) {
      const sentBreak = await sendWhatsAppMessageDirect(empPhone, warningMessage, {
        sessionId: 'hr_main',
        recipientName: targetEmpName,
        sourceModule: 'break_warning',
        priority: 3,
        expiresInHours: 4,
        metadata: { employeeId, branchId, breakStartTime }
      });
      if (sentBreak) {
        console.log(`[Break Warning WA] 📲 تم إرسال تنبيه تجاوز 180 دقيقة استراحة بنجاح للموظف (${targetEmpName} - ${empPhone})`);
      }
    }
  } catch (err) {
    console.warn('[Break Warning WA Error]:', err.message);
  }
}

export function getNextDateStr(dateStr) {
  try {
    const d = new Date(dateStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  } catch {
    return dateStr;
  }
}

export function getPreviousDateStr(dateStr) {
  try {
    const d = new Date(dateStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  } catch {
    return dateStr;
  }
}

export function resolveServerBranchWorkHours(empObj, branchId, stateData) {
  const bIdStr = branchId ? String(branchId).trim() : '';
  const bObj = bIdStr
    ? (stateData?.branches || []).find((b) => b && (
      String(b.id) === bIdStr ||
      (b.branchCode && String(b.branchCode).toLowerCase() === bIdStr.toLowerCase()) ||
      (b.name && String(b.name).trim().toLowerCase() === bIdStr.toLowerCase())
    ))
    : null;

  const branchMatches = (candidateId) => {
    if (!bIdStr || !candidateId) return false;
    const cStr = String(candidateId).trim();
    if (cStr.toLowerCase() === bIdStr.toLowerCase()) return true;
    if (bObj) {
      if (cStr === String(bObj.id)) return true;
      if (bObj.branchCode && cStr.toLowerCase() === String(bObj.branchCode).toLowerCase()) return true;
      if (bObj.name && cStr.toLowerCase() === String(bObj.name).trim().toLowerCase()) return true;
    }
    return false;
  };

  if (bIdStr && empObj) {
    const branchPool = [
      ...(Array.isArray(empObj.branchesDetails) ? empObj.branchesDetails : []),
      ...(Array.isArray(empObj.archivedBranchesDetails) ? empObj.archivedBranchesDetails : [])
    ];
    const matchedBd = branchPool.find((bd) => bd && (branchMatches(bd.branchId || bd.id) || (bd.branchName && bObj?.name && String(bd.branchName).trim().toLowerCase() === String(bObj.name).trim().toLowerCase())));
    if (matchedBd && parseFloat(matchedBd.workHoursPerDay) > 0) {
      return parseFloat(matchedBd.workHoursPerDay);
    }
  }
  return parseFloat(
    empObj?.workHoursPerDay ||
    empObj?.workHours ||
    (Array.isArray(empObj?.branchesDetails) && empObj.branchesDetails[0]?.workHoursPerDay) ||
    8
  ) || 8;
}

// 🗓️ دالة استخراج تفاصيل اليوم المقررة للموظف لمعرفة هل هو راحة أسبوعية أو إجازة أو وردية أو ليس له وردية
export function getEmployeeScheduledDayDetails(empObj, dateStr, stateData, targetBranchId = null) {
  if (!empObj || !dateStr) {
    return {
      isOff: false,
      isNoShift: true,
      hasApprovedRoster: false,
      type: 'no_shift',
      hours: 0,
      start: '',
      end: '',
      label: 'لم يحدد جدول شهري بعد'
    };
  }
  const empId = String(empObj.id || '');
  const empCode = String(empObj.code || '');
  const targetBIdStr = targetBranchId ? String(targetBranchId).trim() : null;
  const targetBObj = targetBIdStr
    ? (stateData?.branches || []).find((b) => b && (
      String(b.id) === targetBIdStr ||
      (b.branchCode && String(b.branchCode).toLowerCase() === targetBIdStr.toLowerCase()) ||
      (b.name && String(b.name).trim().toLowerCase() === targetBIdStr.toLowerCase())
    ))
    : null;

  const isTargetBranchMatch = (candId) => {
    if (!targetBIdStr) return true;
    const cStr = String(candId || '').trim();
    if (!cStr) return false;
    if (cStr.toLowerCase() === targetBIdStr.toLowerCase()) return true;
    if (targetBObj) {
      if (cStr === String(targetBObj.id)) return true;
      if (targetBObj.branchCode && cStr.toLowerCase() === String(targetBObj.branchCode).toLowerCase()) return true;
      if (targetBObj.name && cStr.toLowerCase() === String(targetBObj.name).trim().toLowerCase()) return true;
    }
    return false;
  };

  let arDay = '';
  try {
    const dObj = new Date(dateStr + 'T12:00:00Z');
    const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
    arDay = AR_DAYS[dObj.getUTCDay()];
  } catch {}

  // 0. فحص الإجازات المعتمدة والانتداب النشط أولاً (يشمل الموظف الحر والمجدول)
  const approvedLeave = (stateData?.requests || []).find(r => {
    if (!r || r.isCancelled || r.supersededByAdmin || r.status === 'superseded' || r.status === 'cancelled' || r.status === 'rejected') return false;
    const isMatchEmp = String(r.employeeId) === empId || (empCode && String(r.employeeCode) === empCode);
    if (!isMatchEmp || r.type !== 'leave') return false;
    const isApproved = r.status === 'approved' || r.adminApproved === true;
    if (!isApproved) return false;
    const startD = r.startDate || r.date;
    const endD = r.endDate || r.date || startD;
    return Boolean(startD && dateStr >= startD && dateStr <= endD);
  });
  if (approvedLeave) {
    return { isOff: true, isNoShift: false, hasApprovedRoster: true, type: 'off', start: '', end: '', hours: 0, label: 'إجازة معتمدة' };
  }

  const activeSecDay = (stateData?.secondments || []).find(sec => {
    if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return false;
    if (sec.status !== 'ACTIVE' && sec.status !== 'RECALLED' && sec.status !== 'EXPIRED') return false;
    const isEmp = String(sec.employeeId) === empId || (empCode && String(sec.employeeCode) === empCode);
    if (!isEmp) return false;
    if (sec.startDate && dateStr < String(sec.startDate).slice(0, 10)) return false;
    const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : null);
    if (effEnd && dateStr > effEnd) return false;
    return true;
  });
  if (activeSecDay) {
    const secTargetBId = String(activeSecDay.targetBranchId || '').trim();
    if (!targetBIdStr || isTargetBranchMatch(secTargetBId)) {
      if (activeSecDay.scheduleType === 'variable') {
        return {
          isOff: false,
          isNoShift: false,
          hasApprovedRoster: false,
          isSecondment: true,
          type: 'shift',
          start: '',
          end: '',
          hours: parseFloat(activeSecDay.dailyHours || resolveServerBranchWorkHours(empObj, secTargetBId || targetBIdStr, stateData)),
          label: `دوام حر بالساعات (انتداب ${activeSecDay.targetBranchName || ''})`
        };
      }
      if (activeSecDay.scheduleType === 'fixed' && activeSecDay.schedule) {
        const secItem = activeSecDay.schedule[dateStr] || (arDay ? activeSecDay.schedule[arDay] : null);
        if (secItem) {
          if (secItem.isNoShift || secItem.type === 'no_shift') {
            return { isOff: false, isNoShift: true, hasApprovedRoster: true, isSecondment: true, type: 'no_shift', start: '', end: '', hours: 0, label: 'ليس له وردية (انتداب)' };
          }
          const isOff = Boolean(secItem.isOff || secItem.type === 'off');
          return {
            isOff,
            isNoShift: false,
            hasApprovedRoster: true,
            isSecondment: true,
            type: isOff ? 'off' : 'shift',
            start: isOff ? '' : (secItem.start?.slice(0, 5) || ''),
            end: isOff ? '' : (secItem.end?.slice(0, 5) || ''),
            hours: isOff ? 0 : parseFloat(secItem.hours || 8),
            label: isOff ? 'راحة أسبوعية (انتداب)' : 'وردية مجدولة (انتداب)'
          };
        }
      }
    }
  }

  // 1. الموظف بدون جدول شهري (مواعيد حرة)
  if (empObj.noMonthlySchedule || empObj.isVariableHours || empObj.variableHours || empObj.hasNoRoster || empObj.scheduleType === 'flexible' || empObj.scheduleType === 'variable') {
    const restDays = Array.isArray(empObj.weeklyRestDays) && empObj.weeklyRestDays.length > 0
      ? empObj.weeklyRestDays
      : ['الجمعة'];
    const isRest = restDays.some(d => String(d).trim().replace(/[إأآ]/g, 'ا') === arDay.replace(/[إأآ]/g, 'ا'));
    if (isRest) {
      return { isOff: true, isNoShift: false, hasApprovedRoster: false, type: 'off', start: '', end: '', hours: 0, label: 'راحة أسبوعية' };
    }
    return {
      isOff: false,
      isNoShift: false,
      hasApprovedRoster: false,
      type: 'shift',
      start: '',
      end: '',
      hours: resolveServerBranchWorkHours(empObj, targetBIdStr, stateData),
      label: 'دوام حر بالساعات'
    };
  }

  // 2. فحص طلبات تعديل الروستر أو الإجازات المعتمدة
  const approvedReq = (stateData?.requests || []).find(r => {
    if (!r || r.isCancelled || r.supersededByAdmin || r.status === 'superseded' || r.status === 'cancelled' || r.status === 'rejected') return false;
    const isMatchEmp = String(r.employeeId) === empId || (empCode && String(r.employeeCode) === empCode);
    if (!isMatchEmp) return false;
    const isApproved = r.status === 'approved' || r.adminApproved === true;
    if (!isApproved) return false;

    if (r.type === 'leave') {
      const startD = r.startDate || r.date;
      const endD = r.endDate || r.date || startD;
      if (dateStr >= startD && dateStr <= endD) return true;
    }
    if (r.type === 'shift_adjustment' || r.type === 'roster_edit' || r.type === 'roster_update') {
      if (targetBIdStr && r.branchId && r.branchId !== 'all' && !r.isUnifiedMaster && !isTargetBranchMatch(r.branchId)) {
        return false;
      }
      if (r.date === dateStr || (Array.isArray(r.dates) && r.dates.includes(dateStr))) return true;
      if (r.schedule && r.schedule[dateStr]) return true;
      if (r.newSchedule && r.newSchedule[dateStr]) return true;
    }
    if (r.type === 'shift_swap' || r.type === 'swap') {
      const d1 = r.requesterDate || r.date;
      const d2 = r.targetDate || r.targetSwapDate || d1;
      if (d1 === dateStr || d2 === dateStr) return true;
    }
    return false;
  });

  if (approvedReq) {
    if (approvedReq.type === 'leave') {
      return { isOff: true, isNoShift: false, hasApprovedRoster: true, type: 'off', start: '', end: '', hours: 0, label: 'إجازة معتمدة' };
    }
    const item = (approvedReq.schedule && approvedReq.schedule[dateStr]) ||
                  (approvedReq.newSchedule && approvedReq.newSchedule[dateStr]);
    if (item) {
      if (item.isNoShift || item.type === 'no_shift') {
        return { isOff: false, isNoShift: true, hasApprovedRoster: true, type: 'no_shift', start: '', end: '', hours: 0, label: 'ليس له وردية' };
      }
      const isOff = item.isOff || item.type === 'off';
      return {
        isOff,
        isNoShift: false,
        hasApprovedRoster: true,
        isOtherBranchShift: Boolean(item.isOtherBranchShift),
        type: isOff ? 'off' : 'shift',
        start: (isOff || item.isOtherBranchShift) ? '' : (item.start?.slice(0, 5) || ''),
        end: (isOff || item.isOtherBranchShift) ? '' : (item.end?.slice(0, 5) || ''),
        hours: (isOff || item.isOtherBranchShift) ? 0 : parseFloat(item.hours || 0),
        label: isOff ? 'راحة معتمدة بطلب تعديل' : 'وردية معدلة بطلب رسمي'
      };
    }
    if (approvedReq.actionType === 'set_rest_day') {
      return { isOff: true, isNoShift: false, hasApprovedRoster: true, type: 'off', start: '', end: '', hours: 0, label: 'راحة معتمدة بطلب رسمي' };
    }
  }

  const isUnifiedRosterRecord = (r) =>
    Boolean(r && (r.isUnifiedMaster || String(r.id || '').includes('unified') || (r.isMultiBranch && !String(r.id || '').includes('_b_'))));

  // 3. فحص جداول العمل المعتمدة في state.rosters مع العزل التام للفرع ومنع الجداول التوليدية الافتراضية
  const approvedRosters = (stateData?.rosters || []).filter(r => {
    if (!r || r.isFallback || r.isCancelled || r.isDeleted) return false;
    const isApproved = r.status === 'approved' || r.status === 'active' || r.status === 'معتمد' || r.adminApproved === true || r.branchApproved === true || !r.status;
    if (!isApproved) return false;
    const isEmp = String(r.employeeId) === empId || (empCode && String(r.employeeCode) === empCode);
    if (!isEmp) return false;

    if (targetBIdStr) {
      const rBStr = String(r.branchId || '').trim();
      const allowsBranch =
        !rBStr ||
        rBStr === 'all' ||
        rBStr === 'all_branches' ||
        isUnifiedRosterRecord(r) ||
        isTargetBranchMatch(rBStr);
      if (!allowsBranch) return false;
    }

    if (r.schedule && r.schedule[dateStr]) return true;
    if (r.fromDate && r.toDate && dateStr >= r.fromDate && dateStr <= r.toDate) return true;
    if (r.month && dateStr.startsWith(r.month)) return true;
    if (r.month && /^\d{4}-\d{2}$/.test(r.month)) {
      const [y, m] = r.month.split('-').map(Number);
      const prevY = m === 1 ? y - 1 : y;
      const prevM = m === 1 ? 12 : m - 1;
      const cycleStart = `${prevY}-${String(prevM).padStart(2, '0')}-21`;
      const cycleEnd = `${y}-${String(m).padStart(2, '0')}-20`;
      if (dateStr >= cycleStart && dateStr <= cycleEnd) return true;
    }
    return false;
  });

  if (approvedRosters.length > 0) {
    approvedRosters.sort((a, b) => {
      // 🌟 أولوية مطلقة للجدول الذي يحتوي على تاريخ اليوم بالذات في schedule
      const hasDateA = (a.schedule && a.schedule[dateStr]) ? 1 : 0;
      const hasDateB = (b.schedule && b.schedule[dateStr]) ? 1 : 0;
      if (hasDateA !== hasDateB) return hasDateB - hasDateA;

      if (targetBIdStr) {
        const aDed = !isUnifiedRosterRecord(a) && (isTargetBranchMatch(a.branchId) || String(a.id || '').includes(`_b_${targetBIdStr}`)) ? 2 : (isTargetBranchMatch(a.branchId) ? 1 : 0);
        const bDed = !isUnifiedRosterRecord(b) && (isTargetBranchMatch(b.branchId) || String(b.id || '').includes(`_b_${targetBIdStr}`)) ? 2 : (isTargetBranchMatch(b.branchId) ? 1 : 0);
        if (aDed !== bDed) return bDed - aDed;
      }
      const timeA = new Date(a.approvedAt || a.updatedAt || a.createdAt || 0).getTime();
      const timeB = new Date(b.approvedAt || b.updatedAt || b.createdAt || 0).getTime();
      return timeB - timeA;
    });
  }

  for (const r of approvedRosters) {
    if (r.schedule) {
      const item = r.schedule[dateStr] || (arDay ? r.schedule[arDay] : null);
      if (item) {
        const bStates = item.branchStates && typeof item.branchStates === 'object' ? item.branchStates : null;
        const matchedBState = (targetBIdStr && bStates)
          ? (bStates[targetBIdStr] || Object.entries(bStates).find(([k, v]) => v && isTargetBranchMatch(v.branchId || k))?.[1] || null)
          : null;

        if (targetBIdStr && Array.isArray(item.shifts) && item.shifts.length > 0) {
          const primaryBStr = String(empObj?.branchesDetails?.[0]?.branchId || empObj?.branchId || '').trim();
          const matchingShifts = item.shifts.filter((s) => {
            if (!s) return false;
            const sB = String(s.branchId || '').trim();
            if (!sB) return isTargetBranchMatch(primaryBStr);
            return isTargetBranchMatch(sB);
          });
          if (matchingShifts.length > 0) {
            const prim = matchingShifts[0];
            return {
              isOff: false,
              isNoShift: false,
              hasApprovedRoster: true,
              type: 'shift',
              start: prim.start?.slice(0, 5) || '',
              end: prim.end?.slice(0, 5) || '',
              hours: parseFloat(prim.hours || 0),
              shifts: matchingShifts,
              label: 'وردية مجدولة'
            };
          }
          if (matchedBState && (matchedBState.isNoShift || matchedBState.type === 'no_shift')) {
            return { isOff: false, isNoShift: true, isOtherBranchShift: true, hasApprovedRoster: true, type: 'no_shift', start: '', end: '', hours: 0, label: 'ليس له وردية' };
          }
          return {
            isOff: true,
            isNoShift: false,
            isOtherBranchShift: true,
            hasApprovedRoster: true,
            type: 'off',
            start: '',
            end: '',
            hours: 0,
            label: item.label || 'مجدول بفرع آخر'
          };
        }

        if (matchedBState) {
          if (matchedBState.isNoShift || matchedBState.type === 'no_shift') {
            return { isOff: false, isNoShift: true, hasApprovedRoster: true, type: 'no_shift', start: '', end: '', hours: 0, label: 'ليس له وردية' };
          }
          if (matchedBState.isOff || matchedBState.type === 'off') {
            return { isOff: true, isNoShift: false, isRestInTargetBranch: true, hasApprovedRoster: true, type: 'off', start: '', end: '', hours: 0, label: 'راحة أسبوعية' };
          }
        }

        if (item.isNoShift || item.type === 'no_shift') {
          const itemOwnerB = item.branchId || (!isUnifiedRosterRecord(r) ? r.branchId : '');
          if (targetBIdStr && itemOwnerB && !isTargetBranchMatch(itemOwnerB)) {
            return {
              isOff: true,
              isNoShift: false,
              isRestInTargetBranch: true,
              hasApprovedRoster: true,
              type: 'off',
              start: '',
              end: '',
              hours: 0,
              label: 'راحة أسبوعية'
            };
          }
          return {
            isOff: false,
            isNoShift: true,
            hasApprovedRoster: true,
            type: 'no_shift',
            start: '',
            end: '',
            hours: 0,
            label: 'ليس له وردية'
          };
        }

        if (targetBIdStr && (item.otherBranchSecondShift || item.secondShift || item.otherBranchFirstShift)) {
          if (item.otherBranchSecondShift && isTargetBranchMatch(item.otherBranchSecondShift.branchId)) {
            const sItem = item.otherBranchSecondShift;
            return {
              isOff: false,
              isNoShift: false,
              hasApprovedRoster: true,
              type: 'shift',
              start: sItem.start?.slice(0, 5) || '',
              end: sItem.end?.slice(0, 5) || '',
              hours: parseFloat(sItem.hours || 6),
              label: 'وردية مجدولة (الفرع الثاني)'
            };
          }
          if (item.otherBranchFirstShift && isTargetBranchMatch(item.otherBranchFirstShift.branchId)) {
            const fItem = item.otherBranchFirstShift;
            return {
              isOff: false,
              isNoShift: false,
              hasApprovedRoster: true,
              type: 'shift',
              start: fItem.start?.slice(0, 5) || '',
              end: fItem.end?.slice(0, 5) || '',
              hours: parseFloat(fItem.hours || 6),
              label: 'وردية مجدولة (الفرع الأول)'
            };
          }
        }

        if (item.isOtherBranchShift) {
          return {
            isOff: true,
            isNoShift: false,
            isOtherBranchShift: true,
            hasApprovedRoster: true,
            type: 'off',
            start: '',
            end: '',
            hours: 0,
            label: item.label || 'مجدول بفرع آخر'
          };
        }

        const isOff = item.isOff || item.type === 'off';
        return {
          isOff,
          isNoShift: false,
          hasApprovedRoster: true,
          type: isOff ? 'off' : 'shift',
          start: isOff ? '' : (item.start?.slice(0, 5) || ''),
          end: isOff ? '' : (item.end?.slice(0, 5) || ''),
          hours: isOff ? 0 : parseFloat(item.hours || 0),
          label: isOff ? 'راحة أسبوعية' : 'وردية مجدولة'
        };
      }
    }
  }

  // 4. جدول الموظف المسجل داخل empObj.roster فقط إذا لم يكن توليدياً ويطابق الفرع
  if (empObj?.roster && !empObj.roster.isFallback && empObj.roster.schedule) {
    const profRosterBranch = String(empObj.roster.branchId || empObj.branchId || '').trim();
    const profBranchOk = !targetBIdStr || !profRosterBranch || profRosterBranch === 'all' || isUnifiedRosterRecord(empObj.roster) || isTargetBranchMatch(profRosterBranch);
    if (profBranchOk) {
      const sMap = empObj.roster.schedule;
      const item = sMap[dateStr] || (arDay ? sMap[arDay] : null);
      if (item) {
        if (item.isNoShift || item.type === 'no_shift') {
          return {
            isOff: false,
            isNoShift: true,
            hasApprovedRoster: true,
            type: 'no_shift',
            start: '',
            end: '',
            hours: 0,
            label: 'ليس له وردية'
          };
        }
        const isOff = item.isOff || item.type === 'off';
        return {
          isOff,
          isNoShift: false,
          hasApprovedRoster: true,
          isOtherBranchShift: Boolean(item.isOtherBranchShift),
          type: isOff ? 'off' : 'shift',
          start: (isOff || item.isOtherBranchShift) ? '' : (item.start?.slice(0, 5) || ''),
          end: (isOff || item.isOtherBranchShift) ? '' : (item.end?.slice(0, 5) || ''),
          hours: (isOff || item.isOtherBranchShift) ? 0 : parseFloat(item.hours || 0),
          label: isOff ? 'راحة أسبوعية' : 'وردية مجدولة'
        };
      }
    }
  }

  // 5. الحالة الافتراضية الآمنة عند غياب جدول شهري معتمد: ليس له وردية (دون أي جدول وهمي 09:00-17:00)
  return {
    isOff: false,
    isNoShift: true,
    hasApprovedRoster: false,
    type: 'no_shift',
    start: '',
    end: '',
    hours: 0,
    label: 'لم يحدد جدول شهري بعد (ليس له وردية)'
  };
}

// 🌟 المحرك العبقري لتحديد التاريخ التشغيلي للوردية ومنع تكرار الورديات (Overnight & Zero-Duplicate Engine)
export function resolveOvernightOperationalDate({
  empObj,
  datePart,
  timePart,
  stateData,
  currentShifts = [],
  currentActiveShifts = {},
  targetBranchId = null
}) {
  const [inHour, inMinRaw] = String(timePart || '00:00').split(':').map(Number);
  const inMin = Number.isFinite(inMinRaw) ? inMinRaw : 0;
  const empId = String(empObj?.id || '');
  const empCode = String(empObj?.code || '');
  const matchEmpKeys = [empId, empCode].filter(Boolean);

  const hasPostMidnightShiftInSched = (sched) => {
    if (!sched || sched.isOff || sched.isNoShift || sched.isOtherBranchShift) return false;
    if (Array.isArray(sched.shifts) && sched.shifts.some(s => s?.start && Number(String(s.start).split(':')[0]) <= 3)) {
      return true;
    }
    return Boolean(sched.start && Number(String(sched.start).split(':')[0]) <= 3);
  };

  const hasLateEveningShiftInSched = (sched) => {
    if (!sched || sched.isOff || sched.isNoShift || sched.isOtherBranchShift) return false;
    if (Array.isArray(sched.shifts) && sched.shifts.some(s => s?.start && Number(String(s.start).split(':')[0]) >= 18)) {
      return true;
    }
    return Boolean(sched.start && Number(String(sched.start).split(':')[0]) >= 18);
  };

  const isSameBranchRef = (s) => {
    if (!targetBranchId || !s?.branchId) return true;
    return String(s.branchId).trim() === String(targetBranchId).trim();
  };

  // 1. الدخول قبل منتصف الليل (18:00 فصاعداً — تشمل الدخول المبكر لوردية الغد 00:00..03:59 بضوابط صارمة):
  if (inHour >= 18) {
    const nextDate = getNextDateStr(datePart);
    const todaySched = getEmployeeScheduledDayDetails(empObj, datePart, stateData, targetBranchId);
    const tmrwSched = getEmployeeScheduledDayDetails(empObj, nextDate, stateData, targetBranchId);

    const hasExistingShiftToday = (currentShifts || []).some(s =>
      matchEmpKeys.some(k => String(s.employeeId) === String(k) || (s.employeeCode && String(s.employeeCode) === String(k))) &&
      s.date === datePart &&
      isSameBranchRef(s) &&
      parseFloat(s.hours || s.actualWorkedHours || 0) >= 1
    );

    // إذا كان لليوم الحالي نفسه وردية مسائية/ليلية مجدولة (مثلاً 18:00 أو 22:00 أو 23:00) ولم يداومها بعد، فالحضور ينسب لليوم الحالي
    const todayStartsLate = hasLateEveningShiftInSched(todaySched);
    if (todayStartsLate && !hasExistingShiftToday) {
      return {
        operationalDate: datePart,
        actualPunchDate: datePart,
        isOvernight: false,
        isEarlyOvernightIn: false,
        isPostMidnightInForYesterday: false,
        scheduledDetails: todaySched,
        reason: `حضور لوردية اليوم الليلية المجدولة (${todaySched.start || timePart})`
      };
    }

    if (hasPostMidnightShiftInSched(tmrwSched)) {
      const tmrwPostMidnightStart = (Array.isArray(tmrwSched.shifts)
        ? tmrwSched.shifts.find(s => s?.start && Number(String(s.start).split(':')[0]) <= 3)?.start
        : tmrwSched.start) || '00:00';
      const [tmrwH, tmrwMinRaw] = String(tmrwPostMidnightStart).split(':').map(Number);
      const tmrwMin = Number.isFinite(tmrwMinRaw) ? tmrwMinRaw : 0;
      const minsBeforeTomorrowStart = (24 * 60 - (inHour * 60 + inMin)) + (tmrwH * 60 + tmrwMin);

      if (tmrwH <= 3 && minsBeforeTomorrowStart >= 0 && minsBeforeTomorrowStart <= 360) {
        const isTodayOffOrNoSched = !todaySched || todaySched.isOff || todaySched.isNoShift || todaySched.isOtherBranchShift || !todaySched.start;
        const [todayStartH] = (todaySched?.start || '00:00').split(':').map(Number);
        const isTodayDaytime = Boolean(todaySched?.start) && todayStartH < 17;

        const qualifiesForEarlyCarry = inHour >= 20
          ? (isTodayOffOrNoSched || hasExistingShiftToday || isTodayDaytime || inHour === 23)
          : (!todayStartsLate && (hasExistingShiftToday || isTodayOffOrNoSched));

        if (qualifiesForEarlyCarry) {
          return {
            operationalDate: nextDate,
            actualPunchDate: datePart,
            isOvernight: true,
            isEarlyOvernightIn: true,
            isPostMidnightInForYesterday: false,
            scheduledDetails: tmrwSched,
            reason: `حضور مبكر لوردية الغد المجدولة (${tmrwPostMidnightStart}) — قبل البداية بـ ${minsBeforeTomorrowStart} دقيقة`
          };
        }
      }
    }

    return {
      operationalDate: datePart,
      actualPunchDate: datePart,
      isOvernight: false,
      isEarlyOvernightIn: false,
      isPostMidnightInForYesterday: false,
      scheduledDetails: todaySched,
      reason: 'حضور قبل منتصف الليل ينسب لليوم الحالي'
    };
  }

  // 2. الدخول بعد منتصف الليل في الساعات الأولى (00:00 - 04:59 فجراً):
  if (inHour < 5) {
    const yesterday = getPreviousDateStr(datePart);
    const yesterdaySched = getEmployeeScheduledDayDetails(empObj, yesterday, stateData, targetBranchId);
    const todaySched = getEmployeeScheduledDayDetails(empObj, datePart, stateData, targetBranchId);

    // أ) هل اليوم الحالي مجدول له وردية تبدأ بعد منتصف الليل (00:00 - 03:59)؟
    if (hasPostMidnightShiftInSched(todaySched)) {
      const todayPostMidStart = (Array.isArray(todaySched.shifts)
        ? todaySched.shifts.find(s => s?.start && Number(String(s.start).split(':')[0]) <= 3)?.start
        : todaySched.start) || '00:00';
      return {
        operationalDate: datePart,
        actualPunchDate: datePart,
        isOvernight: false,
        isEarlyOvernightIn: false,
        isPostMidnightInForYesterday: false,
        scheduledDetails: todaySched,
        reason: `دخول بعد منتصف الليل (${timePart}) ينسب لليوم الحالي لمطابقته جدول اليوم (${todayPostMidStart})`
      };
    }

    // ب) 🛡️ الاستثناء الحاسم: هل كان الموظف في راحة أسبوعية (OFF) بالأمس أو لم تكن له وردية بالجدول المعتمد بينما اليوم مجدول؟
    const isYesterdayOff = Boolean(yesterdaySched && yesterdaySched.isOff);
    const isYesterdayNoShiftWithTodayWork = Boolean(
      yesterdaySched?.isNoShift &&
      yesterdaySched?.hasApprovedRoster &&
      todaySched && !todaySched.isOff && !todaySched.isNoShift
    );

    if (isYesterdayOff || isYesterdayNoShiftWithTodayWork) {
      return {
        operationalDate: datePart,
        actualPunchDate: datePart,
        isOvernight: false,
        isEarlyOvernightIn: false,
        isPostMidnightInForYesterday: false,
        scheduledDetails: todaySched,
        reason: isYesterdayOff
          ? `دخول بعد منتصف الليل (${timePart}) ولكن ينسب لليوم الحالي لأن الأمس (${yesterday}) كان راحة أسبوعية معتمدة`
          : `دخول بعد منتصف الليل (${timePart}) ينسب لليوم الحالي لأن الأمس (${yesterday}) محدد في الجدول كـ (ليس له وردية)`
      };
    }

    // ج) فحص هل يوجد بالفعل وردية عمل حقيقية مكتملة بدأت بالأمس واستغرقت دواماً كاملاً للموظف
    const yesterdayExistingShift = (currentShifts || []).find(s =>
      matchEmpKeys.some(k => String(s.employeeId) === String(k) || (s.employeeCode && String(s.employeeCode) === String(k))) &&
      s.date === yesterday &&
      parseFloat(s.hours || s.actualWorkedHours || 0) >= 3 &&
      Boolean(s.timeOut && s.timeOut !== '' && s.timeOut !== '—')
    );

    if (yesterdayExistingShift) {
      return {
        operationalDate: datePart,
        actualPunchDate: datePart,
        isOvernight: false,
        isEarlyOvernightIn: false,
        isPostMidnightInForYesterday: false,
        scheduledDetails: todaySched,
        reason: `دخول بعد منتصف الليل ينسب لليوم الحالي لوجود وردية عمل بالأمس بدأت وانتهت في (${yesterdayExistingShift.timeOutDate || yesterdayExistingShift.date})`
      };
    }

    // د) إذا لم يكن الأمس راحة أسبوعية، وليس لديه وردية مكتملة بالأمس:
    return {
      operationalDate: yesterday,
      actualPunchDate: datePart,
      isOvernight: true,
      isEarlyOvernightIn: false,
      isPostMidnightInForYesterday: true,
      scheduledDetails: yesterdaySched,
      reason: `نسب الوردية للأمس (${yesterday}) كحضور متأخر لوردية الليل بعد منتصف الليل`
    };
  }

  // الدوام النهاري العادي (05:00 فصاعداً):
  return {
    operationalDate: datePart,
    actualPunchDate: datePart,
    isOvernight: false,
    isEarlyOvernightIn: false,
    isPostMidnightInForYesterday: false,
    scheduledDetails: getEmployeeScheduledDayDetails(empObj, datePart, stateData, targetBranchId),
    reason: 'دوام نهاري عادي'
  };
}

/**
 * مصالح الإسناد الذكي عند بصمة الانصراف (Check-Out Operational Date Reconciler):
 * إذا دخل الموظف مبكراً قبل منتصف الليل (17:00..23:59) يوم D بعد وردية مكتملة في D، ثم بصم الانصراف فجر D+1 (>= 04:00)
 * وكان جدول D+1 وردية فجرية (00:00..03:59) دون وردية مسجلة بعد في D+1: تُنقل الوردية تشغيلياً إلى D+1 مع حفظ actualPunchDate = D.
 */
export function reconcileCheckOutOperationalDateServer({
  origShift,
  outDate,
  outTime,
  empObj,
  stateData,
  currentShifts = [],
  targetBranchId = null
}) {
  if (!origShift || !outDate || !outTime) return { reassigned: false };
  const origDate = String(origShift.date || '').slice(0, 10);
  const actualInDate = String(origShift.actualPunchDate || origDate).slice(0, 10);
  if (!origDate || origShift.isEarlyOvernightIn || actualInDate !== origDate) return { reassigned: false };
  if (getNextDateStr(origDate) !== String(outDate).slice(0, 10)) return { reassigned: false };

  const inHour = Number(String(origShift.timeIn || '0').split(':')[0]);
  const outHour = Number(String(outTime || '0').split(':')[0]);
  if (!Number.isFinite(inHour) || inHour < 17 || !Number.isFinite(outHour) || outHour < 4) {
    return { reassigned: false };
  }

  const empId = String(empObj?.id || origShift.employeeId || '');
  const empCode = String(empObj?.code || origShift.employeeCode || '');
  const matchKeys = [empId, empCode].filter(Boolean);
  const matchesEmp = (s) => matchKeys.some((k) => String(s?.employeeId) === String(k) || (s?.employeeCode && String(s.employeeCode) === String(k)));
  const effBranchId = targetBranchId || origShift.branchId || null;
  const sameBranch = (s) => (!effBranchId || !s?.branchId || String(s.branchId).trim() === String(effBranchId).trim());

  const hasCompletedSiblingOnOrigDate = (currentShifts || []).some((s) =>
    s && String(s.id) !== String(origShift.id) &&
    matchesEmp(s) && sameBranch(s) &&
    String(s.date || '').slice(0, 10) === origDate &&
    Boolean(s.timeOut && s.timeOut !== '—' && s.timeOut !== '') &&
    parseFloat(s.hours || s.actualWorkedHours || 0) >= 2
  );
  if (!hasCompletedSiblingOnOrigDate) return { reassigned: false };

  const hasShiftOnOutDate = (currentShifts || []).some((s) =>
    s && String(s.id) !== String(origShift.id) &&
    matchesEmp(s) && sameBranch(s) &&
    String(s.date || '').slice(0, 10) === String(outDate).slice(0, 10)
  );
  if (hasShiftOnOutDate) return { reassigned: false };

  const origSched = getEmployeeScheduledDayDetails(empObj, origDate, stateData, effBranchId);
  const origStartsEvening = Boolean(
    origSched && !origSched.isOff && !origSched.isNoShift && !origSched.isOtherBranchShift &&
    origSched.start && Number(String(origSched.start).split(':')[0]) >= 17
  );
  if (origStartsEvening) return { reassigned: false };

  const outSched = getEmployeeScheduledDayDetails(empObj, outDate, stateData, effBranchId);
  const outHasPostMidnight = Boolean(
    outSched && !outSched.isOff && !outSched.isNoShift && !outSched.isOtherBranchShift &&
    (
      (Array.isArray(outSched.shifts) && outSched.shifts.some((sh) => sh?.start && Number(String(sh.start).split(':')[0]) <= 3)) ||
      (outSched.start && Number(String(outSched.start).split(':')[0]) <= 3)
    )
  );
  if (!outHasPostMidnight) return { reassigned: false };

  return {
    reassigned: true,
    effectiveDate: String(outDate).slice(0, 10),
    actualPunchDate: origDate,
    autoReconciledToNextDay: true,
    scheduledDetails: outSched,
    reason: `تم ترحيل الوردية الليلية المبكرة تلقائياً عند الانصراف فجر ${outDate} (${outTime}) لمطابقة جدول (${outSched.start || '00:00'}) بعد إغلاق وردية سابقة في ${origDate}`
  };
}

/**
 * حارس تعدد الورديات في نفس اليوم وكشف الفجوات الشاذة (< 3 ساعات أو مجموع > 16 ساعة بنفس الفرع)
 */
export function evaluateSameDayShiftAnomalies({
  shiftRecord,
  currentShifts = [],
  empObj,
  branchId = null,
  targetDate = '',
  notifications = null,
  nowIso = new Date().toISOString()
}) {
  if (!shiftRecord || !targetDate) return { hasMultiple: false, anomaly: null };
  const dateKey = String(targetDate).slice(0, 10);
  const effBranchId = branchId || shiftRecord.branchId || null;
  const empId = String(empObj?.id || shiftRecord.employeeId || '');
  const empCode = String(empObj?.code || shiftRecord.employeeCode || '');
  const matchKeys = [empId, empCode].filter(Boolean);

  const siblings = (currentShifts || []).filter((s) => {
    if (!s || String(s.id) === String(shiftRecord.id) || s.status === 'cancelled' || s.isCancelled) return false;
    const empMatch = matchKeys.some((k) => String(s.employeeId) === String(k) || (s.employeeCode && String(s.employeeCode) === String(k)));
    if (!empMatch || String(s.date || '').slice(0, 10) !== dateKey) return false;
    return !effBranchId || !s.branchId || String(s.branchId).trim() === String(effBranchId).trim();
  });

  if (siblings.length === 0) return { hasMultiple: false, anomaly: null };

  shiftRecord.hasMultipleSameBranchShiftsOnDate = true;
  const allSameDay = [...siblings, shiftRecord].sort((a, b) => String(a.timeIn || '').localeCompare(String(b.timeIn || '')));

  let minGapHours = null;
  for (let i = 1; i < allSameDay.length; i++) {
    const prev = allSameDay[i - 1];
    const curr = allSameDay[i];
    if (prev?.timeOut && prev.timeOut !== '—' && prev.timeOut !== '' && curr?.timeIn) {
      const prevOutDate = prev.timeOutDate || (prev.timeOut <= prev.timeIn ? getNextDateStr(prev.date || dateKey) : (prev.date || dateKey));
      const currInDate = curr.actualPunchDate || curr.date || dateKey;
      const gapMins = calculatePunchMinutesDiff(prevOutDate, prev.timeOut, currInDate, curr.timeIn);
      if (Number.isFinite(gapMins)) {
        const gH = Math.round((gapMins / 60) * 100) / 100;
        if (minGapHours === null || gH < minGapHours) minGapHours = gH;
      }
    }
  }

  const combinedHours = Math.round(
    allSameDay.reduce((sum, s) => sum + (parseFloat(s.hours || s.actualWorkedHours || 0) || 0), 0) * 100
  ) / 100;

  if (minGapHours !== null) shiftRecord.sameDayShiftGapHours = minGapHours;
  shiftRecord.sameDayCombinedHours = combinedHours;

  const isShortGap = minGapHours !== null && minGapHours < 3 && !shiftRecord.isCoverageShift && !shiftRecord.isSecondment;
  const isExcessiveHours = combinedHours > 16;
  if (!isShortGap && !isExcessiveHours) {
    return { hasMultiple: true, anomaly: null, gapHours: minGapHours, combinedHours };
  }

  const anomaly = {
    count: allSameDay.length,
    gapHours: minGapHours,
    combinedHours,
    isShortGap,
    isExcessiveHours
  };
  shiftRecord.multiShiftAnomaly = anomaly;

  if (Array.isArray(notifications)) {
    const notifId = `multishift_anomaly_${empId || empCode}_${dateKey}_${shiftRecord.id}`;
    if (!notifications.some((n) => n && String(n.id) === notifId)) {
      const empName = empObj?.name || shiftRecord.employeeName || 'الموظف';
      const branchLabel = shiftRecord.branchName || effBranchId || 'الفرع';
      const reasons = [];
      if (isShortGap) reasons.push(`فاصل زمني قصير (${minGapHours} س أقل من 3 ساعات دون انتداب/تغطية)`);
      if (isExcessiveHours) reasons.push(`إجمالي ساعات مجمّع ${combinedHours} س يتجاوز 16 ساعة`);
      notifications.unshift({
        id: notifId,
        type: 'multi_shift_anomaly',
        severity: 'warning',
        employeeId: empId,
        employeeCode: empCode,
        employeeName: empName,
        branchId: effBranchId,
        date: dateKey,
        shiftId: shiftRecord.id,
        title: `⚠️ تنبيه تعدد ورديات في نفس اليوم — ${empName}`,
        message: `تم تسجيل ${allSameDay.length} ورديات في نفس الفرع (${branchLabel}) بتاريخ ${dateKey}: ${reasons.join(' و ')}. يُرجى المراجعة من سجل البصمات.`,
        read: false,
        createdAt: nowIso
      });
    }
  }

  return { hasMultiple: true, anomaly, gapHours: minGapHours, combinedHours };
}

// ══════════════════════════════════════════════════════════════════════════════
// 🚀 تسجيل مسارات ADMS ومسارات الواجهة البرمجية (Routes Registration)
// ══════════════════════════════════════════════════════════════════════════════
export function registerBiometricRoutes(app, db, io, redis, getSettingsFromStorage, saveSettingsToStorage, internalRecordPunch, options = {}) {
  setBiometricOutboxContext({ db, redis });
  const STORAGE_KEY = 'pharmacy-tracker-data';
  const dispatchRequestWhatsAppAlertFn = options?.dispatchRequestWhatsAppAlert || null;

  const alertedOfflineDevices = new Set();
  const alerted15hShifts = new Set(); // empKey_date_time -> true
  let cdataProcessingQueue = Promise.resolve();
  // 🛰️ ذاكرة التتبع الجغرافي للموظفين بين الأجهزة لكشف التنقل المستحيل
  const employeeLastDevicePunch = new Map(); // empId -> { serial, branchId, branchName, epoch, timeStr }

  // 🗓️ دالة استخراج نهاية الوردية المقررة للموظف من جدوله المعتمد (Roster Table)
  function getEmployeeScheduledShiftEnd(empObj, dateStr, stateData) {
    if (!empObj || !dateStr) return null;
    const empId = String(empObj.id || '');
    const empCode = String(empObj.code || '');

    // 1. فحص طلبات تعديل الشيفت المعتمدة (Shift Adjustments)
    const approvedReq = (stateData?.requests || []).find(r => {
      if (!r) return false;
      const isAdj = r.type === 'shift_adjustment' || r.type === 'roster_edit' || r.type === 'roster_update';
      if (!isAdj) return false;
      const isApproved = r.status === 'approved' || r.adminApproved === true;
      if (!isApproved) return false;
      const isEmp = String(r.employeeId) === empId || (empCode && String(r.employeeCode) === empCode);
      if (!isEmp) return false;
      return r.date === dateStr || (Array.isArray(r.dates) && r.dates.includes(dateStr)) || (r.schedule && r.schedule[dateStr]) || (r.newSchedule && r.newSchedule[dateStr]);
    });

    if (approvedReq) {
      const item = (approvedReq.schedule && approvedReq.schedule[dateStr]) || (approvedReq.newSchedule && approvedReq.newSchedule[dateStr]);
      if (item?.end && item.end !== '—') {
        return { end: item.end.slice(0, 5), hours: parseFloat(item.hours || 8) };
      }
    }

    // 2. فحص جداول العمل المعتمدة في state.rosters
    const approvedRosters = (stateData?.rosters || []).filter(r => {
      if (!r) return false;
      const isApproved = r.status === 'approved' || r.adminApproved === true || !r.status;
      if (!isApproved) return false;
      const isEmp = String(r.employeeId) === empId || (empCode && String(r.employeeCode) === empCode);
      if (!isEmp) return false;
      if (r.fromDate && r.toDate) return dateStr >= r.fromDate && dateStr <= r.toDate;
      if (r.month && dateStr.startsWith(r.month)) return true;
      return false;
    });

    for (const r of approvedRosters) {
      if (r.schedule) {
        if (r.schedule[dateStr]?.end && r.schedule[dateStr].end !== '—') {
          return { end: r.schedule[dateStr].end.slice(0, 5), hours: parseFloat(r.schedule[dateStr].hours || 8) };
        }
        try {
          const dObj = new Date(dateStr + 'T12:00:00Z');
          const dayIdx = dObj.getUTCDay();
          const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
          const arDay = AR_DAYS[dayIdx];
          const dayItem = r.schedule[arDay] || r.schedule[String(dayIdx)];
          if (dayItem?.end && dayItem.end !== '—') {
            return { end: dayItem.end.slice(0, 5), hours: parseFloat(dayItem.hours || 8) };
          }
        } catch {}
      }
    }

    // 3. فحص جدول الموظف الافتراضي empObj.roster
    if (empObj?.roster?.schedule) {
      const sMap = empObj.roster.schedule;
      if (sMap[dateStr]?.end && sMap[dateStr].end !== '—') {
        return { end: sMap[dateStr].end.slice(0, 5), hours: parseFloat(sMap[dateStr].hours || 8) };
      }
      try {
        const dObj = new Date(dateStr + 'T12:00:00Z');
        const dayIdx = dObj.getUTCDay();
        const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        const arDay = AR_DAYS[dayIdx];
        const dayItem = sMap[arDay] || sMap[String(dayIdx)];
        if (dayItem?.end && dayItem.end !== '—') {
          return { end: dayItem.end.slice(0, 5), hours: parseFloat(dayItem.hours || 8) };
        }
      } catch {}
    }

    return null;
  }

  // 🗓️ دالة استخراج بداية الوردية المقررة للموظف من جدوله المعتمد لدعم الحضور المبكر للورديات الليلية
  function getEmployeeScheduledShiftStart(empObj, dateStr, stateData) {
    if (!empObj || !dateStr) return null;
    const empId = String(empObj.id || '');
    const empCode = String(empObj.code || '');

    // 0. فحص جداول الانتداب النشطة ذات الورديات المحددة أولاً
    const activeSec = (stateData?.secondments || []).find(s => {
      if (!s || s.status === 'RECALLED' || s.status === 'CANCELLED' || s.isDeleted) return false;
      const isEmp = String(s.employeeId) === empId || (empCode && String(s.employeeCode) === empCode);
      if (!isEmp) return false;
      const sDate = s.startDate ? String(s.startDate).slice(0, 10) : '';
      const eDate = s.endDate ? String(s.endDate).slice(0, 10) : '9999-12-31';
      return dateStr >= sDate && dateStr <= eDate;
    });

    if (activeSec && activeSec.scheduleType === 'fixed' && activeSec.schedule) {
      const sMap = activeSec.schedule;
      if (sMap[dateStr]?.start && sMap[dateStr].start !== '—' && !sMap[dateStr].isOff && sMap[dateStr].type !== 'off') {
        return { start: sMap[dateStr].start.slice(0, 5), hours: parseFloat(sMap[dateStr].hours || 8), branchId: activeSec.targetBranchId };
      }
      try {
        const dObj = new Date(dateStr + 'T12:00:00Z');
        const dayIdx = dObj.getUTCDay();
        const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        const arDay = AR_DAYS[dayIdx];
        const dayItem = sMap[arDay] || sMap[String(dayIdx)];
        if (dayItem?.start && dayItem.start !== '—' && !dayItem.isOff && dayItem.type !== 'off') {
          return { start: dayItem.start.slice(0, 5), hours: parseFloat(dayItem.hours || 8), branchId: activeSec.targetBranchId };
        }
      } catch {}
    }

    // 1. فحص طلبات تعديل الشيفت المعتمدة
    const approvedReq = (stateData?.requests || []).find(r => {
      if (!r) return false;
      const isAdj = r.type === 'shift_adjustment' || r.type === 'roster_edit' || r.type === 'roster_update';
      if (!isAdj) return false;
      const isApproved = r.status === 'approved' || r.adminApproved === true;
      if (!isApproved) return false;
      const isEmp = String(r.employeeId) === empId || (empCode && String(r.employeeCode) === empCode);
      if (!isEmp) return false;
      return r.date === dateStr || (Array.isArray(r.dates) && r.dates.includes(dateStr)) || (r.schedule && r.schedule[dateStr]) || (r.newSchedule && r.newSchedule[dateStr]);
    });

    if (approvedReq) {
      const item = (approvedReq.schedule && approvedReq.schedule[dateStr]) || (approvedReq.newSchedule && approvedReq.newSchedule[dateStr]);
      if (item?.start && item.start !== '—' && !item.isOff && item.type !== 'off') {
        return { start: item.start.slice(0, 5), hours: parseFloat(item.hours || 8) };
      }
    }

    // 2. فحص جداول العمل المعتمدة في state.rosters
    const approvedRosters = (stateData?.rosters || []).filter(r => {
      if (!r) return false;
      const isApproved = r.status === 'approved' || r.adminApproved === true || !r.status;
      if (!isApproved) return false;
      const isEmp = String(r.employeeId) === empId || (empCode && String(r.employeeCode) === empCode);
      if (!isEmp) return false;
      if (r.fromDate && r.toDate) return dateStr >= r.fromDate && dateStr <= r.toDate;
      if (r.month && dateStr.startsWith(r.month)) return true;
      return false;
    });

    for (const r of approvedRosters) {
      if (r.schedule) {
        if (r.schedule[dateStr]?.start && r.schedule[dateStr].start !== '—' && !r.schedule[dateStr].isOff && r.schedule[dateStr].type !== 'off') {
          return { start: r.schedule[dateStr].start.slice(0, 5), hours: parseFloat(r.schedule[dateStr].hours || 8) };
        }
        try {
          const dObj = new Date(dateStr + 'T12:00:00Z');
          const dayIdx = dObj.getUTCDay();
          const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
          const arDay = AR_DAYS[dayIdx];
          const dayItem = r.schedule[arDay] || r.schedule[String(dayIdx)];
          if (dayItem?.start && dayItem.start !== '—' && !dayItem.isOff && dayItem.type !== 'off') {
            return { start: dayItem.start.slice(0, 5), hours: parseFloat(dayItem.hours || 8) };
          }
        } catch {}
      }
    }

    // 3. فحص جدول الموظف الافتراضي empObj.roster
    if (empObj?.roster?.schedule) {
      const sMap = empObj.roster.schedule;
      if (sMap[dateStr]?.start && sMap[dateStr].start !== '—' && !sMap[dateStr].isOff && sMap[dateStr].type !== 'off') {
        return { start: sMap[dateStr].start.slice(0, 5), hours: parseFloat(sMap[dateStr].hours || 8) };
      }
      try {
        const dObj = new Date(dateStr + 'T12:00:00Z');
        const dayIdx = dObj.getUTCDay();
        const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        const arDay = AR_DAYS[dayIdx];
        const dayItem = sMap[arDay] || sMap[String(dayIdx)];
        if (dayItem?.start && dayItem.start !== '—' && !dayItem.isOff && dayItem.type !== 'off') {
          return { start: dayItem.start.slice(0, 5), hours: parseFloat(dayItem.hours || 8) };
        }
      } catch {}
    }

    return null;
  }

  // 🛡️ المكنسة الذكية لسلامة الورديات ومراقبة الأجهزة (Watchdog & Shift Safety Sweeper: كل 60 ثانية)
  const watchdogInterval = setInterval(async () => {
    try {
      falconSentinel.daemonHeartbeat('biometric-watchdog');
      const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
      if (!state) return;
      const org = state?.orgSettings || {};
      const alertConfig = org.biometricWhatsAppAlerts || {};
      const now = Date.now();

      // 🧹 1. فحص سلامة الورديات المفتوحة (Shift Safety Sweeper)
      // إغلاق أي وردية نشطة تجاوزت صمام الأمان الموحد (20 ساعة كاملة) بدون انصراف
      const maxSafetyHours = Math.max(20, parseFloat(alertConfig.shiftMaxHoursSafetyValve) || 20);
      const activeShiftsMap = { ...(state?.activeShifts || {}) };
      const activeKeys = Object.keys(activeShiftsMap);
      let sweptCount = 0;

      if (activeKeys.length > 0) {
        let shiftsList = [...(state?.shifts || [])];
        const employeesList = Array.isArray(state?.employees) ? state.employees : [];
        const sweptEmpIds = new Set();
        const sweptShiftIds = new Set();
        const todayStr = getEgyptDate();
        const nowTimeStr = getEgyptTime();

        for (const empKey of activeKeys) {
          const aShift = activeShiftsMap[empKey];
          if (!aShift) continue;

          const sDate = aShift.actualPunchDate || aShift.date || todayStr;
          const sTime = (aShift.timeIn || '09:00').slice(0, 5);
          let elapsedMins = 0;
          if (aShift.startEpoch && Number(aShift.startEpoch) > 0) {
            elapsedMins = Math.max(0, Math.round((now - Number(aShift.startEpoch)) / 60000));
          } else {
            elapsedMins = calculatePunchMinutesDiff(sDate, sTime, todayStr, nowTimeStr);
          }
          const elapsedHours = elapsedMins / 60;

          // ⚠️ تنبيه واتساب الذكي التلقائي للورديات المفتوحة التي تجاوزت 15 ساعة مع ذكر عدد ساعات العمل بدقة
          if (elapsedHours >= 15 && elapsedHours < maxSafetyHours) {
            const shiftAlertKey = `${empKey}_${sDate}_${sTime}`;
            if (!alerted15hShifts.has(shiftAlertKey)) {
              alerted15hShifts.add(shiftAlertKey);
              const empObj = employeesList.find(e => String(e.id) === String(empKey) || String(e.code) === String(empKey));
              const empName = empObj?.name || aShift.employeeName || `موظف #${empKey}`;
              const empCodeVal = String(empObj?.code || aShift.employeeCode || empKey || '—');
              const branchName = aShift.branchName || (state?.branches || []).find(b => isBranchMatch(aShift.branchId, b))?.name || 'الفرع';
              const exactHours = Math.floor(elapsedHours);
              const exactMins = Math.round(elapsedMins % 60);
              const elapsedDurationStr = `${exactHours} ساعة و ${exactMins} دقيقة (${elapsedHours.toFixed(1)} س)`;

              console.log(`[Watchdog 15h Alert] ⏰ تنبيه: وردية الموظف ${empName} في ${branchName} مفتوحة منذ ${elapsedDurationStr}`);

              await dispatchWatchdogWhatsAppAlert('open_shift_15h_warning', {
                employee_name: empName,
                employee_code: empCodeVal,
                كود_الموظف: empCodeVal,
                branch_name: branchName,
                start_time: sTime,
                start_date: sDate,
                elapsed_hours: elapsedDurationStr,
                company_name: org.companyName || org.orgName || 'مجموعة الصيدليات'
              }, state).catch(err => console.warn('[15h WhatsApp Alert Error]:', err.message));

              io.emit('attendance:open_shift_15h_warning', {
                employeeId: empKey,
                employeeName: empName,
                branchName,
                startTime: sTime,
                startDate: sDate,
                elapsedHours,
                elapsedDurationStr
              });
            }
          }

          // 🛡️ صمام الأمان الذكي الموحد: إغلاق تلقائي موحد لأي وردية بعد 20 ساعة كاملة
          const shouldSweep = elapsedHours >= maxSafetyHours;
          if (shouldSweep) {
            const empObj = employeesList.find(e => String(e.id) === String(empKey) || String(e.code) === String(empKey));
            const schedH = parseFloat(empObj?.workHoursPerDay || empObj?.workHours || 8);
            const inTimeStr = (aShift.timeIn || '09:00').slice(0, 5);

            // 🎯 استخراج نهاية الوردية المقررة من جدول الموظف المعتمد
            const schedEnd = getEmployeeScheduledShiftEnd(empObj, sDate, state);
            let finalOutTime = '';
            let finalHours = schedH;

            if (schedEnd?.end) {
              finalOutTime = schedEnd.end;
              if (schedEnd.hours) finalHours = schedEnd.hours;
            } else {
              // حساب تقديري بالاعتماد على ساعات العمل المقررة للموظف
              const [inH, inM] = inTimeStr.split(':').map(Number);
              if (!isNaN(inH)) {
                const outTotalMins = (inH * 60 + (inM || 0) + Math.round(schedH * 60)) % (24 * 60);
                finalOutTime = `${String(Math.floor(outTotalMins / 60)).padStart(2, '0')}:${String(outTotalMins % 60).padStart(2, '0')}`;
              } else {
                finalOutTime = '17:00';
              }
            }

            // تحديد تاريخ الانصراف (إذا كان وقت الخروج أقل من الدخول فالوردية عابرة لمنتصف الليل)
            const isCrossingMidnight = finalOutTime <= inTimeStr;
            const finalOutDate = isCrossingMidnight ? getNextDateStr(sDate) : sDate;

            const targetShiftId = aShift.shiftId || aShift.id;
            let shiftIdx = -1;
            if (targetShiftId) {
              shiftIdx = shiftsList.findIndex(s => s.id === targetShiftId);
            }
            if (shiftIdx < 0) {
              shiftIdx = shiftsList.findIndex(s =>
                (String(s.employeeId) === String(empKey) || (s.employeeCode && String(s.employeeCode) === String(empKey))) &&
                (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)
              );
            }

            if (shiftIdx >= 0) {
              const matchedShiftId = String(shiftsList[shiftIdx].id || targetShiftId || `idx_${shiftIdx}`);
              if (!sweptShiftIds.has(matchedShiftId)) {
                sweptShiftIds.add(matchedShiftId);
                const baseNotes = stripSafetyValveNote(shiftsList[shiftIdx].notes);
                const valveNote = `[أغلقت بواسطة صمام الأمان لتجاوز ${maxSafetyHours} ساعة بدون انصراف - نهاية الجدول: ${finalOutTime}]`;
                shiftsList[shiftIdx] = {
                  ...shiftsList[shiftIdx],
                  timeOut: (shiftsList[shiftIdx].timeOut && shiftsList[shiftIdx].timeOut !== '—' && shiftsList[shiftIdx].timeOut !== 'قيد العمل الآن')
                    ? shiftsList[shiftIdx].timeOut
                    : (finalOutTime || '—'),
                  timeOutDate: finalOutDate,
                  hours: (shiftsList[shiftIdx].hours && shiftsList[shiftIdx].hours > 0) ? shiftsList[shiftIdx].hours : finalHours,
                  actualWorkedHours: (shiftsList[shiftIdx].actualWorkedHours && shiftsList[shiftIdx].actualWorkedHours > 0) ? shiftsList[shiftIdx].actualWorkedHours : finalHours,
                  netHours: (shiftsList[shiftIdx].netHours && shiftsList[shiftIdx].netHours > 0) ? shiftsList[shiftIdx].netHours : finalHours,
                  regularHours: (shiftsList[shiftIdx].regularHours && shiftsList[shiftIdx].regularHours > 0) ? shiftsList[shiftIdx].regularHours : finalHours,
                  isLiveActive: false,
                  autoClosedBySafetyValve: true,
                  status: 'completed',
                  statusLabel: 'حضور مكتمل (صمام الأمان - 20 ساعة)',
                  notes: baseNotes ? `${baseNotes} ${valveNote}` : valveNote
                };
              }
            }

            delete activeShiftsMap[empKey];
            alerted15hShifts.delete(`${empKey}_${sDate}_${sTime}`);
            sweptEmpIds.add(String(empKey));
            if (empObj?.id) sweptEmpIds.add(String(empObj.id));
            if (empObj?.code) sweptEmpIds.add(String(empObj.code));
            sweptCount++;
            console.log(`[Safety Sweeper] 🧹 تم إغلاق وردية الموظف (${empKey}) تلقائياً لتجاوزها ${elapsedHours.toFixed(1)} س - وضع نهاية الجدول (${finalOutTime})`);
          }
        }

        if (sweptCount > 0) {
          state.activeShifts = activeShiftsMap;
          state.shifts = shiftsList;
          state._punchSource = 'safety_sweeper';
          state._endedShiftEmpIds = Array.from(sweptEmpIds);
          await saveSettingsToStorage(STORAGE_KEY, state, 'safety-sweeper');
          io.emit('state:updated', { activeShifts: activeShiftsMap, sweptCount, timestamp: new Date().toISOString() });
          io.emit('entity:changed', { entityType: 'activeShifts', action: 'auto_closed', sweptCount });
        }
      }

      // 🔄 1.5. مراقب واسترداد أوامر البصمة المعلقة في حالة SENT بدون رد (Stale SENT Auto-Retry Sweeper)
      try {
        const staleRequeue = await db.query(
          `UPDATE public.biometric_device_commands
           SET status = 'PENDING',
               response_payload = COALESCE(response_payload, '') || ' [إعادة جدولة تلقائية لعدم استلام ACK]'
           WHERE status = 'SENT'
             AND retries < 3
             AND sent_at IS NOT NULL
             AND (
               (command_type NOT LIKE 'ENROLL_%' AND command_type NOT LIKE 'RE_ENROLL_%' AND sent_at < NOW() - INTERVAL '45 seconds')
               OR
               ((command_type LIKE 'ENROLL_%' OR command_type LIKE 'RE_ENROLL_%') AND sent_at < NOW() - INTERVAL '90 seconds')
             )
           RETURNING id, device_serial, command_type`
        );
        if (staleRequeue.rows?.length > 0) {
          console.log(`[Biometric Queue Recovery] 🔄 إعادة جدولة ${staleRequeue.rows.length} أمر عالق بدون ACK`);
        }

        const staleFail = await db.query(
          `UPDATE public.biometric_device_commands
           SET status = 'FAILED',
               response_code = -408,
               response_payload = 'انتهت مهلة استجابة الماكينة بعد 3 محاولات (Device ACK Timeout)',
               acknowledged_at = CURRENT_TIMESTAMP
           WHERE status = 'SENT'
             AND retries >= 3
             AND sent_at IS NOT NULL
             AND sent_at < NOW() - INTERVAL '90 seconds'
           RETURNING id, device_serial, command_type`
        );
        (staleFail.rows || []).forEach(r => {
          io.emit('biometric:command_ack', {
            serialNumber: r.device_serial,
            commandId: r.id,
            commandType: r.command_type,
            status: 'FAILED',
            returnCode: -408,
            cmdName: 'TIMEOUT',
            acknowledgedAt: new Date().toISOString()
          });
        });
      } catch (cmdRecoverErr) {
        console.warn('[Biometric Command Recovery Warn]:', cmdRecoverErr.message);
      }

      // 🛰️ 2. فحص نبض الأجهزة وإرسال تنبيهات واتساب
      if (alertConfig.enabled === false || alertConfig.watchdogEnabled === false) {
        return;
      }

      const timeoutMinutes = parseInt(alertConfig.watchdogTimeoutMinutes || '10', 10) || 10;
      const timeoutMs = timeoutMinutes * 60 * 1000;

      const devRes = await db.query('SELECT * FROM public.biometric_devices');
      const devices = devRes.rows || [];

      for (const dev of devices) {
        const sn = dev.serial_number;
        if (!sn) continue;
        const lastHeartbeat = dev.last_heartbeat ? new Date(dev.last_heartbeat).getTime() : 0;
        const diffMs = now - lastHeartbeat;

        if (lastHeartbeat > 0 && diffMs > timeoutMs) {
          // الجهاز متأخر عن مهلة النبض -> تصنيفه OFFLINE
          if (dev.status !== 'OFFLINE') {
            await db.query(
              `UPDATE public.biometric_devices SET status = 'OFFLINE', updated_at = CURRENT_TIMESTAMP WHERE serial_number = $1`,
              [sn]
            );
            io.emit('biometric:device_status_change', {
              serialNumber: sn,
              status: 'OFFLINE',
              lastHeartbeat: dev.last_heartbeat
            });
            console.log(`[Watchdog] ⚠️ جهاز ${sn} (${dev.device_name}) انقطع اتصاله منذ ${Math.round(diffMs / 60000)} دقيقة`);
          }

          if (!alertedOfflineDevices.has(sn)) {
            alertedOfflineDevices.add(sn);
            const offlineMinutes = Math.round(diffMs / 60000);
            const durationStr = offlineMinutes >= 60
              ? `${Math.floor(offlineMinutes / 60)} ساعة و ${offlineMinutes % 60} دقيقة`
              : `${offlineMinutes} دقيقة`;

            const lastSeenStr = dev.last_heartbeat
              ? new Date(dev.last_heartbeat).toLocaleString('ar-EG', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'numeric' })
              : 'غير مسجل';

            await dispatchWatchdogWhatsAppAlert('device_offline', {
              device_name: dev.device_name || `جهاز ZKTeco MB20 (${sn})`,
              branch_name: dev.branch_name || 'الفرع الرئيسي',
              device_serial: sn,
              last_seen: lastSeenStr,
              offline_duration: durationStr,
              company_name: org.companyName || org.orgName || 'مجموعة الصيدليات'
            }, state);
          }
        }
      }
    } catch (err) {
      console.warn('[Biometric Watchdog Error]:', err.message);
    }
  }, 60000);
  if (typeof watchdogInterval?.unref === 'function') watchdogInterval.unref();

  // ذاكرة مؤقتة لتتبع آخر كتابة في قاعدة البيانات لكل جهاز لتقليل استهلاك موارد DB
  const deviceLastDbWrite = new Map();

  // دالة مساعدة لتسجيل أو تحديث نبض الجهاز في قاعدة البيانات
  async function updateDeviceHeartbeat(sn, clientIp, options = {}) {
    if (!sn) return null;
    try {
      const nowObj = new Date();
      const nowIso = nowObj.toISOString();
      const nowMs = nowObj.getTime();

      const lastDbWrite = deviceLastDbWrite.get(sn) || 0;
      const existingRes = await db.query('SELECT * FROM public.biometric_devices WHERE serial_number = $1', [sn]);
      if (existingRes.rows && existingRes.rows.length > 0) {
        const oldDevice = existingRes.rows[0];
        const oldInfo = (oldDevice.device_info && typeof oldDevice.device_info === 'object') ? oldDevice.device_info : {};
        const lastHwMs = oldInfo.lastHardwareHeartbeat ? new Date(oldInfo.lastHardwareHeartbeat).getTime() : 0;
        const isHwPoll = Boolean(options.isHardwarePoll);

        // 🛡️ منع الطلبات المجردة (مثل نسخ الحارس القديمة على الكمبيوتر) من تلويث IP الماكينة أو إخفاء انقطاعها
        if (!isHwPoll && (lastHwMs === 0 || (nowMs - lastHwMs) > 60000 || (oldInfo.lastHardwareIp && clientIp && oldInfo.lastHardwareIp !== clientIp))) {
          return { ...oldDevice, _ignoredProxyHeartbeat: true };
        }

        const wasOffline = alertedOfflineDevices.has(sn) || oldDevice.status === 'OFFLINE';

        // نحدث قاعدة البيانات فوراً إذا كان الجهاز سابقاً OFFLINE أو مرت 20 ثانية منذ آخر كتابة أو طُلب ذلك قسراً
        const shouldWriteDb = wasOffline || (nowMs - lastDbWrite >= 20000) || options.forceDb || (isHwPoll && (nowMs - lastHwMs >= 20000));

        if (shouldWriteDb) {
          deviceLastDbWrite.set(sn, nowMs);
          if (isHwPoll) {
            const hwPatch = JSON.stringify({
              lastHardwareHeartbeat: nowIso,
              lastHardwareIp: clientIp || oldInfo.lastHardwareIp || null
            });
            await db.query(
              `UPDATE public.biometric_devices 
               SET status = 'ONLINE',
                   last_heartbeat = $1,
                   ip_address = COALESCE($2, ip_address),
                   device_info = COALESCE(device_info, '{}'::jsonb) || $4::jsonb,
                   updated_at = $1 
               WHERE serial_number = $3`,
              [nowIso, clientIp, sn, hwPatch]
            );
          } else {
            await db.query(
              `UPDATE public.biometric_devices 
               SET status = 'ONLINE', last_heartbeat = $1, ip_address = COALESCE($2, ip_address), updated_at = $1 
               WHERE serial_number = $3`,
              [nowIso, clientIp, sn]
            );
          }
        }

        // بث فوري للحالة الحية عبر Socket.io لشاشات الإدارة والمراقبة
        io.emit('biometric:device_status', {
          serialNumber: sn,
          status: 'ONLINE',
          lastHeartbeat: nowIso,
          clientIp: clientIp || oldDevice.ip_address
        });

        if (wasOffline) {
          alertedOfflineDevices.delete(sn);
          console.log(`[Watchdog] 🟢 استعادة اتصال الجهاز ${sn} (${oldDevice.device_name})`);

          io.emit('biometric:device_status_change', {
            serialNumber: sn,
            status: 'ONLINE',
            lastHeartbeat: nowIso
          });

          // 🛡️ 1. درع حماية البصمات: إلغاء وتطهير أي أوامر CLEAR LOG معلقة قديمة لمنع مسح ذاكرة الماكينة عند عودة الاتصال
          try {
            await db.query(`
              UPDATE public.biometric_device_commands 
              SET status = 'CANCELLED', response_payload = 'تم الإلغاء تلقائياً لحماية بصمات الموظفين عند استعادة الاتصال (Auto Clear-Log Guard)'
              WHERE device_serial = $1 AND status = 'PENDING' AND command_text LIKE '%CLEAR LOG%'
            `, [sn]);
          } catch (cmdErr) {
            console.warn('⚠️ [Auto Clear-Log Guard Warn]:', cmdErr.message); // intentional: safe command update
          }

          // 🛡️ 2. أمر الاسترداد والتفريغ الفوري (Auto-Flush On Reconnect): إجبار الماكينة على دفع كل البصمات المسجلة أوفلاين
          queueDeviceCommand(sn, `C:${Date.now()}:CHECK`, 'DEVICE_CHECK', oldDevice.company_id || 'comp_primary_default');
          console.log(`[Watchdog Reconnect Guard] 🔄 تم إرسال أمر استرداد وتفريغ البصمات المعلقة (CHECK) للجهاز ${sn}`);

          // مزامنة التوقيت التلقائية عند عودة الاتصال لمنع انزلاق الساعة (Clock Drift Guard)
          const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
          const alertConfig = state?.orgSettings?.biometricWhatsAppAlerts || {};
          let timeSyncStatusText = '✅ تم تأكيد تزامن الساعة السحابية';

          if (alertConfig.autoTimeSyncOnReconnect !== false) {
            const nowEgypt = getEgyptDateTime();
            queueTimeSyncCommand(sn, nowEgypt, activeBiometricTimeZoneOffset || 2);
            timeSyncStatusText = `✅ تم إرسال أمر مزامنة التوقيت فوراً (${nowEgypt})`;
            console.log(`[Clock Drift Guard] ⏱️ تم إرسال أمر مزامنة التوقيت للجهاز ${sn}: DateTime=${nowEgypt}`);
          }

          if (alertConfig.watchdogEnabled !== false) {
            await dispatchWatchdogWhatsAppAlert('device_online', {
              device_name: oldDevice.device_name || `جهاز ZKTeco MB20 (${sn})`,
              branch_name: oldDevice.branch_name || 'الفرع الرئيسي',
              device_serial: sn,
              time: getEgyptTime(),
              date: getEgyptDate(),
              client_ip: clientIp || oldDevice.ip_address || '—',
              time_sync_status: timeSyncStatusText,
              company_name: state?.orgSettings?.companyName || state?.orgSettings?.orgName || 'مجموعة الصيدليات'
            }, state);
          }
        }

        return existingRes.rows[0];
      } else {
        // اكتشاف ذاتي للجهاز لأول مرة (Self-Discovery Auto Registration)
        const newId = `dev_${sn.toLowerCase()}`;
        const devName = options.deviceName || `جهاز بصمة ZKTeco MB20 (${sn})`;
        const insertRes = await db.query(
          `INSERT INTO public.biometric_devices 
           (id, device_name, serial_number, ip_address, protocol, status, last_heartbeat, firmware_version, device_type, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'ADMS', 'ONLINE', $5, $6, 'MB20', $5, $5)
           RETURNING *`,
          [newId, devName, sn, clientIp, nowIso, options.firmware || '8.0.4.3']
        );
        console.log(`[Biometric Manager] 🌟 جهاز بصمة جديد تم اكتشافه وتسجيله تلقائياً: ${sn} (${clientIp})`);
        return insertRes.rows[0];
      }
    } catch (err) {
      console.warn('[Biometric Heartbeat Error]:', err.message);
      return null;
    }
  }

  // ── التقاط وحفظ القوالب البيومترية السحابية (Biometric Vault Ingestion) ──────
  async function parseAndStoreBiometricTemplate(sn, table, rawBody, devObj) {
    if (!rawBody) return 0;
    const lines = rawBody.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let savedCount = 0;

    const targetCompanyId = devObj?.company_id || (await getCompanyIdFromDevice(sn));
    const compCtx = await resolveCompanyContext(targetCompanyId);
    const targetStorageKey = compCtx.storageKey;

    for (const line of lines) {
      let pin = '';
      let fingerId = 0;
      let size = 0;
      let valid = 1;
      let type = 1; // 1 = Fingerprint, 9 = Face
      let majorVer = '10';
      let templateData = '';

      // تنظيف السطر من أي بادئات محتملة مثل FP أو USER FP أو FINGERTMP أو FACE أو BIOPHOTO
      const cleanLine = line.replace(/^(FP|USER\s+FP|FINGERTMP|BIODATA|FACETMP|FACE|BIOPHOTO|USERPIC|TMP)\s+/i, '').trim();
      const lineUpper = line.toUpperCase();
      let noVal = 0;

      if (cleanLine.includes('=')) {
        // نجزئ أولاً بـ TAB (\t) أو الفاصلة للحفاظ على سلامة محتوى Base64
        const parts = cleanLine.includes('\t') ? cleanLine.split('\t') : cleanLine.split(/\s+/);
        const kv = {};
        for (const p of parts) {
          const eqIdx = p.indexOf('=');
          if (eqIdx > 0) {
            const k = p.slice(0, eqIdx).trim().toLowerCase();
            const v = p.slice(eqIdx + 1).trim();
            kv[k] = v;
          }
        }

        pin = kv.pin || kv.userpin || '';
        fingerId = parseInt(kv.index || kv.fid || kv.fingerid || '0', 10);
        noVal = parseInt(kv.no || '0', 10) || 0;
        size = parseInt(kv.size || '0', 10);
        valid = parseInt(kv.valid || '1', 10);
        type = parseInt(kv.type || '1', 10);
        majorVer = kv.majorver || '10';
        templateData = kv.tmp || kv.template || kv.content || kv.photo || '';
      } else {
        const tokens = cleanLine.split(/[\t\s]+/);
        if (tokens.length >= 5) {
          pin = tokens[0];
          fingerId = parseInt(tokens[1] || '0', 10);
          size = parseInt(tokens[2] || '0', 10);
          valid = parseInt(tokens[3] || '1', 10);
          templateData = tokens[4];
        } else if (tokens.length === 3 || tokens.length === 4) {
          pin = tokens[0];
          fingerId = parseInt(tokens[1] || '0', 10);
          templateData = tokens[tokens.length - 1];
        }
      }

      pin = String(pin || '').trim();
      // معالجة وحماية بيانات القالب
      templateData = String(templateData || '').trim();

      if (!pin || !templateData || templateData.length < 10) continue;

      const upperTable = String(table || '').toUpperCase();
      const isFaceLine = type === 9 || type === 2 || type === 8 || upperTable.includes('FACE') || upperTable.includes('BIOPHOTO') || upperTable.includes('USERPIC') || lineUpper.startsWith('FACE ') || lineUpper.startsWith('BIOPHOTO ') || lineUpper.startsWith('USERPIC ');
      const templateType = isFaceLine ? 'FACE' : 'FINGERPRINT';
      if (templateType === 'FACE' && fingerId === 0 && noVal > 0) {
        fingerId = noVal;
      }
      const tplId = `tpl_${compCtx.companyId}_${pin}_${templateType}_${fingerId}`;

      // البحث عن الموظف المطابق لهذا الـ PIN في نطاق المؤسسة
      let matchedEmpId = null;
      let matchedEmpName = '';
      const profRes = await db.query(
        'SELECT employee_id FROM public.employee_biometric_profiles WHERE device_user_pin = $1 AND company_id = $2 LIMIT 1',
        [pin, compCtx.companyId]
      );
      if (profRes.rows && profRes.rows.length > 0) {
        matchedEmpId = profRes.rows[0].employee_id;
      }

      if (!matchedEmpId) {
        const state = await getSettingsFromStorage(targetStorageKey);
        const employees = Array.isArray(state?.employees) ? state.employees : [];
        const emp = employees.find(e =>
          String(e.code || '').trim() === pin ||
          String(e.id || '').trim() === pin ||
          String(e.enrollmentId || '').trim() === pin ||
          String(e.biometricPin || '').trim() === pin
        );
        if (emp) {
          matchedEmpId = emp.id;
          matchedEmpName = emp.name;
          // ربط آمن فقط إذا لم يكن لدى الموظف ولا لدى الـ PIN سجل متضارب
          try {
            const existingPinOrEmp = await db.query(
              `SELECT employee_id, device_user_pin FROM public.employee_biometric_profiles
               WHERE company_id = $1 AND (employee_id = $2 OR device_user_pin = $3) LIMIT 1`,
              [compCtx.companyId, String(emp.id), pin]
            );
            if (!existingPinOrEmp.rows || existingPinOrEmp.rows.length === 0) {
              await db.query(
                `INSERT INTO public.employee_biometric_profiles (id, company_id, employee_id, device_user_pin, notes, updated_at)
                 VALUES ($1, $2, $3, $4, 'ربط تلقائي عند التقاط البصمة', CURRENT_TIMESTAMP)
                 ON CONFLICT (company_id, employee_id) DO NOTHING`,
                [`map_${compCtx.companyId}_${emp.id}_${Date.now()}`, compCtx.companyId, String(emp.id), pin]
              );
            }
          } catch { /* non-blocking safe link */ }
        }
      } else {
        const state = await getSettingsFromStorage(targetStorageKey);
        const emp = (state?.employees || []).find(e => String(e.id) === String(matchedEmpId));
        if (emp) matchedEmpName = emp.name;
      }

      // مطابقة إضافية مع جدول مستخدمي الجهاز إن لم يتطابق في ملفات الـ HR
      if (!matchedEmpName) {
        try {
          const devUserQ = await db.query(
            'SELECT display_name, employee_id FROM public.biometric_device_users WHERE device_user_pin = $1 AND (company_id = $2 OR company_id IS NULL) LIMIT 1',
            [pin, compCtx.companyId]
          );
          if (devUserQ.rows?.[0]) {
            matchedEmpName = devUserQ.rows[0].display_name;
            if (!matchedEmpId && devUserQ.rows[0].employee_id) {
              matchedEmpId = devUserQ.rows[0].employee_id;
            }
          }
        } catch {}
      }

      await db.query(
        `INSERT INTO public.biometric_templates 
         (id, company_id, employee_id, employee_name, device_user_pin, template_type, finger_id, size, valid, major_ver, template_data, source_device_sn, source_branch_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, CURRENT_TIMESTAMP)
         ON CONFLICT (company_id, device_user_pin, template_type, finger_id) DO UPDATE SET
           template_data = EXCLUDED.template_data,
           size = EXCLUDED.size,
           valid = EXCLUDED.valid,
           major_ver = EXCLUDED.major_ver,
           source_device_sn = EXCLUDED.source_device_sn,
           source_branch_id = EXCLUDED.source_branch_id,
           employee_id = COALESCE(EXCLUDED.employee_id, biometric_templates.employee_id),
           employee_name = COALESCE(EXCLUDED.employee_name, biometric_templates.employee_name),
           updated_at = CURRENT_TIMESTAMP`,
        [tplId, compCtx.companyId, matchedEmpId, matchedEmpName || null, pin, templateType, fingerId, size || templateData.length, valid, majorVer, templateData, sn, devObj?.branch_id || null]
      );

      savedCount++;

      // تحديث حالة المستخدم على الماكينة إلى SYNCED فور التقاط القالب بنجاح
      try {
        await db.query(
          `UPDATE public.biometric_device_users
           SET sync_status = 'SYNCED',
               employee_id = COALESCE(employee_id, $3),
               last_synced_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE device_serial = $1 AND device_user_pin = $2`,
          [sn, pin, matchedEmpId]
        );
      } catch {}

      io.emit('biometric:template_vaulted', {
        pin,
        employeeId: matchedEmpId,
        employeeName: matchedEmpName || `مستخدم ${pin}`,
        templateType,
        fingerId,
        sourceDeviceSn: sn,
        sourceBranchName: devObj?.branch_name || 'الإدارة',
        companyId: compCtx.companyId,
        timestamp: new Date().toISOString()
      });

      console.log(`[Biometric Vault] 🧬 تم حفظ قالب بيومتري (${templateType} #${fingerId}) للموظف (${matchedEmpName || pin}) من جهاز ${sn} - مؤسسة: ${compCtx.companyName}`);

      // 🏢 التحقق من محطة تسجيل الإدارة المركزية (HQ Enrollment Station):
      // حماية ماكينات الفروع: لا يتم مسح الموظف بعد التسجيل إلا إذا كانت الماكينة مخصصة كمحطة إدارة أو طُلب التفريغ صراحةً
      const pendingKey = `${sn}_${pin}`;
      const pendingEnroll = hqPendingEnrollments.get(pendingKey);
      const isDedicatedHqDevice = Boolean(
        devObj && (
          devObj.is_hq_station === true ||
          (devObj.branch_name && (devObj.branch_name.includes('إدارة') || devObj.branch_name.includes('المركز الرئيسي') || devObj.branch_name.toLowerCase().includes('hq'))) ||
          (devObj.device_name && (devObj.device_name.includes('إدارة') || devObj.device_name.toLowerCase().includes('hq')))
        )
      );

      let shouldPurgeDeviceUser = pendingEnroll
        ? Boolean(pendingEnroll.shouldAutoPurge)
        : isDedicatedHqDevice;

      if (pendingEnroll) {
        if (!pendingEnroll.receivedTypes) pendingEnroll.receivedTypes = new Set();
        pendingEnroll.receivedTypes.add(templateType);
        if (pendingEnroll.enrollmentType === 'both') {
          const gotBoth = pendingEnroll.receivedTypes.has('FINGERPRINT') && pendingEnroll.receivedTypes.has('FACE');
          if (!gotBoth) {
            shouldPurgeDeviceUser = false;
          }
        }
      }

      if (shouldPurgeDeviceUser) {
        console.log(`[HQ Enrollment Station] 🧹 تم حفظ القالب بالسحابة بنجاح! جاري تفريغ ذاكرة ماكينة الإدارة (${sn}) للمستخدم (PIN: ${pin}) للحفاظ عليها كمحطة تسجيل فقط...`);
        setTimeout(() => {
          const purgeTime = Date.now();
          queueDeviceCommand(sn, `C:${purgeTime}:DATA DELETE FINGERTMP PIN=${pin}`, 'HQ_PURGE_FP');
          queueDeviceCommand(sn, `C:${purgeTime + 1}:DATA DELETE BIODATA PIN=${pin}`, 'HQ_PURGE_BIO');
          queueDeviceCommand(sn, `C:${purgeTime + 2}:DATA DELETE USERINFO PIN=${pin}`, 'HQ_PURGE_USER');
          hqPendingEnrollments.delete(pendingKey);
          io.emit('biometric:hq_device_purged', {
            serialNumber: sn,
            pin,
            employeeName: matchedEmpName,
            companyId: compCtx.companyId,
            message: `تم تفريغ الموظف (PIN: ${pin}) من ماكينة الإدارة بنجاح وبقيت البصمة في الخزنة السحابية للتعميم`
          });
        }, 3000);
      } else if (pendingEnroll && pendingEnroll.enrollmentType !== 'both') {
        hqPendingEnrollments.delete(pendingKey);
      } else if (pendingEnroll && pendingEnroll.receivedTypes?.has('FINGERPRINT') && pendingEnroll.receivedTypes?.has('FACE')) {
        hqPendingEnrollments.delete(pendingKey);
      }
    }

    if (savedCount > 0) {
      io.emit('biometric:templates_updated', { count: savedCount, serialNumber: sn, companyId: compCtx.companyId });
    }

    return savedCount;
  }

  // ── مطابقة لقطة مستخدمي الماكينة الكاملة لإزالة المستخدمين المحذوفين فيزيائياً ──
  async function reconcileFullDeviceUsersSnapshot(sn) {
    const snap = pendingFullUserSyncSnapshots.get(sn);
    if (!snap) return 0;
    if (snap.timer) {
      clearTimeout(snap.timer);
      snap.timer = null;
    }
    const receivedList = Array.from(snap.receivedPins || []);
    const startedAtIso = new Date(snap.startedAt - 2000).toISOString();
    pendingFullUserSyncSnapshots.delete(sn);

    // صمام أمان: لا تحذف شيئاً إلا إذا استلمنا قائمة فعلية (أو أكدت الماكينة الاستعلام بنجاح)
    if (receivedList.length === 0 && !snap.deviceAckZero) {
      return 0;
    }

    try {
      let res;
      if (receivedList.length > 0) {
        res = await db.query(
          `UPDATE public.biometric_device_users
           SET sync_status = 'DELETED', updated_at = CURRENT_TIMESTAMP
           WHERE device_serial = $1
             AND (sync_status IS NULL OR sync_status NOT IN ('DELETED', 'QUEUED', 'DISPATCHED', 'ENROLLING'))
             AND updated_at < $2::timestamptz
             AND NOT (device_user_pin = ANY($3))
           RETURNING device_user_pin`,
          [sn, startedAtIso, receivedList]
        );
      } else {
        res = await db.query(
          `UPDATE public.biometric_device_users
           SET sync_status = 'DELETED', updated_at = CURRENT_TIMESTAMP
           WHERE device_serial = $1
             AND (sync_status IS NULL OR sync_status NOT IN ('DELETED', 'QUEUED', 'DISPATCHED', 'ENROLLING'))
             AND updated_at < $2::timestamptz
           RETURNING device_user_pin`,
          [sn, startedAtIso]
        );
      }
      const removedCount = res.rows?.length || 0;
      if (removedCount > 0) {
        console.log(`[Biometric Snapshot Reconcile] 🧹 تم رصد حذف ${removedCount} مستخدم غير موجودين في ذاكرة الماكينة (${sn})`);
        io.emit('biometric:device_users_updated', { serialNumber: sn, removedCount, reconciled: true, companyId: snap.companyId });
      }
      return removedCount;
    } catch (recErr) {
      console.warn('[Snapshot Reconcile Warn]:', recErr.message);
      return 0;
    }
  }

  // ── تسجيل وحفظ مستخدمي الجهاز الفعليين في ذاكرة الجهاز ─────────────────────────
  async function parseAndStoreDeviceUsers(sn, rawBody, devObj) {
    if (!rawBody || !db) return 0;
    const lines = rawBody.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let count = 0;

    const targetCompanyId = devObj?.company_id || (await getCompanyIdFromDevice(sn));
    const compCtx = await resolveCompanyContext(targetCompanyId);
    const targetStorageKey = compCtx.storageKey;

    let state = null;
    try {
      state = await getSettingsFromStorage(targetStorageKey);
    } catch {}
    const employees = Array.isArray(state?.employees) ? state.employees : [];

    // جلب ملفات الـ profiles الحالية للربط السريع في نطاق المؤسسة
    let profilesMap = new Map();
    let profilesByEmpMap = new Map();
    try {
      const profQ = await db.query('SELECT employee_id, device_user_pin FROM public.employee_biometric_profiles WHERE company_id = $1', [compCtx.companyId]);
      profilesMap = new Map((profQ.rows || []).map(r => [String(r.device_user_pin), r.employee_id]));
      profilesByEmpMap = new Map((profQ.rows || []).map(r => [String(r.employee_id), String(r.device_user_pin)]));
    } catch (e) {
      console.warn('[Profiles Map Warn]:', e.message);
    }

    // التحقق إن كان السطر الأول هو Header جدول
    let headers = null;
    let startIndex = 0;
    if (lines.length > 0 && !lines[0].includes('=')) {
      const firstLineTokens = lines[0].split(/[\t,]/).map(t => t.trim().toLowerCase());
      if (firstLineTokens.some(t => t === 'pin' || t === 'userpin' || t === 'name')) {
        headers = firstLineTokens;
        startIndex = 1;
      }
    }

    for (let i = startIndex; i < lines.length; i++) {
      const line = lines[i];
      try {
        let pin = '';
        let name = '';
        let pri = 0;
        let passwd = '';
        let card = '';
        let verify = 0;

        // تجاهل أسطر سجل العمليات الإدارية OPLOG تماماً لمنع إنشاء مستخدمين وهميين من التوقيتات
        if (line.toUpperCase().startsWith('OPLOG') || line.toUpperCase().startsWith('OPERLOG')) {
          continue;
        } else if (line.includes('=')) {
          // استخراج الحقول بدقة دون تكسير الأسماء ذات المسافات:
          const pairs = line.split('\t');
          for (const pair of pairs) {
            const eqIdx = pair.indexOf('=');
            if (eqIdx === -1) {
              const subPairs = pair.split(' ');
              for (const sp of subPairs) {
                const subEq = sp.indexOf('=');
                if (subEq > 0) {
                  const k = sp.slice(0, subEq).trim().toUpperCase();
                  const v = sp.slice(subEq + 1).trim();
                  if (k === 'PIN') pin = v;
                  else if (k === 'PRI') pri = parseInt(v, 10) || 0;
                  else if (k === 'CARD') card = v;
                  else if (k === 'PASSWD' || k === 'PASSWORD') passwd = v;
                  else if (k === 'VERIFY') verify = parseInt(v, 10) || 0;
                }
              }
              continue;
            }
            let k = pair.slice(0, eqIdx).trim().toUpperCase();
            if (k.startsWith('USER ')) k = k.replace(/^USER\s+/, '');
            const v = pair.slice(eqIdx + 1).trim();

            if (k === 'PIN') pin = v;
            else if (k === 'NAME') name = v;
            else if (k === 'PRI') pri = parseInt(v, 10) || 0;
            else if (k === 'PASSWD' || k === 'PASSWORD') passwd = v;
            else if (k === 'CARD') card = v;
            else if (k === 'VERIFY') verify = parseInt(v, 10) || 0;
          }
        } else if (headers) {
          const vals = line.split(/[\t,]/).map(v => v.trim());
          headers.forEach((h, idx) => {
            const val = vals[idx] || '';
            if (h === 'pin' || h === 'userpin') pin = val;
            else if (h === 'name') name = val;
            else if (h === 'pri') pri = parseInt(val, 10) || 0;
            else if (h === 'passwd' || h === 'password') passwd = val;
            else if (h === 'card') card = val;
            else if (h === 'verify') verify = parseInt(val, 10) || 0;
          });
        } else {
          let cleanLine = line;
          if (cleanLine.toUpperCase().startsWith('USER ')) cleanLine = cleanLine.replace(/^USER\s+/i, '');
          const tokens = cleanLine.split(/[\t,]/).map(t => t.trim());
          if (tokens.length >= 2) {
            pin = tokens[0];
            name = tokens[1];
            if (tokens.length >= 3) pri = parseInt(tokens[2] || '0', 10) || 0;
          } else if (tokens.length === 1 && /^\d+$/.test(tokens[0])) {
            pin = tokens[0];
          }
        }

        pin = String(pin || '').trim();
        if (!pin || !/^\d{1,10}$/.test(pin) || pin.includes(':') || pin.includes('-')) {
          continue;
        }

        // مطابقة الموظف في نطاق المؤسسة بصرامة (عبر الـ PIN فقط بدون اختطاف أسماء متشابهة):
        // 1. من profilesMap الخاص بالمؤسسة
        let matchedEmpId = profilesMap.get(String(pin)) || null;

        // 2. إذا لم يطابق في profilesMap، ابحث في قائمة موظفي هذه المؤسسة بالكود/الرقم البيومتري فقط
        if (!matchedEmpId) {
          const emp = employees.find(e =>
            String(e.code || '').trim() === String(pin) ||
            String(e.id || '').trim() === String(pin) ||
            String(e.enrollmentId || '').trim() === String(pin) ||
            String(e.biometricPin || '').trim() === String(pin)
          );
          if (emp) {
            matchedEmpId = emp.id;
            if (!name) name = emp.name;
            // ربط آمن في employee_biometric_profiles فقط إذا لم يكن للموظف ولا للـ PIN ربط سابق مختلف (منع خطأ 4 و 107)
            const empExistingPin = profilesByEmpMap.get(String(emp.id));
            const pinExistingEmp = profilesMap.get(String(pin));
            if (!empExistingPin && !pinExistingEmp) {
              try {
                await db.query(
                  `INSERT INTO public.employee_biometric_profiles (id, company_id, employee_id, device_user_pin, notes, updated_at)
                   VALUES ($1, $2, $3, $4, 'ربط تلقائي آمن عند فحص ذاكرة الماكينة', CURRENT_TIMESTAMP)
                   ON CONFLICT (company_id, employee_id) DO NOTHING`,
                  [`map_${compCtx.companyId}_${emp.id}_${Date.now()}`, compCtx.companyId, String(emp.id), String(pin)]
                );
                profilesMap.set(String(pin), String(emp.id));
                profilesByEmpMap.set(String(emp.id), String(pin));
              } catch (errDb) {
                console.warn('[Auto-map Profile DB Warn]:', errDb.message);
              }
            }
          }
        }

        const displayName = (name || `مستخدم ${pin}`).replace(/[\r\n\t]/g, ' ').trim();

        await db.query(
          `INSERT INTO public.biometric_device_users 
           (device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, card_number, device_password, is_active, sync_status, last_synced_at, updated_at, company_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, 'SYNCED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, $9)
           ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
             display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), public.biometric_device_users.display_name),
             employee_id = COALESCE(EXCLUDED.employee_id, public.biometric_device_users.employee_id),
             privilege = EXCLUDED.privilege,
             verify_mode = EXCLUDED.verify_mode,
             card_number = EXCLUDED.card_number,
             device_password = EXCLUDED.device_password,
             company_id = EXCLUDED.company_id,
             sync_status = 'SYNCED',
             last_synced_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP`,
          [sn, matchedEmpId, String(pin), displayName, pri, verify, card, passwd, compCtx.companyId]
        );
        const snap = pendingFullUserSyncSnapshots.get(sn);
        if (snap) {
          snap.receivedPins.add(String(pin));
        }
        count++;
      } catch (e) {
        console.warn('[Parse Device User Error]:', e.message);
      }
    }

    const snap = pendingFullUserSyncSnapshots.get(sn);
    if (snap && count > 0) {
      if (snap.timer) clearTimeout(snap.timer);
      snap.timer = setTimeout(() => {
        reconcileFullDeviceUsersSnapshot(sn).catch(() => {});
      }, 2500);
    }

    if (count > 0) {
      io.emit('biometric:device_users_updated', { serialNumber: sn, count, companyId: compCtx.companyId });
    }
    return count;
  }

  // ── إرسال إشعارات واتساب فورية للإدارة العليا وهاتف الموظف عند التبصيم ────────────
  async function sendBiometricWhatsAppAlert(punchPayload, state) {
    return sendUniversalAttendanceWhatsAppAlert(punchPayload, state);
  }

  // ────────────────────────────────────────────────────────────────────────────
  // 1. معالج المصافحة والاستعلام (ADMS Handshake & Heartbeat: GET /iclock/cdata)
  // ────────────────────────────────────────────────────────────────────────────
  const handleAdmsGetCData = async (req, res) => {
    try {
      const sn = (req.query.SN || req.query.sn || '').trim();
      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';
      const pushver = req.query.pushver || '2.0.33';
      const ua = String(req.headers['user-agent'] || '').toLowerCase();
      const isHardwarePoll = ua.includes('iclock') || Boolean(req.query.options || req.query.pushver || req.query.language);

      if (!sn) {
        return res.status(400).send('ERROR: Missing SN');
      }

      const devObj = await updateDeviceHeartbeat(sn, clientIp, { firmware: req.query.version, isHardwarePoll });

      // بث حالة الجهاز اللحظية لشاشات الإدارة والكشك (ما لم يتم تجاهل نبض وسيط قديم)
      if (!devObj?._ignoredProxyHeartbeat) {
        io.emit('biometric:device_status', {
          serialNumber: sn,
          status: 'ONLINE',
          lastHeartbeat: new Date().toISOString(),
          clientIp
        });
      }

      // رد المعايير القياسي الخاص بـ ZKTeco ADMS Firmware مع تتبع الـ Stamps الفعلي للجهاز
      const needsFullSync = deviceSyncStampRequests.get(sn);
      if (needsFullSync) {
        deviceSyncStampRequests.delete(sn);
      }
      const stampVal = needsFullSync ? '0' : (devObj?.last_att_stamp || '9999');
      const opStampVal = needsFullSync ? '0' : (devObj?.last_op_stamp || '9999');
      const photoStampVal = devObj?.last_photo_stamp || '0';

      const nowEgypt = getEgyptDateTime();
      const currentTzOffset = activeBiometricTimeZoneOffset || 2;
      const responseConfig = [
        `GET OPTION FROM: ${sn}`,
        `Stamp=${stampVal}`,
        `OpStamp=${opStampVal}`,
        `PhotoStamp=${photoStampVal}`,
        'ErrorDelay=10',
        'Delay=3',
        'RequestDelay=10',
        'Timeout=15',
        'TransTimes=00:00;23:59',
        'TransInterval=1',
        'TransFlag=TransData AttLog OpLog AttPhoto EnrollUser ChgUser EnrollFP ChgFP FPImag FACE BioData UserPic BioPhoto',
        'PushOptionsFlag=1',
        `TimeZone=${currentTzOffset}`,
        `~TimeZone=${currentTzOffset}`,
        `ServerTZ=+0${currentTzOffset}00`,
        `ServerTime=${nowEgypt}`,
        'Realtime=1',
        'Encrypt=0',
        'ServerVer=2.4.1',
        `PushProtVer=${pushver}`
      ].join('\r\n');

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Connection', 'close');
      return res.status(200).send(responseConfig);
    } catch (err) {
      console.error('[ADMS GET cdata Error]:', err);
      return res.status(500).send('ERROR');
    }
  };

  // ────────────────────────────────────────────────────────────────────────────
  // 2. معالج استقبال حركات البصمة اللحظية (ADMS Punch Ingestion: POST /iclock/cdata)
  const isServerUpperManagementEmployee = (emp, stateObj) => {
    if (!emp) return false;
    const role = String(emp.role || '').toLowerCase();
    if (role === 'owner' || role === 'admin' || role === 'upper_management' || emp.isUpperManagement) return true;
    if (emp.isBranchManager === true) return true;
    const jobTitle = String(emp.jobTitle || emp.roleTitle || '').trim();
    const jobLower = jobTitle.toLowerCase();
    const jobsList = Array.isArray(stateObj?.orgSettings?.jobs) ? stateObj.orgSettings.jobs : [];
    const matchedJob = jobsList.find(j => j && ((j.id && String(j.id) === String(emp.jobId)) || (j.title && j.title.trim() === jobTitle)));
    if (matchedJob?.isManagement) return true;
    if (
      jobTitle.includes('مدير إداري') ||
      jobTitle.includes('المدير الإداري') ||
      jobTitle.includes('الإدارة العليا') ||
      jobTitle.includes('مدير فرع') ||
      jobTitle.includes('مدير عام') ||
      jobTitle.includes('المالك') ||
      jobLower.includes('admin') ||
      jobLower.includes('manager') ||
      jobLower.includes('director')
    ) {
      return true;
    }
    const branchesList = Array.isArray(stateObj?.branches) ? stateObj.branches : [];
    const managesAnyBranch = branchesList.some(b =>
      b && (
        (b.managerId && String(b.managerId) === String(emp.id)) ||
        (b.managerCode && emp.code && String(b.managerCode) === String(emp.code))
      )
    );
    return managesAnyBranch;
  };

  // ────────────────────────────────────────────────────────────────────────────
  // ── دالة التحقق الذكي وإنشاء طلب الوقت الإضافي وربطه بمركز الموافقات تلقائياً ──
  const ensureOvertimeRequestForShift = (shift, emp, branch, state, currentRequests, currentNotifications, deviceName = 'ماكينة البصمة') => {
    if (!shift || !shift.overtimeHours || parseFloat(shift.overtimeHours) <= 0) return shift;
    const isApproved = Boolean(shift.overtimeStatus === 'approved' || shift.adminApproved || shift.isAdminCreated);
    if (isApproved) return shift;

    // 🛡️ حارس المنطق الأول للراتب الثابت الأساسي (fixed_full): لا يُحتسب ولا يُولد طلب ساعات إضافية
    const otCycleMonth = getPayrollMonthForDateServer(shift.date, state?.orgSettings || {});
    const otBranchId = shift.branchId || branch?.id || emp?.branchId || null;
    const otBranchDetail = resolveBranchDetailForEmployeeServer(emp, otBranchId, state?.branches || []);
    const otPolicy = resolveEffectiveWagePolicyServer(emp, otBranchDetail, otCycleMonth || String(shift.date || '').slice(0, 7));
    if (otPolicy.wageMode === 'fixed_salary' && otPolicy.logicType === 'fixed_full') {
      return {
        ...shift,
        overtimeHours: 0,
        regularHours: parseFloat(shift.actualWorkedHours || shift.hours || shift.netHours) || 0,
        overtimeStatus: 'none'
      };
    }

    // 🛡️ صمام أمان حديدي: إذا كانت ساعات العمل الفعلية أقل من أو تساوي ساعات الوردية المقررة، يُمنع منعاً باتاً إنشاء طلب إضافي!
    const workedHours = parseFloat(shift.actualWorkedHours || shift.hours || shift.netHours) || 0;
    const schedHoursVal = parseFloat(shift.scheduledHours) || 0;
    if (schedHoursVal > 0 && workedHours <= schedHoursVal) {
      shift.overtimeHours = 0;
      shift.regularHours = workedHours;
      shift.overtimeStatus = 'none';
      return shift;
    }

    const otHours = Math.round(parseFloat(shift.overtimeHours) * 100) / 100;
    if (otHours <= 0) return shift;

    const shiftId = shift.id || `shift_${shift.employeeId}_${shift.date}`;
    const reqId = shift.overtimeRequestId || `req_ot_${shift.employeeId}_${shift.date}_${shiftId}`;

    // تحديد مسار الموافقة حسب قواعد المنظومة وحالة مدير الفرع والوظيفة الإدارية
    const bId = shift.branchId || branch?.id || emp?.branchId;
    const bObj = branch || (state?.branches || []).find(b => String(b.id) === String(bId) || String(b.code) === String(bId));
    const noBranchMgr = !bObj?.managerId || bObj.managerId === 'none' || String(bObj.managerId).trim() === '' || !(state?.employees || []).some(e => String(e.id) === String(bObj.managerId));
    const isEmpBranchMgr = Boolean(bObj?.managerId && (String(bObj.managerId) === String(shift.employeeId) || String(bObj.managerId) === String(emp?.id)));
    const isUpperMgmtEmp = isServerUpperManagementEmployee(emp, state);

    const otRule = (state?.approvalRules || []).find(r => r.requestType === 'overtime' || r.type === 'overtime');
    const isDualRule = otRule ? (otRule.reqBranch !== false && otRule.reqAdmin !== false) : true;
    const isDirectAdmin = Boolean(noBranchMgr || isEmpBranchMgr || isUpperMgmtEmp || !isDualRule);
    const targetApproval = isDirectAdmin ? 'admin_only' : 'both';

    const regHours = Math.round((parseFloat(shift.regularHours) || (parseFloat(shift.hours) - otHours) || 8) * 100) / 100;
    const totalHours = Math.round((parseFloat(shift.hours) || (regHours + otHours)) * 100) / 100;
    const schedHours = parseFloat(shift.scheduledHours) || 8;

    const overtimeReq = {
      id: reqId,
      shiftId: shiftId,
      employeeId: shift.employeeId,
      employeeName: shift.employeeName || emp?.name || '',
      employeeCode: shift.employeeCode || emp?.code || '',
      jobTitle: emp?.jobTitle || '',
      branchId: bId || '',
      branchName: shift.branchName || bObj?.name || 'الفرع الرئيسي',
      type: 'overtime',
      subType: 'extra_hours',
      hours: otHours,
      regularHours: regHours,
      totalShiftHours: totalHours,
      scheduledHours: schedHours,
      actualIn: shift.timeIn || '',
      actualOut: shift.timeOut || '',
      date: shift.date,
      reason: `تسجيل بصمة انصراف عبر ${deviceName} مع وجود ساعات إضافية (+${otHours} س) فوق ساعات العمل المقررة (${schedHours} س).`,
      details: `وردية عمل بتاريخ ${shift.date} | الحضور: ${shift.timeIn || '—'} | الانصراف: ${shift.timeOut || '—'} | الساعات الفعلية: ${totalHours} س | الأساسي: ${regHours} س | الإضافي المطلوب اعتماده: +${otHours} س`,
      targetApproval,
      isDirectToAdmin: isDirectAdmin,
      branchNotRequired: isDirectAdmin,
      managerStatus: noBranchMgr ? 'skipped' : (isDirectAdmin ? 'skipped' : 'pending'),
      branchApprovalStatus: noBranchMgr ? 'skipped' : (isDirectAdmin ? 'skipped' : undefined),
      branchApproved: false,
      adminApproved: false,
      status: 'pending',
      createdAt: new Date().toISOString(),
      source: 'biometric_device'
    };

    const existIdx = currentRequests.findIndex(r => r.id === reqId || (r.shiftId && r.shiftId === shiftId && r.type === 'overtime'));
    if (existIdx >= 0) {
      currentRequests[existIdx] = {
        ...currentRequests[existIdx],
        ...overtimeReq,
        status: currentRequests[existIdx].status || 'pending',
        branchApproved: currentRequests[existIdx].branchApproved || false,
        adminApproved: currentRequests[existIdx].adminApproved || false
      };
    } else {
      currentRequests.unshift(overtimeReq);

      const notifId = `notif_ot_${shift.employeeId}_${shift.date}_${shiftId}`;
      const notifExists = currentNotifications.some(n => n && (n.id === notifId || (n.requestId && n.requestId === reqId)));
      if (!notifExists) {
        currentNotifications.unshift({
          id: notifId,
          type: 'overtime_alert',
          title: `⏱️ طلب اعتماد ساعات إضافية (بصمة): ${shift.employeeName || emp?.name} (+${otHours} س)`,
          message: `سجل الموظف ${shift.employeeName || emp?.name} بفرع ${shift.branchName || bObj?.name || 'الفرع'} انصرافاً بزيادة ${otHours} س عن الوردية المقررة. يتطلب الاعتماد.`,
          date: shift.date,
          timestamp: new Date().toISOString(),
          read: false,
          targetRole: isDirectAdmin ? 'admin' : 'branch_manager',
          branchId: bId || '',
          requestId: reqId
        });
      }
    }

    return {
      ...shift,
      overtimeRequestId: reqId,
      overtimeStatus: shift.overtimeStatus || 'pending'
    };
  };

  // ── دالة التحقق الذكي وإنشاء طلب نسيان بصمة بريك وربطه بالموافقة المزدوجة تلقائياً ──
  const ensureForgottenBreakRequestForShift = ({
    shift,
    emp,
    branch,
    state,
    currentRequests,
    currentNotifications,
    deviceName = 'ماكينة البصمة',
    breakStartTime = '',
    unclosedBreakMins = 0,
    appliedBreakHours = 1.0,
    rawBreakHours = 0,
    totalElapsedHours = 8
  }) => {
    if (!shift) return shift;

    const shiftId = shift.id || `shift_${shift.employeeId}_${shift.date}`;
    const reqId = shift.forgottenBreakRequestId || `req_fb_${shift.employeeId}_${shift.date}_${Date.now()}`;

    // تحديد مسار الموافقة حسب قواعد الموافقة المزدوجة بالمنظومة (rule_forgotten_break) والوظيفة الإدارية
    const bId = shift.branchId || branch?.id || emp?.branchId;
    const bObj = branch || (state?.branches || []).find(b => String(b.id) === String(bId) || String(b.code) === String(bId));
    const noBranchMgr = !bObj?.managerId || bObj.managerId === 'none' || String(bObj.managerId).trim() === '' || !(state?.employees || []).some(e => String(e.id) === String(bObj.managerId));
    const isEmpBranchMgr = Boolean(bObj?.managerId && (String(bObj.managerId) === String(shift.employeeId) || String(bObj.managerId) === String(emp?.id)));
    const isUpperMgmtEmp = isServerUpperManagementEmployee(emp, state);

    const fbRule = (state?.approvalRules || []).find(r => r.requestType === 'forgotten_break' || r.type === 'forgotten_break' || r.id === 'rule_forgotten_break');
    const isDualRule = fbRule ? (fbRule.reqBranch !== false && fbRule.requiresBranchManager !== false) : true;
    const isDirectAdmin = Boolean(noBranchMgr || isEmpBranchMgr || isUpperMgmtEmp || !isDualRule);
    const targetApproval = isDirectAdmin ? 'admin_only' : 'both';

    const cleanTimeIn = shift.timeIn || '—';
    const cleanTimeOut = shift.timeOut || '—';
    const cleanBreakStart = breakStartTime || '—';

    const forgottenBreakReq = {
      id: reqId,
      shiftId: shiftId,
      employeeId: shift.employeeId,
      employeeName: shift.employeeName || emp?.name || '',
      employeeCode: shift.employeeCode || emp?.code || '',
      jobTitle: emp?.jobTitle || '',
      branchId: bId || '',
      branchName: shift.branchName || bObj?.name || 'الفرع',
      type: 'forgotten_break',
      requestType: 'forgotten_break',
      typeLabel: 'نسيان بصمة بريك',
      subType: 'break_confirmation',
      date: shift.date,
      timeIn: cleanTimeIn,
      timeOut: cleanTimeOut,
      breakStartTime: cleanBreakStart,
      breakEndTime: cleanTimeOut,
      unclosedBreakMinutes: unclosedBreakMins,
      currentBreakHours: appliedBreakHours,
      rawBreakHours: rawBreakHours,
      adjustedBreakHours: appliedBreakHours,
      proposedBreakHours: appliedBreakHours,
      shiftTotalElapsedHours: totalElapsedHours,
      shiftNetHours: shift.hours,
      reason: `نسيان بصمة بريك: بدأ الموظف استراحة بالكشك في تمام (${cleanBreakStart}) ونسي تسجيل العودة، ثم بصم انصرافاً على جهاز البصمة (${cleanTimeOut}). يرجى التأكيد أو التعديل على مدة البريك المحتسبة.`,
      details: `وردية عمل بتاريخ ${shift.date} | وقت الدخول: ${cleanTimeIn} | بدء الاستراحة: ${cleanBreakStart} | وقت الانصراف: ${cleanTimeOut} | إجمالي مدة الاستراحة المفتوحة: ${unclosedBreakMins} دقيقة | ساعات البريك المحتسبة حالياً: ${appliedBreakHours} س | صافي ساعات العمل: ${shift.hours} س`,
      targetApproval,
      dualApproval: !isDirectAdmin,
      isDirectToAdmin: isDirectAdmin,
      branchNotRequired: isDirectAdmin,
      managerStatus: noBranchMgr ? 'skipped' : (isDirectAdmin ? 'skipped' : 'pending'),
      branchApprovalStatus: noBranchMgr ? 'skipped' : (isDirectAdmin ? 'skipped' : undefined),
      branchApproved: false,
      adminApproved: false,
      status: 'pending',
      createdAt: new Date().toISOString(),
      source: 'biometric_device'
    };

    const existIdx = currentRequests.findIndex(r => r.id === reqId || (r.shiftId && r.shiftId === shiftId && r.type === 'forgotten_break'));
    if (existIdx >= 0) {
      currentRequests[existIdx] = {
        ...currentRequests[existIdx],
        ...forgottenBreakReq,
        status: currentRequests[existIdx].status || 'pending',
        branchApproved: currentRequests[existIdx].branchApproved || false,
        adminApproved: currentRequests[existIdx].adminApproved || false
      };
    } else {
      currentRequests.unshift(forgottenBreakReq);

      const notifId = `notif_fb_${shift.employeeId}_${shift.date}_${shiftId}`;
      const notifExists = currentNotifications.some(n => n && (n.id === notifId || (n.requestId && n.requestId === reqId)));
      if (!notifExists) {
        currentNotifications.unshift({
          id: notifId,
          type: 'forgotten_break_alert',
          title: `☕ طلب نسيان بصمة بريك: ${shift.employeeName || emp?.name} (${shift.branchName || bObj?.name || 'الفرع'})`,
          message: `أخذ الموظف استراحة بالكشك (${cleanBreakStart}) وبصم انصرافاً على جهاز البصمة (${cleanTimeOut}). يرجى تأكيد أو تعديل ساعات البريك المحتسبة (${appliedBreakHours} س).`,
          date: shift.date,
          timestamp: new Date().toISOString(),
          read: false,
          targetRole: isDirectAdmin ? 'admin' : 'branch_manager',
          branchId: bId || '',
          requestId: reqId
        });
      }
    }

    return {
      ...shift,
      forgottenBreakRequestId: reqId,
      forgottenBreakStatus: 'pending'
    };
  };

  const handleAdmsPostCData = async (req, res) => {
    try {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Connection', 'close');
      const sn = (req.query.SN || req.query.sn || '').trim();
      const table = (req.query.table || req.query.Table || 'ATTLOG').toUpperCase();
      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';
      const isBridgeSync = String(req.headers['x-sentinel-bridge'] || req.query.bridge || '') === '1';

      if (!sn) {
        return res.status(400).send('ERROR: Missing SN');
      }

      let devObj = null;
      if (isBridgeSync) {
        const bridgePatch = JSON.stringify({
          lastBridgeSyncAt: new Date().toISOString(),
          lastBridgeIp: clientIp
        });
        const bRes = await db.query(
          `UPDATE public.biometric_devices
           SET device_info = COALESCE(device_info, '{}'::jsonb) || $2::jsonb,
               updated_at = CURRENT_TIMESTAMP
           WHERE serial_number = $1
           RETURNING *`,
          [sn, bridgePatch]
        ).catch(() => null);
        devObj = bRes?.rows?.[0] || null;
      } else {
        devObj = await updateDeviceHeartbeat(sn, clientIp, { isHardwarePoll: true });
      }

      // تحديث طوابع الماكينة الفعلية (Stamp / OpStamp / PhotoStamp) لضمان عدم ضياع حركات أو تكرارها
      const qStamp = req.query.Stamp || req.query.stamp;
      const qOpStamp = req.query.OpStamp || req.query.opstamp;
      const qPhotoStamp = req.query.PhotoStamp || req.query.photostamp;
      if (qStamp || qOpStamp || qPhotoStamp) {
        db.query(
          `UPDATE public.biometric_devices
           SET last_att_stamp = COALESCE($1, last_att_stamp),
               last_op_stamp = COALESCE($2, last_op_stamp),
               last_photo_stamp = COALESCE($3, last_photo_stamp),
               updated_at = CURRENT_TIMESTAMP
           WHERE serial_number = $4`,
          [qStamp ? String(qStamp) : null, qOpStamp ? String(qOpStamp) : null, qPhotoStamp ? String(qPhotoStamp) : null, sn]
        ).catch(() => {});
      }

      // استخراج المحتوى النصي للحركات
      let rawBody = '';
      if (typeof req.body === 'string') {
        rawBody = req.body;
      } else if (Buffer.isBuffer(req.body)) {
        rawBody = req.body.toString('utf8');
      } else if (req.body && typeof req.body === 'object') {
        const entries = Object.entries(req.body);
        if (entries.length === 1 && (!entries[0][1] || entries[0][1] === '')) {
          rawBody = entries[0][0];
        } else {
          rawBody = entries.map(([k, v]) => (v !== undefined && v !== '') ? `${k}=${v}` : k).join('\t');
          if (entries.some(([k]) => k.includes('\n'))) {
            rawBody = entries.map(([k, v]) => `${k}=${v}`).join('\n');
          }
        }
        if (typeof req.body.data === 'string') rawBody = req.body.data;
      }

      const isTemplateTable = table === 'BIODATA' || 
                              table === 'FINGERTMP' || 
                              table === 'FACETMP' || 
                              table === 'BIOPHOTO' ||
                              table === 'USERPIC' ||
                              table.includes('TMP') || 
                              table.includes('TEMPLATE') || 
                              table.includes('BIODATA') || 
                              table.includes('USER_FP') ||
                              /\b(tmp|fid|fingerid)=/i.test(rawBody);

      if (isTemplateTable) {
        const count = await parseAndStoreBiometricTemplate(sn, table, rawBody, devObj);
        console.log(`[Biometric Manager] 🧬 تم استلام وحفظ ${count} قالب بيومتري من جهاز (SN: ${sn})`);
        return res.status(200).send(`OK: ${count}`);
      }

      if (table === 'USERINFO' || table === 'USER' || table === 'USER_INFO') {
        const count = await parseAndStoreDeviceUsers(sn, rawBody, devObj);
        console.log(`[Biometric Manager] 👥 تم استلام وحفظ ${count} مستخدم مسجل من ذاكرة جهاز (SN: ${sn})`);
        return res.status(200).send(`OK: ${count}`);
      }

      if (table === 'OPERLOG' || table === 'OPLOG' || table === 'OPER_LOG') {
        const lines = rawBody.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        const templateLines = lines.filter(l => /^(FP|USER\s+FP|FINGERTMP|BIODATA|FACETMP|FACE|BIOPHOTO|USERPIC|TMP)\b/i.test(l) || /\b(tmp|fid)=/i.test(l));
        if (templateLines.length > 0) {
          await parseAndStoreBiometricTemplate(sn, 'BIODATA', templateLines.join('\n'), devObj);
        }
        const userLines = lines.filter(l => /^USER\s+(PIN=|Pin=|\d)/i.test(l) && !/\b(tmp|fid)=/i.test(l));
        if (userLines.length > 0) {
          await parseAndStoreDeviceUsers(sn, userLines.join('\n'), devObj);
        }
        // رصد أحداث الحذف الإداري من شاشة الماكينة نفسها (OPLOG OpType=5 حذف مستخدم)
        const oplogLines = lines.filter(l => /^OPLOG\s+/i.test(l));
        for (const opLine of oplogLines) {
          const parts = opLine.replace(/^OPLOG\s+/i, '').split(/\t/).map(s => s.trim());
          const opType = parseInt(parts[0] || '-1', 10);
          // OpType 5 = Delete User في بروتوكول ZKTeco ADMS OPLOG (العمود 3 هو PIN المحذوف)
          if (opType === 5) {
            const deletedPin = String(parts[3] || '').trim();
            if (/^\d{1,10}$/.test(deletedPin)) {
              await db.query(
                `UPDATE public.biometric_device_users
                 SET sync_status = 'DELETED', updated_at = CURRENT_TIMESTAMP
                 WHERE device_serial = $1 AND device_user_pin = $2`,
                [sn, deletedPin]
              ).catch(() => {});
              console.log(`[Biometric OPLOG Sync] 🗑️ تم رصد حذف المستخدم (PIN: ${deletedPin}) مباشرة من شاشة الماكينة (${sn})`);
              io.emit('biometric:device_users_updated', { serialNumber: sn, deletedPin, source: 'device_oplog' });
            }
          }
        }
        const count = lines.length || 1;
        return res.status(200).send(`OK: ${count}`);
      }

      if (table.toLowerCase() === 'options') {
        console.log(`[ADMS Options] Received hardware options from ${sn} (len=${rawBody.length})`);
        return res.status(200).send('OK');
      }

      if (table !== 'ATTLOG') {
        console.log(`[ADMS Info] Received table: ${table} from ${sn} (len=${rawBody.length})`);
        return res.status(200).send('OK');
      }

      const lines = rawBody.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (lines.length === 0) {
        return res.status(200).send('OK: 0');
      }

      console.log(`[Biometric Manager] 📥 استلام ${lines.length} حركة بصمة حية من جهاز MB20 (SN: ${sn})`);

      // 🔒 طابور تسلسلي ذري (Mutex Queue) لمعالجة حزم ATTLOG بدقة متناهية لمنع التضارب اللحظي بين الأجهزة
      await new Promise((resolve) => {
        cdataProcessingQueue = cdataProcessingQueue.then(async () => {
          try {
            // 🏛️ استبانة هوية المؤسسة والشركة الخاصة بجهاز البصمة لضمان العزل التام
            const targetCompanyId = devObj?.company_id || (await getCompanyIdFromDevice(sn));
            const compCtx = await resolveCompanyContext(targetCompanyId);
            const targetStorageKey = compCtx.storageKey;

            // ⚡ استخراج واستعلام كافة أرقام الـ PIN في الدفعة الخاصة بهذه المؤسسة حصراً
            const allPins = [...new Set(lines.map(l => l.split(/[\t\s]+/)[0]?.trim()).filter(Boolean))];
            const profilesMap = new Map();
            if (allPins.length > 0) {
              try {
                const bulkProf = await db.query(
                  'SELECT employee_id, device_user_pin FROM public.employee_biometric_profiles WHERE device_user_pin = ANY($1) AND company_id = $2',
                  [allPins, compCtx.companyId]
                );
                (bulkProf.rows || []).forEach(r => profilesMap.set(String(r.device_user_pin), r.employee_id));
              } catch (e) {
                console.warn('[Biometric Bulk Prof Warn]:', e.message);
              }
            }

            // جلب بيانات النظام الحالية الخاصة بالمؤسسة المعنية
            const state = await getSettingsFromStorage(targetStorageKey);
            const org = state?.orgSettings || {};
            const alertConfig = org.biometricWhatsAppAlerts || {};
            const employees = Array.isArray(state?.employees) ? state.employees : [];
            const branches = Array.isArray(state?.branches) ? state.branches : [];
            const currentActiveShifts = { ...(state?.activeShifts || {}) };
            let currentShifts = [...(state?.shifts || [])];
            let currentRequests = Array.isArray(state?.requests) ? [...state.requests] : [];
            const preBatchRequestIds = new Set(currentRequests.map(r => r && r.id ? String(r.id) : null).filter(Boolean));
            let currentNotifications = Array.isArray(state?.notifications) ? [...state.notifications] : [];

            let processedCount = 0;
            const endedEmpIds = new Set();

      // ⚡ تحليل وفرز الحركات زمنياً تصاعدياً لضمان معالجة حزم ما بعد انقطاع الإنترنت بالترتيب الزمني الصحيح
      const parsedPunchList = lines.map(line => {
        let pin = '';
        let punchDateTimeStr = '';
        let rawState = 0;
        let rawVerifyType = 1;

        if (line.includes('\t')) {
          const tabParts = line.split('\t').map(p => p.trim());
          pin = tabParts[0] || '';
          punchDateTimeStr = tabParts[1] || '';
          rawState = parseInt(tabParts[2] || '0', 10);
          rawVerifyType = parseInt(tabParts[3] || '1', 10);
        } else {
          const tokens = line.split(/[\t\s]+/).filter(Boolean);
          if (tokens.length < 2) return null;
          pin = tokens[0].trim();
          if (tokens.length >= 3 && tokens[1].includes('-') && tokens[2].includes(':')) {
            punchDateTimeStr = `${tokens[1]} ${tokens[2]}`;
            rawState = parseInt(tokens[3] || '0', 10);
            rawVerifyType = parseInt(tokens[4] || '1', 10);
          } else {
            punchDateTimeStr = tokens[1] || '';
            rawState = parseInt(tokens[2] || '0', 10);
            rawVerifyType = parseInt(tokens[3] || '1', 10);
          }
        }

        if (!pin || !punchDateTimeStr) return null;

        const punchEpoch = parseDevicePunchEpoch(punchDateTimeStr);

        let datePart = punchDateTimeStr.slice(0, 10);
        let timePart = punchDateTimeStr.slice(11, 16);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
          datePart = getEgyptDate();
        }
        if (!/^\d{2}:\d{2}$/.test(timePart)) {
          timePart = getEgyptTime();
        }

        return {
          line,
          pin,
          punchDateTimeStr,
          rawState,
          rawVerifyType,
          punchEpoch,
          datePart,
          timePart
        };
      }).filter(Boolean);

      // الفرز الزمني الصارم: الأقدم أولاً فالأحدث (Chronological Ascending Sorting)
      parsedPunchList.sort((a, b) => a.punchEpoch - b.punchEpoch);

      // ⚡ رصد ومتابعة إحصائيات تقرير التسوية التلقائي بعد الاسترداد (Reconciliation Tracker)
      const isOfflineBatch = parsedPunchList.length >= (parseInt(alertConfig.reconciliationMinBatchSize, 10) || 3) ||
        parsedPunchList.some(p => (Date.now() - p.punchEpoch) > 5 * 60 * 1000);

      let checkInCount = 0;
      let checkOutCount = 0;
      const empActionMap = new Map(); // key: empId -> { name, actions: [] }

      for (const punchItem of parsedPunchList) {
        const { line, pin, punchDateTimeStr, rawState, rawVerifyType, datePart, timePart } = punchItem;
        const punchEpoch = punchItem.punchEpoch;

        // تصنيف وسيلة التحقق
        const verifyType = rawVerifyType === 15 || rawVerifyType === 20 ? 'FACE' : 'FINGERPRINT';

        // الطابع الزمني الموحد للبصمة (محايد تماماً لفروق التوقيت)
        let safePunchEpoch = punchEpoch;

        // 0. درع التحقق من حالة الموظف على الجهاز (هل تم إيقافه مؤقتاً؟)
        try {
          const devUserStatusQ = await db.query(
            `SELECT is_active, display_name FROM public.biometric_device_users 
             WHERE (device_serial = $1 OR $1 IS NULL) 
               AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))
               AND (company_id = $3 OR company_id IS NULL)
             ORDER BY (device_serial = $1) DESC LIMIT 1`,
            [sn, pin, compCtx.companyId]
          );
          if (devUserStatusQ.rows?.[0] && devUserStatusQ.rows[0].is_active === false) {
            console.log(`[Biometric Guard] ⛔ بصمة مرفوضة: الموظف (${devUserStatusQ.rows[0].display_name || pin}) موقوف إدارياً على جهاز ${sn}`);
            await db.query(
              `INSERT INTO public.biometric_raw_punches 
               (device_serial, device_user_pin, punch_time, verify_type, raw_punch_state, employee_id, employee_name, branch_id, action_type, process_status, process_notes, raw_payload, company_id)
               VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, 'suspended_user', 'SUSPENDED', 'محاولة تبصيم لموظف موقوف إدارياً على هذا الجهاز', $8, $9)`,
              [sn, pin, `${datePart} ${timePart}:00`, verifyType, rawState, devUserStatusQ.rows[0].display_name || `مستخدم ${pin}`, devObj?.branch_id || null, line, compCtx.companyId]
            );
            io.emit('biometric:suspended_punch_attempt', {
              serialNumber: sn,
              pin,
              employeeName: devUserStatusQ.rows[0].display_name || `مستخدم ${pin}`,
              time: `${datePart} ${timePart}`,
              companyId: compCtx.companyId
            });
            processedCount++;
            continue;
          }
        } catch (guardErr) {
          console.warn('[Biometric Guard Warn]:', guardErr.message);
        }

        // 1. البحث الفوري في جدول أكواد الفروع المتعددة أولاً (Multi-Branch Multi-PIN Resolver)
        let matchedEmpId = null;
        let matchedEmpName = null;
        const physicalBranchId = devObj?.branch_id || '';
        let matchedBranchId = physicalBranchId;

        try {
          const branchPinQ = await db.query(
            `SELECT employee_id, branch_id FROM public.employee_branch_pins 
             WHERE device_user_pin = $1 AND (branch_id = $2 OR $2 = '' OR branch_id IS NULL) AND company_id = $3
             LIMIT 1`,
            [pin, physicalBranchId, compCtx.companyId]
          );
          if (branchPinQ.rows && branchPinQ.rows.length > 0) {
            matchedEmpId = branchPinQ.rows[0].employee_id;
            if (branchPinQ.rows[0].branch_id) matchedBranchId = branchPinQ.rows[0].branch_id;
          }
        } catch (e) {
          console.warn('[Branch Pin Lookup Warn]:', e.message);
        }

        // 2. إذا لم يوجد في أكواد الفروع، فحص الذاكرة المجمعة profilesMap (< 0.1ms)
        if (!matchedEmpId) {
          matchedEmpId = profilesMap.get(pin) || null;
        }

        // 2.5 فحص سجل تاريخ تغيير أرقام البصمة لربط البصمات الواردة بالأرقام القديمة (Historical Punch Ledger)
        if (!matchedEmpId) {
          try {
            const histMatchQ = await db.query(
              `SELECT employee_id, employee_name FROM public.biometric_pin_history 
               WHERE (old_pin = $1 OR trim(leading '0' from old_pin) = trim(leading '0' from $1)) 
                 AND company_id = $2 
               ORDER BY created_at DESC LIMIT 1`,
              [pin, compCtx.companyId]
            );
            if (histMatchQ.rows?.[0]) {
              matchedEmpId = histMatchQ.rows[0].employee_id;
              matchedEmpName = histMatchQ.rows[0].employee_name;
            }
          } catch (histErr) { /* intentional safe fallback */ }
        }

        // 3. إذا لم يوجد في جدول الربط، فحص قائمة الموظفين في الـ HR
        let matchedEmpObj = null;
        if (!matchedEmpId) {
          const emp = employees.find(e =>
            String(e.code || '').trim() === pin ||
            String(e.id || '').trim() === pin ||
            String(e.enrollmentId || '').trim() === pin ||
            String(e.biometricPin || '').trim() === pin
          );
          if (emp) {
            matchedEmpObj = emp;
            matchedEmpId = emp.id;
            matchedEmpName = emp.name;
            if (!matchedBranchId && emp.branchId && emp.branchId !== 'floating' && emp.branchId !== 'all') {
              matchedBranchId = emp.branchId;
            }
          }
        } else {
          const emp = employees.find(e => String(e.id) === String(matchedEmpId));
          if (emp) {
            matchedEmpObj = emp;
            matchedEmpName = emp.name;
            if (!matchedBranchId && emp.branchId && emp.branchId !== 'floating' && emp.branchId !== 'all') {
              matchedBranchId = emp.branchId;
            }
          }
        }

        // ── 3.1. التوجيه الجغرافي الذكي (Multi-Branch & Floating Staff Resolver) ──
        const primaryBranchId = (matchedEmpObj?.branchId && matchedEmpObj.branchId !== 'floating' && matchedEmpObj.branchId !== 'all')
          ? String(matchedEmpObj.branchId)
          : null;
        const isFloatingEmp = Boolean(
          matchedEmpObj?.isFloating ||
          matchedEmpObj?.isFloatingStaff ||
          matchedEmpObj?.branchId === 'floating' ||
          matchedEmpObj?.branchId === 'all' ||
          !primaryBranchId
        );
        const effectiveShiftBranchId = physicalBranchId || primaryBranchId || matchedBranchId || '';
        const isCrossBranch = Boolean(physicalBranchId && primaryBranchId && String(physicalBranchId) !== String(primaryBranchId));
        const isCoverageShift = isCrossBranch || isFloatingEmp;

        // أسماء الفروع
        const effBranchObj = branches.find(b => String(b.id) === String(effectiveShiftBranchId) || String(b.code) === String(effectiveShiftBranchId));
        const effectiveBranchName = effBranchObj?.name || devObj?.branch_name || 'فرع غير محدد';

        const physBranchObj = physicalBranchId ? branches.find(b => String(b.id) === String(physicalBranchId) || String(b.code) === String(physicalBranchId)) : null;
        const physicalBranchName = physBranchObj?.name || devObj?.branch_name || effectiveBranchName;

        const priBranchObj = primaryBranchId ? branches.find(b => String(b.id) === String(primaryBranchId) || String(b.code) === String(primaryBranchId)) : null;
        const primaryBranchName = priBranchObj?.name || (isFloatingEmp ? 'قوة مركزية عائمة' : '');

        // 🔀 المطابقة البيومترية الذكية للماكينة والفرع المنتدب إليه (Genius Proposal 1: ADMS Punch Device Cross-Audit)
        let isSecondmentPunch = false;
        let secondmentPunchNote = '';
        let matchedSec = null;
        if (matchedEmpId && physicalBranchId) {
          matchedSec = (state?.secondments || []).find(sec => {
            if (!sec || sec.isDeleted || sec.assignmentType === 'permanent_transfer') return false;
            const isEmp = (String(sec.employeeId) === String(matchedEmpId) || (matchedEmpObj?.code && String(sec.employeeCode) === String(matchedEmpObj.code)));
            if (!isEmp) return false;
            if (String(sec.targetBranchId) !== String(physicalBranchId)) return false;
            if (datePart) {
              if (sec.startDate && datePart < String(sec.startDate).slice(0, 10)) return false;
              const effEnd = sec.endDate || (sec.recalledAt ? String(sec.recalledAt).slice(0, 10) : null);
              if (effEnd && datePart > effEnd) return false;
            }
            return sec.status === 'ACTIVE' || sec.status === 'RECALLED' || sec.status === 'EXPIRED';
          });
          if (matchedSec) {
            isSecondmentPunch = true;
            secondmentPunchNote = `🟢 بصمة حضور في فرع الانتداب المعتمد (${devObj?.device_name || sn} - ${matchedSec.targetBranchName || physicalBranchName})`;
          }
        }

        // ── 3.2. درع الانتقال المستحيل (Impossible Travel Protection) ──
        let isSuspiciousTravel = false;
        let suspiciousTravelNote = '';
        if (matchedEmpId) {
          const lastDevPunch = employeeLastDevicePunch.get(String(matchedEmpId));
          if (lastDevPunch && lastDevPunch.serial !== sn && physicalBranchId && lastDevPunch.branchId && String(lastDevPunch.branchId) !== String(physicalBranchId)) {
            const elapsedMins = Math.abs(punchEpoch - lastDevPunch.epoch) / (1000 * 60);
            if (elapsedMins < 10) {
              isSuspiciousTravel = true;
              suspiciousTravelNote = `⚠️ اشتباه انتقال مستحيل بين فرعين (${Math.round(elapsedMins)} دقيقة فقط بين جهاز ${lastDevPunch.branchName || lastDevPunch.serial} وجهاز ${physicalBranchName || sn})`;
              console.warn(`[Biometric Impossible Travel Guard]: ${matchedEmpName} - ${suspiciousTravelNote}`);
              io.emit('biometric:impossible_travel_alert', {
                employeeId: matchedEmpId,
                employeeName: matchedEmpName,
                prevDevice: lastDevPunch.serial,
                prevBranch: lastDevPunch.branchName,
                currentDevice: sn,
                currentBranch: physicalBranchName,
                elapsedMinutes: Math.round(elapsedMins),
                time: `${datePart} ${timePart}`
              });
            }
          }
          employeeLastDevicePunch.set(String(matchedEmpId), {
            serial: sn,
            branchId: physicalBranchId,
            branchName: physicalBranchName,
            epoch: punchEpoch,
            timeStr: `${datePart} ${timePart}`
          });
        }

        // إذا كان الموظف غير معرف بعد في النظام:
        if (!matchedEmpId) {
          await db.query(
            `INSERT INTO public.biometric_raw_punches 
             (device_serial, device_user_pin, punch_time, verify_type, raw_punch_state, process_status, process_notes, raw_payload, company_id)
             VALUES ($1, $2, $3, $4, $5, 'UNMAPPED', 'رقم PIN غير مربوط بأي موظف', $6, $7)`,
            [sn, pin, `${datePart} ${timePart}:00`, verifyType, rawState, line, compCtx.companyId]
          );

          // 🧠 نظام الكشف الذكي عن البصمات غير المعرفة (Auto-Heuristic Punch Mapper)
          const branchEmployees = employees.filter(e => 
            e && (
              String(e.branchId) === String(physicalBranchId) || 
              (Array.isArray(e.branches) && e.branches.some(b => String(b) === String(physicalBranchId))) || 
              e.isFloating || 
              String(e.branchId) === 'floating' ||
              String(e.branchId) === 'all'
            )
          );

          let candidateEmp = null;
          let candidateConfidence = 'low';
          let candidateReason = 'لا يوجد موظف نشط متطابق حالياً في هذا الفرع';
          let candidateAction = 'check_out';

          // أ) فحص وجود موظف في نفس الفرع لديه وردية نشطة حالياً (بدأت ولم تنصرف بعد) - ثقة فائقة
          const activeCandidate = branchEmployees.find(e => {
            const keys = [e.id, String(e.id), e.code ? String(e.code) : null].filter(Boolean);
            return keys.some(k => currentActiveShifts[k]);
          });

          if (activeCandidate) {
            const activeKey = [activeCandidate.id, String(activeCandidate.id), activeCandidate.code ? String(activeCandidate.code) : null].find(k => currentActiveShifts[k]);
            const actShift = currentActiveShifts[activeKey];
            candidateEmp = activeCandidate;
            candidateConfidence = 'high';
            candidateReason = `الموظف لديه وردية عمل نشطة حالياً في نفس الفرع بدأت الساعة ${actShift?.timeIn || '—'} بدون تسجيل انصراف`;
            candidateAction = 'check_out';
          } else {
            // ب) فحص تطابق رقم الـ PIN مع كود الموظف
            const codeCandidate = branchEmployees.find(e => String(e.code) === String(pin) || String(e.code).endsWith(String(pin)));
            if (codeCandidate) {
              candidateEmp = codeCandidate;
              candidateConfidence = 'high';
              candidateReason = `تطابق رقم PIN الماكينة (${pin}) مع كود الموظف (${codeCandidate.code})`;
              candidateAction = 'check_in';
            } else {
              // ج) فحص الموظف المجدول بالفرع في هذا اليوم
              const scheduledCandidate = branchEmployees.find(e => {
                const sEnd = getEmployeeScheduledShiftEnd(e, datePart, state);
                return Boolean(sEnd);
              });
              if (scheduledCandidate) {
                candidateEmp = scheduledCandidate;
                candidateConfidence = 'medium';
                candidateReason = `الموظف مجدول للعمل في نفس الفرع بتاريخ ${datePart}`;
                candidateAction = 'check_in';
              }
            }
          }

          // تم إيقاف توليد طلبات "تعديل بصمة جهاز البصمة" تلقائياً
          io.emit('biometric:unmapped_punch', {
            serialNumber: sn,
            pin,
            dateTime: `${datePart} ${timePart}`,
            verifyType,
            deviceName: devObj?.device_name || sn
          });

          processedCount++;
          continue;
        }

        // 3. درع منع التكرار المتوتر بالزمن الفعلي للبصمة (Anti-Bounce Debounce Filter: 90 ثانية افتراضياً)
        const debounceSeconds = alertConfig.antiBounceEnabled !== false
          ? (parseInt(alertConfig.antiBounceSeconds, 10) || 90)
          : 45;
        const debounceWindowMs = debounceSeconds * 1000;

        if (isPunchDebounced(matchedEmpId, punchEpoch, debounceWindowMs)) {
          console.log(`[Biometric Debounce] تم صيانة بصمة سريعة مكررة للموظف ${matchedEmpName || matchedEmpId} (ضمن ${debounceSeconds} ثانية من نفس البصمة)`);
          await db.query(
            `INSERT INTO public.biometric_raw_punches 
             (device_serial, device_user_pin, punch_time, verify_type, raw_punch_state, employee_id, employee_name, branch_id, action_type, process_status, process_notes, raw_payload, company_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ignored_duplicate', 'DUPLICATE', 'تكرار بصمة سريع غير مقصود تم صده لحماية الوردية (Anti-Bounce)', $9, $10)`,
            [sn, pin, `${datePart} ${timePart}:00`, verifyType, rawState, matchedEmpId, matchedEmpName, matchedBranchId, line, compCtx.companyId]
          );
          processedCount++;
          continue;
        }

        // 4. خوارزمية التوجيه الذكي للوردية (Smart Shift Direction Prediction) مع دعم الورديات الليلية العابرة لمنتصف الليل
        const possibleEmpKeys = [
          matchedEmpId,
          String(matchedEmpId),
          matchedEmpObj?.code ? String(matchedEmpObj.code) : null,
          matchedEmpObj?.id ? String(matchedEmpObj.id) : null
        ].filter(Boolean);

        // 🛡️ الحدود الزمنية الموحدة (Anti-Bounce & Safety Valve)
        const minCheckoutMins = parseFloat(alertConfig.minCheckoutMinutes) || 2;
        const maxShiftHours = Math.max(20, parseFloat(alertConfig.shiftMaxHoursSafetyValve) || 20);

        const activeShiftKey = possibleEmpKeys.find(k => currentActiveShifts[k]);
        const activeShiftRaw = activeShiftKey ? currentActiveShifts[activeShiftKey] : null;
        const activeShiftStartEp = activeShiftRaw ? getShiftStartEpoch(activeShiftRaw) : 0;
        // 🛡️ حماية البصمات الاسترجاعية المتأخرة (الجسر/الأوفلاين): إذا كانت هناك وردية نشطة بدأت *بعد* وقت البصمة الحالية،
        // فلا يجوز إقران هذه البصمة المبكرة بتلك الوردية اللاحقة أو اعتبارها CONFIRMED بفارق سالب!
        const activeShiftIsNewer = Boolean(activeShiftRaw && activeShiftStartEp > safePunchEpoch + 60 * 1000);
        let activeShift = activeShiftIsNewer ? null : activeShiftRaw;

        const hasLaterShiftInSystem = activeShiftIsNewer || currentShifts.some(s =>
          isEmployeeShiftMatch(s, possibleEmpKeys) &&
          getShiftStartEpoch(s) > safePunchEpoch + 60 * 1000
        );

        // فحص الورديات المفتوحة في currentShifts (التي بدأت قبل أو عند وقت البصمة فقط) كصمام أمان ثانٍ
        const openShiftCandidates = currentShifts
          .map((s, idx) => ({ s, idx, startEp: getShiftStartEpoch(s) }))
          .filter(({ s, startEp }) =>
            isEmployeeShiftMatch(s, possibleEmpKeys) &&
            (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.timeOut === 'قيد العمل الآن' || s.isLiveActive) &&
            (startEp <= 0 || startEp <= safePunchEpoch + 60 * 1000)
          )
          .sort((a, b) => b.startEp - a.startEp);
        const openShiftIdx = openShiftCandidates.length > 0 ? openShiftCandidates[0].idx : -1;
        const openShift = openShiftIdx >= 0 ? currentShifts[openShiftIdx] : null;

        let actionType = 'check_in';
        let isOvernightCheckOut = false;
        let effectiveActive = activeShift || openShift;

        // 🛡️ صمام الأمان الذكي الاستباقي (Intelligent Departure, Break & Safety-Valve Reconciliation):
        // إذا لم تكن هناك وردية مفتوحة حالياً، نفحص ما إذا كان للموظف وردية مسجلة في نفس اليوم أو الأمس (للورديات الليلية والعابرة لمنتصف الليل)
        // أُغلقت تلقائياً بصمام الأمان (20 ساعة) أو مبكراً بالخطأ (وقت الاستراحة / الصورة) قبل وصول بصمة الخروج المتأخرة عبر الجسر،
        // بينما هذه البصمة على جهاز البصمة هي الانصراف الحقيقي الطبيعي للوردية (Check-Out)!
        if (!effectiveActive) {
          const yesterdayDateStr = getPreviousDateStr(datePart);
          const candMatches = currentShifts
            .map((s, idx) => ({ s, idx, startEp: getShiftStartEpoch(s) }))
            .filter(({ s, startEp }) =>
              isEmployeeShiftMatch(s, possibleEmpKeys) &&
              (s.date === datePart || s.date === yesterdayDateStr || s.actualPunchDate === yesterdayDateStr || s.actualPunchDate === datePart) &&
              s.timeIn && s.timeIn !== '' &&
              startEp > 0 &&
              startEp <= safePunchEpoch - 60 * 1000
            )
            .sort((a, b) => b.startEp - a.startEp);

          for (const { idx: candIdx, s: candShift } of candMatches) {
            const candDate = candShift.actualPunchDate || candShift.date || datePart;
            const candInTime = (candShift.timeIn || '09:00').slice(0, 5);
            const minsSinceIn = calculatePunchMinutesDiff(candDate, candInTime, datePart, timePart);
            if (minsSinceIn < minCheckoutMins) continue;

            // هل الوردية أغلقت في وقت بدء الاستراحة تحديداً؟
            const closedAtBreakStart = Boolean(
              candShift.breakStartTime && (
                candShift.timeOut === candShift.breakStartTime ||
                candShift.endTime === candShift.breakStartTime
              )
            );

            // هل الموظف كان في استراحة أو ورديته المسجلة قصيرة جداً وغير مكتملة والوقت الحالي هو وقت الانصراف الفعلي؟
            const hasBreakRecord = Boolean(
              parseFloat(candShift.breakHours || 0) > 0 ||
              Number(candShift.accumulatedPauseMs || 0) > 0 ||
              candShift.breakStartTime ||
              candShift.isOnBreak ||
              candShift.isPaused
            );

            const isPrematureClosing = Boolean(
              closedAtBreakStart ||
              (hasBreakRecord && parseFloat(candShift.actualWorkedHours || candShift.hours || 0) < 3.0 && minsSinceIn >= 180) ||
              (candShift.note && candShift.note.includes('انصراف بالصورة') && minsSinceIn >= 240)
            );

            const isSafetyValveClosed = Boolean(
              isSafetyValveAutoClosedShift(candShift) &&
              minsSinceIn >= minCheckoutMins &&
              minsSinceIn < maxShiftHours * 60
            );

            if ((isPrematureClosing && minsSinceIn >= 60 && minsSinceIn <= maxShiftHours * 60) || isSafetyValveClosed) {
              console.log(`[Biometric Resolver] 🛡️ صمام التسوية الذكي (${isSafetyValveClosed ? 'استرداد بعد صمام الأمان' : 'إغلاق مبكر'}): تم رصد انصراف فعلي للموظف ${matchedEmpName} (${datePart} ${timePart}) للوردية (${candShift.id}: ${candShift.timeIn}→${candShift.timeOut}) - يتم إعادة فتحها وتسجيل الانصراف الحقيقي.`);
              const cleanedNotes = isSafetyValveClosed ? stripSafetyValveNote(candShift.notes || candShift.note) : (candShift.notes || '');
              currentShifts[candIdx] = {
                ...candShift,
                timeOut: '',
                timeOutDate: undefined,
                ...(isSafetyValveClosed ? {
                  hours: 0,
                  actualWorkedHours: 0,
                  netHours: 0,
                  regularHours: 0,
                  overtimeHours: 0,
                  autoClosedBySafetyValve: false,
                  statusLabel: 'حضور حي',
                  notes: cleanedNotes,
                  note: cleanedNotes
                } : {}),
                isLiveActive: !hasLaterShiftInSystem,
                status: 'active'
              };
              effectiveActive = currentShifts[candIdx];
              break;
            }
          }
        }

        // 🏛️ صمام الأمان السيادي من قاعدة البيانات الخام (Authoritative Raw Punches Fallback):
        // إذا لم توجد وردية مفتوحة في الذاكرة (بسبب مزامنة متزامنة أو مسح مؤقت)، نفحص جدول البصمات الخام في PostgreSQL
        // فإذا كان للموظف بصمة حضور خلال آخر 20 ساعة كاملة (حتى لو عبرت منتصف الليل) ولم تسجل انصراف، فالبصمة الحالية هي حتماً انصراف (Check-Out)!
        if (!effectiveActive && matchedEmpId) {
          try {
            const rawPunchesTodayQ = await db.query(
              `SELECT id, punch_time, action_type, raw_punch_state, raw_payload, device_serial 
               FROM public.biometric_raw_punches 
               WHERE (employee_id = $1 OR employee_id = $2 OR employee_name = $3)
                 AND punch_time >= ($4::timestamp - INTERVAL '20 hours') 
                 AND punch_time <= ($4::timestamp + INTERVAL '5 minutes')
                 AND action_type IN ('check_in', 'check_out')
               ORDER BY punch_time DESC, id DESC LIMIT 1`,
              [
                String(matchedEmpId),
                matchedEmpObj?.code ? String(matchedEmpObj.code) : String(matchedEmpId),
                matchedEmpName,
                `${datePart} ${timePart}:00`
              ]
            );

            if (rawPunchesTodayQ.rows?.[0] && rawPunchesTodayQ.rows[0].action_type === 'check_in') {
              const lastInRow = rawPunchesTodayQ.rows[0];
              const parsedLastIn = parseStoredRawPunchCairo(lastInRow);
              const lastInDateStr = parsedLastIn.dateStr;
              const lastInTime = parsedLastIn.timeStr;
              const lastInEpoch = parsedLastIn.epoch;
              const minsSinceLastIn = calculatePunchMinutesDiff(lastInDateStr, lastInTime, datePart, timePart);

              const alreadyClosedInMemory = isRawCheckInAlreadyClosed({
                lastInDateStr,
                lastInTime,
                lastInEpoch,
                currentShifts,
                possibleEmpKeys,
                endedEmpIds
              });

              if (!alreadyClosedInMemory && minsSinceLastIn >= (parseFloat(alertConfig.minCheckoutMinutes) || 2) && minsSinceLastIn <= 20 * 60) {
                console.log(`[Biometric Resolver] 🏛️ استرداد سيادي من قاعدة البيانات: الموظف ${matchedEmpName} لديه بصمة حضور خام سابقة مفتوحة في ${lastInDateStr} ${lastInTime} (ID: ${lastInRow.id}) - يتم اعتبار الحركة الحالية (${datePart} ${timePart}) انصرافاً مؤكداً (Check-Out).`);
                effectiveActive = {
                  id: `shift_${matchedEmpId}_${lastInEpoch}`,
                  employeeId: matchedEmpId,
                  employeeCode: matchedEmpObj?.code || '',
                  employeeName: matchedEmpName,
                  date: lastInDateStr,
                  actualPunchDate: lastInDateStr,
                  timeIn: lastInTime,
                  startEpoch: lastInEpoch,
                  branchId: effectiveShiftBranchId,
                  branchName: effectiveBranchName,
                  source: 'biometric_device',
                  punchSource: 'biometric_device'
                };
              } else if (alreadyClosedInMemory) {
                console.log(`[Biometric Resolver] 🛡️ بصمة الحضور الخام السابقة (${lastInDateStr} ${lastInTime}, ID: ${lastInRow.id}) مغلقة بالفعل في سجل الورديات - تسجيل (${datePart} ${timePart}) كحضور جديد.`);
              }
            }
          } catch (rawFallbackErr) {
            console.warn('[Biometric Raw Punches Fallback Warn]:', rawFallbackErr.message);
          }
        }

        if (effectiveActive) {
          // 🛡️ استخدام تاريخ البصمة الحقيقي actualPunchDate والـ Epoch بدقة مطلقة لتفادي وهم الـ 24 ساعة للورديات الليلية
          const shiftStartDate = effectiveActive.actualPunchDate || effectiveActive.date || datePart;
          const shiftStartTime = (effectiveActive.timeIn || '00:00').slice(0, 5);
          const shiftStartEpoch = Number(effectiveActive.startEpoch) ||
            new Date(`${shiftStartDate}T${shiftStartTime}:00`).getTime();

          // ⚡ حساب الفارق الزمني الحقيقي بالدقائق بين بصمة الدخول والبصمة الحالية بدقة تامة
          let shiftDurationMins = 0;
          if (shiftStartEpoch && safePunchEpoch) {
            shiftDurationMins = Math.round((safePunchEpoch - shiftStartEpoch) / 60000);
          } else {
            shiftDurationMins = calculatePunchMinutesDiff(shiftStartDate, shiftStartTime, datePart, timePart);
          }
          const shiftDurationHours = shiftDurationMins / 60;
          const isDifferentDate = shiftStartDate !== datePart;

          // 1. إذا تجاوزت الوردية 20 ساعة كاملة دون أي انصراف: تغلق الوردية السابقة وتبدأ وردية حضور جديدة
          if (shiftDurationHours >= maxShiftHours) {
            console.log(`[Biometric Resolver] ⏱️ صمام الأمان للورديات المتروكة: وردية الموظف ${matchedEmpName} تجاوزت ${maxShiftHours} ساعة (${shiftDurationHours.toFixed(1)} س) - تغلق للمراجعة ويبدأ حضور جديد.`);
            if (openShiftIdx >= 0) {
              const schedH = parseFloat(matchedEmpObj?.workHoursPerDay || matchedEmpObj?.workHours || 8);
              const schedEnd = getEmployeeScheduledShiftEnd(matchedEmpObj, shiftStartDate, state);
              let finalOutTime = '';
              let finalHours = schedH;

              if (schedEnd?.end) {
                finalOutTime = schedEnd.end;
                if (schedEnd.hours) finalHours = schedEnd.hours;
              } else {
                const [inH, inM] = shiftStartTime.split(':').map(Number);
                if (!isNaN(inH)) {
                  const outTotalMins = (inH * 60 + (inM || 0) + Math.round(schedH * 60)) % (24 * 60);
                  finalOutTime = `${String(Math.floor(outTotalMins / 60)).padStart(2, '0')}:${String(outTotalMins % 60).padStart(2, '0')}`;
                } else {
                  finalOutTime = '17:00';
                }
              }

              const isCrossingMidnight = finalOutTime <= shiftStartTime;
              const finalOutDate = isCrossingMidnight ? getNextDateStr(shiftStartDate) : shiftStartDate;

              const cleanBaseNotes = stripSafetyValveNote(currentShifts[openShiftIdx].notes);
              const valveNote = `[أغلقت تلقائياً لتجاوز ${maxShiftHours} ساعة بدون تسجيل انصراف - نهاية الجدول: ${finalOutTime}]`;
              currentShifts[openShiftIdx] = {
                ...currentShifts[openShiftIdx],
                timeOut: (currentShifts[openShiftIdx].timeOut && currentShifts[openShiftIdx].timeOut !== '—' && currentShifts[openShiftIdx].timeOut !== 'قيد العمل الآن')
                  ? currentShifts[openShiftIdx].timeOut
                  : (finalOutTime || '—'),
                timeOutDate: finalOutDate,
                hours: currentShifts[openShiftIdx].hours || finalHours,
                actualWorkedHours: currentShifts[openShiftIdx].actualWorkedHours || finalHours,
                netHours: currentShifts[openShiftIdx].netHours || finalHours,
                regularHours: currentShifts[openShiftIdx].regularHours || finalHours,
                isLiveActive: false,
                autoClosedBySafetyValve: true,
                status: 'completed',
                statusLabel: 'حضور مكتمل (صمام الأمان - 24 ساعة)',
                notes: cleanBaseNotes ? `${cleanBaseNotes} ${valveNote}` : valveNote
              };
            }
            possibleEmpKeys.forEach(k => {
              const act = currentActiveShifts[k];
              if (act && getShiftStartEpoch(act) <= safePunchEpoch + 60 * 1000) {
                delete currentActiveShifts[k];
                endedEmpIds.add(String(k));
              }
            });
            activeShift = null;
            actionType = 'check_in';
          }
          // 2. منع النقر المزدوج المتكرر السريع في أقل من دقيقتين (Anti-Bounce Protection - للفارق الموجب فقط!)
          else if (shiftDurationMins >= 0 && shiftDurationMins < minCheckoutMins && rawState !== 1) {
            console.log(`[Biometric Resolver] 🔄 بصمة تأكيد حضور مكررة للموظف ${matchedEmpName} بعد مرور ${Math.round(shiftDurationMins)} دقيقة فقط (أقل من ${minCheckoutMins} دقيقة) - يتم تسجيلها كتأكيد حضور دون تغيير حالة الوردية.`);
            await db.query(
              `INSERT INTO public.biometric_raw_punches 
               (device_serial, device_user_pin, punch_time, verify_type, raw_punch_state, employee_id, employee_name, branch_id, action_type, process_status, process_notes, raw_payload, company_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'CONFIRMED', 'PROCESSED', $9, $10, $11)`,
              [sn, pin, `${datePart} ${timePart}:00`, verifyType, rawState, matchedEmpId, matchedEmpName, matchedBranchId, `تأكيد حضور تلقائي [مرت ${Math.round(shiftDurationMins)} د فقط]`, line, compCtx.companyId]
            );
            processedCount++;
            continue;
          }
          // حماية إضافية: إذا كان الفارق سالباً لأي سبب، لا يعامل كـ CONFIRMED ولا يغلق وردية لاحقة
          else if (shiftDurationMins < 0) {
            actionType = 'check_in';
          }
          // 3. 🌟 قاعدة صارمة وموحدة: بصمة جهاز البصمة الأولى حضور والثانية انصراف دائماً
          // (بدء وانتهاء الاستراحة محصور حصرياً في كشك البصمة الإلكتروني فقط)
          // وإذا كان الموظف في استراحة مفتوحة (نسي بصمة العودة بالكشك)، تُنهى الوردية كانصراف وتُغلق الاستراحة وتُسجل الملحوظة
          else {
            actionType = 'check_out';
            if (isDifferentDate) {
              isOvernightCheckOut = true;
            }
          }
        } else {
          actionType = 'check_in';
        }

        // 5. تطبيق الحركة عبر المحرك الذري مع حماية الورديات السابقة من المسح
        let shiftRecord = null;
        let processNotes = '';

        if (actionType === 'check_in') {
          // 🌟 تطبيق خوارزمية تحديد اليوم التشغيلي للورديات العابرة لمنتصف الليل ومنع التكرار
          const overnightRes = resolveOvernightOperationalDate({
            empObj: matchedEmpObj,
            datePart,
            timePart,
            stateData: state,
            currentShifts,
            currentActiveShifts,
            targetBranchId: effectiveShiftBranchId
          });

          const operationalShiftDate = overnightRes.operationalDate;
          const isEarlyOvernightIn = overnightRes.isEarlyOvernightIn;
          const isPostMidnightInForYesterday = overnightRes.isPostMidnightInForYesterday;
          const isOvernight = Boolean(overnightRes.isOvernight || operationalShiftDate !== datePart);

          console.log(`[Biometric Resolver] 🕒 تعيين اليوم التشغيلي للموظف ${matchedEmpName}: تاريخ البصمة=${datePart} ${timePart} ➔ تاريخ الوردية=${operationalShiftDate} [${overnightRes.reason}]`);

          // 🛡️ درع فحص ومنع تكرار الورديات والتقاط الوردية المفتوحة (Deduplication & Open Shift Shield)
          // لا نربط بصمة استرجاعية مبكرة بوردية بدأت *بعدها* (safePunchEpoch + 5 د)
          const yesterdayDateStr = getPreviousDateStr(datePart);
          let existingSameDayIdx = currentShifts.findIndex(s =>
            isEmployeeShiftMatch(s, possibleEmpKeys) &&
            (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive) &&
            (s.date === operationalShiftDate || s.date === datePart || s.date === yesterdayDateStr || s.actualPunchDate === datePart || s.actualPunchDate === yesterdayDateStr) &&
            (getShiftStartEpoch(s) <= 0 || getShiftStartEpoch(s) <= safePunchEpoch + 5 * 60 * 1000)
          );

          if (existingSameDayIdx < 0) {
            let bestClosedIdx = -1;
            let bestClosedRank = -Infinity;
            currentShifts.forEach((s, idx) => {
              if (!isEmployeeShiftMatch(s, possibleEmpKeys)) return;
              if (s.date !== operationalShiftDate && s.date !== datePart) return;
              const sameBranch = (
                !effectiveShiftBranchId || !s.branchId ||
                String(s.branchId).trim() === String(effectiveShiftBranchId).trim() ||
                (s.branchName && effectiveBranchName && s.branchName.trim() === effectiveBranchName.trim())
              );
              if (!sameBranch) return;
              const sEpoch = getShiftStartEpoch(s);
              if (sEpoch > safePunchEpoch + 5 * 60 * 1000) return;
              if (sEpoch >= bestClosedRank) {
                bestClosedRank = sEpoch;
                bestClosedIdx = idx;
              }
            });
            existingSameDayIdx = bestClosedIdx;
          }

          const hasSameDayAnyShift = currentShifts.some(s =>
            isEmployeeShiftMatch(s, possibleEmpKeys) &&
            s.date === operationalShiftDate
          );
          const hasSameBranchSameDayShift = currentShifts.some(s =>
            isEmployeeShiftMatch(s, possibleEmpKeys) &&
            s.date === operationalShiftDate &&
            (!effectiveShiftBranchId || !s.branchId || String(s.branchId).trim() === String(effectiveShiftBranchId).trim())
          );

          // 🛡️ توليد معرف جديد فريد دائماً لعدم مسح أو استبدال أي وردية سابقة
          const newShiftId = `shift_${matchedEmpId}_${punchEpoch}`;
          const inSchedDetails = getEmployeeScheduledDayDetails(matchedEmpObj, operationalShiftDate, state, effectiveShiftBranchId);
          const inSchedStart = (!inSchedDetails?.isOff && inSchedDetails?.start) ? inSchedDetails.start : undefined;
          const inSchedEnd = (!inSchedDetails?.isOff && inSchedDetails?.end) ? inSchedDetails.end : undefined;
          let inLateMinutes = 0;
          if (inSchedStart && timePart) {
            const lateDiff = calculatePunchMinutesDiff(operationalShiftDate, inSchedStart, datePart, timePart);
            if (!isNaN(lateDiff) && lateDiff > 0) {
              inLateMinutes = Math.round(lateDiff);
            }
          }

          shiftRecord = {
            id: newShiftId,
            employeeId: matchedEmpId,
            employeeCode: matchedEmpObj?.code || '',
            employeeName: matchedEmpName,
            date: operationalShiftDate,
            actualPunchDate: datePart,
            isEarlyOvernightIn,
            isPostMidnightInForYesterday,
            isOvernight,
            timeIn: timePart,
            timeOut: '',
            scheduledStart: inSchedStart,
            scheduledEnd: inSchedEnd,
            scheduledHours: (inSchedDetails && !inSchedDetails.isNoShift && !inSchedDetails.isOff && !inSchedDetails.isOtherBranchShift && inSchedDetails.hours > 0)
              ? inSchedDetails.hours
              : resolveServerBranchWorkHours(matchedEmpObj, effectiveShiftBranchId, state),
            lateMinutes: inLateMinutes > 0 ? inLateMinutes : undefined,
            branchId: effectiveShiftBranchId,
            branchName: effectiveBranchName,
            actualBranchId: physicalBranchId || effectiveShiftBranchId,
            actualBranchName: physicalBranchName,
            primaryBranchId: primaryBranchId || '',
            primaryBranchName: primaryBranchName || '',
            isCrossBranch,
            isCoverageShift,
            isFloatingEmp,
            isSuspiciousTravel,
            isSecondment: isSecondmentPunch,
            is_secondment_punch: isSecondmentPunch,
            secondmentId: matchedSec?.id || null,
            secondmentNotes: secondmentPunchNote,
            isLiveActive: !hasLaterShiftInSystem,
            status: 'active',
            statusLabel: isOvernight ? 'حضور حي 🌙 (وردية عابرة لمنتصف الليل)' : 'حضور حي',
            punchSource: 'biometric_device',
            source: 'biometric_device',
            biometricDeviceSerial: sn,
            biometricDeviceName: devObj?.device_name || 'ZKTeco MB20',
            verifyType,
            startEpoch: safePunchEpoch
          };

          const activePayload = {
            shiftId: newShiftId,
            branchId: effectiveShiftBranchId,
            branchName: effectiveBranchName,
            actualBranchId: physicalBranchId || effectiveShiftBranchId,
            actualBranchName: physicalBranchName,
            primaryBranchId: primaryBranchId || '',
            primaryBranchName: primaryBranchName || '',
            isCrossBranch,
            isCoverageShift,
            isFloatingEmp,
            isSecondment: isSecondmentPunch,
            is_secondment_punch: isSecondmentPunch,
            secondmentId: matchedSec?.id || null,
            secondmentNotes: secondmentPunchNote,
            date: operationalShiftDate,
            actualPunchDate: datePart,
            isEarlyOvernightIn,
            isPostMidnightInForYesterday,
            isOvernight,
            timeIn: timePart,
            startEpoch: safePunchEpoch,
            isPaused: false,
            isOnBreak: false,
            updatedAt: safePunchEpoch,
            source: 'biometric_device',
            punchSource: 'biometric_device',
            verifyType,
            biometricDeviceSerial: sn,
            biometricDeviceName: devObj?.device_name || 'ZKTeco MB20'
          };

          const setActiveShiftsIfNoLater = () => {
            if (hasLaterShiftInSystem) return;
            possibleEmpKeys.forEach(k => { currentActiveShifts[k] = activePayload; });
          };

          if (existingSameDayIdx >= 0) {
            const existingSameDay = currentShifts[existingSameDayIdx];
            const candShiftDate = existingSameDay.actualPunchDate || existingSameDay.date || operationalShiftDate;
            const diffFromInMins = calculatePunchMinutesDiff(candShiftDate, existingSameDay.timeIn, datePart, timePart);
            const exIsManualAdmin = Boolean(existingSameDay.isManual === true || existingSameDay.manualPunch === true || existingSameDay.source === 'manual_admin' || existingSameDay.appliedRequestId);
            const manualGuardApplies = shouldGuardClosedManualShift({ existingShift: existingSameDay, datePart, timePart });

            // 🛡️ صمام الأمان الفولاذي: إذا كانت الوردية القائمة مفتوحة وبدأت منذ أكثر من 30 دقيقة:
            // فهذه البصمة الحالية هي قطعاً انصراف (Check-Out) نظامي وليست حضوراً جديداً!
            if ((!existingSameDay.timeOut || existingSameDay.timeOut === '' || existingSameDay.timeOut === '—' || existingSameDay.isLiveActive) && diffFromInMins >= 30 && diffFromInMins <= maxShiftHours * 60) {
              console.log(`[Biometric Resolver] 🛡️ صمام حماية الحضور: الوردية القائمة مفتوحة منذ ${Math.round(diffFromInMins)} دقيقة (بدء: ${existingSameDay.timeIn}) - يتم تسجيل الحركة الحالية (${timePart}) كانصراف نظامي (Check-Out) بدلاً من مسح حضورها.`);
              existingSameDay.timeOut = timePart;
              existingSameDay.timeOutDate = datePart;
              existingSameDay.isLiveActive = false;
              existingSameDay.status = 'completed';
              existingSameDay.statusLabel = exIsManualAdmin ? (existingSameDay.statusLabel || 'تسجيل يدوي إداري') : 'حضور حي';
              existingSameDay.punchOutSource = 'biometric_device';
              existingSameDay.punchOutDeviceSerial = sn;
              existingSameDay.punchOutDeviceName = devObj?.device_name || 'جهاز بصمة';
              existingSameDay.punchOutVerifyType = verifyType;
              existingSameDay.updatedAt = new Date().toISOString();

              const calcH = Math.max(0, Math.round(((diffFromInMins / 60) - parseFloat(existingSameDay.breakHours || 0)) * 100) / 100);
              existingSameDay.hours = calcH;
              existingSameDay.actualWorkedHours = calcH;
              existingSameDay.netHours = calcH;

              const branchProfH = resolveServerBranchWorkHours(matchedEmpObj, existingSameDay.branchId || effectiveShiftBranchId, state);
              const schedH = parseFloat(existingSameDay.scheduledHours || branchProfH || 8);
              existingSameDay.regularHours = Math.min(calcH, schedH);
              existingSameDay.overtimeHours = Math.max(0, Math.round((calcH - schedH) * 100) / 100);

              currentShifts[existingSameDayIdx] = existingSameDay;
              shiftRecord = existingSameDay;

              // 🌟 تحويل نوع الحركة وتوثيق الملحوظة لمنع تسجيلها كـ check_in في biometric_raw_punches
              actionType = 'check_out';
              processNotes = 'تم تسجيل انصراف نظامي عبر صمام حماية الوردية المفتوحة';
              if (candShiftDate !== datePart) {
                isOvernightCheckOut = true;
              }

              possibleEmpKeys.forEach(k => {
                const act = currentActiveShifts[k];
                if (act && (String(act.shiftId || act.id || '') === String(existingSameDay.id || '') || getShiftStartEpoch(act) <= safePunchEpoch + 60 * 1000)) {
                  delete currentActiveShifts[k];
                  endedEmpIds.add(String(k));
                }
              });
            }
            // 🛡️ حارس الورديات اليدوية المعتمدة من الإدارة: يحمي فقط ضمن نافذة الوردية اليدوية أو خلال 90 دقيقة من نهايتها
            else if (manualGuardApplies) {
              console.log(`[Biometric Guard] 🛡️ تم حماية الوردية اليدوية المعتمدة (${existingSameDay.id}: ${existingSameDay.timeIn}→${existingSameDay.timeOut}) من استبدال بصمة الجهاز.`);
              shiftRecord = existingSameDay;
              actionType = 'ignored_manual_override';
              processNotes = 'محمي لوجود وردية يدوية معتمدة من الإدارة في نفس اليوم';
            }
            // 1. إذا كانت الوردية القائمة شبحية أو مكررة في غضون 5 دقائق فقط:
            else if (!exIsManualAdmin && diffFromInMins <= 5 && parseFloat(existingSameDay.hours || 0) <= 0.1 && (!existingSameDay.timeOut || existingSameDay.timeIn === existingSameDay.timeOut || existingSameDay.timeOut === '—')) {
              console.log(`[Biometric Deduplication] ♻️ استبدال وردية شبحية مكررة (${existingSameDay.id}) بوردية الحضور الفعلية الجديدة.`);
              shiftRecord.id = existingSameDay.id;
              currentShifts[existingSameDayIdx] = shiftRecord;
              setActiveShiftsIfNoLater();
            } else if (!exIsManualAdmin && existingSameDay.timeOut && existingSameDay.timeOut !== '—' && existingSameDay.timeOut !== 'قيد العمل الآن') {
              // 2. إذا كانت الوردية السابقة مغلقة بالفعل والبصمة قريبة جداً (أقل من 60 دقيقة من الخروج):
              const prevOutDate = existingSameDay.timeOutDate || (existingSameDay.timeOut <= existingSameDay.timeIn ? getNextDateStr(candShiftDate) : candShiftDate);
              const diffFromPrevOutMins = calculatePunchMinutesDiff(prevOutDate, existingSameDay.timeOut, datePart, timePart);
              const isSameBranchAsPrev = (!existingSameDay.branchId || !effectiveShiftBranchId || String(existingSameDay.branchId).trim() === String(effectiveShiftBranchId).trim());
              if (isSameBranchAsPrev && !isCrossBranch && diffFromPrevOutMins >= 0 && diffFromPrevOutMins <= 60) {
                console.log(`[Biometric Deduplication] 🛡️ امتصاص بصمة انصراف متأخر وتحديث الوردية القائمة (${existingSameDay.timeOut} ➔ ${timePart}) بدلاً من تكرار ورديات اليوم.`);
                existingSameDay.timeOut = timePart;
                existingSameDay.timeOutDate = datePart;
                const newDuration = calculatePunchMinutesDiff(candShiftDate, existingSameDay.timeIn, datePart, timePart);
                const newCalcH = Math.max(0, Math.round(((newDuration / 60) - parseFloat(existingSameDay.breakHours || 0)) * 100) / 100);
                existingSameDay.hours = newCalcH;
                existingSameDay.actualWorkedHours = newCalcH;
                existingSameDay.netHours = newCalcH;
                existingSameDay.updatedAt = new Date().toISOString();
                currentShifts[existingSameDayIdx] = existingSameDay;
                shiftRecord = existingSameDay;
                actionType = 'check_out';
                processNotes = 'تم امتصاص بصمة انصراف متأخر وتحديث نهاية الوردية القائمة';
              } else {
                // فترة ثانية مشروعة (Split shift / Night shift): نضيفها دون استبدال
                shiftRecord.isSplitShift = true;
                shiftRecord.hasMultipleSameBranchShiftsOnDate = true;
                currentShifts = [shiftRecord, ...currentShifts.filter(s => s.id !== newShiftId)];
                setActiveShiftsIfNoLater();
              }
            } else if (exIsManualAdmin && existingSameDay.timeOut && existingSameDay.timeOut !== '—' && existingSameDay.timeOut !== 'قيد العمل الآن') {
              // وردية يدوية مغلقة انتهت منذ أكثر من 90 دقيقة (مثلاً وردية فجر 00:00→09:20 ثم حضور ليلة جديدة 23:52)
              console.log(`[Biometric Resolver] 🌙 بدء وردية جديدة (${timePart}) بعد انتهاء الوردية اليدوية السابقة (${existingSameDay.timeIn}→${existingSameDay.timeOut}) بأكثر من 90 دقيقة.`);
              shiftRecord.isSplitShift = true;
              shiftRecord.hasMultipleSameBranchShiftsOnDate = true;
              currentShifts = [shiftRecord, ...currentShifts.filter(s => s.id !== newShiftId)];
              setActiveShiftsIfNoLater();
            } else {
              // الوردية القائمة مفتوحة أصلاً ولكن فارق التوقيت صغير (بين 5 و 30 دقيقة): نحتفظ بالوردية الأصلية
              console.log(`[Biometric Deduplication] 🛡️ الوردية مفتوحة أصلاً (${existingSameDay.timeIn}) - الاحتفاظ بالحضور الأصلي ومنع المسح.`);
              shiftRecord = existingSameDay;
            }
          } else {
            if (hasSameDayAnyShift) shiftRecord.isSplitShift = true;
            if (hasSameBranchSameDayShift) shiftRecord.hasMultipleSameBranchShiftsOnDate = true;
            currentShifts = [shiftRecord, ...currentShifts.filter(s => s.id !== newShiftId)];
            setActiveShiftsIfNoLater();
          }
        } else if (actionType === 'break_end') {
          // ── استئناف الوردية وإنهاء فترة الاستراحة (Break-End / Resume Shift) ──
          const punchTimeEpoch = safePunchEpoch || Date.now();
          const targetShiftId = effectiveActive?.shiftId || effectiveActive?.id;
          let existIdx = -1;
          if (targetShiftId) {
            existIdx = currentShifts.findIndex(s => s && s.id === targetShiftId);
          }
          if (existIdx < 0 && openShiftIdx >= 0) {
            existIdx = openShiftIdx;
          }
          if (existIdx < 0) {
            existIdx = currentShifts.findIndex(s => s &&
              possibleEmpKeys.some(k => String(s.employeeId) === String(k) || (s.employeeCode && String(s.employeeCode) === String(k))) &&
              (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)
            );
          }

          const origShift = existIdx >= 0 ? currentShifts[existIdx] : null;
          const pauseStartMs = Number(effectiveActive?.pauseStartEpoch) || (origShift?.pauseStartEpoch ? Number(origShift.pauseStartEpoch) : punchTimeEpoch);
          const pauseDuration = Math.max(0, punchTimeEpoch - pauseStartMs);
          const prevPauseMs = Number(effectiveActive?.accumulatedPauseMs || origShift?.accumulatedPauseMs || 0);
          const totalPauseMs = prevPauseMs + pauseDuration;
          const trackedBreakHours = Math.round((totalPauseMs / 3600000) * 100) / 100;

          // 1. تحديث activeShifts فورياً لإلغاء حالة التوقف واستئناف العمل
          possibleEmpKeys.forEach(k => {
            if (currentActiveShifts[k]) {
              currentActiveShifts[k] = {
                ...currentActiveShifts[k],
                isPaused: false,
                isOnBreak: false,
                breakStartTime: null,
                pauseStartEpoch: null,
                accumulatedPauseMs: totalPauseMs,
                updatedAt: punchTimeEpoch
              };
            }
          });

          // 2. تحديث سجل الوردية في currentShifts
          if (existIdx >= 0) {
            currentShifts[existIdx] = {
              ...currentShifts[existIdx],
              isPaused: false,
              isOnBreak: false,
              breakStartTime: null,
              pauseStartEpoch: null,
              accumulatedPauseMs: totalPauseMs,
              breakHours: trackedBreakHours,
              notes: ((currentShifts[existIdx].notes || '') + ` [انتهاء استراحة ${timePart} عبر جهاز ${devObj?.device_name || sn}]`).trim(),
              updatedAt: new Date().toISOString()
            };
            shiftRecord = currentShifts[existIdx];
          }

          console.log(`[Biometric Resolver] ▶️ استئناف وردية وإنهاء استراحة للموظف ${matchedEmpName} في ${timePart} (مدة البريك: ${Math.round(pauseDuration / 60000)} دقيقة)`);
        } else if (actionType === 'break_start') {
          // ── بدء فترة الاستراحة وإيقاف الوردية مؤقتاً (Break-Start / Pause Shift) ──
          const punchTimeEpoch = safePunchEpoch || Date.now();
          const targetShiftId = effectiveActive?.shiftId || effectiveActive?.id;
          let existIdx = -1;
          if (targetShiftId) {
            existIdx = currentShifts.findIndex(s => s && s.id === targetShiftId);
          }
          if (existIdx < 0 && openShiftIdx >= 0) {
            existIdx = openShiftIdx;
          }

          // 1. تحديث activeShifts
          possibleEmpKeys.forEach(k => {
            if (currentActiveShifts[k]) {
              currentActiveShifts[k] = {
                ...currentActiveShifts[k],
                isPaused: true,
                isOnBreak: true,
                breakStartTime: timePart,
                pauseStartEpoch: punchTimeEpoch,
                updatedAt: punchTimeEpoch
              };
            }
          });

          // 2. تحديث سجل الوردية في currentShifts
          if (existIdx >= 0) {
            currentShifts[existIdx] = {
              ...currentShifts[existIdx],
              isPaused: true,
              isOnBreak: true,
              breakStartTime: timePart,
              pauseStartEpoch: punchTimeEpoch,
              notes: ((currentShifts[existIdx].notes || '') + ` [بدء استراحة ${timePart} عبر جهاز ${devObj?.device_name || sn}]`).trim(),
              updatedAt: new Date().toISOString()
            };
            shiftRecord = currentShifts[existIdx];
          }

          console.log(`[Biometric Resolver] ☕ بدء استراحة للموظف ${matchedEmpName} في ${timePart}`);
        } else {
          // ── تسجيل انصراف ذكي وإغلاق الوردية العابرة لمنتصف الليل ──
          const targetShiftId = effectiveActive?.shiftId || effectiveActive?.id;
          possibleEmpKeys.forEach(k => {
            const act = currentActiveShifts[k];
            if (!act) return;
            const actId = String(act.shiftId || act.id || '');
            const actStartEp = getShiftStartEpoch(act);
            const matchesClosed = Boolean(targetShiftId && actId && actId === String(targetShiftId));
            if (matchesClosed || actStartEp <= safePunchEpoch + 60 * 1000) {
              delete currentActiveShifts[k];
              endedEmpIds.add(String(k));
            }
          });
          let existIdx = -1;
          if (targetShiftId) {
            existIdx = currentShifts.findIndex(s => s.id === targetShiftId);
          }
          if (existIdx < 0 && openShiftIdx >= 0) {
            existIdx = openShiftIdx;
          }
          if (existIdx < 0) {
            existIdx = currentShifts.findIndex(s =>
              possibleEmpKeys.some(k => String(s.employeeId) === String(k) || (s.employeeCode && String(s.employeeCode) === String(k))) &&
              (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)
            );
          }

          const origShift = existIdx >= 0 ? currentShifts[existIdx] : null;
          // الحفاظ على تاريخ بدء الوردية الأصلي مع فحص مصالحة التاريخ التشغيلي للوردية الليلية المبكرة
          const rawOrigDate = origShift?.date || effectiveActive?.date || datePart;
          const outTime = timePart;
          const checkoutReconcile = origShift
            ? reconcileCheckOutOperationalDateServer({
                origShift,
                outDate: datePart,
                outTime,
                empObj: matchedEmpObj,
                stateData: state,
                currentShifts,
                targetBranchId: origShift?.branchId || effectiveShiftBranchId
              })
            : { reassigned: false };
          const effectiveDate = checkoutReconcile.reassigned ? checkoutReconcile.effectiveDate : rawOrigDate;
          const isOvernight = Boolean(
            (effectiveDate && effectiveDate !== datePart) ||
            checkoutReconcile.reassigned ||
            (origShift?.actualPunchDate && origShift.actualPunchDate !== datePart)
          );

          const inTime = origShift?.timeIn || effectiveActive?.timeIn || timePart;

          // ⚡ فحص ما إذا كان الموظف قد نسي بصمة العودة من البريك بكشك البصمة
          const wasForgottenBreak = Boolean(
            effectiveActive?.isOnBreak ||
            effectiveActive?.isPaused ||
            origShift?.isOnBreak ||
            origShift?.isPaused
          );

          let unclosedBreakMs = 0;
          let unclosedBreakMins = 0;
          let appliedPauseMs = 0;
          let totalPauseMs = Number(effectiveActive?.accumulatedPauseMs || origShift?.accumulatedPauseMs || 0);
          let trackedBreakHours = parseFloat(origShift?.breakHours || 0);
          let forgottenBreakNote = '';

          if (wasForgottenBreak) {
            const pauseStartMs = Number(effectiveActive?.pauseStartEpoch) || (origShift?.pauseStartEpoch ? Number(origShift.pauseStartEpoch) : null);
            const punchTimeEpoch = safePunchEpoch || Date.now();
            if (pauseStartMs) {
              unclosedBreakMs = Math.max(0, punchTimeEpoch - pauseStartMs);
              unclosedBreakMins = Math.round(unclosedBreakMs / 60000);
            }
            // سقف أمان لاحتساب الاستراحة المنسية (بحد أقصى 60 دقيقة) لحماية ساعات عمل الموظف من الخصم الجائر
            appliedPauseMs = Math.min(unclosedBreakMs, 60 * 60 * 1000);
            totalPauseMs += appliedPauseMs;
            trackedBreakHours = Math.round((totalPauseMs / 3600000) * 100) / 100;

            const breakStartTime = origShift?.breakStartTime || effectiveActive?.breakStartTime || '—';
            const cappedNotice = unclosedBreakMins > 60
              ? ` (تم احتساب 60 دقيقة كحد أقصى للبريك لحماية ساعات العمل من إجمالي ${unclosedBreakMins} دقيقة مفتوحة)`
              : ` (مدة الاستراحة: ${unclosedBreakMins} دقيقة)`;

            forgottenBreakNote = `[⚠️ تم إنهاء الوردية عبر جهاز البصمة (${devObj?.device_name || 'ZKTeco MB20'}) مع وجود استراحة مفتوحة (نسيان تسجيل عودة من البريك بكشك البصمة) - بدأت الاستراحة: ${breakStartTime} وأغلقت تلقائياً عند بصمة الانصراف ${outTime}${cappedNotice}]`;
            console.log(`[Biometric Resolver] ⚠️ ${matchedEmpName}: نسيان بصمة عودة من البريك بالكشك - أغلقت الوردية والاستراحة تلقائياً عند بصمة الانصراف ${outTime}`);
          }

          // ⚡ حساب دقيق لساعات العمل الصافية من الفارق الفعلي بين بصمة الدخول وبصمة الخروج
          let calcHours = 0;
          let durationMins = 0;
          const shiftStartEpoch = Number(origShift?.startEpoch) || Number(effectiveActive?.startEpoch);
          if (shiftStartEpoch && safePunchEpoch && safePunchEpoch >= shiftStartEpoch) {
            durationMins = Math.round((safePunchEpoch - shiftStartEpoch) / 60000);
          } else {
            const actualInDate = origShift?.actualPunchDate || effectiveActive?.actualPunchDate || effectiveDate;
            durationMins = calculatePunchMinutesDiff(actualInDate, inTime, datePart, outTime);
          }

          if (durationMins <= 1) {
            calcHours = 0; // حماية البصمة المزدوجة المتطابقة
          } else {
            const bHours = wasForgottenBreak ? trackedBreakHours : parseFloat(origShift?.breakHours || 0);
            const rawElapsed = durationMins / 60;
            calcHours = Math.max(0, Math.round((rawElapsed - bHours) * 100) / 100);
          }

          // 🌟 استخراج تفاصيل الوردية المجدولة الرسمية للموظف أولاً من محرك الجداول المعتمد
          const targetOutBranchId = origShift?.branchId || effectiveShiftBranchId;
          const outSchedDetails = getEmployeeScheduledDayDetails(matchedEmpObj, effectiveDate, state, targetOutBranchId);
          const outBranchProfileHours = resolveServerBranchWorkHours(matchedEmpObj, targetOutBranchId, state);
          const isExplicitRosterNoShift = Boolean(outSchedDetails?.isNoShift && outSchedDetails?.hasApprovedRoster !== false);
          const isUnscheduledOrOtherBranch = Boolean(
            outSchedDetails?.isOtherBranchShift ||
            (outSchedDetails?.isNoShift && outSchedDetails?.hasApprovedRoster === false)
          );
          const outSchedStart = (!outSchedDetails?.isOff && !outSchedDetails?.isNoShift && !outSchedDetails?.isOtherBranchShift && outSchedDetails?.start)
            ? outSchedDetails.start
            : (isExplicitRosterNoShift || isUnscheduledOrOtherBranch ? undefined : origShift?.scheduledStart);
          const outSchedEnd = (!outSchedDetails?.isOff && !outSchedDetails?.isNoShift && !outSchedDetails?.isOtherBranchShift && outSchedDetails?.end)
            ? outSchedDetails.end
            : (isExplicitRosterNoShift || isUnscheduledOrOtherBranch ? undefined : origShift?.scheduledEnd);

          // 🌟 حساب الساعات المجدولة والوقت الإضافي وفق القواعد الدقيقة:
          // 1) إذا كان الموظف مسجلاً في ملفه كـ "مواعيد متغيرة / ليس له جدول شهري" (noMonthlySchedule):
          //    أو لم يعتمد له جدول شهري بعد: يُحتسب الإضافي بناءً على ساعات عمل الفرع في ملف الموظف.
          // 2) إذا كان للموظف جدول شهري معتمد لهذا الفرع:
          //    يتم فحص موعد وساعات الوردية في الجدول لهذا اليوم (وإذا كان راحة أسبوعية مجدولة يعتبر العمل كله إضافياً، وإذا كان ليس له وردية يعتبر العمل كله أساسياً).
          const isFlexibleSchedule = Boolean(
            matchedEmpObj?.noMonthlySchedule ||
            matchedEmpObj?.hasVariableSchedule ||
            matchedEmpObj?.isFlexibleSchedule ||
            matchedEmpObj?.scheduleType === 'flexible'
          );

          let schedH = undefined;
          let isScheduledOff = false;

          if (isFlexibleSchedule || isUnscheduledOrOtherBranch) {
            schedH = outBranchProfileHours;
          } else if (isExplicitRosterNoShift) {
            schedH = 0;
          } else if (outSchedDetails) {
            if (outSchedDetails.isOff || outSchedDetails.type === 'off') {
              isScheduledOff = true;
              schedH = 0;
            } else if (!isNaN(parseFloat(outSchedDetails.hours)) && parseFloat(outSchedDetails.hours) > 0) {
              schedH = parseFloat(outSchedDetails.hours);
            } else if (outSchedDetails.start && outSchedDetails.end) {
              const [sH, sM] = String(outSchedDetails.start).split(':').map(Number);
              const [eH, eM] = String(outSchedDetails.end).split(':').map(Number);
              if (!isNaN(sH) && !isNaN(eH)) {
                let diffM = (eH * 60 + (eM || 0)) - (sH * 60 + (sM || 0));
                if (diffM < 0) diffM += 24 * 60;
                schedH = Math.round((diffM / 60) * 100) / 100;
              }
            }
          }

          if (!isScheduledOff && !isExplicitRosterNoShift && (isNaN(schedH) || schedH === undefined || schedH === null)) {
            schedH = parseFloat(origShift?.scheduledHours);
          }
          if (!isScheduledOff && !isExplicitRosterNoShift && (isNaN(schedH) || schedH === undefined || schedH === null)) {
            schedH = outBranchProfileHours;
          }

          const outCycleMonth = getPayrollMonthForDateServer(effectiveDate, state?.orgSettings || {});
          const outBranchDetail = resolveBranchDetailForEmployeeServer(matchedEmpObj, targetOutBranchId, state?.branches || []);
          const outWagePolicy = resolveEffectiveWagePolicyServer(matchedEmpObj, outBranchDetail, outCycleMonth || String(effectiveDate || '').slice(0, 7));
          const isFixedFullLogic1 = outWagePolicy.wageMode === 'fixed_salary' && outWagePolicy.logicType === 'fixed_full';

          const regHours = isFixedFullLogic1
            ? calcHours
            : (isScheduledOff ? 0 : (isExplicitRosterNoShift ? calcHours : Math.min(calcHours, schedH)));
          const otHours = isFixedFullLogic1
            ? 0
            : (isExplicitRosterNoShift ? 0 : Math.max(0, Math.round((calcHours - regHours) * 100) / 100));
          const isOtApproved = Boolean(origShift?.overtimeStatus === 'approved' || origShift?.adminApproved || origShift?.isAdminCreated);
          const otStatus = isFixedFullLogic1 ? 'none' : (isOtApproved ? 'approved' : (otHours > 0 ? 'pending' : 'none'));

          const baseNotes = (forgottenBreakNote
            ? (origShift?.notes ? `${origShift.notes} | ${forgottenBreakNote}` : forgottenBreakNote)
            : (origShift?.notes || '')
          ).trim();
          const finalNotes = (checkoutReconcile.reassigned
            ? (baseNotes ? `${baseNotes} | [🔁 ترحيل تلقائي للتاريخ التشغيلي عند الانصراف: ${checkoutReconcile.actualPunchDate} ➔ ${checkoutReconcile.effectiveDate}]` : `[🔁 ترحيل تلقائي للتاريخ التشغيلي عند الانصراف: ${checkoutReconcile.actualPunchDate} ➔ ${checkoutReconcile.effectiveDate}]`)
            : baseNotes
          ).trim();

          let shiftLateMins = origShift?.lateMinutes;
          if ((shiftLateMins === undefined || shiftLateMins === null) && outSchedStart && inTime) {
            const actualInDateForLate = origShift?.actualPunchDate || effectiveActive?.actualPunchDate || effectiveDate;
            const lateDiff = calculatePunchMinutesDiff(effectiveDate, outSchedStart, actualInDateForLate, inTime);
            if (!isNaN(lateDiff) && lateDiff > 0) shiftLateMins = Math.round(lateDiff);
          }

          let closedRecord = {
            ...(origShift || {}),
            id: targetShiftId || origShift?.id || `shift_${matchedEmpId}_${punchEpoch}`,
            employeeId: matchedEmpId,
            employeeCode: matchedEmpObj?.code || origShift?.employeeCode || '',
            employeeName: matchedEmpName,
            branchId: origShift?.branchId || effectiveShiftBranchId,
            branchName: origShift?.branchName || effectiveBranchName,
            actualBranchId: origShift?.actualBranchId || physicalBranchId || effectiveShiftBranchId,
            actualBranchName: origShift?.actualBranchName || physicalBranchName,
            primaryBranchId: origShift?.primaryBranchId || primaryBranchId || '',
            primaryBranchName: origShift?.primaryBranchName || primaryBranchName || '',
            isCrossBranch: origShift?.isCrossBranch ?? isCrossBranch,
            isCoverageShift: origShift?.isCoverageShift ?? isCoverageShift,
            isFloatingEmp: origShift?.isFloatingEmp ?? isFloatingEmp,
            isSecondment: Boolean(origShift?.isSecondment || isSecondmentPunch),
            is_secondment_punch: Boolean(origShift?.is_secondment_punch || isSecondmentPunch),
            secondmentId: origShift?.secondmentId || matchedSec?.id || null,
            secondmentNotes: origShift?.secondmentNotes || secondmentPunchNote,
            date: effectiveDate,
            ...(checkoutReconcile.reassigned ? {
              actualPunchDate: checkoutReconcile.actualPunchDate,
              autoReconciledToNextDay: true,
              isEarlyOvernightIn: true
            } : {}),
            timeIn: inTime,
            timeOut: outTime,
            timeOutDate: datePart,
            scheduledStart: outSchedStart,
            scheduledEnd: outSchedEnd,
            lateMinutes: shiftLateMins,
            punchOutBranchId: physicalBranchId || effectiveShiftBranchId,
            punchOutBranchName: physicalBranchName,
            hours: calcHours,
            actualWorkedHours: calcHours,
            netHours: calcHours,
            regularHours: regHours,
            overtimeHours: otHours,
            overtimeStatus: otStatus,
            scheduledHours: schedH,
            breakHours: trackedBreakHours,
            accumulatedPauseMs: totalPauseMs,
            isPaused: false,
            isOnBreak: false,
            breakStartTime: null,
            pauseStartEpoch: null,
            notes: finalNotes,
            note: finalNotes,
            isOvernight,
            isLiveActive: false,
            status: 'completed',
            statusLabel: isOvernight ? 'حضور حي (وردية عابرة لمنتصف الليل)' : 'حضور حي',
            punchOutSource: 'biometric_device',
            punchOutDeviceSerial: sn,
            punchOutDeviceName: devObj?.device_name || 'ZKTeco MB20',
            punchOutVerifyType: verifyType,
            updatedAt: new Date().toISOString()
          };

          if (otHours > 0 && !isOtApproved) {
            closedRecord = ensureOvertimeRequestForShift(
              closedRecord,
              matchedEmpObj,
              effBranchObj || physBranchObj,
              state,
              currentRequests,
              currentNotifications,
              devObj?.device_name || 'ZKTeco MB20'
            );
          }

          if (wasForgottenBreak) {
            const rawElapsed = durationMins > 0 ? Math.round((durationMins / 60) * 100) / 100 : 0;
            closedRecord = ensureForgottenBreakRequestForShift({
              shift: closedRecord,
              emp: matchedEmpObj,
              branch: effBranchObj || physBranchObj,
              state,
              currentRequests,
              currentNotifications,
              deviceName: devObj?.device_name || 'ZKTeco MB20',
              breakStartTime: origShift?.breakStartTime || effectiveActive?.breakStartTime || '',
              unclosedBreakMins,
              appliedBreakHours: trackedBreakHours,
              rawBreakHours: Math.round((unclosedBreakMins / 60) * 100) / 100,
              totalElapsedHours: rawElapsed
            });
          }

          // تقييم عجز ساعات اليوم للمنطق الثاني للراتب الثابت الأساسي (fixed_punch_day) بعد إغلاق البصمة
          const deficitEval = evaluateShiftFixedHoursDeficit({
            emp: matchedEmpObj,
            shift: closedRecord,
            dayShifts: [
              ...currentShifts.filter((s) => s && s.id !== closedRecord.id),
              closedRecord
            ],
            state: {
              ...state,
              shifts: currentShifts,
              requests: currentRequests,
              notifications: currentNotifications
            },
            isAdminDirect: false,
            nowIso: closedRecord.updatedAt || new Date().toISOString()
          });
          closedRecord = deficitEval.updatedShift || closedRecord;
          if (Array.isArray(deficitEval.clearedSiblingShifts) && deficitEval.clearedSiblingShifts.length > 0) {
            const clearedMap = new Map(deficitEval.clearedSiblingShifts.map((s) => [String(s.id), s]));
            currentShifts = currentShifts.map((s) => (s && clearedMap.has(String(s.id)) ? clearedMap.get(String(s.id)) : s));
          }
          if (Array.isArray(deficitEval.supersededRequestIds) && deficitEval.supersededRequestIds.length > 0) {
            const supSet = new Set(deficitEval.supersededRequestIds.map(String));
            currentRequests = currentRequests.filter((r) => !(r && supSet.has(String(r.id))));
          }
          const fdhReqToSave = deficitEval.cancelledRequest || deficitEval.createdOrUpdatedRequest;
          if (fdhReqToSave) {
            const rIdx = currentRequests.findIndex((r) => r && String(r.id) === String(fdhReqToSave.id));
            if (rIdx >= 0) currentRequests[rIdx] = fdhReqToSave;
            else currentRequests.unshift(fdhReqToSave);
          }
          if (deficitEval.notification) {
            const nExists = currentNotifications.some(
              (n) => n && (String(n.id) === String(deficitEval.notification.id) || (n.requestId && String(n.requestId) === String(deficitEval.notification.requestId)))
            );
            if (!nExists) currentNotifications.unshift(deficitEval.notification);
          }

          if (existIdx >= 0) {
            currentShifts[existIdx] = closedRecord;
          } else {
            currentShifts = [closedRecord, ...currentShifts];
          }

          evaluateSameDayShiftAnomalies({
            shiftRecord: closedRecord,
            currentShifts,
            empObj: matchedEmpObj,
            branchId: closedRecord.branchId || effectiveShiftBranchId,
            targetDate: effectiveDate,
            notifications: currentNotifications,
            nowIso: closedRecord.updatedAt || new Date().toISOString()
          });

          // 🛡️ كنس وحذف أي وردية شبحية مكررة فُتحت بالخطأ صباح اليوم (خلال ±30 دقيقة من الانصراف) بعد إغلاق الوردية الليلية بنجاح
          if (isOvernight) {
            currentShifts = currentShifts.filter(s => {
              const isMatch = isEmployeeShiftMatch(s, possibleEmpKeys);
              const sStartEp = getShiftStartEpoch(s);
              const isCloseToCheckout = sStartEp > 0 && safePunchEpoch > 0 && Math.abs(sStartEp - safePunchEpoch) <= 30 * 60 * 1000;
              const isPhantomMorning = isMatch && s.date === datePart && s.id !== closedRecord.id && isCloseToCheckout &&
                (!s.timeOut || s.timeOut === '—' || s.timeOut === 'قيد العمل الآن' || parseFloat(s.hours || 0) <= 0.1);
              if (isPhantomMorning) {
                console.log(`[Biometric Deduplication] 🧹 كنس وحذف وردية شبحية مكررة صباح اليوم (${s.id}) بعد إغلاق الوردية الليلية بنجاح.`);
              }
              return !isPhantomMorning;
            });
          }

          shiftRecord = closedRecord;
        }

        // 5. حساب فارق زمن وصول البصمة لتحديد إذا كانت مزامنة أوفلاين (Offline Sync Latency)
        const latencyMinutes = Math.round((Date.now() - punchEpoch) / 60000);
        const isOfflineSync = latencyMinutes > 5;
        if (!processNotes) {
          processNotes = isOfflineSync
            ? `معالجة بنجاح [📶 مزامنة أوفلاين - تأخير ${latencyMinutes} دقيقة]`
            : 'معالجة بنجاح';
        } else if (isOfflineSync && !processNotes.includes('أوفلاين')) {
          processNotes += ` [📶 مزامنة أوفلاين - تأخير ${latencyMinutes} دقيقة]`;
        }

        if (suspiciousTravelNote && actionType !== 'ignored_manual_override') {
          processNotes += ` | ${suspiciousTravelNote}`;
        }
        if (isCoverageShift && actionType !== 'ignored_manual_override') {
          processNotes += isFloatingEmp ? ' [⚡ موظف عائم]' : ` [⚡ تغطية فرع - أساسي: ${primaryBranchName}]`;
        }

        // تجميع إحصائيات تقرير التسوية
        if (actionType === 'check_in') checkInCount++;
        else if (actionType === 'check_out') checkOutCount++;

        if (matchedEmpId && actionType !== 'ignored_manual_override') {
          if (!empActionMap.has(matchedEmpId)) {
            empActionMap.set(matchedEmpId, { name: matchedEmpName || `موظف (${matchedEmpId})`, actions: [] });
          }
          const actionLabelAr = actionType === 'check_in'
            ? `حضور ${timePart}`
            : (actionType === 'check_out'
              ? `انصراف ${timePart}`
              : (actionType === 'break_end'
                ? `استئناف عمل (عودة من الاستراحة) ${timePart}`
                : `بدء استراحة ${timePart}`));
          empActionMap.get(matchedEmpId).actions.push(actionLabelAr);
        }

        // حفظ في الـ Raw Log مع الفرع الفعلي للماكينة
        const rawPunchBranchId = physicalBranchId || effectiveShiftBranchId || null;
        await db.query(
          `INSERT INTO public.biometric_raw_punches 
           (device_serial, device_user_pin, punch_time, verify_type, raw_punch_state, employee_id, employee_name, branch_id, action_type, process_status, process_notes, raw_payload, company_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PROCESSED', $10, $11, $12)`,
          [sn, pin, `${datePart} ${timePart}:00`, verifyType, rawState, matchedEmpId, matchedEmpName, rawPunchBranchId, actionType, processNotes, line, compCtx.companyId]
        );
        // تثبيت ذاكرة Anti-Bounce فقط بعد نجاح المعالجة والحفظ (لمنع حظر إعادة الإرسال عند أي خطأ مؤقت)
        markPunchDebounced(matchedEmpId, punchEpoch);

        // 6. بث لحظي فائق الخفة عبر Socket.io (Micro-Event Broadcast < 1KB)
        const punchPayload = {
          employeeId: matchedEmpId,
          employeeName: matchedEmpName,
          companyId: compCtx.companyId,
          branchId: effectiveShiftBranchId,
          branchName: effectiveBranchName,
          physicalBranchId,
          physicalBranchName,
          primaryBranchId: primaryBranchId || '',
          primaryBranchName: primaryBranchName || '',
          isCrossBranch,
          isCoverageShift,
          isFloatingEmp,
          isSuspiciousTravel,
          actionType,
          date: datePart,
          time: timePart,
          shiftDate: shiftRecord?.date || datePart,
          isOvernight: Boolean(shiftRecord?.isOvernight),
          verifyType,
          source: 'biometric_device',
          deviceSerial: sn,
          deviceName: devObj?.device_name || 'ZKTeco MB20',
          activeShifts: currentActiveShifts,
          shiftRecord,
          isOfflineSync,
          latencyMinutes,
          timestamp: new Date().toISOString()
        };

        // بث مزدوج: للفرع المستضيف للوردية وللفرع الأساسي للموظف وللمؤسسة المعنية
        if (effectiveShiftBranchId) {
          io.to(`room:branch:${effectiveShiftBranchId}`).emit('punch:recorded', punchPayload);
        }
        if (primaryBranchId && String(primaryBranchId) !== String(effectiveShiftBranchId)) {
          io.to(`room:branch:${primaryBranchId}`).emit('punch:recorded', punchPayload);
        }
        io.to(`room:company:${compCtx.companyId}`).emit('punch:recorded', punchPayload);
        io.to(`room:employee:${matchedEmpId}`).emit('punch:recorded', punchPayload);
        io.to('room:admin:live').emit('punch:recorded', punchPayload);
        io.emit('punch:recorded', punchPayload);
        io.emit(`punch:recorded:${compCtx.companyId}`, punchPayload);

        io.emit('entity:changed', {
          entityType: 'activeShifts',
          action: actionType,
          employeeId: matchedEmpId,
          companyId: compCtx.companyId,
          branchId: effectiveShiftBranchId,
          primaryBranchId: primaryBranchId || '',
          timestamp: new Date().toISOString()
        });

        console.log(`[Biometric Manager] ✅ تم تسجيل البصمة بنجاح: ${actionType} للموظف ${matchedEmpName} (${timePart} - ${verifyType}) [مؤسسة: ${compCtx.companyName}] [عابرة لمنتصف الليل: ${Boolean(shiftRecord?.isOvernight)}] [أوفلاين: ${isOfflineSync}]`);
        processedCount++;

        // ⚡ إشعار لحظي عبر واتساب للإدارة العليا وهاتف الموظف فور التبصيم (باستثناء الحركات المحمية/المتجاهلة)
        if (actionType !== 'ignored_manual_override') {
          sendUniversalAttendanceWhatsAppAlert({
            ...punchPayload,
            branchName: devObj?.branch_name || (matchedBranchId ? `فرع (${matchedBranchId})` : 'الإدارة العامة'),
            punchSource: 'biometric_device',
            source: 'biometric_device',
            companyName: compCtx.companyName,
            isKiosk: false
          }, state).catch(e => console.warn('[Biometric WA Error]:', e.message));
        }
      }

      // 7. إرسال تقرير التسوية التلقائي بعد الاسترداد (Post-Recovery Reconciliation Report)
      if (isOfflineBatch && alertConfig.reconciliationEnabled !== false && parsedPunchList.length > 0) {
        try {
          const oldestPunch = parsedPunchList[0];
          const newestPunch = parsedPunchList[parsedPunchList.length - 1];

          const empSummaryLines = Array.from(empActionMap.values()).map(e => {
            return `• *${e.name}*: ${e.actions.join(' | ')}`;
          }).join('\n');

          const periodFrom = `${oldestPunch.datePart} ${oldestPunch.timePart}`;
          const periodTo = `${newestPunch.datePart} ${newestPunch.timePart}`;

          dispatchReconciliationWhatsAppAlert({
            branch_name: devObj?.branch_name || (matchedBranchId ? `فرع (${matchedBranchId})` : 'الفرع الرئيسي'),
            device_name: devObj?.device_name || `جهاز ZKTeco MB20 (${sn})`,
            sync_time: getEgyptTime(),
            sync_date: getEgyptDate(),
            total_punches: parsedPunchList.length,
            period_from: periodFrom,
            period_to: periodTo,
            check_in_count: `${checkInCount} حضور`,
            check_out_count: `${checkOutCount} انصراف`,
            employees_summary: empSummaryLines || '• تمت تسوية حركات التبصيم بنجاح',
            company_name: compCtx.companyName || state?.orgSettings?.companyName || 'مجموعة الصيدليات'
          }, state).catch(e => console.warn('[Reconciliation Report Error]:', e.message));
        } catch (repErr) {
          console.warn('[Reconciliation Report Summary Error]:', repErr.message);
        }
      }

            // ⚡ الرد الفوري فائق السرعة على ماكينة ZKTeco بالتأكيد (< 15ms) لمنع إعادة الإرسال والـ Timeouts
            if (!res.headersSent) {
              res.status(200).send(`OK: ${processedCount}`);
            }

            // 8. حفظ التحديثات في Redis و PostgreSQL بهدوء فائق وسرعة دون بث عاصفة الـ 4.2MB
            state.activeShifts = currentActiveShifts;
            state.shifts = currentShifts;
            state.requests = currentRequests;
            state.notifications = currentNotifications;
            state._punchSource = 'biometric_adms';
            state._endedShiftEmpIds = Array.from(endedEmpIds);
            await saveSettingsToStorage(targetStorageKey, state, 'batch-worker');

            // 8.5. مزامنة وتنبيه الطلبات الجديدة (الإضافي ونسيان البريك) عبر public.requests والواتساب فورياً
            const newlyCreatedBioReqs = currentRequests.filter(r =>
              r && r.id && !preBatchRequestIds.has(String(r.id)) &&
              String(r.status || 'pending').toLowerCase() === 'pending'
            );
            for (const bioReq of newlyCreatedBioReqs) {
              const bioReqId = String(bioReq.id);
              db.query(
                `INSERT INTO public.requests (
                  id, idempotency_key, request_type, employee_id, employee_name, employee_code,
                  branch_id, target_role, priority, status, payload,
                  queued_at, sent_at, delivered_at, created_at, updated_at
                ) VALUES (
                  $1, $2, $3, $4, $5, $6,
                  $7, $8, 'NORMAL', 'PENDING', $9::jsonb,
                  NOW(), NOW(), NOW(), NOW(), NOW()
                )
                ON CONFLICT (id) DO UPDATE
                SET updated_at = NOW(), payload = EXCLUDED.payload`,
                [
                  bioReqId,
                  `biometric_${bioReqId}`,
                  String(bioReq.type || 'overtime'),
                  String(bioReq.employeeId || ''),
                  String(bioReq.employeeName || ''),
                  String(bioReq.employeeCode || ''),
                  String(bioReq.branchId || 'BR01'),
                  bioReq.isDirectToAdmin ? 'admin' : 'branch_manager',
                  JSON.stringify(bioReq)
                ]
              ).catch(() => {});

              if (typeof dispatchRequestWhatsAppAlertFn === 'function') {
                dispatchRequestWhatsAppAlertFn({
                  db,
                  storageKey: targetStorageKey,
                  getSettingsFromStorage,
                  request: bioReq,
                  triggerSource: 'biometric_adms'
                }).catch((waErr) => console.warn('[Biometric Request WA Alert Warn]:', waErr?.message));
              }
            }
          } catch (batchErr) {
            console.error('[Biometric ATTLOG Batch Error]:', batchErr);
            if (!res.headersSent) res.status(500).send('ERROR');
          } finally {
            resolve();
          }
        }).catch(fatalErr => {
          console.error('[Biometric ATTLOG Fatal Queue Error]:', fatalErr);
          if (!res.headersSent) res.status(500).send('ERROR');
          resolve();
        });
      });
      return;
    } catch (err) {
      console.error('[ADMS POST cdata Error]:', err);
      return res.status(500).send('ERROR');
    }
  };

  // ────────────────────────────────────────────────────────────────────────────
  // 3. معالج استعلام الأوامر من الجهاز (Device Command Polling: GET /iclock/getrequest)
  // ────────────────────────────────────────────────────────────────────────────
  const handleAdmsGetRequest = async (req, res) => {
    try {
      const sn = (req.query.SN || req.query.sn || '').trim();
      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';

      if (!sn) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Connection', 'close');
        return res.status(200).send('OK');
      }

      // 🛰️ تسجيل نبض وحالة الجهاز فورياً مع كل طلب استعلام أوامر لضمان بقائه ONLINE دائماً
      await updateDeviceHeartbeat(sn, clientIp, { isHardwarePoll: true });

      // 1. فحص طابور الأوامر الدائم في قاعدة البيانات أولاً لضمان عدم ضياع الترحيلات
      try {
        const dbCmds = await db.query(
          `SELECT id, command_text 
           FROM public.biometric_device_commands 
           WHERE device_serial = $1 AND status = 'PENDING' 
           ORDER BY id ASC 
           LIMIT 10`,
          [sn]
        );

        if (dbCmds.rows && dbCmds.rows.length > 0) {
          // تفريغ أي أوامر متطابقة في الذاكرة لتجنب التكرار وتضارب الأوامر
          deviceCommandQueues.delete(sn);

          // تقسيم ذكي لحجم الحزمة (Max 24KB per poll) لمنع امتلاء بافر ماكينة ZKTeco عند إرسال قوالب BIODATA
          const MAX_POLL_BYTES = 24 * 1024;
          const selectedRows = [];
          let runningBytes = 0;
          for (const r of dbCmds.rows) {
            const cmdLine = r.command_text.startsWith('C:')
              ? `C:${r.id}:${r.command_text.split(':').slice(2).join(':')}`
              : `C:${r.id}:${r.command_text}`;
            const lineBytes = Buffer.byteLength(cmdLine, 'utf8') + 2;
            if (selectedRows.length > 0 && (runningBytes + lineBytes) > MAX_POLL_BYTES) {
              break;
            }
            selectedRows.push({ row: r, cmdLine });
            runningBytes += lineBytes;
          }

          const cmdIds = selectedRows.map(x => x.row.id);
          await db.query(
            `UPDATE public.biometric_device_commands 
             SET status = 'SENT', sent_at = CURRENT_TIMESTAMP, retries = retries + 1 
             WHERE id = ANY($1)`,
            [cmdIds]
          );

          const payload = selectedRows.map(x => x.cmdLine).join('\r\n');

          console.log(`[Biometric Manager] 📤 إرسال ${selectedRows.length} أمر/أوامر للجهاز ${sn} من الطابور الدائم (PostgreSQL - ${runningBytes}B)`);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Connection', 'close');
          return res.status(200).send(payload);
        }
      } catch (dbCmdErr) {
        console.warn('[ADMS getrequest DB Queue Warn]:', dbCmdErr.message);
      }

      // 2. فحص طابور الذاكرة المؤقتة كاحتياطي فوري
      const queue = deviceCommandQueues.get(sn) || [];
      if (queue.length > 0) {
        const batch = queue.splice(0, 10);
        deviceCommandQueues.set(sn, queue);
        const payload = batch.join('\r\n');
        console.log(`[Biometric Manager] 📤 إرسال ${batch.length} أمر/أوامر للجهاز ${sn} من الذاكرة`);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Connection', 'close');
        return res.status(200).send(payload);
      }

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Connection', 'close');
      return res.status(200).send('OK');
    } catch (err) {
      console.error('[ADMS getrequest Error]:', err);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Connection', 'close');
      return res.status(200).send('OK');
    }
  };

  // ────────────────────────────────────────────────────────────────────────────
  // 4. معالج تأكيد تنفيذ الأوامر من الجهاز (POST /iclock/devicecmd)
  // ────────────────────────────────────────────────────────────────────────────
  const handleAdmsDeviceCmd = async (req, res) => {
    try {
      const sn = (req.query.SN || req.query.sn || '').trim();
      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';

      if (sn) {
        await updateDeviceHeartbeat(sn, clientIp, { isHardwarePoll: true });
      }

      let rawBody = '';
      if (typeof req.body === 'string') {
        rawBody = req.body;
      } else if (Buffer.isBuffer(req.body)) {
        rawBody = req.body.toString('utf8');
      } else if (req.body && typeof req.body === 'object') {
        rawBody = Object.entries(req.body).map(([k, v]) => `${k}=${v}`).join('&');
      }

      // تحليل رد الجهاز القياسي من ZKTeco ADMS:
      // مثال: ID=123&Return=0&CMD=DATA UPDATE USER
      const lines = rawBody.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      for (const line of lines) {
        try {
          const params = new URLSearchParams(line.replace(/&amp;/g, '&'));
          const cmdId = parseInt(params.get('ID') || '0', 10);
          const returnCode = parseInt(params.get('Return') || '0', 10);
          const cmdName = params.get('CMD') || '';

          if (cmdId > 0) {
            const isSuccess = (returnCode === 0);
            const newStatus = isSuccess ? 'SUCCESS' : 'FAILED';

            const updCmdRes = await db.query(
              `UPDATE public.biometric_device_commands 
               SET status = $1, response_code = $2, response_payload = $3, acknowledged_at = CURRENT_TIMESTAMP 
               WHERE id = $4
               RETURNING command_type, command_text, device_serial`,
              [newStatus, returnCode, line, cmdId]
            );
            const ackRow = updCmdRes?.rows?.[0] || null;

            console.log(`[Biometric Manager] 📥 استلام تأكيد الأمر #${cmdId} (${ackRow?.command_type || cmdName || 'CMD'}) من جهاز ${sn}: Return=${returnCode} (${newStatus})`);

            // بث تحديث حالة الأوامر فورياً للوحة التحكم متضمناً نوع الأمر للتتبع الحي
            io.emit('biometric:command_ack', {
              serialNumber: sn,
              commandId: cmdId,
              commandType: ackRow?.command_type || null,
              status: newStatus,
              returnCode,
              cmdName,
              acknowledgedAt: new Date().toISOString()
            });

            // ⏰ فحص وتأكيد تطبيق أوامر التوقيت وإرسال إشعار واتساب للإدارة فورياً
            const cmdRow = ackRow || (await db.query(
              'SELECT command_type, command_text, device_serial FROM public.biometric_device_commands WHERE id = $1 LIMIT 1',
              [cmdId]
            )).rows?.[0];

            // 🗑️ تأكيد حذف المستخدم/البصمة فعلياً من ذاكرة الماكينة عند Return=0 أو Return=-3 (غير موجود بالفعل)
            if ((isSuccess || returnCode === -3) && cmdRow) {
              const cType = String(cmdRow.command_type || '');
              const cText = String(cmdRow.command_text || '');
              const pinMatch = cText.match(/(?:PIN|Pin)=(\d+)/i);
              const targetPin = pinMatch?.[1] || null;
              if (cType === 'USER_DELETE' || cType === 'HQ_PURGE_USER' || cText.includes('DATA DELETE USERINFO')) {
                if (targetPin) {
                  await db.query(
                    `UPDATE public.biometric_device_users
                     SET sync_status = 'DELETED', updated_at = CURRENT_TIMESTAMP
                     WHERE device_serial = $1 AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))`,
                    [sn, targetPin]
                  ).catch(() => {});
                  io.emit('biometric:device_users_updated', { serialNumber: sn, deletedPin: targetPin, confirmed: true });
                }
              } else if (cType.startsWith('FP_DELETE') || cType.startsWith('BIO_DELETE') || cType.startsWith('FACE_DELETE')) {
                io.emit('biometric:device_users_updated', { serialNumber: sn, pin: targetPin, biometricsDeleted: true });
              }
            }

            if (isSuccess) {
              try {
                if (cmdRow && (cmdRow.command_type === 'TIME_SYNC' || String(cmdRow.command_text).includes('DateTime'))) {
                  io.emit('biometric:time_synced', {
                    serialNumber: sn,
                    commandId: cmdId,
                    acknowledgedAt: new Date().toISOString()
                  });

                  // جلب تفاصيل الجهاز لإرسال إشعار واتساب المخصص للإدارة
                  if (activeBiometricTimeConfig?.whatsapp_notify_on_sync !== false && activeBiometricTimeConfig?.whatsapp_phone) {
                    const devCheck = await db.query(
                      'SELECT device_name, branch_name FROM public.biometric_devices WHERE serial_number = $1 LIMIT 1',
                      [sn]
                    );
                    const dInfo = devCheck.rows?.[0] || {};
                    const parsedTime = cmdRow.command_text.match(/DateTime=([^\t\r\n]+)/)?.[1];
                    sendTimeSyncWhatsAppAlert({
                      deviceSerial: sn,
                      deviceName: dInfo.device_name,
                      branchName: dInfo.branch_name,
                      targetDateTime: parsedTime,
                      timeZoneLabel: activeBiometricTimeZoneOffset === 2 ? 'التوقيت الشتوي (GMT+2)' : 'التوقيت الصيفي (GMT+3)'
                    }).catch(e => console.warn('[Time Sync WhatsApp Warn]:', e.message));
                  }
                }

                // 👥 فحص وتأكيد تطبيق أوامر ترحيل المستخدمين أو البصمات (User Migration & Re-indexing ACK)
                if (cmdRow && (
                  cmdRow.command_type === 'USER_UPDATE' || 
                  cmdRow.command_type === 'USER_DISPATCH_SINGLE' ||
                  cmdRow.command_type === 'SECONDMENT_USER_ENABLE' ||
                  cmdRow.command_type === 'USER_MIGRATE_DELETE_OLD' || 
                  cmdRow.command_type === 'FP_REINDEX' || 
                  cmdRow.command_type === 'FACE_REINDEX' ||
                  String(cmdRow.command_text).includes('DATA UPDATE USERINFO') ||
                  String(cmdRow.command_text).includes('DATA DELETE USERINFO')
                )) {
                  try {
                    await db.query(
                      `UPDATE public.biometric_device_users 
                       SET sync_status = 'SYNCED', last_synced_at = CURRENT_TIMESTAMP 
                       WHERE device_serial = $1 AND sync_status IN ('MIGRATED', 'QUEUED', 'DISPATCHED')`,
                      [sn]
                    );
                    io.emit('biometric:device_users_updated', { serialNumber: sn });
                  } catch (uSyncErr) {
                    console.warn('[User Sync Status ACK Warn]:', uSyncErr.message);
                  }
                }

                // 🔄 إذا أكدت الماكينة انتهاء QUERY_USER، نقوم بمطابقة اللقطة قريباً إذا كانت جلسة الفحص مفتوحة
                if (cmdRow && (cmdRow.command_type === 'QUERY_USER' || String(cmdRow.command_text).includes('DATA QUERY USERINFO'))) {
                  const snap = pendingFullUserSyncSnapshots.get(sn);
                  if (snap) {
                    snap.deviceAckZero = true;
                    if (snap.timer) clearTimeout(snap.timer);
                    snap.timer = setTimeout(() => {
                      reconcileFullDeviceUsersSnapshot(sn).catch(() => {});
                    }, 3000);
                  }
                }
              } catch (timeAckErr) {
                console.warn('[Time Sync ACK Handler Warn]:', timeAckErr.message);
              }
            }
          }
        } catch (lineErr) {
          console.warn('[DeviceCmd Parse Warn]:', lineErr.message);
        }
      }

      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Connection', 'close');
      return res.status(200).send('OK');
    } catch (err) {
      console.error('[ADMS devicecmd Error]:', err);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Connection', 'close');
      return res.status(200).send('OK');
    }
  };

  // ────────────────────────────────────────────────────────────────────────────
  // 5. معالج استلام بيانات الاستعلام من الجهاز (POST/GET /iclock/querydata)
  // ────────────────────────────────────────────────────────────────────────────
  const handleAdmsQueryData = async (req, res) => {
    try {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Connection', 'close');
      const sn = (req.query.SN || req.query.sn || '').trim();
      const tablename = (req.query.tablename || req.query.table || req.query.Table || '').toUpperCase();
      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';

      if (!sn) {
        return res.status(400).send('ERROR: Missing SN');
      }

      const devObj = await updateDeviceHeartbeat(sn, clientIp, { isHardwarePoll: true });

      let rawBody = '';
      if (typeof req.body === 'string') {
        rawBody = req.body;
      } else if (Buffer.isBuffer(req.body)) {
        rawBody = req.body.toString('utf8');
      } else if (req.body && typeof req.body === 'object') {
        const entries = Object.entries(req.body);
        if (entries.length === 1 && (!entries[0][1] || entries[0][1] === '')) {
          rawBody = entries[0][0];
        } else {
          rawBody = entries.map(([k, v]) => (v !== undefined && v !== '') ? `${k}=${v}` : k).join('\t');
          if (entries.some(([k]) => k.includes('\n'))) {
            rawBody = entries.map(([k, v]) => `${k}=${v}`).join('\n');
          }
        }
        if (typeof req.body.data === 'string') rawBody = req.body.data;
      }

      console.log(`[Biometric Manager] 📥 [querydata] استلام بيانات الجدول (${tablename || 'DEFAULT'}) من جهاز ${sn} (حجم: ${rawBody.length} بايت)`);

      // إذا كانت البيانات تخص القوالب الحيوية (فحص أولاً قبل المستخدمين لعدم تداخل PIN=)
      const isTemplateData = tablename.includes('TMP') || 
                             tablename.includes('TEMPLATE') || 
                             tablename.includes('BIODATA') || 
                             tablename.includes('FP') || 
                             tablename.includes('FINGER') || 
                             rawBody.includes('TMP=') || 
                             rawBody.includes('Tmp=') || 
                             rawBody.includes('FID=') || 
                             rawBody.includes('FingerID=');

      if (isTemplateData) {
        const count = await parseAndStoreBiometricTemplate(sn, tablename || 'FINGERTMP', rawBody, devObj);
        console.log(`[Biometric Vault] 🧬 [querydata] تم استلام وحفظ ${count} قالب بيومتري من جهاز ${sn}`);
        return res.status(200).send(`OK: ${count}`);
      }

      // إذا كانت البيانات تخص المستخدمين
      if (tablename.includes('USER') || tablename === 'USERINFO' || rawBody.includes('PIN=') || rawBody.includes('Pin=') || rawBody.includes('Name=')) {
        const count = await parseAndStoreDeviceUsers(sn, rawBody, devObj);
        console.log(`[Biometric Manager] 👥 [querydata] تم استلام وحفظ ${count} مستخدم بنجاح من جهاز ${sn}`);
        return res.status(200).send(`OK: ${count}`);
      }

      // 🛡️ إذا كانت البيانات تخص الحركات والتسجيلات (ATTLOG Ingestion via QueryData)
      if (tablename === 'ATTLOG' || tablename.includes('ATT') || (!isTemplateData && (rawBody.includes('\t') || rawBody.includes('2026-') || rawBody.includes('2025-')))) {
        console.log(`[Biometric Manager] 📥 [querydata] توجيه ${rawBody.length} بايت من حركات ATTLOG لمعالج البصمات الموحد لجهاز ${sn}`);
        req.query.table = 'ATTLOG';
        req.body = rawBody;
        return handleAdmsPostCData(req, res);
      }

      return res.status(200).send('OK');
    } catch (err) {
      console.error('[ADMS querydata Error]:', err);
      return res.status(200).send('OK');
    }
  };

  // ── تسجيل مسارات ADMS لكافة احتمالات الروابط في الـ Firmware ────────────────
  const admsCDataRoutes = ['/iclock/cdata', '/cdata', '/api/biometrics/adms/cdata'];
  const admsGetRequestRoutes = ['/iclock/getrequest', '/getrequest', '/api/biometrics/adms/getrequest'];
  const admsDeviceCmdRoutes = ['/iclock/devicecmd', '/devicecmd', '/api/biometrics/adms/devicecmd'];
  const admsQueryDataRoutes = ['/iclock/querydata', '/querydata', '/api/biometrics/adms/querydata'];
  const admsFDataRoutes = ['/iclock/fdata', '/fdata', '/api/biometrics/adms/fdata'];
  const admsPingRoutes = ['/iclock/ping', '/ping', '/api/biometrics/adms/ping'];

  admsCDataRoutes.forEach(r => {
    app.get(r, handleAdmsGetCData);
    app.post(r, handleAdmsPostCData);
  });

  admsGetRequestRoutes.forEach(r => {
    app.get(r, handleAdmsGetRequest);
    app.post(r, handleAdmsGetRequest);
  });

  admsDeviceCmdRoutes.forEach(r => {
    app.post(r, handleAdmsDeviceCmd);
  });

  admsQueryDataRoutes.forEach(r => {
    app.get(r, handleAdmsQueryData);
    app.post(r, handleAdmsQueryData);
  });

  admsFDataRoutes.forEach(r => {
    app.get(r, (req, res) => res.status(200).send('OK'));
    app.post(r, (req, res) => res.status(200).send('OK'));
  });

  admsPingRoutes.forEach(r => {
    app.all(r, async (req, res) => {
      const sn = (req.query.SN || req.query.sn || '').trim();
      const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';
      if (sn) {
        await updateDeviceHeartbeat(sn, clientIp, { isHardwarePoll: true });
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Connection', 'close');
      return res.status(200).send('OK');
    });
  });

  // ══════════════════════════════════════════════════════════════════════════════
  // 🚀 مسارات التحكم البرمجي للواجهة الأمامية (Admin REST API)
  // ══════════════════════════════════════════════════════════════════════════════

  // دالة مساعدة عامة لفك واستخراج محتوى الطلب بأمان سواء كان كائناً أو نصياً
  function parseReqBody(req) {
    if (!req.body) return {};
    if (typeof req.body === 'object') return req.body;
    if (typeof req.body === 'string') {
      try { return JSON.parse(req.body); } catch { return {}; }
    }
    return {};
  }

  function getSentinelAndBridgeMeta(deviceInfo, now = Date.now()) {
    const info = deviceInfo && typeof deviceInfo === 'object' ? deviceInfo : {};
    const bridgeStr = info.lastBridgeSyncAt || null;
    const lastBridgeMs = bridgeStr ? new Date(bridgeStr).getTime() : 0;
    const bridgeActive = lastBridgeMs > 0 && (now - lastBridgeMs) < 180000;

    const relayStr = info.lastSentinelRelayAt || null;
    const lastRelayMs = relayStr ? new Date(relayStr).getTime() : 0;
    const sentinelOnline = lastRelayMs > 0 && (now - lastRelayMs) < 45000;

    const lanStr = info.lastSentinelLanOnlineAt || null;
    const lastLanMs = lanStr ? new Date(lanStr).getTime() : 0;
    const sentinelLanVerified = sentinelOnline && lastLanMs > 0 && (now - lastLanMs) < 60000;

    return {
      bridgeActive,
      lastBridgeSyncAt: bridgeStr,
      sentinelOnline,
      sentinelLanVerified,
      lastSentinelRelayAt: relayStr,
      lastSentinelLanOnlineAt: lanStr,
      sentinelVersion: info.sentinelVersion || null,
      sentinelProxyPort: info.sentinelProxyPort || null,
      sentinelLocalIps: Array.isArray(info.sentinelLocalIps) ? info.sentinelLocalIps : []
    };
  }

  // 1. قائمة الأجهزة وحالتها
  app.get('/api/biometrics/devices', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      let query = `
        SELECT d.*, c.company_name, c.company_code 
        FROM public.biometric_devices d 
        LEFT JOIN public.system_companies c ON d.company_id = c.id
      `;
      const params = [];
      if (!ctx.isSuperAdmin || req.query.filter_by_company === 'true') {
        query += ' WHERE d.company_id = $1';
        params.push(ctx.companyId);
      }
      query += ' ORDER BY d.created_at DESC';

      const q = await db.query(query, params);
      const now = Date.now();
      const devices = (q.rows || []).map(dev => {
        const lastHb = dev.last_heartbeat ? new Date(dev.last_heartbeat).getTime() : 0;
        const hwStr = dev.device_info?.lastHardwareHeartbeat || null;
        const lastHw = hwStr ? new Date(hwStr).getTime() : 0;
        const effectiveHb = lastHw > 0 ? lastHw : lastHb;
        const meta = getSentinelAndBridgeMeta(dev.device_info, now);
        // يعتبر الجهاز متصلاً إذا أرسل نبضاً خلال آخر 150 ثانية
        const isOnline = (now - lastHb) < 150000;
        const hardwareOnline = effectiveHb > 0 && (now - effectiveHb) < 150000;
        const effectiveOnline = hardwareOnline || meta.sentinelLanVerified;
        return {
          ...dev,
          status: isOnline ? 'ONLINE' : 'OFFLINE',
          hardwareOnline,
          effectiveOnline,
          ...meta,
          lastHardwareHeartbeat: hwStr || dev.last_heartbeat || null,
          secondsSinceHeartbeat: lastHb > 0 ? Math.round((now - lastHb) / 1000) : null,
          secondsSinceHardwareHeartbeat: effectiveHb > 0 ? Math.round((now - effectiveHb) / 1000) : null
        };
      });
      res.json({ success: true, devices });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.0.1 نقطة فحص الحالة الحقيقية للجهاز دون تعديل النبض (مخصصة لحارس البصمة والتشخيص)
  app.get('/api/biometrics/devices/:serialNumber/heartbeat-status', async (req, res) => {
    try {
      const sn = String(req.params.serialNumber || '').trim();
      if (!sn) {
        return res.status(400).json({ success: false, error: 'Serial number required' });
      }
      const sentinelVersion = String(req.query.ver || req.headers['x-sentinel-version'] || '').trim() || null;
      await db.query(
        `UPDATE public.biometric_devices
         SET device_info = COALESCE(device_info, '{}'::jsonb) || jsonb_build_object(
           'lastSentinelRelayAt', to_jsonb(CURRENT_TIMESTAMP::text),
           'sentinelVersion', COALESCE(to_jsonb($2::text), COALESCE(device_info->'sentinelVersion', 'null'::jsonb))
         )
         WHERE serial_number = $1`,
        [sn, sentinelVersion]
      ).catch(() => {});

      const q = await db.query(
        `SELECT id, serial_number, device_name, branch_name, ip_address, status, last_heartbeat, device_info
         FROM public.biometric_devices
         WHERE serial_number = $1
         LIMIT 1`,
        [sn]
      );
      if (!q.rows || q.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'Device not found', serialNumber: sn });
      }
      const dev = q.rows[0];
      const now = Date.now();
      const lastHb = dev.last_heartbeat ? new Date(dev.last_heartbeat).getTime() : 0;
      const hwStr = dev.device_info?.lastHardwareHeartbeat || null;
      const lastHw = hwStr ? new Date(hwStr).getTime() : 0;
      const effectiveHb = lastHw > 0 ? lastHw : lastHb;
      const secondsSinceHeartbeat = lastHb > 0 ? Math.round((now - lastHb) / 1000) : null;
      const secondsSinceHardwareHeartbeat = effectiveHb > 0 ? Math.round((now - effectiveHb) / 1000) : null;
      const online = lastHb > 0 && (now - lastHb) < 150000;
      const hardwareOnline = effectiveHb > 0 && (now - effectiveHb) < 150000;
      const meta = getSentinelAndBridgeMeta(dev.device_info, now);

      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        success: true,
        serialNumber: dev.serial_number,
        deviceName: dev.device_name,
        branchName: dev.branch_name,
        status: hardwareOnline ? 'ONLINE' : 'OFFLINE',
        online,
        hardwareOnline,
        effectiveOnline: hardwareOnline || meta.sentinelLanVerified,
        ...meta,
        lastHeartbeat: dev.last_heartbeat,
        lastHardwareHeartbeat: hwStr || dev.last_heartbeat || null,
        secondsSinceHeartbeat,
        secondsSinceHardwareHeartbeat,
        ipAddress: dev.device_info?.lastHardwareIp || dev.ip_address || null,
        serverTime: new Date(now).toISOString()
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.1 إضافة جهاز بصمة جديد يدوياً أو ربطه بمؤسسة
  app.post('/api/biometrics/devices', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const { deviceName, serialNumber, branchId, branchName, ipAddress, deviceType, companyId } = req.body;
      if (!serialNumber || !serialNumber.trim()) {
        return res.status(400).json({ success: false, error: 'الرقم التسلسلي (Serial Number) مطلوب' });
      }

      const targetCompanyId = companyId || ctx.companyId || 'comp_primary_default';
      const compCtx = await resolveCompanyContext(targetCompanyId);

      const sn = serialNumber.trim().toUpperCase();
      const id = `dev_${sn.toLowerCase()}`;
      const name = deviceName?.trim() || `جهاز بصمة ZKTeco (${sn})`;

      const q = await db.query(
        `INSERT INTO public.biometric_devices 
         (id, device_name, serial_number, branch_id, branch_name, ip_address, protocol, status, device_type, company_id, company_code, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'ADMS', 'ONLINE', $7, $8, $9, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (serial_number) DO UPDATE SET
           device_name = EXCLUDED.device_name,
           branch_id = COALESCE(EXCLUDED.branch_id, public.biometric_devices.branch_id),
           branch_name = COALESCE(EXCLUDED.branch_name, public.biometric_devices.branch_name),
           ip_address = COALESCE(EXCLUDED.ip_address, public.biometric_devices.ip_address),
           device_type = COALESCE(EXCLUDED.device_type, public.biometric_devices.device_type),
           company_id = COALESCE(EXCLUDED.company_id, public.biometric_devices.company_id),
           company_code = COALESCE(EXCLUDED.company_code, public.biometric_devices.company_code),
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [id, name, sn, branchId || null, branchName || null, ipAddress || null, deviceType || 'MB20', compCtx.companyId, compCtx.companyCode]
      );

      console.log(`[Biometric Manager] ➕ تم تسجيل جهاز بصمة جديد يدوياً: ${name} (${sn}) - مؤسسة: ${compCtx.companyName} (${compCtx.companyId})`);
      res.json({ success: true, device: q.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.2 ترحيل بيانات وأسماء الموظفين لشاشة جهاز البصمة LCD
  app.post('/api/biometrics/devices/:serialNumber/push-users', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { employeeIds, allBranchUsers } = req.body;

      const devQ = await db.query('SELECT company_id, branch_id FROM public.biometric_devices WHERE serial_number = $1', [serialNumber]);
      const targetCompanyId = devQ.rows?.[0]?.company_id || 'comp_primary_default';
      const compCtx = await resolveCompanyContext(targetCompanyId);

      const state = await getSettingsFromStorage(compCtx.storageKey);
      const employees = Array.isArray(state?.employees) ? state.employees : [];

      // جلب أرقام PIN المعرفة في النظام لنطاق المؤسسة المعنية
      const profRes = await db.query('SELECT * FROM public.employee_biometric_profiles WHERE company_id = $1', [compCtx.companyId]);
      const profilesMap = new Map((profRes.rows || []).map(p => [String(p.employee_id), p.device_user_pin]));

      // تحديد قائمة الموظفين المستهدفين
      let targetEmps = [];
      if (Array.isArray(employeeIds) && employeeIds.length > 0) {
        targetEmps = employees.filter(e => employeeIds.includes(e.id));
      } else if (allBranchUsers) {
        const branchId = devQ.rows?.[0]?.branch_id;
        targetEmps = branchId ? employees.filter(e => String(e.branchId) === String(branchId)) : employees;
      } else {
        targetEmps = employees;
      }

      if (targetEmps.length === 0) {
        return res.status(400).json({ success: false, error: 'لا يوجد موظفون محددون للترحيل' });
      }

      let count = 0;
      for (let index = 0; index < targetEmps.length; index++) {
        const emp = targetEmps[index];
        const pin = profilesMap.get(String(emp.id)) || emp.code || emp.id;
        if (!pin) continue;
        const cleanName = (emp.name || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 24);

        // أمر ZKTeco ADMS القياسي لتحديث مستخدم:
        // C:seq:DATA UPDATE USERINFO PIN=107\tName=Ahmed Khaled\tPri=0\tPasswd=\tCard=
        const cmdId = Date.now() + index;
        const cmd = `C:${cmdId}:DATA UPDATE USERINFO PIN=${pin}\tName=${cleanName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tVerify=0`;
        queueDeviceCommand(serialNumber, cmd);

        // 🧬 فحص وترحيل كافة قوالب بصمات الأصابع والوجه المسجلة للموظف في الخزنة (مع عزل المؤسسة)
        try {
          const tplsRes = await db.query(
            `SELECT * FROM public.biometric_templates 
             WHERE company_id = $1 AND (employee_id = $2 OR device_user_pin = $3 OR device_user_pin = $4)`,
            [compCtx.companyId, String(emp.id), String(pin), String(emp.code || '')]
          );
          for (let tIdx = 0; tIdx < (tplsRes.rows || []).length; tIdx++) {
            const tpl = tplsRes.rows[tIdx];
            if (tpl.template_type === 'FINGERPRINT') {
              const cmdBio = `C:${cmdId + 900 + tIdx}:DATA UPDATE BIODATA Pin=${pin}\tNo=0\tIndex=${tpl.finger_id}\tValid=1\tDuress=0\tType=1\tMajorVer=${tpl.major_ver || '10'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`;
              await queueDeviceCommandAsync(serialNumber, cmdBio, 'FP_DISPATCH_BIO', db, compCtx.companyId);
              const cmdFp = `C:${cmdId + 1000 + tIdx}:DATA UPDATE FINGERTMP PIN=${pin}\tFID=${tpl.finger_id}\tSize=${tpl.size || tpl.template_data.length}\tValid=1\tTMP=${tpl.template_data}`;
              await queueDeviceCommandAsync(serialNumber, cmdFp, 'FP_DISPATCH_SINGLE', db, compCtx.companyId);
            } else if (tpl.template_type === 'FACE') {
              const cmdFace = `C:${cmdId + 2000 + tIdx}:DATA UPDATE BIODATA Pin=${pin}\tNo=${tpl.finger_id || 0}\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=${tpl.major_ver || '7'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`;
              await queueDeviceCommandAsync(serialNumber, cmdFace, 'FACE_DISPATCH_SINGLE', db, compCtx.companyId);
            }
          }
        } catch (tplErr) {
          console.warn('[Push Users Template Dispatch Warn]:', tplErr.message);
        }

        // إدراج فوري للمستخدم في جدول ذاكرة الجهاز
        await db.query(
          `INSERT INTO public.biometric_device_users 
           (device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, is_active, sync_status, updated_at)
           VALUES ($1, $2, $3, $4, 0, 0, TRUE, 'DISPATCHED', CURRENT_TIMESTAMP)
           ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
             employee_id = EXCLUDED.employee_id,
             display_name = EXCLUDED.display_name,
             is_active = TRUE,
             updated_at = CURRENT_TIMESTAMP`,
          [serialNumber, String(emp.id), String(pin), cleanName]
        );

        count++;
      }

      io.emit('biometric:device_users_updated', { serialNumber, count });

      console.log(`[Biometric Manager] 📤 تم جدولة ترحيل ${count} موظف إلى جهاز البصمة ${serialNumber}`);
      res.json({
        success: true,
        message: `تم جدولة ترحيل ${count} موظف إلى شاشة الجهاز بنجاح`,
        queuedCount: count
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.3 أمر إعادة تشغيل الجهاز عن بُعد (عبر حارس البصمة 4370 أو ADMS)
  app.post('/api/biometrics/devices/:serialNumber/reboot', async (req, res) => {
    try {
      const sn = String(req.params.serialNumber || '').trim();
      if (!sn) {
        return res.status(400).json({ success: false, error: 'Serial number required' });
      }
      const devQ = await db.query(
        `SELECT company_id, device_info FROM public.biometric_devices WHERE serial_number = $1 LIMIT 1`,
        [sn]
      );
      const dev = devQ.rows?.[0] || null;
      const companyId = dev?.company_id || 'comp_primary_default';
      const meta = getSentinelAndBridgeMeta(dev?.device_info);

      // تنظيف أي أوامر REBOOT قديمة غير منفذة حتى يستلم الحارس الأمر الفوري الجديد
      await db.query(
        `DELETE FROM public.biometric_device_commands
         WHERE device_serial = $1 AND status IN ('PENDING', 'SENT') AND command_type = 'REBOOT'`,
        [sn]
      ).catch(() => {});

      const cmd = `C:${Date.now()}:REBOOT`;
      queueDeviceCommand(sn, cmd, 'REBOOT', companyId);

      res.json({
        success: true,
        serialNumber: sn,
        sentinelOnline: meta.sentinelOnline,
        sentinelVersion: meta.sentinelVersion,
        deliveryChannel: meta.sentinelOnline ? 'SENTINEL_4370' : 'ADMS_QUEUE',
        message: meta.sentinelOnline
          ? 'تم إرسال أمر إعادة التشغيل — سينفذه برنامج حارس البصمة عبر المنفذ 4370 خلال ثوانٍ'
          : 'تم إدراج أمر إعادة التشغيل في طابور الماكينة (بانتظار استلام حارس البصمة أو ADMS)'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.3.1 مسارات تنفيذ أوامر السيرفر ومزامنة المستخدمين عبر وكيل حارس البصمة (Sentinel 4370 Relay)
  const SENTINEL_SUPPORTED_CMD_TYPES = [
    'TIME_SYNC',
    'TIME_SYNC_SERVERTIME',
    'TIME_SYNC_RELOAD',
    'REBOOT',
    'CLEAR_LOG',
    'DEVICE_CHECK',
    'PING',
    'QUERY_ATTLOG',
    'USER_UPDATE',
    'USER_DISPATCH_SINGLE',
    'SECONDMENT_USER_ENABLE',
    'USER_DELETE',
    'HQ_PURGE_USER',
    'USER_MIGRATE_DELETE_OLD',
    'QUERY_USER',
    'QUERY_USER_ALL',
    'QUERY_USER_PIN'
  ];

  app.get('/api/biometrics/devices/:serialNumber/sentinel-pending-commands', async (req, res) => {
    try {
      const sn = String(req.params.serialNumber || '').trim();
      if (!sn) {
        return res.status(400).json({ success: false, error: 'Serial number required' });
      }
      const sentinelVersion = String(req.query.ver || req.headers['x-sentinel-version'] || '').trim() || null;
      await db.query(
        `UPDATE public.biometric_devices
         SET device_info = COALESCE(device_info, '{}'::jsonb) || jsonb_build_object(
           'lastSentinelRelayAt', to_jsonb(CURRENT_TIMESTAMP::text),
           'sentinelVersion', COALESCE(to_jsonb($2::text), COALESCE(device_info->'sentinelVersion', 'null'::jsonb))
         )
         WHERE serial_number = $1`,
        [sn, sentinelVersion]
      ).catch(() => {});

      const q = await db.query(
        `SELECT id, command_type, command_text, created_at
         FROM public.biometric_device_commands
         WHERE device_serial = $1
           AND status = 'PENDING'
           AND command_type = ANY($2)
         ORDER BY id ASC
         LIMIT 15`,
        [sn, SENTINEL_SUPPORTED_CMD_TYPES]
      );
      const rows = q.rows || [];
      if (rows.length > 0) {
        const ids = rows.map(r => r.id);
        await db.query(
          `UPDATE public.biometric_device_commands
           SET status = 'SENT', sent_at = CURRENT_TIMESTAMP, retries = retries + 1
           WHERE id = ANY($1)`,
          [ids]
        );
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, serialNumber: sn, commands: rows });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.3.2 نبض تأكيد الاتصال المحلي من حارس البصمة (يثبت استجابة الماكينة على LAN 4370 في هذه اللحظة)
  app.post('/api/biometrics/devices/:serialNumber/sentinel-heartbeat', async (req, res) => {
    try {
      const sn = String(req.params.serialNumber || '').trim();
      if (!sn) {
        return res.status(400).json({ success: false, error: 'Serial number required' });
      }
      const { ver, deviceIp, devicePort, localPcIps, admsProxyPort } = req.body || {};
      const cleanIps = Array.isArray(localPcIps) ? localPcIps.slice(0, 6).map(String) : [];
      const payloadJson = JSON.stringify({
        lastSentinelRelayAt: new Date().toISOString(),
        lastSentinelLanOnlineAt: new Date().toISOString(),
        ...(ver ? { sentinelVersion: String(ver) } : {}),
        ...(deviceIp ? { sentinelDeviceIp: String(deviceIp) } : {}),
        ...(devicePort ? { sentinelDevicePort: Number(devicePort) } : {}),
        ...(admsProxyPort ? { sentinelProxyPort: Number(admsProxyPort) } : {}),
        ...(cleanIps.length > 0 ? { sentinelLocalIps: cleanIps } : {})
      });
      await db.query(
        `UPDATE public.biometric_devices
         SET device_info = COALESCE(device_info, '{}'::jsonb) || $2::jsonb,
             updated_at = CURRENT_TIMESTAMP
         WHERE serial_number = $1`,
        [sn, payloadJson]
      );
      return res.json({ success: true, serialNumber: sn, sentinelLanVerified: true });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/biometrics/devices/:serialNumber/sentinel-command-ack', async (req, res) => {
    try {
      const sn = String(req.params.serialNumber || '').trim();
      const { commandId, success, returnCode, message } = req.body || {};
      const cmdId = parseInt(commandId, 10);
      if (!sn || !cmdId) {
        return res.status(400).json({ success: false, error: 'Invalid commandId or serial' });
      }
      const newStatus = success ? 'SUCCESS' : 'FAILED';
      const codeNum = Number.isFinite(Number(returnCode)) ? Number(returnCode) : (success ? 0 : -1);
      const payloadText = `[SENTINEL_4370] ${String(message || (success ? 'OK' : 'FAILED')).slice(0, 240)}`;

      const upd = await db.query(
        `UPDATE public.biometric_device_commands
         SET status = $1, response_code = $2, response_payload = $3, acknowledged_at = CURRENT_TIMESTAMP
         WHERE id = $4 AND device_serial = $5
         RETURNING command_type, command_text`,
        [newStatus, codeNum, payloadText, cmdId, sn]
      );
      const ackRow = upd.rows?.[0] || null;
      if (ackRow && success) {
        const cType = String(ackRow.command_type || '');
        const cText = String(ackRow.command_text || '');
        const pinMatch = cText.match(/(?:PIN|Pin)=(\d+)/i);
        const targetPin = pinMatch?.[1] || null;
        if (targetPin && (cType === 'USER_DELETE' || cType === 'HQ_PURGE_USER' || cType === 'USER_MIGRATE_DELETE_OLD' || cText.includes('DATA DELETE USERINFO'))) {
          await db.query(
            `UPDATE public.biometric_device_users
             SET sync_status = 'DELETED', updated_at = CURRENT_TIMESTAMP
             WHERE device_serial = $1 AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))`,
            [sn, targetPin]
          ).catch(() => {});
          io.emit('biometric:device_users_updated', { serialNumber: sn, deletedPin: targetPin, confirmed: true });
        } else if (cType === 'USER_UPDATE' || cType === 'USER_DISPATCH_SINGLE' || cType === 'SECONDMENT_USER_ENABLE' || cText.includes('DATA UPDATE USERINFO')) {
          await db.query(
            `UPDATE public.biometric_device_users
             SET sync_status = 'SYNCED', last_synced_at = CURRENT_TIMESTAMP
             WHERE device_serial = $1 AND sync_status IN ('MIGRATED', 'QUEUED', 'DISPATCHED')`,
            [sn]
          ).catch(() => {});
          io.emit('biometric:device_users_updated', { serialNumber: sn });
        }
      }
      io.emit('biometric:command_ack', {
        serialNumber: sn,
        commandId: cmdId,
        commandType: ackRow?.command_type || null,
        status: newStatus,
        returnCode: codeNum,
        cmdName: 'SENTINEL_4370',
        acknowledgedAt: new Date().toISOString()
      });
      return res.json({ success: true, commandId: cmdId, status: newStatus });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/biometrics/devices/:serialNumber/sentinel-users-sync', async (req, res) => {
    try {
      const sn = String(req.params.serialNumber || '').trim();
      const users = Array.isArray(req.body?.users) ? req.body.users : [];
      if (!sn) {
        return res.status(400).json({ success: false, error: 'Serial number required' });
      }
      const devQ = await db.query('SELECT * FROM public.biometric_devices WHERE serial_number = $1 LIMIT 1', [sn]);
      const devObj = devQ.rows?.[0] || null;
      if (users.length === 0) {
        return res.json({ success: true, synced: 0 });
      }
      const lines = users
        .filter(u => u && u.pin)
        .map(u => `PIN=${String(u.pin).trim()}\tName=${String(u.name || u.pin).replace(/[\r\n\t]/g, ' ').trim()}\tPri=${Number(u.role) || 0}\tPasswd=${String(u.password || '')}\tCard=${String(u.cardno || '')}`);
      const count = await parseAndStoreDeviceUsers(sn, lines.join('\n'), devObj);
      return res.json({ success: true, synced: count });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.4 أمر مسح سجلات الحركات القديمة من ذاكرة الجهاز (Clear Device Logs - Protected)
  app.post('/api/biometrics/devices/:serialNumber/clear-log', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { force } = req.body || {};

      // 🛡️ درع أمان ثلاثي: حماية حركات الموظفين من المسح العرضي غير المقصود
      const devRes = await db.query('SELECT branch_id, status, last_heartbeat FROM public.biometric_devices WHERE serial_number = $1', [serialNumber]);
      const branchId = devRes.rows[0]?.branch_id;

      const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
      const activeShifts = state?.activeShifts || {};
      const hasActiveBranchShifts = Object.values(activeShifts).some(s => s && String(s.branchId) === String(branchId));

      if (hasActiveBranchShifts && !force) {
        return res.status(400).json({
          success: false,
          error: 'تحذير أمان: توجد ورديات نشطة مفتوحة حالياً في هذا الفرع. لمنع فقدان بصمات الموظفين، يجب إنهاء الورديات أولاً أو تفعيل خيار المسح الإجباري (Force Clear).'
        });
      }

      // إلغاء أي أوامر مسح معلقة سابقة
      await db.query(`
        UPDATE public.biometric_device_commands 
        SET status = 'CANCELLED' 
        WHERE device_serial = $1 AND status = 'PENDING' AND command_text LIKE '%CLEAR LOG%'
      `, [serialNumber]);

      const cmd = `C:${Date.now()}:CLEAR LOG`;
      queueDeviceCommand(serialNumber, cmd, 'CLEAR_LOG');
      res.json({ success: true, message: 'تم إرسال أمر مسح سجلات الحركات للماكينة بعد التحقق من معايير الأمان' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.4.1 مسار التسوية الذكية التلقائية للورديات العالقة في الفروع (Auto Shift Reconciliation)
  app.post('/api/biometrics/reconcile-stuck-shifts', async (req, res) => {
    try {
      const { branchId, employeeId, maxHours = 12 } = req.body || {};
      const state = await getSettingsFromStorage(STORAGE_KEY);
      if (!state) return res.status(500).json({ success: false, error: 'State not available' });

      const activeShiftsMap = { ...(state.activeShifts || {}) };
      let shiftsList = [...(state.shifts || [])];
      const employeesList = Array.isArray(state.employees) ? state.employees : [];
      const todayStr = getEgyptDate();
      const nowTimeStr = getEgyptTime();
      let reconciledCount = 0;
      const sweptEmpIds = new Set();

      for (const empKey of Object.keys(activeShiftsMap)) {
        const aShift = activeShiftsMap[empKey];
        if (!aShift) continue;
        if (branchId && String(aShift.branchId) !== String(branchId)) continue;
        if (employeeId && String(empKey) !== String(employeeId) && String(aShift.employeeId) !== String(employeeId)) continue;

        const sDate = aShift.date || todayStr;
        const sTime = (aShift.timeIn || '09:00').slice(0, 5);
        const elapsedMins = calculatePunchMinutesDiff(sDate, sTime, todayStr, nowTimeStr);
        const elapsedHours = elapsedMins / 60;

        if (elapsedHours >= parseFloat(maxHours)) {
          const empObj = employeesList.find(e => String(e.id) === String(empKey) || String(e.code) === String(empKey));
          const schedH = parseFloat(empObj?.workHoursPerDay || empObj?.workHours || 8);
          const inTimeStr = (aShift.timeIn || '09:00').slice(0, 5);
          const [inH, inM] = inTimeStr.split(':').map(Number);
          let estOutTime = '';
          if (!isNaN(inH)) {
            const outTotalMins = (inH * 60 + (inM || 0) + Math.round(schedH * 60)) % (24 * 60);
            estOutTime = `${String(Math.floor(outTotalMins / 60)).padStart(2, '0')}:${String(outTotalMins % 60).padStart(2, '0')}`;
          }

          const targetShiftId = aShift.shiftId || aShift.id;
          let shiftIdx = -1;
          if (targetShiftId) {
            shiftIdx = shiftsList.findIndex(s => s.id === targetShiftId);
          }
          if (shiftIdx < 0) {
            shiftIdx = shiftsList.findIndex(s =>
              (String(s.employeeId) === String(empKey) || (s.employeeCode && String(s.employeeCode) === String(empKey))) &&
              (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)
            );
          }

          const isOvernight = Boolean(sDate && sDate !== todayStr);
          if (shiftIdx >= 0) {
            shiftsList[shiftIdx] = {
              ...shiftsList[shiftIdx],
              timeOut: estOutTime || '—',
              timeOutDate: isOvernight ? todayStr : sDate,
              hours: schedH,
              actualWorkedHours: schedH,
              netHours: schedH,
              regularHours: schedH,
              isOvernight,
              isLiveActive: false,
              status: 'completed',
              statusLabel: isOvernight ? 'حضور مكتمل (تسوية وردية عابرة لمنتصف الليل)' : 'حضور مكتمل (تسوية ذكية)',
              notes: ((shiftsList[shiftIdx].notes || '') + ` [تمت التسوية الإدارية التلقائية (${schedH} ساعات)]`).trim()
            };
          }

          delete activeShiftsMap[empKey];
          sweptEmpIds.add(String(empKey));
          if (empObj?.id) sweptEmpIds.add(String(empObj.id));
          if (empObj?.code) sweptEmpIds.add(String(empObj.code));
          reconciledCount++;
        }
      }

      if (reconciledCount > 0) {
        state.activeShifts = activeShiftsMap;
        state.shifts = shiftsList;
        state._punchSource = 'manual_reconciliation';
        state._endedShiftEmpIds = Array.from(sweptEmpIds);
        await saveSettingsToStorage(STORAGE_KEY, state, 'reconciliation-worker');
        io.emit('state:updated', { activeShifts: activeShiftsMap, reconciledCount, timestamp: new Date().toISOString() });
        io.emit('entity:changed', { entityType: 'activeShifts', action: 'reconciled', reconciledCount });
      }

      res.json({ success: true, reconciledCount, message: `تم تسوية وإغلاق ${reconciledCount} وردية معلقة بنجاح` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.4.2 إلغاء وتفريغ الأوامر المعلقة وفك تعليق الماكينة (Cancel & Clear Pending / Stuck Commands)
  app.post('/api/biometrics/devices/:serialNumber/clear-commands', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const isAll = !serialNumber || serialNumber.toLowerCase() === 'all';

      // 1. تحديث كافة الأوامر المعلقة أو العالقة أو التي واجهت أخطاء إلى CANCELLED
      let cancelledCount = 0;
      if (isAll) {
        const updRes = await db.query(
          `UPDATE public.biometric_device_commands 
           SET status = 'CANCELLED', 
               response_payload = COALESCE(response_payload, '') || ' [تم الإلغاء والأرشفة يدوياً وفك تعليق الجهاز]', 
               acknowledged_at = CURRENT_TIMESTAMP 
           WHERE status IN ('PENDING', 'SENT', 'FAILED')
           RETURNING id, device_serial, command_type`
        );
        cancelledCount = (updRes.rows || []).length;
        deviceCommandQueues.clear();
        hqPendingEnrollments.clear();
      } else {
        const updRes = await db.query(
          `UPDATE public.biometric_device_commands 
           SET status = 'CANCELLED', 
               response_payload = COALESCE(response_payload, '') || ' [تم الإلغاء والأرشفة يدوياً وفك تعليق الجهاز]', 
               acknowledged_at = CURRENT_TIMESTAMP 
           WHERE device_serial = $1 AND status IN ('PENDING', 'SENT', 'FAILED')
           RETURNING id, device_serial, command_type`,
          [serialNumber]
        );
        cancelledCount = (updRes.rows || []).length;
        deviceCommandQueues.delete(serialNumber);
        for (const key of hqPendingEnrollments.keys()) {
          if (key.startsWith(`${serialNumber}_`)) hqPendingEnrollments.delete(key);
        }
      }

      // 2. إرسال أمر إلغاء وتفريغ فيزيائي للماكينة (CANCEL + CHECK) لإخراجها من أي وضع تعليق
      const now = Date.now();
      if (!isAll) {
        queueDeviceCommand(serialNumber, `C:${now}:CANCEL`, 'DEVICE_CANCEL');
        queueDeviceCommand(serialNumber, `C:${now + 1}:CHECK`, 'DEVICE_CHECK');
      } else {
        const devsQ = await db.query('SELECT serial_number FROM public.biometric_devices WHERE is_active = TRUE');
        (devsQ.rows || []).forEach((d, idx) => {
          queueDeviceCommand(d.serial_number, `C:${now + (idx * 2)}:CANCEL`, 'DEVICE_CANCEL');
          queueDeviceCommand(d.serial_number, `C:${now + (idx * 2) + 1}:CHECK`, 'DEVICE_CHECK');
        });
      }

      // 3. بث التحديث عبر Socket.io
      io.emit('biometric:commands_cleared', {
        serialNumber: isAll ? 'ALL' : serialNumber,
        cancelledCount,
        timestamp: new Date().toISOString()
      });

      console.log(`[Biometric Manager] 🧹 تم إلغاء وتفريغ ${cancelledCount} أمر معلق/عالق للجهاز (${serialNumber}) وإرسال إشارة فك التعليق للماكينة.`);

      res.json({
        success: true,
        message: `تم بنجاح إلغاء وتفريغ (${cancelledCount}) أمر معلق وفك تعليق ماكينة البصمة (${isAll ? 'كافة الأجهزة' : serialNumber})`,
        cancelledCount
      });
    } catch (err) {
      console.error('[Biometric Clear Commands Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.4.3 استعلام سجل أوامر الجهاز مع إحصائيات الطابور والفلترة
  app.get('/api/biometrics/devices/:serialNumber/commands', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const statusFilter = req.query.status ? String(req.query.status).toUpperCase().trim() : '';
      const limit = Math.min(200, Math.max(10, parseInt(req.query.limit || '60', 10) || 60));
      const isAll = !serialNumber || serialNumber.toLowerCase() === 'all';

      const conditions = [];
      const params = [];
      if (!isAll) {
        params.push(serialNumber);
        conditions.push(`device_serial = $${params.length}`);
      }
      if (statusFilter && statusFilter !== 'ALL') {
        params.push(statusFilter);
        conditions.push(`status = $${params.length}`);
      }
      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      params.push(limit);

      const q = await db.query(
        `SELECT id, company_id, device_serial, command_type, status, retries, command_text, response_code, response_payload, created_at, sent_at, acknowledged_at 
         FROM public.biometric_device_commands 
         ${whereSql}
         ORDER BY id DESC LIMIT $${params.length}`,
        params
      );

      const statsWhere = !isAll ? 'WHERE device_serial = $1' : '';
      const statsParams = !isAll ? [serialNumber] : [];
      const statsQ = await db.query(
        `SELECT status, COUNT(*)::int AS cnt
         FROM public.biometric_device_commands
         ${statsWhere}
         GROUP BY status`,
        statsParams
      ).catch(() => ({ rows: [] }));

      const summary = { PENDING: 0, SENT: 0, SUCCESS: 0, FAILED: 0, CANCELLED: 0 };
      (statsQ.rows || []).forEach(r => {
        if (r.status) summary[r.status] = Number(r.cnt) || 0;
      });

      res.json({ success: true, commands: q.rows || [], summary });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.4.4 إعادة إرسال أمر فردي من الطابور
  app.post('/api/biometrics/commands/:id/retry', async (req, res) => {
    try {
      const { id } = req.params;
      const upd = await db.query(
        `UPDATE public.biometric_device_commands
         SET status = 'PENDING',
             retries = 0,
             response_code = NULL,
             response_payload = COALESCE(response_payload, '') || ' [إعادة إرسال يدوية]',
             acknowledged_at = NULL
         WHERE id = $1
         RETURNING *`,
        [id]
      );
      if (!upd.rows?.length) {
        return res.status(404).json({ success: false, error: 'الأمر غير موجود في الطابور' });
      }
      io.emit('biometric:command_ack', {
        serialNumber: upd.rows[0].device_serial,
        commandId: upd.rows[0].id,
        commandType: upd.rows[0].command_type,
        status: 'PENDING'
      });
      res.json({ success: true, message: `تمت إعادة جدولة الأمر #${id} للإرسال للماكينة`, command: upd.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.4.5 إلغاء أمر فردي محدد في الطابور
  app.delete('/api/biometrics/commands/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const upd = await db.query(
        `UPDATE public.biometric_device_commands
         SET status = 'CANCELLED',
             response_payload = COALESCE(response_payload, '') || ' [تم الإلغاء يدوياً]',
             acknowledged_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [id]
      );
      if (!upd.rows?.length) {
        return res.status(404).json({ success: false, error: 'الأمر غير موجود' });
      }
      res.json({ success: true, message: `تم إلغاء الأمر #${id} بنجاح`, command: upd.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.5 سحب قوالب البصمات (إصبع + وجه) من ذاكرة الجهاز إلى الخزنة السحابية (Pull Templates)
  app.post('/api/biometrics/devices/:serialNumber/pull-templates', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const body = parseReqBody(req);
      const pin = (req.query.pin || body.pin || '').toString().trim();
      const compId = await getCompanyIdFromDevice(serialNumber, db);
      const now = Date.now();

      deviceSyncStampRequests.set(serialNumber, true);

      if (pin) {
        await queueDeviceCommandAsync(serialNumber, `C:${now}:DATA QUERY USERINFO PIN=${pin}`, 'QUERY_USER_PIN', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 1}:DATA QUERY FINGERTMP PIN=${pin}`, 'QUERY_FP_PIN', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 2}:DATA QUERY BIODATA Type=1\tPIN=${pin}`, 'QUERY_BIO_PIN', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 3}:DATA QUERY BIODATA Type=9\tPIN=${pin}`, 'QUERY_FACE_PIN', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 4}:DATA QUERY BIODATA Type=2\tPIN=${pin}`, 'QUERY_FACE_OLD_PIN', db, compId);
        console.log(`[Biometric Manager] 📥 طلب سحب قوالب الإصبع والوجه للموظف (PIN: ${pin}) من جهاز (${serialNumber})`);
      } else {
        await queueDeviceCommandAsync(serialNumber, `C:${now}:DATA QUERY USERINFO`, 'QUERY_USER_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 1}:DATA QUERY FINGERTMP`, 'QUERY_FP_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 2}:DATA QUERY BIODATA Type=1`, 'QUERY_BIO_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 3}:DATA QUERY BIODATA Type=9`, 'QUERY_FACE_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 4}:DATA QUERY BIODATA Type=2`, 'QUERY_FACE_OLD_ALL', db, compId);
        console.log(`[Biometric Manager] 📥 طلب سحب كافة قوالب الإصبع والوجه من جهاز (${serialNumber})`);
      }

      res.json({
        success: true,
        message: pin
          ? `تم إرسال أوامر سحب قوالب الإصبع والوجه للمستخدم (${pin}) للخزنة السحابية بنجاح`
          : `تم إرسال أوامر سحب كافة قوالب الإصبع والوجه من جهاز (${serialNumber}) للخزنة السحابية بنجاح`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.6 مركز ترحيل وتوزيع البصمات الشامل عبر الفروع (Enterprise Cross-Branch Dispatcher)
  app.post('/api/biometrics/dispatch', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const { employeeIds, targetDeviceSerials, includeBiometrics = true, targetBranchId } = parseReqBody(req);
      if (!targetDeviceSerials || !Array.isArray(targetDeviceSerials) || targetDeviceSerials.length === 0) {
        return res.status(400).json({ success: false, error: 'يرجى تحديد جهاز بصمة مستهدف واحد على الأقل' });
      }

      const devQ = await db.query('SELECT serial_number, device_name, branch_id, branch_name, company_id FROM public.biometric_devices WHERE serial_number = ANY($1)', [targetDeviceSerials]);
      const devMap = new Map();
      (devQ.rows || []).forEach(d => devMap.set(d.serial_number, d));
      const targetCompId = devQ.rows?.[0]?.company_id || ctx.companyId || 'comp_primary_default';
      const compCtx = await resolveCompanyContext(targetCompId, db);

      const state = await getSettingsFromStorage(compCtx.storageKey).catch(() => getSettingsFromStorage(STORAGE_KEY));
      const employees = Array.isArray(state?.employees) ? state.employees : [];

      const profQ = await db.query('SELECT employee_id, device_user_pin FROM public.employee_biometric_profiles WHERE company_id = $1', [compCtx.companyId]);
      const profilesMap = new Map((profQ.rows || []).map(r => [String(r.employee_id), r.device_user_pin]));

      let targetEmps = [];
      if (employeeIds === 'ALL' || (Array.isArray(employeeIds) && employeeIds.includes('ALL'))) {
        targetEmps = employees;
      } else if (Array.isArray(employeeIds) && employeeIds.length > 0) {
        targetEmps = employees.filter(e => employeeIds.includes(e.id));
      } else {
        return res.status(400).json({ success: false, error: 'يرجى اختيار موظف واحد على الأقل للترحيل' });
      }

      const tplQ = await db.query('SELECT * FROM public.biometric_templates WHERE company_id = $1', [compCtx.companyId]);
      const templatesByPin = new Map();
      (tplQ.rows || []).forEach(t => {
        const list = templatesByPin.get(String(t.device_user_pin)) || [];
        list.push(t);
        templatesByPin.set(String(t.device_user_pin), list);
      });

      let totalDispatchedUsers = 0;
      let totalDispatchedTemplates = 0;

      for (const targetSn of targetDeviceSerials) {
        const dev = devMap.get(targetSn);
        const devCompId = dev?.company_id || compCtx.companyId;
        for (let i = 0; i < targetEmps.length; i++) {
          const emp = targetEmps[i];
          const pin = profilesMap.get(String(emp.id)) || emp.code || emp.id;
          if (!pin || !/^\d{1,10}$/.test(String(pin).trim())) continue;
          const cleanPin = String(pin).trim();
          const cleanName = (emp.name || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 24);

          // 1. أمر إنشاء المستخدم على الماكينة المستهدفة
          const cmdUser = `C:${Date.now() + i}:DATA UPDATE USERINFO PIN=${cleanPin}\tName=${cleanName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tVerify=0`;
          await queueDeviceCommandAsync(targetSn, cmdUser, 'USER_UPDATE', db, devCompId);
          totalDispatchedUsers++;

          // إدراج فوري في جدول مستخدمي الماكينة المستهدفة
          await db.query(
            `INSERT INTO public.biometric_device_users 
             (company_id, device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, is_active, sync_status, updated_at)
             VALUES ($1, $2, $3, $4, $5, 0, 0, TRUE, 'DISPATCHED', CURRENT_TIMESTAMP)
             ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
               company_id = EXCLUDED.company_id,
               employee_id = EXCLUDED.employee_id,
               display_name = EXCLUDED.display_name,
               is_active = TRUE,
               sync_status = 'DISPATCHED',
               updated_at = CURRENT_TIMESTAMP`,
            [devCompId, targetSn, String(emp.id), cleanPin, cleanName]
          );

          // 2. إذا طُلب تضمين القوالب البيومترية (الإصبع + الوجه)
          let tplCountForEmp = 0;
          if (includeBiometrics) {
            const empTemplates = templatesByPin.get(cleanPin) || [];
            for (let j = 0; j < empTemplates.length; j++) {
              const tpl = empTemplates[j];
              const cmdId = Date.now() + 1000 + i * 10 + j;
              if (tpl.template_type === 'FINGERPRINT') {
                const cmdBio = `C:${cmdId}:DATA UPDATE BIODATA Pin=${cleanPin}\tNo=0\tIndex=${tpl.finger_id}\tValid=1\tDuress=0\tType=1\tMajorVer=${tpl.major_ver || '10'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`;
                await queueDeviceCommandAsync(targetSn, cmdBio, 'FP_DISPATCH_BIO', db, devCompId);
                const cmdFp = `C:${cmdId + 1}:DATA UPDATE FINGERTMP PIN=${cleanPin}\tFID=${tpl.finger_id}\tSize=${tpl.size || tpl.template_data.length}\tValid=1\tTMP=${tpl.template_data}`;
                await queueDeviceCommandAsync(targetSn, cmdFp, 'FP_DISPATCH_SINGLE', db, devCompId);
                totalDispatchedTemplates++;
                tplCountForEmp++;
              } else if (tpl.template_type === 'FACE') {
                const cmdFace = `C:${cmdId}:DATA UPDATE BIODATA Pin=${cleanPin}\tNo=${tpl.finger_id || 0}\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=${tpl.major_ver || '7'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`;
                await queueDeviceCommandAsync(targetSn, cmdFace, 'FACE_DISPATCH_SINGLE', db, devCompId);
                totalDispatchedTemplates++;
                tplCountForEmp++;
              }
            }
          }

          await db.query(
            `INSERT INTO public.biometric_dispatch_logs 
             (company_id, employee_id, employee_name, device_user_pin, target_device_serial, target_branch_id, target_branch_name, included_biometrics, templates_count, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'QUEUED')`,
            [devCompId, emp.id, emp.name, cleanPin, targetSn, dev?.branch_id || targetBranchId || null, dev?.branch_name || 'غير محدد', includeBiometrics, tplCountForEmp]
          );
        }

        io.emit('biometric:device_users_updated', { serialNumber: targetSn, companyId: devCompId });
      }

      res.json({
        success: true,
        message: `تمت جدولة ترحيل ${totalDispatchedUsers} موظف بنجاح (مع ${totalDispatchedTemplates} قالب بصمة حيوي)`,
        dispatchedEmployeesCount: totalDispatchedUsers,
        dispatchedTemplatesCount: totalDispatchedTemplates,
        targetDevices: targetDeviceSerials
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.7 تسجيل بصمة موظف جديد من ماكينة الإدارة المركزية (HQ Enrollment Assistant)
  app.post('/api/biometrics/hq-enroll', async (req, res) => {
    let txClient = null;
    let inTx = false;
    try {
      const ctx = getBiometricTenantContext(req);
      const {
        employeeId,
        hqDeviceSerial,
        enrollmentType = 'fingerprint',
        nameMode = 'english',
        fingerIndex = 1,
        overwrite = true,
        autoPurgeAfterEnroll
      } = parseReqBody(req);

      const cleanSerial = String(hqDeviceSerial || '').trim();
      const rawFid = parseInt(fingerIndex !== undefined && fingerIndex !== null ? fingerIndex : 1, 10);
      const fid = (Number.isInteger(rawFid) && rawFid >= 0 && rawFid <= 9) ? rawFid : 1;

      if (!employeeId || !cleanSerial) {
        return res.status(400).json({ success: false, error: 'يرجى تحديد الموظف وماكينة الإدارة' });
      }

      // 1. جلب بيانات الماكينة وتحديد المؤسسة المالكة لها بدقة (Multi-Tenant Isolation)
      const devQ = await db.query(
        `SELECT serial_number, device_name, branch_id, branch_name, company_id, device_type, status, last_heartbeat, is_hq_station
         FROM public.biometric_devices
         WHERE serial_number = $1
         LIMIT 1`,
        [cleanSerial]
      );
      const devObj = devQ.rows?.[0] || null;
      if (!devObj) {
        return res.status(404).json({ success: false, error: `ماكينة البصمة (${cleanSerial}) غير مسجلة في النظام` });
      }

      const targetCompanyId = devObj.company_id || ctx.companyId || 'comp_primary_default';
      const compCtx = await resolveCompanyContext(targetCompanyId, db);

      // فحص اتصال الماكينة لحظياً (آخر نبض خلال 150 ثانية)
      const lastHbMs = devObj.last_heartbeat ? new Date(devObj.last_heartbeat).getTime() : 0;
      const deviceOnline = Boolean(lastHbMs && (Date.now() - lastHbMs) < 150000);

      // 2. جلب بيانات الموظف من مخزن المؤسسة الصحيح (مع احتياطي للمخزن الافتراضي)
      let state = await getSettingsFromStorage(compCtx.storageKey).catch(() => null);
      let employees = Array.isArray(state?.employees) ? state.employees : [];
      let emp = employees.find(e => String(e.id) === String(employeeId));
      if (!emp && compCtx.storageKey !== STORAGE_KEY) {
        state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
        employees = Array.isArray(state?.employees) ? state.employees : [];
        emp = employees.find(e => String(e.id) === String(employeeId));
      }
      if (!emp) {
        return res.status(404).json({ success: false, error: 'الموظف غير موجود في النظام' });
      }

      const rawCleanName = (emp.name || '').replace(/[\r\n\t]/g, ' ').trim();
      const screenName = nameMode === 'arabic'
        ? rawCleanName.slice(0, 24)
        : (transliterateArabicToEnglish(rawCleanName) || rawCleanName).slice(0, 24);
      const verifyMode = enrollmentType === 'face' ? 4 : 0;

      // تحديد الـ PIN المرشح الآمن (يفضل كود الموظف الرقمي أو biometricPin؛ ويُمنع تمرير ID غير رقمي للماكينة)
      const preferredCandidatePin = [emp.biometricPin, emp.enrollmentId, emp.code, emp.id]
        .map(v => (v !== undefined && v !== null ? String(v).trim() : ''))
        .find(v => /^\d{1,10}$/.test(v) && Number(v) > 0) || null;

      // 3. فتح معاملة ذرية لحفظ البروفايل ومستخدم الجهاز بأمان (دون تضارب أو بيانات ناقصة)
      const useTx = typeof db.connect === 'function';
      const qRunner = useTx ? (txClient = await db.connect()) : db;
      if (useTx) {
        await qRunner.query('BEGIN');
        inTx = true;
      }

      const { pin } = await upsertEmployeeBiometricProfile(qRunner, {
        companyId: compCtx.companyId,
        employeeId: String(emp.id),
        preferredPin: preferredCandidatePin,
        notes: 'تسجيل مركزي من الإدارة',
        allowAutoMintPin: true,
        employees
      });

      await qRunner.query(
        `INSERT INTO public.biometric_device_users 
         (company_id, device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, is_active, sync_status, updated_at)
         VALUES ($1, $2, $3, $4, $5, 0, $6, TRUE, 'ENROLLING', CURRENT_TIMESTAMP)
         ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
           company_id = EXCLUDED.company_id,
           employee_id = EXCLUDED.employee_id,
           display_name = EXCLUDED.display_name,
           verify_mode = EXCLUDED.verify_mode,
           is_active = TRUE,
           sync_status = 'ENROLLING',
           updated_at = CURRENT_TIMESTAMP`,
        [compCtx.companyId, cleanSerial, String(emp.id), String(pin), rawCleanName, verifyMode]
      );

      // تنظيف أي أوامر تسجيل عالقة سابقة على نفس الماكينة قبل إرسال الجلسة الجديدة
      await qRunner.query(
        `UPDATE public.biometric_device_commands
         SET status = 'CANCELLED', response_payload = 'تم الإلغاء تلقائياً لبدء جلسة تسجيل جديدة', acknowledged_at = CURRENT_TIMESTAMP
         WHERE device_serial = $1
           AND status IN ('PENDING', 'SENT')
           AND (command_type LIKE 'ENROLL_%' OR command_type LIKE 'RE_ENROLL_%' OR command_text LIKE '%ENROLL_FP%' OR command_text LIKE '%ENROLL_BIO%')`,
        [cleanSerial]
      );

      if (useTx && inTx) {
        await qRunner.query('COMMIT');
        inTx = false;
      }
      if (txClient) {
        txClient.release();
        txClient = null;
      }

      // 4. تحديد ما إذا كانت الماكينة محطة إدارة مخصصة للتفريغ التلقائي (حماية ماكينات الفروع من المسح!)
      const isDedicatedHqDevice = Boolean(
        devObj.is_hq_station === true ||
        (devObj.branch_name && (devObj.branch_name.includes('إدارة') || devObj.branch_name.includes('المركز الرئيسي') || devObj.branch_name.toLowerCase().includes('hq'))) ||
        (devObj.device_name && (devObj.device_name.includes('إدارة') || devObj.device_name.toLowerCase().includes('hq')))
      );
      const shouldAutoPurge = autoPurgeAfterEnroll !== undefined
        ? Boolean(autoPurgeAfterEnroll)
        : isDedicatedHqDevice;

      hqPendingEnrollments.set(`${cleanSerial}_${pin}`, {
        employeeId: String(emp.id),
        employeeName: emp.name,
        companyId: compCtx.companyId,
        enrollmentType,
        fingerIndex: fid,
        shouldAutoPurge,
        receivedTypes: new Set(),
        createdAt: Date.now()
      });

      // 5. جدولة أوامر ZKTeco ADMS القياسية بالترتيب الصارم في PostgreSQL
      const queuedCommands = [];
      const baseTs = Date.now();
      const cmdUser = `C:${baseTs}:DATA UPDATE USERINFO PIN=${pin}\tName=${screenName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tDisable=0\tVerify=${verifyMode}`;
      const userCmdId = await queueDeviceCommandAsync(cleanSerial, cmdUser, 'ENROLL_USER', db, compCtx.companyId);
      queuedCommands.push({ id: userCmdId, type: 'ENROLL_USER' });

      let instructionMsg = '';
      if (enrollmentType === 'face') {
        const faceCmdId = await queueDeviceCommandAsync(
          cleanSerial,
          `C:${baseTs + 1}:ENROLL_BIO TYPE=9\tNO=0\tPIN=${pin}\tRETRY=3\tOVERWRITE=1\tMODE=1`,
          'ENROLL_FACE',
          db,
          compCtx.companyId
        );
        queuedCommands.push({ id: faceCmdId, type: 'ENROLL_FACE' });
        instructionMsg = `تم إرسال أمر تسجيل بصمة الوجه للموظف (${emp.name}) باسم شاشة (${screenName}) برقم PIN (${pin}). يرجى توجيهه للنظر مباشرة إلى كاميرا الماكينة ليتم التقاط بصمة وجهه وحفظ القالب البيومتري تلقائياً بالسحابة!`;
      } else if (enrollmentType === 'both') {
        if (overwrite !== false) {
          const delFpId = await queueDeviceCommandAsync(
            cleanSerial,
            `C:${baseTs + 1}:DATA DELETE FINGERTMP PIN=${pin}\tFID=${fid}`,
            'ENROLL_FP_PREP',
            db,
            compCtx.companyId
          );
          queuedCommands.push({ id: delFpId, type: 'ENROLL_FP_PREP' });
        }
        const fpCmdId = await queueDeviceCommandAsync(
          cleanSerial,
          `C:${baseTs + 2}:ENROLL_FP PIN=${pin}\tFID=${fid}\tRETRY=3\tOVERWRITE=1`,
          'ENROLL_FP',
          db,
          compCtx.companyId
        );
        const faceCmdId = await queueDeviceCommandAsync(
          cleanSerial,
          `C:${baseTs + 3}:ENROLL_BIO TYPE=9\tNO=0\tPIN=${pin}\tRETRY=3\tOVERWRITE=1\tMODE=1`,
          'ENROLL_FACE',
          db,
          compCtx.companyId
        );
        queuedCommands.push({ id: fpCmdId, type: 'ENROLL_FP' }, { id: faceCmdId, type: 'ENROLL_FACE' });
        instructionMsg = `تم إرسال أمر تسجيل بصمة الإصبع (#${fid}) وبصمة الوجه للموظف (${emp.name}) باسم (${screenName}) برقم PIN (${pin}). يرجى وضع إصبعه 3 مرات ثم النظر للكاميرا!`;
      } else {
        // بصمة الإصبع الحيوية الافتراضية أو الإضافية (أمر ZKTeco القياسي بفاصل TAB بدون تضارب ENROLL_BIO)
        if (overwrite !== false) {
          const delFpId = await queueDeviceCommandAsync(
            cleanSerial,
            `C:${baseTs + 1}:DATA DELETE FINGERTMP PIN=${pin}\tFID=${fid}`,
            'ENROLL_FP_PREP',
            db,
            compCtx.companyId
          );
          queuedCommands.push({ id: delFpId, type: 'ENROLL_FP_PREP' });
        }
        const fpCmdId = await queueDeviceCommandAsync(
          cleanSerial,
          `C:${baseTs + 2}:ENROLL_FP PIN=${pin}\tFID=${fid}\tRETRY=3\tOVERWRITE=1`,
          'ENROLL_FP',
          db,
          compCtx.companyId
        );
        queuedCommands.push({ id: fpCmdId, type: 'ENROLL_FP' });
        instructionMsg = `تم إرسال أمر تسجيل بصمة الإصبع (#${fid}) للموظف (${emp.name}) باسم شاشة (${screenName}) برقم PIN (${pin}). يرجى توجيهه لوضع إصبعه 3 مرات على حساس الماكينة ليتم سحب قالبه البيومتري تلقائياً للسحابة!`;
      }

      if (!deviceOnline) {
        instructionMsg += ' ⚠️ تنبيه: الماكينة غير متصلة حالياً (OFFLINE)، تم حفظ الأمر في الطابور وسيُنفذ تلقائياً فور عودة اتصالها.';
      }

      io.emit('biometric:device_users_updated', { serialNumber: cleanSerial, companyId: compCtx.companyId });

      res.json({
        success: true,
        message: instructionMsg,
        pin,
        employeeName: emp.name,
        screenName,
        enrollmentType,
        fingerIndex: fid,
        deviceOnline,
        shouldAutoPurge,
        queuedCommands
      });
    } catch (err) {
      if (txClient && inTx) {
        try { await txClient.query('ROLLBACK'); } catch {}
      }
      if (txClient) {
        try { txClient.release(); } catch {}
      }
      const statusCode = err.statusCode || (err.code === 'PIN_CONFLICT' ? 409 : 500);
      res.status(statusCode).json({ success: false, error: err.message, code: err.code || undefined });
    }
  });

  // 1.8 استعلام قوالب البصمات الحيوية المحفوظة في الخزنة السحابية (Vaulted Templates Scoped by Tenant)
  app.get('/api/biometrics/templates', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const compCtx = await resolveCompanyContext(ctx.companyId);

      let query = `
        SELECT t.*, p.employee_id as profile_emp_id, 
                d.device_name as source_device_name, d.branch_name as source_branch_name
         FROM public.biometric_templates t
         LEFT JOIN public.employee_biometric_profiles p ON p.device_user_pin = t.device_user_pin AND p.company_id = t.company_id
         LEFT JOIN public.biometric_devices d ON d.serial_number = t.source_device_sn
      `;
      const params = [];
      if (!ctx.isSuperAdmin || req.query.filter_by_company === 'true') {
        query += ' WHERE t.company_id = $1';
        params.push(ctx.companyId);
      }
      query += ' ORDER BY t.updated_at DESC';

      const q = await db.query(query, params);
      const rows = q.rows || [];
      let employees = [];
      try {
        const state = await getSettingsFromStorage(compCtx.storageKey);
        employees = Array.isArray(state?.employees) ? state.employees : [];
      } catch {}

      const enriched = rows.map(t => {
        const emp = employees.find(e => String(e.id) === String(t.employee_id || t.profile_emp_id) || String(e.code) === String(t.device_user_pin));
        return {
          ...t,
          employee_name: t.employee_name || emp?.name || (t.device_user_pin ? `موظف PIN: ${t.device_user_pin}` : 'غير معروف'),
          employee_id: t.employee_id || t.profile_emp_id || emp?.id || null
        };
      });

      res.json({ success: true, templates: enriched });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.8.1 تعديل وتخصيص قالب بيومتري في الخزنة السحابية
  app.put('/api/biometrics/templates/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const ctx = getBiometricTenantContext(req);
      const { employeeId, employeeName, deviceUserPin } = parseReqBody(req);

      const upd = await db.query(
        `UPDATE public.biometric_templates 
         SET employee_id = COALESCE($1, employee_id),
             employee_name = COALESCE($2, employee_name),
             device_user_pin = COALESCE($3, device_user_pin),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $4
         RETURNING *`,
        [employeeId || null, employeeName || null, deviceUserPin || null, id]
      );

      if (upd.rows?.length === 0) {
        return res.status(404).json({ success: false, error: 'القالب غير موجود في الخزنة' });
      }

      if (employeeId && deviceUserPin) {
        const targetCompId = upd.rows[0].company_id || ctx.companyId || 'comp_primary_default';
        await upsertEmployeeBiometricProfile(db, {
          companyId: targetCompId,
          employeeId: String(employeeId),
          preferredPin: String(deviceUserPin).trim(),
          notes: 'ربط من الخزنة السحابية'
        });
      }

      io.emit('biometric:templates_updated', { count: 1 });
      res.json({ success: true, message: 'تم تحديث بيانات القالب البيومتري بنجاح', template: upd.rows[0] });
    } catch (err) {
      const statusCode = err.statusCode || (err.code === 'PIN_CONFLICT' ? 409 : 500);
      res.status(statusCode).json({ success: false, error: err.message });
    }
  });

  // 1.8.2 حذف قالب بيومتري من الخزنة السحابية (مع خيار مسحه من الأجهزة المربوطة بأمان وعزل المؤسسات)
  app.delete('/api/biometrics/templates/:id', async (req, res) => {
    try {
      const { id } = req.params;
      const ctx = getBiometricTenantContext(req);
      const body = parseReqBody(req);
      const alsoDeleteFromDevices = Boolean(body.alsoDeleteFromDevices || req.query.alsoDeleteFromDevices === 'true');
      const requestedSerials = Array.isArray(body.deviceSerials) ? body.deviceSerials.filter(Boolean) : [];

      const del = (!ctx.isSuperAdmin)
        ? await db.query('DELETE FROM public.biometric_templates WHERE id = $1 AND company_id = $2 RETURNING *', [id, ctx.companyId])
        : await db.query('DELETE FROM public.biometric_templates WHERE id = $1 RETURNING *', [id]);
      if (del.rows?.length === 0) {
        return res.status(404).json({ success: false, error: 'القالب غير موجود أو تم حذفه مسبقاً' });
      }

      const tpl = del.rows[0];
      let deviceCommandsQueued = 0;

      if (alsoDeleteFromDevices && tpl.device_user_pin) {
        const compId = tpl.company_id || ctx.companyId || 'comp_primary_default';
        let targetSerials = requestedSerials;
        if (targetSerials.length === 0) {
          const devsQ = await db.query(
            'SELECT serial_number FROM public.biometric_devices WHERE company_id = $1 AND is_active = TRUE',
            [compId]
          );
          targetSerials = (devsQ.rows || []).map(r => r.serial_number);
        }
        const now = Date.now();
        for (let idx = 0; idx < targetSerials.length; idx++) {
          const sn = targetSerials[idx];
          if (tpl.template_type === 'FACE') {
            await queueDeviceCommandAsync(sn, `C:${now + idx * 4}:DATA DELETE BIODATA Pin=${tpl.device_user_pin}\tType=9`, 'FACE_DELETE', db, compId);
            await queueDeviceCommandAsync(sn, `C:${now + idx * 4 + 1}:DATA DELETE BIODATA Pin=${tpl.device_user_pin}\tType=2`, 'FACE_DELETE', db, compId);
          } else {
            await queueDeviceCommandAsync(sn, `C:${now + idx * 4}:DATA DELETE FINGERTMP PIN=${tpl.device_user_pin}\tFID=${tpl.finger_id ?? 0}`, 'FP_DELETE_SINGLE', db, compId);
            await queueDeviceCommandAsync(sn, `C:${now + idx * 4 + 1}:DATA DELETE BIODATA Pin=${tpl.device_user_pin}\tType=1\tIndex=${tpl.finger_id ?? 0}`, 'BIO_DELETE_SINGLE', db, compId);
          }
          deviceCommandsQueued++;
        }
      }

      io.emit('biometric:templates_updated', { count: 0, companyId: tpl.company_id });
      res.json({
        success: true,
        message: deviceCommandsQueued > 0
          ? `تم حذف القالب من الخزنة وإرسال أمر مسحه إلى (${deviceCommandsQueued}) ماكينة بنجاح`
          : 'تم حذف القالب من الخزنة السحابية بنجاح',
        deviceCommandsQueued
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.8.2.1 حذف جماعي آمن لقوالب محددة من الخزنة السحابية
  app.post('/api/biometrics/templates/bulk-delete', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const { templateIds = [], alsoDeleteFromDevices = false } = parseReqBody(req);
      if (!Array.isArray(templateIds) || templateIds.length === 0) {
        return res.status(400).json({ success: false, error: 'يرجى تحديد قالب واحد على الأقل للحذف' });
      }
      const delQ = (!ctx.isSuperAdmin)
        ? await db.query('DELETE FROM public.biometric_templates WHERE id = ANY($1) AND company_id = $2 RETURNING *', [templateIds, ctx.companyId])
        : await db.query('DELETE FROM public.biometric_templates WHERE id = ANY($1) RETURNING *', [templateIds]);
      const deletedRows = delQ.rows || [];

      if (alsoDeleteFromDevices && deletedRows.length > 0) {
        const compId = deletedRows[0].company_id || ctx.companyId || 'comp_primary_default';
        const devsQ = await db.query('SELECT serial_number FROM public.biometric_devices WHERE company_id = $1 AND is_active = TRUE', [compId]);
        const targetSerials = (devsQ.rows || []).map(r => r.serial_number);
        const now = Date.now();
        let seq = 0;
        for (const tpl of deletedRows) {
          for (const sn of targetSerials) {
            if (tpl.template_type === 'FACE') {
              await queueDeviceCommandAsync(sn, `C:${now + seq++}:DATA DELETE BIODATA Pin=${tpl.device_user_pin}\tType=9`, 'FACE_DELETE', db, compId);
            } else {
              await queueDeviceCommandAsync(sn, `C:${now + seq++}:DATA DELETE FINGERTMP PIN=${tpl.device_user_pin}\tFID=${tpl.finger_id ?? 0}`, 'FP_DELETE_SINGLE', db, compId);
            }
          }
        }
      }

      io.emit('biometric:templates_updated', { count: 0, companyId: ctx.companyId });
      res.json({ success: true, deletedCount: deletedRows.length, message: `تم حذف (${deletedRows.length}) قالب من الخزنة السحابية بنجاح` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.8.3 إرسال وتوزيع قالب بيومتري محدد إلى جهاز فرع معين أو عدة أجهزة
  app.post('/api/biometrics/templates/:id/dispatch', async (req, res) => {
    try {
      const { id } = req.params;
      const { targetDeviceSerials } = parseReqBody(req);
      if (!Array.isArray(targetDeviceSerials) || targetDeviceSerials.length === 0) {
        return res.status(400).json({ success: false, error: 'يرجى تحديد جهاز أو فرع واحد على الأقل للترحيل' });
      }

      const tplQ = await db.query('SELECT * FROM public.biometric_templates WHERE id = $1', [id]);
      if (tplQ.rows?.length === 0) {
        return res.status(404).json({ success: false, error: 'القالب البيومتري غير موجود' });
      }
      const tpl = tplQ.rows[0];
      const pin = tpl.device_user_pin;

      let displayName = tpl.employee_name;
      if (!displayName && tpl.employee_id) {
        try {
          const state = await getSettingsFromStorage(STORAGE_KEY);
          const emp = (state?.employees || []).find(e => String(e.id) === String(tpl.employee_id));
          if (emp) displayName = emp.name;
        } catch {}
      }
      if (!displayName) displayName = `User ${pin}`;
      const cleanName = displayName.replace(/[\r\n\t]/g, ' ').trim().slice(0, 24);

      let dispatchedCount = 0;
      for (const targetSn of targetDeviceSerials) {
        const now = Date.now();
        const cmdUser = `C:${now}:DATA UPDATE USERINFO PIN=${pin}\tName=${cleanName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tVerify=0`;
        queueDeviceCommand(targetSn, cmdUser, 'USER_DISPATCH_SINGLE');

        if (tpl.template_type === 'FINGERPRINT') {
          const cmdFp = `C:${now + 1}:DATA UPDATE FINGERTMP PIN=${pin}\tFID=${tpl.finger_id}\tSize=${tpl.size || tpl.template_data.length}\tValid=1\tTMP=${tpl.template_data}`;
          queueDeviceCommand(targetSn, cmdFp, 'FP_DISPATCH_SINGLE');
        } else if (tpl.template_type === 'FACE') {
          const cmdFace = `C:${now + 1}:DATA UPDATE BIODATA Pin=${pin}\tNo=0\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=7\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`;
          queueDeviceCommand(targetSn, cmdFace, 'FACE_DISPATCH_SINGLE');
        }

        await db.query(
          `INSERT INTO public.biometric_device_users 
           (device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, is_active, sync_status, updated_at)
           VALUES ($1, $2, $3, $4, 0, 0, TRUE, 'DISPATCHED', CURRENT_TIMESTAMP)
           ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
             employee_id = EXCLUDED.employee_id,
             display_name = EXCLUDED.display_name,
             is_active = TRUE,
             updated_at = CURRENT_TIMESTAMP`,
          [targetSn, tpl.employee_id || null, String(pin), cleanName]
        );

        await db.query(
          `INSERT INTO public.biometric_dispatch_logs
           (employee_id, employee_name, device_user_pin, target_device_serial, included_biometrics, templates_count, status, dispatched_by)
           VALUES ($1, $2, $3, $4, TRUE, 1, 'QUEUED', 'ADMIN')`,
          [tpl.employee_id || null, cleanName, String(pin), targetSn]
        );

        dispatchedCount++;
      }

      res.json({
        success: true,
        message: `تم إرسال القالب البيومتري للموظف (${cleanName}) بنجاح إلى (${dispatchedCount}) جهاز/فرع`,
        dispatchedCount
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.8.4 إعادة تسجيل القالب البيومتري على ماكينة معينة (مثل ماكينة الإدارة)
  app.post('/api/biometrics/templates/:id/re-enroll', async (req, res) => {
    try {
      const { id } = req.params;
      const { targetDeviceSerial, fingerId } = parseReqBody(req);
      const tplQ = await db.query('SELECT * FROM public.biometric_templates WHERE id = $1', [id]);
      if (tplQ.rows?.length === 0) {
        return res.status(404).json({ success: false, error: 'القالب غير موجود' });
      }
      const tpl = tplQ.rows[0];
      const sn = targetDeviceSerial || tpl.source_device_sn;
      if (!sn) {
        return res.status(400).json({ success: false, error: 'يرجى تحديد الماكينة المستهدفة لإعادة التسجيل' });
      }

      // إلغاء أي أوامر سابقة معلقة أو عالقة لنفس الجهاز لضمان نقاء طابور التنفيذ
      await db.query(
        `UPDATE public.biometric_device_commands 
         SET status = 'CANCELLED', response_payload = 'تم التخطي لبدء أمر إعادة تسجيل جديد'
         WHERE device_serial = $1 AND status IN ('PENDING', 'SENT')`,
        [sn]
      );
      deviceCommandQueues.delete(sn);

      // إرسال المستخدم للماكينة أولاً للتأكد من وجوده في ذاكرتها
      const empQ = await db.query('SELECT * FROM public.employee_biometric_profiles WHERE employee_id = $1 OR device_user_pin = $2', [tpl.employee_id, tpl.device_user_pin]);
      const prof = empQ.rows?.[0];
      const displayName = tpl.employee_name || prof?.device_user_name || `User ${tpl.device_user_pin}`;
      const cleanName = transliterateArabicToEnglish(displayName) || (displayName || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 24);

      const now = Date.now();
      const fid = (fingerId !== undefined && fingerId !== null && fingerId !== '') ? Number(fingerId) : (tpl.finger_id ?? 0);

      // تسجيل في hqPendingEnrollments ليتم التقاط البصمة فور تسجيلها وحفظها بالخزنة السحابية
      hqPendingEnrollments.set(`${sn}_${tpl.device_user_pin}`, {
        employeeId: tpl.employee_id,
        employeeName: cleanName,
        fid,
        templateType: tpl.template_type,
        reEnroll: true,
        timestamp: Date.now()
      });

      // 1. التأكد من حفظ وتحديث المستخدم في ذاكرة الماكينة
      queueDeviceCommand(
        sn,
        `C:${now}:DATA UPDATE USERINFO PIN=${tpl.device_user_pin}\tName=${cleanName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tVerify=0`,
        'RE_ENROLL_USER'
      );

      if (tpl.template_type === 'FACE') {
        // حذف قالب الوجه السابق أولاً من ذاكرة الجهاز لتجنب رفض الماكينة
        queueDeviceCommand(sn, `C:${now + 1}:DATA DELETE BIODATA PIN=${tpl.device_user_pin}\tType=9`, 'DELETE_OLD_FACE');
        queueDeviceCommand(sn, `C:${now + 2}:DATA DELETE BIODATA PIN=${tpl.device_user_pin}\tType=2`, 'DELETE_OLD_FACE');
        // إرسال أمر تفعيل كاميرا الوجه
        queueDeviceCommand(sn, `C:${now + 3}:ENROLL_BIO PIN=${tpl.device_user_pin} TYPE=9 RETRY=3 OVERWRITE=1`, 'RE_ENROLL_FACE');
      } else {
        // حذف بصمة الإصبع الحالية من ذاكرة الماكينة لمنع خطأ Return=2 (بصمة مسجلة مسبقاً)
        queueDeviceCommand(sn, `C:${now + 1}:DATA DELETE FINGERTMP PIN=${tpl.device_user_pin}\tFID=${fid}`, 'DELETE_OLD_FP');
        queueDeviceCommand(sn, `C:${now + 2}:DATA DELETE BIODATA PIN=${tpl.device_user_pin}\tIndex=${fid}`, 'DELETE_OLD_BIO');
        // أمر فتح الحساس بصيغة ZKTeco Push SDK المعتمدة (مسافات بين المعاملات)
        queueDeviceCommand(sn, `C:${now + 3}:ENROLL_FP PIN=${tpl.device_user_pin} FID=${fid} RETRY=3 OVERWRITE=1`, 'RE_ENROLL_FP');
      }

      // بث حدث إعادة التسجيل عبر Socket.io
      io.emit('biometric:re_enroll_started', {
        serialNumber: sn,
        pin: tpl.device_user_pin,
        employeeName: cleanName,
        fingerId: fid,
        templateType: tpl.template_type
      });

      res.json({
        success: true,
        message: `تم بنجاح إرسال أمر فتح الحساس لإعادة تسجيل البصمة على الماكينة (${sn}) للموظف (${cleanName}). يرجى وضع الإصبع على الحساس 3 مرات للتسجيل.`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.8.5 مزامنة وتحديث شامل للخزنة السحابية (إصبع + وجه + مستخدمين) من كافة الأجهزة المتصلة
  app.post('/api/biometrics/sync-vault', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const devsQ = (!ctx.isSuperAdmin || req.query.filter_by_company === 'true')
        ? await db.query('SELECT serial_number, company_id FROM public.biometric_devices WHERE is_active = TRUE AND company_id = $1', [ctx.companyId])
        : await db.query('SELECT serial_number, company_id FROM public.biometric_devices WHERE is_active = TRUE');
      const devs = devsQ.rows || [];
      const now = Date.now();

      for (let idx = 0; idx < devs.length; idx++) {
        const sn = devs[idx].serial_number;
        const cId = devs[idx].company_id || ctx.companyId || 'comp_primary_default';
        deviceSyncStampRequests.set(sn, true);
        await queueDeviceCommandAsync(sn, `C:${now + (idx * 10)}:CHECK`, 'SYNC_CHECK', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (idx * 10) + 1}:DATA QUERY USERINFO`, 'QUERY_USER', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (idx * 10) + 2}:DATA QUERY FINGERTMP`, 'QUERY_FP', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (idx * 10) + 3}:DATA QUERY BIODATA Type=1`, 'QUERY_BIO', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (idx * 10) + 4}:DATA QUERY BIODATA Type=9`, 'QUERY_FACE', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (idx * 10) + 5}:DATA QUERY BIODATA Type=2`, 'QUERY_FACE_OLD', db, cId);
      }

      const countQ = (!ctx.isSuperAdmin)
        ? await db.query('SELECT COUNT(*) FROM public.biometric_templates WHERE company_id = $1', [ctx.companyId])
        : await db.query('SELECT COUNT(*) FROM public.biometric_templates');
      const totalCount = parseInt(countQ.rows?.[0]?.count || '0', 10);

      res.json({
        success: true,
        message: `تم إرسال أوامر تحديث ومزامنة قوالب الإصبع والوجه لكافة الأجهزة (${devs.length} جهاز). جاري سحب وتحديث القوالب لحظياً...`,
        totalVaultedTemplates: totalCount
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1.9 سجلات عمليات الترحيل بين الفروع
  app.get('/api/biometrics/dispatch-logs', async (req, res) => {
    try {
      const limit = parseInt(req.query.limit || '50', 10);
      const q = await db.query('SELECT * FROM public.biometric_dispatch_logs ORDER BY created_at DESC LIMIT $1', [limit]);
      res.json({ success: true, logs: q.rows || [] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. تحديث بيانات الجهاز (ربطه بفرع أو تعديل اسمه أو مؤسسته)
  app.put('/api/biometrics/devices/:serialNumber', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { deviceName, branchId, branchName, companyId } = req.body;

      let targetCompId = null;
      let targetCompCode = null;
      if (companyId) {
        const compRes = await db.query('SELECT id, company_code FROM public.system_companies WHERE id = $1 OR company_code = $1 LIMIT 1', [companyId]);
        if (compRes.rows.length > 0) {
          targetCompId = compRes.rows[0].id;
          targetCompCode = compRes.rows[0].company_code;
        }
      }

      const q = await db.query(
        `UPDATE public.biometric_devices 
         SET device_name = COALESCE($1, device_name), 
             branch_id = COALESCE($2, branch_id), 
             branch_name = COALESCE($3, branch_name), 
             company_id = COALESCE($4, company_id),
             company_code = COALESCE($5, company_code),
             updated_at = CURRENT_TIMESTAMP
         WHERE serial_number = $6 RETURNING *`,
        [deviceName, branchId, branchName, targetCompId, targetCompCode, serialNumber]
      );
      res.json({ success: true, device: q.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2.1 تخصيص جهاز بصمة لمؤسسة معينة (Multi-Tenant Device Assignment)
  app.put('/api/biometrics/devices/:serialNumber/assign-company', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { companyId } = req.body;
      if (!companyId) {
        return res.status(400).json({ success: false, error: 'معرف المؤسسة (companyId) مطلوب' });
      }

      const compRes = await db.query('SELECT id, company_name, company_code FROM public.system_companies WHERE id = $1 OR company_code = $1 LIMIT 1', [companyId]);
      if (compRes.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'المؤسسة غير موجودة بالنظام' });
      }

      const actualComp = compRes.rows[0];
      const q = await db.query(
        `UPDATE public.biometric_devices 
         SET company_id = $1, company_code = $2, updated_at = CURRENT_TIMESTAMP 
         WHERE serial_number = $3 RETURNING *`,
        [actualComp.id, actualComp.company_code, serialNumber]
      );

      if (q.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'جهاز البصمة غير مسجل بالنظام' });
      }

      console.log(`[Biometric Multi-Tenant] 🔄 تم نقل وتخصيص الجهاز (${serialNumber}) إلى المؤسسة: ${actualComp.company_name} (${actualComp.company_code})`);
      res.json({ success: true, message: `تم تخصيص الجهاز للمؤسسة (${actualComp.company_name}) بنجاح`, device: q.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. حذف جهاز من النظام
  app.delete('/api/biometrics/devices/:serialNumber', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      await db.query('DELETE FROM public.biometric_devices WHERE serial_number = $1', [serialNumber]);
      res.json({ success: true, message: 'Device removed' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. جلب سجلات البصمات الحية الأخيرة (Scoped by Tenant)
  app.get('/api/biometrics/logs', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const limit = parseInt(req.query.limit || '100', 10);
      let query = `
        SELECT 
           p.*,
           c.company_name,
           c.company_code,
           TO_CHAR(p.punch_time, 'YYYY-MM-DD') as punch_date,
           TO_CHAR(p.punch_time, 'HH24:MI:SS') as punch_time_str,
           TO_CHAR(p.punch_time, 'YYYY-MM-DD HH24:MI:SS') as punch_time_formatted
         FROM public.biometric_raw_punches p
         LEFT JOIN public.system_companies c ON p.company_id = c.id
      `;
      const params = [];
      if (!ctx.isSuperAdmin || req.query.filter_by_company === 'true') {
        query += ' WHERE p.company_id = $1';
        params.push(ctx.companyId);
        query += ' ORDER BY p.punch_time DESC LIMIT $2';
        params.push(limit);
      } else {
        query += ' ORDER BY p.punch_time DESC LIMIT $1';
        params.push(limit);
      }
      const q = await db.query(query, params);
      res.json({ success: true, logs: q.rows || [] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4.1 استخراج وفحص ذاكرة أجهزة البصمة حياً وتصدير السجلات المدمجة الشاملة للفترة المحددة
  app.post('/api/biometrics/extract-and-export-punches', async (req, res) => {
    try {
      const body = parseReqBody(req);
      const deviceSerial = (body.deviceSerial || 'ALL').trim();
      const startDate = (body.startDate || '').trim() || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
      const endDate = (body.endDate || '').trim() || new Date().toISOString().slice(0, 10);
      const branchId = (body.branchId || 'ALL').trim();
      const employeeId = (body.employeeId || 'ALL').trim();
      const punchType = (body.punchType || 'ALL').trim();
      const enableLiveMemoryScan = body.enableLiveMemoryScan !== false;
      const waitForDeviceSync = body.waitForDeviceSync !== false;
      const detectAnomalies = body.detectAnomalies !== false;

      const nowMs = Date.now();
      const devicesQ = await db.query('SELECT * FROM public.biometric_devices');
      const allDevices = devicesQ.rows || [];

      let targetDevices = [];
      if (deviceSerial !== 'ALL') {
        targetDevices = allDevices.filter(d => String(d.serial_number) === String(deviceSerial));
      } else if (branchId !== 'ALL') {
        targetDevices = allDevices.filter(d => String(d.branch_id) === String(branchId));
        if (targetDevices.length === 0) targetDevices = allDevices;
      } else {
        targetDevices = allDevices;
      }

      let contactedDevices = [];
      let memoryScanTriggered = false;

      // 🛰️ المرحلة 1: إرسال أمر فحص ذاكرة الماكينات المستهدفة حياً عبر ADMS Push Protocol
      if (enableLiveMemoryScan && targetDevices.length > 0) {
        for (const dev of targetDevices) {
          const sn = dev.serial_number;
          const lastHb = dev.last_heartbeat ? new Date(dev.last_heartbeat).getTime() : 0;
          const isOnline = (nowMs - lastHb) < 180000; // متصل خلال آخر 3 دقائق

          // 1. أمر استخراج سجلات الحركات من الذاكرة الفلاشية عبر بروتوكول ZKTeco ADMS
          queueDeviceCommand(sn, 'DATA QUERY ATTLOG', 'QUERY_ATTLOG');
          
          // 2. أمر فحص وتحديث مخزن الحركات وإجباره على التزامن اللحظي
          queueDeviceCommand(sn, 'CHECK', 'DEVICE_CHECK');
          deviceSyncStampRequests.set(sn, true);

          // 3. فحص الاتصال المباشر عبر TCP 4370 إذا كان هناك IP متاح
          if (dev.ip_address) {
            probeZkDirectTcp(dev.ip_address, 4370, 800)
              .then(tcpRes => {
                if (tcpRes.accessible) console.log(`[ZK TCP Direct] ⚡ الجهاز ${sn} متاح للاتصال المباشر على ${dev.ip_address}:4370`);
              })
              .catch(() => {});
          }

          contactedDevices.push({
            serialNumber: sn,
            name: dev.device_name || sn,
            branchId: dev.branch_id,
            branchName: dev.branch_name,
            status: isOnline ? 'ONLINE' : 'OFFLINE',
            isOnline,
            commandQueued: true
          });
          memoryScanTriggered = true;
        }

        // بث لحظي عبر Socket.io لشاشات المتابعة
        io.emit('biometric:memory_scan_initiated', {
          devices: contactedDevices,
          startDate,
          endDate,
          timestamp: new Date().toISOString()
        });

        // إذا كان هناك أجهزة متصلة، انتظار وجيز (2.5 ثانية) لاستيعاب أي حركات واردة فورا من الماكينات
        const hasOnlineDev = contactedDevices.some(d => d.isOnline);
        if (waitForDeviceSync && hasOnlineDev) {
          await new Promise(r => setTimeout(r, 2500));
        }
      }

      // 📥 المرحلة 2: استعلام قاعدة البيانات لاستخراج كافة البصمات للفترة المحددة
      const startTs = `${startDate} 00:00:00`;
      const endTs = `${endDate} 23:59:59`;

      let sql = `
        SELECT 
          p.id,
          p.device_serial,
          p.device_user_pin,
          p.punch_time,
          TO_CHAR(p.punch_time, 'YYYY-MM-DD') as punch_date,
          TO_CHAR(p.punch_time, 'HH24:MI:SS') as punch_time_str,
          TO_CHAR(p.punch_time, 'YYYY-MM-DD HH24:MI:SS') as punch_time_formatted,
          p.verify_type,
          p.raw_punch_state,
          p.employee_id,
          p.employee_name,
          p.branch_id,
          p.action_type,
          p.process_status,
          p.process_notes,
          d.device_name,
          d.branch_name as dev_branch_name
        FROM public.biometric_raw_punches p
        LEFT JOIN public.biometric_devices d ON d.serial_number = p.device_serial
        WHERE p.punch_time >= $1::timestamptz 
          AND p.punch_time <= $2::timestamptz
      `;
      const params = [startTs, endTs];
      let pIdx = 3;

      if (deviceSerial !== 'ALL') {
        sql += ` AND p.device_serial = $${pIdx}`;
        params.push(deviceSerial);
        pIdx++;
      }

      if (branchId !== 'ALL') {
        sql += ` AND (p.branch_id = $${pIdx} OR d.branch_id = $${pIdx})`;
        params.push(branchId);
        pIdx++;
      }

      if (employeeId !== 'ALL') {
        const empPinsSet = new Set();
        try {
          const pinRes = await Promise.all([
            db.query('SELECT device_user_pin FROM public.employee_biometric_profiles WHERE employee_id = $1', [employeeId]),
            db.query('SELECT device_user_pin FROM public.employee_branch_pins WHERE employee_id = $1', [employeeId]),
            db.query('SELECT old_pin, new_pin FROM public.biometric_pin_history WHERE employee_id = $1', [employeeId]),
            db.query('SELECT device_user_pin FROM public.biometric_device_users WHERE employee_id = $1', [employeeId])
          ]);
          pinRes[0].rows?.forEach(r => empPinsSet.add(String(r.device_user_pin).trim()));
          pinRes[1].rows?.forEach(r => empPinsSet.add(String(r.device_user_pin).trim()));
          pinRes[2].rows?.forEach(r => {
            if (r.old_pin) empPinsSet.add(String(r.old_pin).trim());
            if (r.new_pin) empPinsSet.add(String(r.new_pin).trim());
          });
          pinRes[3].rows?.forEach(r => empPinsSet.add(String(r.device_user_pin).trim()));
        } catch (pinErr) {
          console.warn('[Punches Query Pin Resolution Warn]:', pinErr.message);
        }

        try {
          const stateSnap = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
          const emps = Array.isArray(stateSnap?.employees) ? stateSnap.employees : [];
          const curEmp = emps.find(e => String(e.id) === String(employeeId));
          if (curEmp?.code) empPinsSet.add(String(curEmp.code).trim());
          if (curEmp?.biometricPin) empPinsSet.add(String(curEmp.biometricPin).trim());
        } catch (_) {}

        const resolvedPins = [...empPinsSet].filter(Boolean);
        if (resolvedPins.length > 0) {
          sql += ` AND (p.employee_id = $${pIdx} OR p.device_user_pin = ANY($${pIdx + 1}))`;
          params.push(employeeId, resolvedPins);
          pIdx += 2;
        } else {
          sql += ` AND p.employee_id = $${pIdx}`;
          params.push(employeeId);
          pIdx++;
        }
      }

      if (punchType !== 'ALL') {
        if (punchType === 'check_in') {
          sql += ` AND (p.action_type = 'check_in' OR p.action_type = 'shift_start' OR (p.action_type IS NULL AND p.raw_punch_state = 0))`;
        } else if (punchType === 'check_out') {
          sql += ` AND (p.action_type = 'check_out' OR p.action_type = 'shift_end' OR (p.action_type IS NULL AND p.raw_punch_state = 1))`;
        }
      }

      sql += ` ORDER BY p.punch_time ASC`;

      const rawPunchesRes = await db.query(sql, params);
      const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      const branches = Array.isArray(state?.branches) ? state.branches : [];
      const empMap = new Map(employees.map(e => [String(e.id), e]));
      const branchMap = new Map(branches.map(b => [String(b.id), b]));

      let punches = (rawPunchesRes.rows || []).map(r => {
        let emp = r.employee_id ? empMap.get(String(r.employee_id)) : null;
        if (!emp && employeeId !== 'ALL') {
          emp = empMap.get(String(employeeId));
        }
        if (!emp && r.device_user_pin) {
          emp = employees.find(e => String(e.code) === String(r.device_user_pin) || String(e.biometricPin) === String(r.device_user_pin));
        }
        const b = (r.branch_id ? branchMap.get(String(r.branch_id)) : null) || (emp?.branchId ? branchMap.get(String(emp.branchId)) : null);
        return {
          ...r,
          employee_id: r.employee_id || emp?.id || null,
          employee_name: r.employee_name || emp?.name || 'موظف غير معرف',
          employee_code: emp?.code || r.device_user_pin || '',
          job_title: emp?.jobTitle || '',
          branch_name: b?.name || r.dev_branch_name || (r.branch_id ? `فرع (${r.branch_id})` : 'الإدارة العامة')
        };
      });

      // 🔄 دمج أي حركات حضور وانصراف مسجلة عبر كشك الحضور الإلكتروني في state.shifts
      try {
        const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
        const stateShifts = Array.isArray(state?.shifts) ? state.shifts : [];
        const existingKeys = new Set(punches.map(p => {
          const t = p.punch_time ? new Date(p.punch_time).toISOString().slice(0, 16) : '';
          return `${p.employee_id || p.device_user_pin}_${t}`;
        }));

        stateShifts.forEach(s => {
          if (!s || !s.date || s.date < startDate || s.date > endDate) return;
          if (employeeId !== 'ALL' && String(s.employeeId) !== String(employeeId)) return;
          if (branchId !== 'ALL' && String(s.branchId) !== String(branchId)) return;

          if (s.timeIn && (punchType === 'ALL' || punchType === 'check_in')) {
            const timeClean = s.timeIn.slice(0, 5);
            const key = `${s.employeeId}_${s.date}T${timeClean}`;
            if (!existingKeys.has(key)) {
              punches.push({
                id: `shift_in_${s.id || key}`,
                device_serial: 'WEB_KIOSK',
                device_name: 'كشك البصمة الإلكتروني',
                device_user_pin: s.employeeCode || s.employeeId,
                punch_time: `${s.date}T${timeClean}:00`,
                punch_date: s.date,
                punch_time_str: `${timeClean}:00`,
                punch_time_formatted: `${s.date} ${timeClean}:00`,
                verify_type: 'FACE_KIOSK',
                raw_punch_state: 0,
                employee_id: s.employeeId,
                employee_name: s.employeeName,
                branch_id: s.branchId,
                branch_name: s.branchName,
                action_type: 'check_in',
                process_status: 'PROCESSED',
                process_notes: 'حضور مسجل عبر كشك البصمة الإلكتروني'
              });
              existingKeys.add(key);
            }
          }

          if (s.timeOut && s.timeOut !== '—' && s.timeOut !== '' && (punchType === 'ALL' || punchType === 'check_out')) {
            const timeClean = s.timeOut.slice(0, 5);
            const key = `${s.employeeId}_${s.date}T${timeClean}`;
            if (!existingKeys.has(key)) {
              punches.push({
                id: `shift_out_${s.id || key}`,
                device_serial: 'WEB_KIOSK',
                device_name: 'كشك البصمة الإلكتروني',
                device_user_pin: s.employeeCode || s.employeeId,
                punch_time: `${s.date}T${timeClean}:00`,
                verify_type: 'FACE_KIOSK',
                raw_punch_state: 1,
                employee_id: s.employeeId,
                employee_name: s.employeeName,
                branch_id: s.branchId,
                branch_name: s.branchName,
                action_type: 'check_out',
                process_status: 'PROCESSED',
                process_notes: 'انصراف مسجل عبر كشك البصمة الإلكتروني'
              });
              existingKeys.add(key);
            }
          }
        });

        punches.sort((a, b) => new Date(a.punch_time).getTime() - new Date(b.punch_time).getTime());
      } catch (mergeErr) {
        console.warn('[Export Punches Merge Shifts Warn]:', mergeErr.message);
      }

      // 🛡️ المرحلة 3: كشف الحركات الشاذة والتنقل المستحيل (Anomaly & Impossible Travel AI)
      let anomaliesCount = 0;
      if (detectAnomalies) {
        const lastPunchByEmp = new Map();
        punches = punches.map(p => {
          const empId = p.employee_id || p.device_user_pin;
          const pEpoch = new Date(p.punch_time).getTime();
          const bId = p.branch_id;
          const last = lastPunchByEmp.get(empId);

          let isAnomaly = false;
          let anomalyReason = '';

          if (last && bId && last.branchId && String(bId) !== String(last.branchId)) {
            const diffMins = Math.abs(pEpoch - last.epoch) / 60000;
            if (diffMins < 20) {
              isAnomaly = true;
              anomalyReason = `⚠️ اشتباه انتقال مستحيل بين فرعين (${Math.round(diffMins)} دقيقة فقط بين ${last.branchName || last.branchId} و ${p.branch_name || bId})`;
              anomaliesCount++;
            }
          }

          lastPunchByEmp.set(empId, { epoch: pEpoch, branchId: bId, branchName: p.branch_name });

          return {
            ...p,
            is_anomaly: isAnomaly,
            anomaly_reason: anomalyReason
          };
        });
      }

      res.json({
        success: true,
        punches,
        totalCount: punches.length,
        anomaliesCount,
        memoryScanTriggered,
        contactedDevices,
        syncReport: {
          devicesTargeted: targetDevices.length,
          onlineDevicesCount: contactedDevices.filter(d => d.isOnline).length,
          startDate,
          endDate
        }
      });
    } catch (err) {
      console.error('[Extract & Export Punches Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 🌙 مهمة الأرشفة والفحص التلقائي الليلي لذاكرة ماكينات البصمة (Nightly Memory Snapshot Auto-Archive)
  let lastNightlyArchiveDate = '';
  const nightlyArchiveInterval = setInterval(async () => {
    try {
      const egyptDate = getEgyptDate();
      const egyptTime = getEgyptTime();
      if (egyptTime.startsWith('03:') && lastNightlyArchiveDate !== egyptDate) {
        lastNightlyArchiveDate = egyptDate;
        const devs = await db.query('SELECT serial_number FROM public.biometric_devices WHERE status = $1', ['ONLINE']);
        if (devs.rows && devs.rows.length > 0) {
          const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
          for (const d of devs.rows) {
            queueDeviceCommand(d.serial_number, `DATA QUERY ATTLOG StartTime=${yesterday} 00:00:00\tEndTime=${egyptDate} 23:59:59`, 'NIGHTLY_ARCHIVE');
            queueDeviceCommand(d.serial_number, 'CHECK', 'DEVICE_CHECK');
          }
          console.log(`[Biometric Manager] 🌙 [Nightly Archive] تم إرسال أمر فحص وسحب الذاكرة التلقائي لعدد ${devs.rows.length} جهاز بصمة بنجاح.`);
        }
      }
    } catch (archiveErr) {
      console.warn('[Biometric Nightly Archive Warn]:', archiveErr.message);
    }
  }, 60000);
  if (typeof nightlyArchiveInterval?.unref === 'function') nightlyArchiveInterval.unref();

  // 5. ربط أو تحديث رقم PIN الموظف على الماكينة (وخدمة طلبات تعديل بصمة جهاز البصمة)
  const handleMapPin = async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const { employeeId, pin, notes, branchId, employeeName, updateRawPunches, companyId } = req.body;
      const compId = companyId || ctx.companyId || 'comp_primary_default';

      if (!employeeId || !pin) {
        return res.status(400).json({ success: false, error: 'employeeId and pin are required' });
      }

      const cleanEmpId = String(employeeId);
      const cleanPin = String(pin).trim();
      const id = `map_${compId}_${cleanEmpId}_${Date.now()}`;

      // 1. تحديث الملف البيومتري المركزي للموظف في نطاق المؤسسة
      const q = await db.query(
        `INSERT INTO public.employee_biometric_profiles (id, company_id, employee_id, device_user_pin, notes, updated_at)
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
         ON CONFLICT (company_id, employee_id) DO UPDATE SET
           device_user_pin = EXCLUDED.device_user_pin,
           notes = EXCLUDED.notes,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [id, compId, cleanEmpId, cleanPin, notes || 'تم الربط عبر طلب تعديل بصمة جهاز البصمة']
      );

      // 2. تحديث جدول PIN الفروع إن وُجد
      if (branchId) {
        try {
          await db.query(
            `INSERT INTO public.employee_branch_pins (employee_id, branch_id, device_user_pin, company_id, updated_at)
             VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
             ON CONFLICT (company_id, employee_id, branch_id) DO UPDATE SET
               device_user_pin = EXCLUDED.device_user_pin,
               updated_at = CURRENT_TIMESTAMP`,
            [cleanEmpId, String(branchId), cleanPin, compId]
          );
        } catch (uErr) {
          console.warn('⚠️ [Biometric Branch Pin Upsert Warn]:', uErr.message); // intentional: safe pin update
        }
      }

      // 3. تسوية حركات البصمة الخام غير المعرفة السابقة لهذا الـ PIN في هذه المؤسسة حصراً
      if (updateRawPunches !== false) {
        try {
          await db.query(
            `UPDATE public.biometric_raw_punches 
             SET employee_id = $1, 
                 employee_name = COALESCE($2, employee_name),
                 process_status = 'PROCESSED',
                 process_notes = 'تمت التسوية بأثر رجعي عبر اعتماد تعديل بصمة جهاز البصمة'
             WHERE device_user_pin = $3 AND company_id = $4 AND (process_status = 'UNMAPPED' OR employee_id IS NULL)`,
            [cleanEmpId, employeeName || null, cleanPin, compId]
          );
        } catch (pErr) {
          console.warn('⚠️ [Biometric Raw Punch Remap Warn]:', pErr.message); // intentional: safe punch remap
        }
      }

      res.json({ success: true, profile: q.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  };

  app.post('/api/biometrics/map-pin', handleMapPin);
  app.post('/api/biometric/map-device-pin', handleMapPin);
  app.post('/api/biometrics/map-device-pin', handleMapPin);

  // 5.1 تعديل وتصحيح نوع حركة البصمة الخام (حضور / انصراف)
  app.post('/api/biometrics/correct-punch-action', async (req, res) => {
    try {
      const { punchId, actionType, processNotes } = req.body;
      if (!punchId || !actionType) {
        return res.status(400).json({ success: false, error: 'يجب تحديد رقم البصمة punchId ونوع الحركة actionType' });
      }
      const q = await db.query(
        `UPDATE public.biometric_raw_punches
         SET action_type = $1::text,
             raw_punch_state = CASE WHEN $1::text = 'check_out' THEN 1 ELSE 0 END,
             process_notes = COALESCE($2::text, process_notes)
         WHERE id = $3
         RETURNING *`,
        [actionType, processNotes || 'تم تصحيح نوع الحركة يدوياً من لوحة التحكم', punchId]
      );
      if (!q.rows || q.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'لم يتم العثور على سجل البصمة المحدد' });
      }
      res.json({ success: true, punch: q.rows[0] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. قائمة ملفات البصمات الحالية (Scoped by Tenant)
  app.get('/api/biometrics/profiles', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      let query = 'SELECT * FROM public.employee_biometric_profiles';
      const params = [];
      if (!ctx.isSuperAdmin || req.query.filter_by_company === 'true') {
        query += ' WHERE company_id = $1';
        params.push(ctx.companyId);
      }
      query += ' ORDER BY created_at DESC';

      const q = await db.query(query, params);
      res.json({ success: true, profiles: q.rows || [] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 7. محاكي فحص البصمة اللحظية (Simulator Endpoint for Instant Testing)
  app.post('/api/biometrics/simulate-punch', async (req, res) => {
    try {
      const { serialNumber, pin, actionType, verifyType } = req.body;
      const sn = serialNumber || 'EUF7242701836';
      const userPin = pin || '107';
      const nowStr = getEgyptDateTime();

      // صياغة سطر ATTLOG قياسي
      const simulatedAttlog = `${userPin}\t${nowStr}\t${actionType === 'check_out' ? 1 : 0}\t${verifyType === 'FACE' ? 15 : 1}\t0\t0`;

      // إرساله لمعالج الـ cdata كأنه قادم من ماكينة البصمة الفعلية
      const fakeReq = {
        query: { SN: sn, table: 'ATTLOG' },
        headers: { 'x-forwarded-for': '127.0.0.1' },
        body: simulatedAttlog
      };

      let fakeResponseText = '';
      const fakeRes = {
        status: () => fakeRes,
        send: (msg) => { fakeResponseText = msg; return fakeRes; }
      };

      await handleAdmsPostCData(fakeReq, fakeRes);

      res.json({
        success: true,
        message: 'Simulated punch executed successfully',
        simulatedAttlog,
        admsResponse: fakeResponseText
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8. أمر مزامنة توقيت الجهاز (Sync Time Command)
  app.post('/api/biometrics/sync-time/:serialNumber', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const nowEgypt = getEgyptDateTime();
      queueTimeSyncCommand(serialNumber, nowEgypt, activeBiometricTimeZoneOffset);
      res.json({
        success: true,
        message: `تم إرسال أمر مزامنة التوقيت للجهاز (${serialNumber}) بنجاح`,
        targetTime: nowEgypt,
        timeZoneOffset: activeBiometricTimeZoneOffset
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8.1 استعلام مستخدمي الأجهزة عبر كافة الأجهزة المربوطة (معزول بالمؤسسة)
  app.get('/api/biometrics/device-users', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      try {
        await db.query(`DELETE FROM public.biometric_device_users WHERE device_user_pin LIKE '%:%' OR device_user_pin LIKE '%-%' OR device_user_pin !~ '^\\d+$'`);
      } catch (_) { /* intentional: safe historical pin cleanup */ }

      const params = [];
      let compFilter = '';
      if (!ctx.isSuperAdmin || req.query.filter_by_company === 'true') {
        params.push(ctx.companyId);
        compFilter = ` AND COALESCE(u.company_id, 'comp_primary_default') = $1`;
      }

      const q = await db.query(
        `SELECT u.*, 
                d.device_name, 
                d.branch_name as dev_branch_name, 
                d.branch_id as dev_branch_id,
                COUNT(DISTINCT t.id)::int as templates_count,
                COUNT(DISTINCT CASE WHEN t.template_type = 'FINGERPRINT' THEN t.id END)::int as fp_count,
                COUNT(DISTINCT CASE WHEN t.template_type = 'FACE' THEN t.id END)::int as face_count
         FROM public.biometric_device_users u
         LEFT JOIN public.biometric_devices d ON d.serial_number = u.device_serial
         LEFT JOIN public.biometric_templates t ON t.device_user_pin = u.device_user_pin AND t.company_id = COALESCE(u.company_id, 'comp_primary_default')
         WHERE (u.sync_status IS NULL OR u.sync_status != 'DELETED')
           AND u.device_user_pin !~ '[:\\-]'
           AND u.device_user_pin ~ '^\\d+$'
           ${compFilter}
         GROUP BY u.id, d.device_name, d.branch_name, d.branch_id
         ORDER BY CAST(NULLIF(regexp_replace(u.device_user_pin, '\\D', '', 'g'), '') AS INTEGER) ASC NULLS LAST, u.id ASC`,
        params
      );
      res.json({ success: true, users: q.rows || [] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 9. مستكشف مستخدمي الجهاز الفعليين المسجلين في ذاكرة الماكينة (بدون حقن وهمي)
  app.get('/api/biometrics/devices/:serialNumber/users', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const ctx = getBiometricTenantContext(req);
      const devCompId = (await getCompanyIdFromDevice(serialNumber, db)) || ctx.companyId || 'comp_primary_default';
      const compCtx = await resolveCompanyContext(devCompId, db);

      // تنظيف تلقائي استباقي لأي مستخدمين وهميين ناتجين عن طوابع زمنية OPLOG السابقة
      try {
        await db.query(`DELETE FROM public.biometric_device_users WHERE device_user_pin LIKE '%:%' OR device_user_pin LIKE '%-%' OR device_user_pin !~ '^\\d+$'`);
      } catch (cleanErr) { /* intentional: safe historical pin cleanup */ }

      const usersQ = await db.query(
        `SELECT u.*, 
                p.employee_id as profile_emp_id,
                COUNT(DISTINCT t.id)::int as templates_count,
                COUNT(DISTINCT CASE WHEN t.template_type = 'FINGERPRINT' THEN t.id END)::int as fp_count,
                COUNT(DISTINCT CASE WHEN t.template_type = 'FACE' THEN t.id END)::int as face_count
         FROM public.biometric_device_users u
         LEFT JOIN public.employee_biometric_profiles p ON p.device_user_pin = u.device_user_pin AND p.company_id = $2
         LEFT JOIN public.biometric_templates t ON t.device_user_pin = u.device_user_pin AND t.company_id = $2
         WHERE u.device_serial = $1 AND (u.sync_status IS NULL OR u.sync_status != 'DELETED')
         GROUP BY u.id, p.employee_id
         ORDER BY CAST(NULLIF(regexp_replace(u.device_user_pin, '\\D', '', 'g'), '') AS INTEGER) ASC NULLS LAST, u.id ASC`,
        [serialNumber, compCtx.companyId]
      );

      const state = await getSettingsFromStorage(compCtx.storageKey).catch(() => getSettingsFromStorage(STORAGE_KEY));
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      const empMap = new Map(employees.map(e => [String(e.id), e]));

      const enriched = (usersQ.rows || []).map(u => {
        const empId = u.employee_id || u.profile_emp_id;
        const emp = empMap.get(String(empId));
        return {
          ...u,
          employeeName: emp?.name || u.display_name,
          employeeCode: emp?.code || u.device_user_pin,
          employeeJob: emp?.jobTitle || emp?.role || '',
          employeePhone: emp?.phone || '',
          employeeBranch: emp?.branchName || '',
          templatesCount: parseInt(u.templates_count || '0', 10),
          fpCount: parseInt(u.fp_count || '0', 10),
          faceCount: parseInt(u.face_count || '0', 10)
        };
      });

      res.json({ success: true, users: enriched });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 10. إرسال أمر فحص وسحب مستخدمي الجهاز وقوالب الإصبع والوجه مع مطابقة اللقطة لإزالة المحذوفين فيزيائياً
  app.post('/api/biometrics/devices/:serialNumber/users/sync', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const compId = (await getCompanyIdFromDevice(serialNumber, db)) || getBiometricTenantContext(req).companyId || 'comp_primary_default';
      const now = Date.now();

      // تسجيل طلب المزامنة الكاملة (OpStamp=0) وجلسة مطابقة المحذوفين
      deviceSyncStampRequests.set(serialNumber, true);
      const prevSnap = pendingFullUserSyncSnapshots.get(serialNumber);
      if (prevSnap?.timer) clearTimeout(prevSnap.timer);
      pendingFullUserSyncSnapshots.set(serialNumber, {
        startedAt: now,
        receivedPins: new Set(),
        deviceAckZero: false,
        timer: null,
        companyId: compId
      });

      // أوامر ZKTeco Push ADMS القياسية للاستعلام الشامل عن المستخدمين والقوالب
      await queueDeviceCommandAsync(serialNumber, `C:${now}:DATA QUERY USERINFO`, 'QUERY_USER', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 1}:DATA QUERY USER`, 'QUERY_USER', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 2}:CHECK`, 'CHECK_DEVICE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 3}:DATA QUERY FINGERTMP`, 'QUERY_FP', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 4}:DATA QUERY BIODATA Type=1`, 'QUERY_BIO', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 5}:DATA QUERY BIODATA Type=9`, 'QUERY_FACE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 6}:DATA QUERY BIODATA Type=2`, 'QUERY_FACE_OLD', db, compId);

      res.json({ 
        success: true, 
        message: 'تم إرسال أوامر فحص ذاكرة الماكينة وسحب المستخدمين وقوالب الإصبع والوجه ومطابقة المحذوفين بنجاح' 
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 11. تحديث أو ترحيل مستخدم على جهاز البصمة مع إعادة ربط البصمات الحيوية عتادياً
  app.post('/api/biometrics/devices/:serialNumber/users/update', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { 
        pin, 
        originalPin, 
        name, 
        privilege = 0, 
        verifyMode = 0, 
        password = '', 
        card = '', 
        cardNumber = '', 
        employeeId, 
        nameMode = 'english',
        replicateAllDevices = false 
      } = parseReqBody(req);
      if (!pin) return res.status(400).json({ success: false, error: 'رقم الـ PIN مطلوب' });

      const finalCard = card || cardNumber || '';
      const cleanNewPin = String(pin).trim();
      const cleanOriginalPin = (originalPin !== undefined && originalPin !== null && String(originalPin).trim() !== '')
        ? String(originalPin).trim()
        : cleanNewPin;
      const isPinMigrating = cleanOriginalPin && cleanOriginalPin !== cleanNewPin;

      const rawCleanName = (name || '').replace(/[\r\n\t]/g, ' ').trim();
      const screenName = nameMode === 'arabic'
        ? rawCleanName.slice(0, 24)
        : (transliterateArabicToEnglish(rawCleanName) || rawCleanName).slice(0, 24);

      const ctx = getBiometricTenantContext(req);
      const compId = ctx.companyId || (await getCompanyIdFromDevice(serialNumber, db)) || 'comp_primary_default';

      if (!isPinMigrating) {
        // ── تحديث بيانات اعتيادي تحت نفس الـ PIN (In-place User Update) ──
        const cmd = `C:${Date.now()}:DATA UPDATE USERINFO PIN=${cleanNewPin}\tName=${screenName}\tPri=${privilege}\tPasswd=${password}\tCard=${finalCard}\tGrp=1\tTZ=0000000100000000\tVerify=${verifyMode}`;
        queueDeviceCommand(serialNumber, cmd, 'USER_UPDATE');

        await db.query(
          `INSERT INTO public.biometric_device_users 
           (device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, card_number, device_password, is_active, sync_status, updated_at, company_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, 'QUEUED', CURRENT_TIMESTAMP, $9)
           ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
             display_name = EXCLUDED.display_name,
             employee_id = COALESCE(EXCLUDED.employee_id, public.biometric_device_users.employee_id),
             privilege = EXCLUDED.privilege,
             verify_mode = EXCLUDED.verify_mode,
             card_number = EXCLUDED.card_number,
             device_password = EXCLUDED.device_password,
             sync_status = 'QUEUED',
             updated_at = CURRENT_TIMESTAMP`,
          [serialNumber, employeeId || null, cleanNewPin, rawCleanName, privilege, verifyMode, finalCard, password, compId]
        );

        io.emit('biometric:device_users_updated', { serialNumber });
        return res.json({ success: true, message: 'تم إرسال أمر تحديث المستخدم للجهاز بنجاح', screenName });
      }

      // ── بروتوكول الترحيل الذري للـ PIN وإعادة ربط البصمات (Atomic Re-indexing & Hardware Migration) ──
      if (!/^\d+$/.test(cleanNewPin)) {
        return res.status(400).json({ success: false, error: 'رقم الـ PIN الجديد يجب أن يحتوي على أرقام فقط' });
      }

      // 1. فحص التضارب العتادي على الماكينة الحالية
      const devConflict = await db.query(
        `SELECT device_user_pin, display_name FROM public.biometric_device_users 
         WHERE device_serial = $1 
           AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))
           AND device_user_pin != $3
           AND (sync_status IS NULL OR sync_status != 'DELETED')`,
        [serialNumber, cleanNewPin, cleanOriginalPin]
      );
      if (devConflict.rows?.length > 0) {
        return res.status(400).json({ 
          success: false, 
          error: `رقم الـ PIN الجديد (${cleanNewPin}) محجوز بالفعل على هذه الماكينة للمستخدم (${devConflict.rows[0].display_name})` 
        });
      }

      // 2. فحص التضارب في الملف البيومتري المركزي في نطاق المؤسسة
      if (employeeId) {
        const compConflict = await db.query(
          `SELECT device_user_pin, employee_id FROM public.employee_biometric_profiles 
           WHERE company_id = $1 
             AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))
             AND employee_id != $3`,
          [compId, cleanNewPin, String(employeeId)]
        );
        if (compConflict.rows?.length > 0) {
          return res.status(400).json({ 
            success: false, 
            error: `رقم الـ PIN الجديد (${cleanNewPin}) مسجل بالفعل لموظف آخر في المنظومة (كود: ${compConflict.rows[0].employee_id})` 
          });
        }
      }

      // 3. تحديد الأجهزة المستهدفة للترحيل (تعميم عبر الفروع إذا طُلب)
      let targetDevices = [serialNumber];
      if (replicateAllDevices) {
        try {
          const otherDevsQ = await db.query(
            `SELECT DISTINCT device_serial FROM public.biometric_device_users 
             WHERE (device_user_pin = $1 OR employee_id = $2)
               AND (sync_status IS NULL OR sync_status != 'DELETED')
               AND company_id = $3`,
            [cleanOriginalPin, employeeId || '', compId]
          );
          const foundSerials = (otherDevsQ.rows || []).map(r => r.device_serial).filter(Boolean);
          targetDevices = [...new Set([serialNumber, ...foundSerials])];
        } catch (targetDevErr) {
          console.warn('[Find Replicated Devices Warn]:', targetDevErr.message);
        }
      }

      // 4. استخراج قوالب البصمات والوجه المخزنة للهوية السابقة من الخزنة البيومترية
      let userTemplates = [];
      try {
        const tplsQ = await db.query(
          `SELECT * FROM public.biometric_templates 
           WHERE company_id = $1 
             AND (
               device_user_pin = $2 
               OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2) 
               OR (employee_id = $3 AND $3 IS NOT NULL)
             )`,
          [compId, cleanOriginalPin, employeeId || null]
        );
        userTemplates = tplsQ.rows || [];
      } catch (tplErr) {
        console.warn('[Fetch Templates For Migration Warn]:', tplErr.message);
      }

      // 5. جدولة وضخ حزم أوامر ZKTeco ADMS المتسلسلة لكافة الأجهزة المستهدفة
      let baseCmdTime = Date.now();
      for (const targetSn of targetDevices) {
        // أ. أمر إنشاء المستخدم الجديد بالرقم الجديد
        const cmdUser = `C:${baseCmdTime++}:DATA UPDATE USERINFO PIN=${cleanNewPin}\tName=${screenName}\tPri=${privilege}\tPasswd=${password}\tCard=${finalCard}\tGrp=1\tTZ=0000000100000000\tVerify=${verifyMode}`;
        queueDeviceCommand(targetSn, cmdUser, 'USER_UPDATE');

        // ب. إعادة حقن كافة قوالب بصمات الأصابع والوجه بالـ PIN الجديد
        for (let j = 0; j < userTemplates.length; j++) {
          const tpl = userTemplates[j];
          if (tpl.template_type === 'FINGERPRINT') {
            const cmdBio = `C:${baseCmdTime++}:DATA UPDATE BIODATA Pin=${cleanNewPin}\tNo=0\tIndex=${tpl.finger_id}\tValid=1\tDuress=0\tType=1\tMajorVer=${tpl.major_ver || '10'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`;
            queueDeviceCommand(targetSn, cmdBio, 'FP_REINDEX');
            const cmdFp = `C:${baseCmdTime++}:DATA UPDATE FINGERTMP PIN=${cleanNewPin}\tFID=${tpl.finger_id}\tSize=${tpl.size || tpl.template_data.length}\tValid=1\tTMP=${tpl.template_data}`;
            queueDeviceCommand(targetSn, cmdFp, 'FP_REINDEX');
          } else if (tpl.template_type === 'FACE') {
            const cmdFace = `C:${baseCmdTime++}:DATA UPDATE BIODATA Pin=${cleanNewPin}\tNo=0\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=${tpl.major_ver || '7'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`;
            queueDeviceCommand(targetSn, cmdFace, 'FACE_REINDEX');
          }
        }

        // ج. أمر إعدام وحذف الـ PIN القديم نهائياً من ذاكرة الماكينة
        const cmdDelete = `C:${baseCmdTime++}:DATA DELETE USERINFO PIN=${cleanOriginalPin}`;
        queueDeviceCommand(targetSn, cmdDelete, 'USER_MIGRATE_DELETE_OLD');

        // د. تحديث سجل مستخدمي الماكينة في قاعدة البيانات
        await db.query(
          `DELETE FROM public.biometric_device_users 
           WHERE device_serial = $1 AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))`,
          [targetSn, cleanOriginalPin]
        );

        await db.query(
          `INSERT INTO public.biometric_device_users 
           (device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, card_number, device_password, is_active, sync_status, updated_at, company_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE, 'MIGRATED', CURRENT_TIMESTAMP, $9)
           ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
             display_name = EXCLUDED.display_name,
             employee_id = COALESCE(EXCLUDED.employee_id, public.biometric_device_users.employee_id),
             privilege = EXCLUDED.privilege,
             verify_mode = EXCLUDED.verify_mode,
             card_number = EXCLUDED.card_number,
             device_password = EXCLUDED.device_password,
             sync_status = 'MIGRATED',
             updated_at = CURRENT_TIMESTAMP`,
          [targetSn, employeeId || null, cleanNewPin, rawCleanName, privilege, verifyMode, finalCard, password, compId]
        );
      }

      // 6. تحديث الجداول البيومترية المركزية (الخزنة، البروفايل، الفروع، سجل التدقيق)
      try {
        await db.query(
          `UPDATE public.biometric_templates 
           SET device_user_pin = $1, employee_id = COALESCE($2, employee_id), updated_at = CURRENT_TIMESTAMP
           WHERE company_id = $3 
             AND (
               device_user_pin = $4 
               OR trim(leading '0' from device_user_pin) = trim(leading '0' from $4)
               OR (employee_id = $2 AND $2 IS NOT NULL)
             )`,
          [cleanNewPin, employeeId || null, compId, cleanOriginalPin]
        );
      } catch (tplUpdErr) {
        console.warn('[Biometric Templates Reindex Warn]:', tplUpdErr.message);
      }

      if (employeeId) {
        try {
          await db.query(
            `INSERT INTO public.employee_biometric_profiles (id, company_id, employee_id, device_user_pin, notes, updated_at)
             VALUES ($1, $2, $3, $4, 'تم ترحيل الـ PIN برمجياً من ${cleanOriginalPin} إلى ${cleanNewPin}', CURRENT_TIMESTAMP)
             ON CONFLICT (company_id, employee_id) DO UPDATE SET
               device_user_pin = EXCLUDED.device_user_pin,
               notes = EXCLUDED.notes,
               updated_at = CURRENT_TIMESTAMP`,
            [`prof_${Date.now()}_${cleanNewPin}`, compId, String(employeeId), cleanNewPin]
          );
        } catch (profUpdErr) {
          console.warn('[Biometric Profile Reindex Warn]:', profUpdErr.message);
        }

        try {
          await db.query(
            `UPDATE public.employee_branch_pins 
             SET device_user_pin = $1, updated_at = CURRENT_TIMESTAMP
             WHERE company_id = $2 AND employee_id = $3`,
            [cleanNewPin, compId, String(employeeId)]
          );
        } catch (bpUpdErr) {
          console.warn('[Branch Pins Reindex Warn]:', bpUpdErr.message);
        }

        // 🔄 تحديث الحركات السابقة في biometric_raw_punches لربطها بالموظف الجديد فورياً
        try {
          await db.query(
            `UPDATE public.biometric_raw_punches 
             SET employee_id = $1,
                 employee_name = COALESCE(NULLIF(employee_name, ''), $2)
             WHERE (employee_id IS NULL OR employee_id = $1)
               AND (
                 device_user_pin = $3 
                 OR device_user_pin = $4
                 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $3)
                 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $4)
               )`,
            [String(employeeId), rawCleanName, cleanOriginalPin, cleanNewPin]
          );
        } catch (rawPunchUpdErr) {
          console.warn('[Raw Punches Reindex Warn]:', rawPunchUpdErr.message);
        }
      }

      // تسجيل حركة الترحيل في سجل التدقيق الأمني لمنظومة البصمات
      try {
        await db.query(
          `INSERT INTO public.biometric_pin_history 
           (company_id, device_serial, employee_id, employee_name, old_pin, new_pin, changed_by, reason, replicated_devices, templates_migrated)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            compId, 
            serialNumber, 
            employeeId || null, 
            rawCleanName, 
            cleanOriginalPin, 
            cleanNewPin, 
            'ADMIN', 
            'تعديل رقم الـ PIN وترحيل البصمات عتادياً', 
            targetDevices, 
            userTemplates.length
          ]
        );
      } catch (histErr) {
        console.warn('[Pin History Insert Warn]:', histErr.message);
      }

      // بث التحديثات اللحظية عبر الـ WebSocket
      targetDevices.forEach(sn => {
        io.emit('biometric:device_users_updated', { serialNumber: sn });
      });
      io.emit('biometric:pin_migrated', {
        serialNumber,
        oldPin: cleanOriginalPin,
        newPin: cleanNewPin,
        employeeId,
        employeeName: rawCleanName,
        replicatedDevices: targetDevices,
        templatesCount: userTemplates.length
      });

      return res.json({
        success: true,
        message: `تم إرسال أوامر ترحيل المستخدم من PIN (${cleanOriginalPin}) إلى (${cleanNewPin}) مع ${userTemplates.length} قالب بصمة وحذف القديم على (${targetDevices.length}) ماكينة بنجاح`,
        migrated: true,
        oldPin: cleanOriginalPin,
        newPin: cleanNewPin,
        templatesMigrated: userTemplates.length,
        replicatedDevices: targetDevices,
        screenName
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 12. مسح مستخدم أو بصمة محددة (إصبع / وجه / كل البصمات / كامل المستخدم) بالترتيب الصحيح وحماية الخزنة السحابية
  const handleDeleteDeviceUser = async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const ctx = getBiometricTenantContext(req);
      const body = parseReqBody(req);
      const pin = String(body.pin || req.params.pin || '').trim();
      const { deleteScope = 'full_user', fingerId, deleteFromVault = false } = body;
      if (!pin) return res.status(400).json({ success: false, error: 'رقم الـ PIN مطلوب' });

      const compId = (await getCompanyIdFromDevice(serialNumber, db)) || ctx.companyId || 'comp_primary_default';
      const now = Date.now();

      if (deleteScope === 'single_finger' && fingerId !== undefined && fingerId !== null && fingerId !== '') {
        await queueDeviceCommandAsync(serialNumber, `C:${now}:DATA DELETE FINGERTMP PIN=${pin}\tFID=${fingerId}`, 'FP_DELETE_SINGLE', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 1}:DATA DELETE BIODATA Pin=${pin}\tType=1\tIndex=${fingerId}`, 'BIO_DELETE_SINGLE', db, compId);

        if (deleteFromVault) {
          await db.query(
            `DELETE FROM public.biometric_templates 
             WHERE company_id = $1 AND template_type = 'FINGERPRINT'
               AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2)) 
               AND finger_id = $3`,
            [compId, pin, Number(fingerId)]
          );
        }

        io.emit('biometric:device_users_updated', { serialNumber, pin, deletedFingerId: fingerId, companyId: compId });
        return res.json({ success: true, message: `تم إرسال أمر مسح بصمة الإصبع #${fingerId} للموظف (${pin}) من الماكينة بنجاح` });
      }

      if (deleteScope === 'face_only') {
        await queueDeviceCommandAsync(serialNumber, `C:${now}:DATA DELETE BIODATA Pin=${pin}\tType=9`, 'FACE_DELETE', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 1}:DATA DELETE BIODATA Pin=${pin}\tType=2`, 'FACE_DELETE', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 2}:DATA DELETE USERPIC PIN=${pin}`, 'FACE_DELETE', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 3}:DATA DELETE BIOPHOTO PIN=${pin}`, 'FACE_DELETE', db, compId);

        if (deleteFromVault) {
          await db.query(
            `DELETE FROM public.biometric_templates 
             WHERE company_id = $1 AND template_type = 'FACE'
               AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))`,
            [compId, pin]
          );
        }

        io.emit('biometric:device_users_updated', { serialNumber, pin, faceDeleted: true, companyId: compId });
        return res.json({ success: true, message: `تم إرسال أمر مسح بصمة الوجه للموظف (${pin}) من الماكينة بنجاح` });
      }

      if (deleteScope === 'all_fingers' || deleteScope === 'all_biometrics') {
        // حذف كافة بصمات الأصابع والوجه مع الإبقاء على حساب الموظف واسمه على الماكينة
        await queueDeviceCommandAsync(serialNumber, `C:${now}:DATA DELETE FINGERTMP PIN=${pin}`, 'FP_DELETE_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 1}:DATA DELETE BIODATA Pin=${pin}\tType=1`, 'BIO_DELETE_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 2}:DATA DELETE BIODATA Pin=${pin}\tType=9`, 'FACE_DELETE_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 3}:DATA DELETE BIODATA Pin=${pin}\tType=2`, 'FACE_DELETE_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 4}:DATA DELETE BIODATA Pin=${pin}`, 'BIO_DELETE_ALL', db, compId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + 5}:DATA DELETE USERPIC PIN=${pin}`, 'FACE_DELETE_ALL', db, compId);

        if (deleteFromVault) {
          await db.query(
            `DELETE FROM public.biometric_templates 
             WHERE company_id = $1
               AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))`,
            [compId, pin]
          );
        }

        io.emit('biometric:device_users_updated', { serialNumber, pin, allFingersDeleted: true, companyId: compId });
        return res.json({ success: true, message: `تم إرسال أمر مسح كافة البصمات (الأصابع والوجه) للموظف (${pin}) مع الإبقاء على حسابه في الماكينة` });
      }

      // الحذف الشامل بالترتيب الصحيح في ZKTeco ADMS: القوالب والصور أولاً، ثم USERINFO أخيراً + أمر تحقق لاحق
      await queueDeviceCommandAsync(serialNumber, `C:${now}:DATA DELETE FINGERTMP PIN=${pin}`, 'FP_DELETE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 1}:DATA DELETE BIODATA Pin=${pin}\tType=1`, 'BIO_DELETE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 2}:DATA DELETE BIODATA Pin=${pin}\tType=9`, 'FACE_DELETE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 3}:DATA DELETE BIODATA Pin=${pin}\tType=2`, 'FACE_DELETE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 4}:DATA DELETE USERPIC PIN=${pin}`, 'FACE_DELETE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 5}:DATA DELETE BIOPHOTO PIN=${pin}`, 'FACE_DELETE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 6}:DATA DELETE USERINFO PIN=${pin}`, 'USER_DELETE', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 7}:DATA QUERY USERINFO PIN=${pin}`, 'QUERY_USER_PIN', db, compId);

      // تعليم الحالة DELETING لحين وصول تأكيد الماكينة ACK (مع بقاء القوالب في الخزنة إلا إذا طُلب حذفها صراحةً)
      await db.query(
        `UPDATE public.biometric_device_users 
         SET sync_status = 'DELETING', updated_at = CURRENT_TIMESTAMP
         WHERE device_serial = $1 AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))`,
        [serialNumber, pin]
      );

      if (deleteFromVault) {
        await db.query(
          `DELETE FROM public.biometric_templates 
           WHERE company_id = $1
             AND (device_user_pin = $2 OR trim(leading '0' from device_user_pin) = trim(leading '0' from $2))`,
          [compId, pin]
        );
      }

      io.emit('biometric:device_users_updated', { serialNumber, deletingPin: pin, companyId: compId });

      res.json({
        success: true,
        message: `تم إرسال أوامر الحذف الشامل للمستخدم (${pin}) بالترتيب الصحيح للماكينة (${serialNumber}) — سيتم تأكيد الإزالة فور استلام رد الماكينة (ACK)`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  };

  app.post('/api/biometrics/devices/:serialNumber/users/delete', handleDeleteDeviceUser);
  app.delete('/api/biometrics/devices/:serialNumber/users/:pin', handleDeleteDeviceUser);

  // 13. إيقاف أو تفعيل بصمة موظف على الجهاز سحابياً
  app.post('/api/biometrics/devices/:serialNumber/users/toggle-active', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { pin, isActive } = parseReqBody(req);
      if (!pin) return res.status(400).json({ success: false, error: 'رقم الـ PIN مطلوب' });

      const uQ = await db.query('SELECT * FROM public.biometric_device_users WHERE device_serial = $1 AND device_user_pin = $2', [serialNumber, String(pin)]);
      const u = uQ.rows?.[0] || {};
      const cleanName = (u.display_name || `User ${pin}`).slice(0, 24);

      if (isActive === false) {
        // إيقاف جذري وفعلي على الماكينة:
        // نغير نمط التحقق Verify إلى 4 (Card Only) مع بطاقة وهمية، ونغير الاسم ليظهر [موقوف]
        // هذا يضمن 100%:
        // 1. عند وضع الإصبع على الحساس أو النظر للكاميرا، ترفض الماكينة التحقق فوراً وتصدر صوت خطأ (يرجى مسح البطاقة / غير مصرح)
        // 2. تبقى البصمة والقالب مخزنين بأمان في الماكينة دون مسحهما أو فقدانهما
        const blockedScreenName = `${cleanName.slice(0, 16)} [موقوف]`;
        queueDeviceCommand(
          serialNumber,
          `C:${Date.now()}:DATA UPDATE USERINFO PIN=${pin}\tName=${blockedScreenName}\tPri=0\tPasswd=LOCK_9999\tCard=99999999\tGrp=0\tTZ=0000000000000000\tDisable=1\tVerify=4`,
          'USER_DISABLE'
        );
        
        await db.query(
          `UPDATE public.biometric_device_users SET is_active = FALSE, sync_status = 'SUSPENDED', verify_mode = 4, updated_at = CURRENT_TIMESTAMP
           WHERE device_serial = $1 AND device_user_pin = $2`,
          [serialNumber, String(pin)]
        );
        return res.json({ success: true, message: 'تم إيقاف بصمة الموظف بنجاح (تم حظر الحساس الفيزيائي وقفل الماكينة بـ Card Only)' });
      } else {
        // تفعيل فوري:
        // نعيد نمط التحقق Verify=0 (افتراضي / أي وسيلة: بصمة، وجه، كلمة مرور) ونزيل علامة [موقوف] ونعيد Grp=1
        // فتعود البصمة والوجه للعمل فوراً وبنفس الثانية دون الحاجة لإعادة التسجيل!
        const restoredName = cleanName.replace(/\s*\[موقوف\]\s*/g, '').trim().slice(0, 24);
        queueDeviceCommand(
          serialNumber,
          `C:${Date.now()}:DATA UPDATE USERINFO PIN=${pin}\tName=${restoredName}\tPri=${u.privilege || 0}\tPasswd=${u.device_password || ''}\tCard=${u.card_number || ''}\tGrp=1\tTZ=0000000100000000\tDisable=0\tVerify=0`,
          'USER_ENABLE'
        );

        // دفع القوالب البيومترية إن وجدت في الخزنة السحابية
        const tplsQ = await db.query('SELECT * FROM public.biometric_templates WHERE device_user_pin = $1', [String(pin)]);
        (tplsQ.rows || []).forEach((t, i) => {
          if (t.template_type === 'FINGERPRINT') {
            queueDeviceCommand(serialNumber, `C:${Date.now() + 10 + i}:DATA UPDATE BIODATA Pin=${pin}\tNo=0\tIndex=${t.finger_id}\tValid=1\tDuress=0\tType=1\tMajorVer=${t.major_ver || '10'}\tMinorVer=0\tFormat=0\tTmp=${t.template_data}`, 'BIO_ENABLE');
            queueDeviceCommand(serialNumber, `C:${Date.now() + 100 + i}:DATA UPDATE FINGERTMP PIN=${pin}\tFID=${t.finger_id}\tSize=${t.size || t.template_data.length}\tValid=1\tTMP=${t.template_data}`, 'FP_ENABLE');
          } else if (t.template_type === 'FACE') {
            queueDeviceCommand(serialNumber, `C:${Date.now() + 200 + i}:DATA UPDATE BIODATA Pin=${pin}\tNo=0\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=7\tMinorVer=0\tFormat=0\tTmp=${t.template_data}`, 'FACE_ENABLE');
          }
        });

        await db.query(
          `UPDATE public.biometric_device_users SET is_active = TRUE, sync_status = 'SYNCED', verify_mode = 0, updated_at = CURRENT_TIMESTAMP
           WHERE device_serial = $1 AND device_user_pin = $2`,
          [serialNumber, String(pin)]
        );
        return res.json({ success: true, message: 'تم إعادة تفعيل بصمة الموظف فورياً على الماكينة والسحابة بنجاح' });
      }
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.1 تنزيل ملفات وحزمة تهيئة الفلاشة السريعة للماكينة (USB Quick Config) مع التسجيل التلقائي في النظام
  app.get('/api/biometrics/devices/:serialNumber/usb-config', async (req, res) => {
    try {
      const reqHost = req.headers['x-forwarded-host'] || req.headers.host || '';
      const serverIp = (reqHost.includes('169.58.214.20') || reqHost.includes('169-58-214-20'))
        ? '169.58.214.20'
        : (process.env.PUBLIC_IP || '169.58.214.20');
      const hostUrl = `http://${serverIp}:5000`;
      const port = 5000;

      // تسجيل الماكينة تلقائياً في قاعدة بيانات النظام والسحابة إذا لم تكن مسجلة مسبقاً
      try {
        const branchId = req.query.branchId || null;
        const deviceName = req.query.deviceName || `جهاز بصمة (${serialNumber})`;
        await db.query(
          `INSERT INTO public.biometric_devices 
           (serial_number, device_name, device_type, branch_id, is_active, status, updated_at)
           VALUES ($1, $2, 'MB20', $3, TRUE, 'CONFIGURED_PENDING_CONNECT', CURRENT_TIMESTAMP)
           ON CONFLICT (serial_number) DO UPDATE SET
             branch_id = COALESCE(EXCLUDED.branch_id, public.biometric_devices.branch_id),
             device_name = COALESCE(NULLIF(EXCLUDED.device_name, ''), public.biometric_devices.device_name),
             updated_at = CURRENT_TIMESTAMP`,
          [serialNumber, deviceName, branchId]
        );
        io.emit('biometric:devices_updated');
      } catch (dbErr) {
        console.warn('[Auto-register Device DB Warn]:', dbErr.message);
      }

      const zkhostContent = `[ADMS_SERVER]\r\nServerURL=${hostUrl}\r\nServerIP=${serverIp}\r\nServerPort=${port}\r\nServerPath=/iclock/cdata\r\nPushEnabled=1\r\nDeviceSerial=${serialNumber}\r\nHeartbeatInterval=5\r\n`;
      const sysContent = `ServerIP=${serverIp}\r\nServerPort=${port}\r\nDeviceSerial=${serialNumber}\r\nPushProtocol=ADMS\r\nPushEnabled=1\r\n`;
      const optionsContent = `~DeviceLogo=1\r\nDisplayLogo=1\r\nServerIP=${serverIp}\r\nServerPort=${port}\r\nPushServerIP=${serverIp}\r\nPushServerPort=${port}\r\nPushServerPath=/iclock/cdata\r\nPushProtocol=ADMS\r\n`;
      const commContent = `[COMM]\r\nIPAddress=192.168.1.201\r\nNetMask=255.255.255.0\r\nGATEIPAddress=192.168.1.1\r\nServerIP=${serverIp}\r\nServerPort=${port}\r\n`;

      res.json({
        success: true,
        serialNumber,
        serverIp,
        serverPort: port,
        serverUrl: hostUrl,
        backupServerIp: null,
        files: {
          'zkhost.cfg': zkhostContent,
          'sys.cfg': sysContent,
          'options.cfg': optionsContent,
          'adms_config.ini': zkhostContent,
          'COMM.CFG': commContent
        },
        guideSteps: [
          'تم تسجيل جهاز البصمة تلقائياً في قاعدة بيانات النظام والسحابة.',
          'انسخ الملفات الناتجة (zkhost.cfg و sys.cfg و options.cfg) إلى فلاشة USB مفورمتة بنظام FAT32.',
          'قم بتوصيل الفلاشة بمنفذ USB الخاص بماكينة البصمة (ZKTeco MB20).',
          'على شاشة الماكينة: اضغط M/OK للدخول للقائمة > إدارة USB (USB Mgt) > قراءة/استيراد التهيئة.',
          'أو يدوياً في 30 ثانية: ادخل القائمة > الاتصال (Comm.) > خادم السحابة (Cloud Server / ADMS) واكتب عنوان الخادم: 169.58.214.20 والمنفذ: 5000 (أو 80) وسيتصل فوراً!'
        ]
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.2 مسح وتفريغ السجل الحي للحركات اللحظية
  app.delete('/api/biometrics/logs', async (req, res) => {
    try {
      await db.query('TRUNCATE TABLE public.biometric_raw_punches');
      io.emit('biometric:logs_cleared', { timestamp: new Date().toISOString() });
      res.json({ success: true, message: 'تم مسح وتفريغ السجل الحي للحركات بالكامل بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.3 تحديث وتخصيص خلفية وشعار شاشة ماكينة البصمة (Device Wallpaper & Theme)
  app.post('/api/biometrics/devices/:serialNumber/wallpaper', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { wallpaperType = 'custom', logoUrl = '' } = parseReqBody(req);
      const now = Date.now();

      // خريطة التنسيقات لشاشة ماكينة ZKTeco TFT Color
      let themeId = 2;
      let brandName = 'Elite Pharmacy';
      let picShow = 1;
      let dispLogo = 1;

      if (wallpaperType === 'luxury_pharmacy') {
        themeId = 2;
        brandName = 'Elite Pharmacy';
        picShow = 1;
        dispLogo = 1;
      } else if (wallpaperType === 'medical_emblem') {
        themeId = 1;
        brandName = 'Medical Care';
        picShow = 1;
        dispLogo = 1;
      } else if (wallpaperType === 'corporate_clean') {
        themeId = 0;
        brandName = 'Smart HR';
        picShow = 0;
        dispLogo = 1;
      } else {
        themeId = 2;
        brandName = 'PharmaCare';
        picShow = 1;
        dispLogo = 1;
      }

      // إرسال أمر ضبط الإعدادات مع اسم الصيدلية وتحديث الثيم والشعار
      queueDeviceCommand(
        serialNumber,
        `C:${now}:SET OPTIONS ~DeviceName=${brandName}\tTheme=${themeId}\tDisplayLogo=${dispLogo}\t~OSD=1\tPictureShow=${picShow}\t~DeviceLogo=1`,
        'SET_WALLPAPER'
      );
      // أمر إعادة تحميل الإعدادات لإجبار شاشة TFT على تطبيق التغيير فوراً دون ريستارت
      queueDeviceCommand(serialNumber, `C:${now + 1}:RELOAD OPTIONS`, 'RELOAD_OPTIONS');
      
      await db.query(
        `UPDATE public.biometric_devices SET updated_at = CURRENT_TIMESTAMP WHERE serial_number = $1`,
        [serialNumber]
      );

      res.json({ 
        success: true, 
        message: `تم إرسال أمر تطبيق المظهر (${brandName} - Theme ${themeId}) وتحديث شاشة الماكينة لحظياً بنجاح` 
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.4 إرسال أمر تشخيص واختبار فيزيائي لماكينة البصمة (Hardware Self-Test)
  app.post('/api/biometrics/devices/:serialNumber/test-command', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { testType = 'voice', pin = '1' } = parseReqBody(req);
      const now = Date.now();

      if (testType === 'voice' || testType === 'voice_thankyou') {
        // فحص مكبر الصوت والسماعة (نغمة صوتية ترحيبية "شكراً لك" دون أي إعادة تشغيل عتادية)
        queueDeviceCommand(serialNumber, `C:${now}:CONTROL DEVICE 030101`, 'TEST_VOICE');
      } else if (testType === 'sensor') {
        // فحص حساس البصمة (إضاءة الحساس الضوئي الأخضر وتفعيل قراءة الإصبع)
        queueDeviceCommand(serialNumber, `C:${now}:CHECK`, 'TEST_CHECK');
        queueDeviceCommand(serialNumber, `C:${now + 1}:ENROLL_FP PIN=${pin || '1'} FID=9`, 'TEST_SENSOR');
      } else if (testType === 'lcd') {
        // فحص وتحديث شاشة العرض والألوان LCD
        queueDeviceCommand(serialNumber, `C:${now}:SET OPTIONS ~DeviceName=صيدلية النخبة\tTheme=2\tDisplayLogo=1\t~OSD=1`, 'TEST_LCD');
        queueDeviceCommand(serialNumber, `C:${now + 1}:RELOAD OPTIONS`, 'TEST_LCD_RELOAD');
      } else if (testType === 'ping') {
        // فحص الاتصال الفوري ومزامنة التوقيت
        queueDeviceCommand(serialNumber, `C:${now}:CHECK`, 'TEST_PING');
        io.emit('biometric:device_ping', { serialNumber, timestamp: new Date().toISOString() });
      } else if (testType === 'verify') {
        // فحص التحقق الحي
        queueDeviceCommand(serialNumber, `C:${now}:CHECK PIN=${pin}`, 'TEST_VERIFY');
      }

      res.json({ success: true, message: `تم إرسال أمر الفحص الفيزيائي (${testType}) بنجاح وسينفذه الجهاز فوراً` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.5 إرسال نبض فحص اتصال لحظي لتأكيد حالة الأونلاين (Instant Ping / Pulse)
  app.post('/api/biometrics/devices/:serialNumber/ping', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      queueDeviceCommand(serialNumber, `C:${Date.now()}:CHECK`, 'PING');
      io.emit('biometric:device_ping', { serialNumber, timestamp: new Date().toISOString() });
      res.json({ success: true, message: `تم إرسال نبضة فحص اتصال لحظية للماكينة (${serialNumber})` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.6 إرسال نبض فحص لكافة الأجهزة المربوطة بالسحابة
  app.post('/api/biometrics/devices/ping-all', async (req, res) => {
    try {
      const devsQ = await db.query('SELECT serial_number FROM public.biometric_devices WHERE is_active = TRUE');
      const serials = (devsQ.rows || []).map(r => r.serial_number);
      serials.forEach(sn => {
        queueDeviceCommand(sn, `C:${Date.now()}:CHECK`, 'PING');
      });
      io.emit('biometric:devices_ping_all', { serials, timestamp: new Date().toISOString() });
      res.json({ success: true, message: `تم إرسال نبضات فحص الاتصال لـ (${serials.length}) جهاز بصمة مربوط بالسحابة` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.7 سحب كافة القوالب الحيوية (إصبع + وجه) من جميع الماكينات إلى الخزنة السحابية (Pull All Templates)
  app.post('/api/biometrics/pull-all-templates', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const devsQ = (!ctx.isSuperAdmin || req.query.filter_by_company === 'true')
        ? await db.query('SELECT serial_number, company_id FROM public.biometric_devices WHERE is_active = TRUE AND company_id = $1', [ctx.companyId])
        : await db.query('SELECT serial_number, company_id FROM public.biometric_devices WHERE is_active = TRUE');
      const devs = devsQ.rows || [];
      const now = Date.now();
      for (let i = 0; i < devs.length; i++) {
        const sn = devs[i].serial_number;
        const cId = devs[i].company_id || ctx.companyId || 'comp_primary_default';
        deviceSyncStampRequests.set(sn, true);
        await queueDeviceCommandAsync(sn, `C:${now + (i * 10)}:DATA QUERY USERINFO`, 'QUERY_USER_ALL', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (i * 10) + 1}:DATA QUERY FINGERTMP`, 'QUERY_FP_ALL', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (i * 10) + 2}:DATA QUERY BIODATA Type=1`, 'QUERY_BIO_ALL', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (i * 10) + 3}:DATA QUERY BIODATA Type=9`, 'QUERY_FACE_ALL', db, cId);
        await queueDeviceCommandAsync(sn, `C:${now + (i * 10) + 4}:DATA QUERY BIODATA Type=2`, 'QUERY_FACE_OLD_ALL', db, cId);
      }
      res.json({ success: true, message: `تم إرسال أوامر سحب كافة قوالب الإصبع والوجه من (${devs.length}) أجهزة إلى الخزنة السحابية بنجاح` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.8 استعلام معلومات وسعة الماكينة عن بُعد (Device Info & Capacity)
  app.post('/api/biometrics/devices/:serialNumber/query-info', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const compId = (await getCompanyIdFromDevice(serialNumber, db)) || 'comp_primary_default';
      const now = Date.now();
      await queueDeviceCommandAsync(serialNumber, `C:${now}:INFO`, 'DEVICE_INFO', db, compId);
      await queueDeviceCommandAsync(serialNumber, `C:${now + 1}:CHECK`, 'DEVICE_CHECK', db, compId);
      res.json({ success: true, message: `تم إرسال أمر فحص مواصفات وسعة الماكينة (${serialNumber})` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.9 استنساخ وتعبئة جهاز فرع كامل من الخزنة السحابية بنقرة واحدة (1-Click Branch Clone & Recovery)
  app.post('/api/biometrics/devices/:serialNumber/clone-from-vault', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const { includeAllActiveEmployees = false } = parseReqBody(req);
      const devQ = await db.query('SELECT * FROM public.biometric_devices WHERE serial_number = $1 LIMIT 1', [serialNumber]);
      const dev = devQ.rows?.[0];
      if (!dev) return res.status(404).json({ success: false, error: 'الجهاز غير مسجل بالنظام' });

      const compCtx = await resolveCompanyContext(dev.company_id || 'comp_primary_default', db);
      const state = await getSettingsFromStorage(compCtx.storageKey).catch(() => getSettingsFromStorage(STORAGE_KEY));
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      const activeEmps = employees.filter(e => e && e.status !== 'terminated' && e.status !== 'resigned' && !e.isDeleted);
      const targetEmps = includeAllActiveEmployees || !dev.branch_id
        ? activeEmps
        : activeEmps.filter(e => String(e.branchId || '') === String(dev.branch_id));

      const profQ = await db.query('SELECT employee_id, device_user_pin FROM public.employee_biometric_profiles WHERE company_id = $1', [compCtx.companyId]);
      const profMap = new Map((profQ.rows || []).map(r => [String(r.employee_id), String(r.device_user_pin)]));
      const tplQ = await db.query('SELECT * FROM public.biometric_templates WHERE company_id = $1', [compCtx.companyId]);
      const tplByPin = new Map();
      (tplQ.rows || []).forEach(t => {
        const list = tplByPin.get(String(t.device_user_pin)) || [];
        list.push(t);
        tplByPin.set(String(t.device_user_pin), list);
      });

      let usersQueued = 0;
      let tplsQueued = 0;
      const baseTs = Date.now();
      let seq = 0;

      for (const emp of targetEmps) {
        const pin = profMap.get(String(emp.id)) || (emp.code && /^\d{1,10}$/.test(String(emp.code).trim()) ? String(emp.code).trim() : null);
        if (!pin) continue;
        const cleanName = (transliterateArabicToEnglish(emp.name) || emp.name || `User ${pin}`).replace(/[\r\n\t]/g, ' ').trim().slice(0, 24);
        await queueDeviceCommandAsync(serialNumber, `C:${baseTs + seq++}:DATA UPDATE USERINFO PIN=${pin}\tName=${cleanName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tVerify=0`, 'USER_UPDATE', db, compCtx.companyId);
        usersQueued++;

        const empsTpls = tplByPin.get(pin) || [];
        for (const tpl of empsTpls) {
          if (tpl.template_type === 'FINGERPRINT') {
            await queueDeviceCommandAsync(serialNumber, `C:${baseTs + seq++}:DATA UPDATE BIODATA Pin=${pin}\tNo=0\tIndex=${tpl.finger_id}\tValid=1\tDuress=0\tType=1\tMajorVer=${tpl.major_ver || '10'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`, 'FP_DISPATCH_BIO', db, compCtx.companyId);
            await queueDeviceCommandAsync(serialNumber, `C:${baseTs + seq++}:DATA UPDATE FINGERTMP PIN=${pin}\tFID=${tpl.finger_id}\tSize=${tpl.size || tpl.template_data.length}\tValid=1\tTMP=${tpl.template_data}`, 'FP_DISPATCH_SINGLE', db, compCtx.companyId);
            tplsQueued++;
          } else if (tpl.template_type === 'FACE') {
            await queueDeviceCommandAsync(serialNumber, `C:${baseTs + seq++}:DATA UPDATE BIODATA Pin=${pin}\tNo=${tpl.finger_id || 0}\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=${tpl.major_ver || '7'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`, 'FACE_DISPATCH_SINGLE', db, compCtx.companyId);
            tplsQueued++;
          }
        }
      }

      io.emit('biometric:device_users_updated', { serialNumber, companyId: compCtx.companyId });
      res.json({
        success: true,
        usersQueued,
        templatesQueued: tplsQueued,
        message: `تمت جدولة استنساخ (${usersQueued}) موظف و(${tplsQueued}) قالب بصمة (إصبع + وجه) إلى الماكينة (${serialNumber}) بنجاح`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.10 فحص استباقي للتسجيل المركزي (HQ Enroll Preflight Check)
  app.post('/api/biometrics/hq-enroll/preflight', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const { employeeId, hqDeviceSerial } = parseReqBody(req);
      if (!employeeId || !hqDeviceSerial) {
        return res.status(400).json({ success: false, error: 'يرجى تحديد الموظف والماكينة' });
      }
      const devQ = await db.query('SELECT serial_number, company_id, device_name FROM public.biometric_devices WHERE serial_number = $1 LIMIT 1', [hqDeviceSerial]);
      const dev = devQ.rows?.[0];
      const compId = dev?.company_id || ctx.companyId || 'comp_primary_default';
      const compCtx = await resolveCompanyContext(compId, db);
      const state = await getSettingsFromStorage(compCtx.storageKey).catch(() => getSettingsFromStorage(STORAGE_KEY));
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      const emp = employees.find(e => String(e.id) === String(employeeId));
      if (!emp) return res.status(404).json({ success: false, error: 'الموظف غير موجود' });

      const existingProfQ = await db.query(
        'SELECT device_user_pin FROM public.employee_biometric_profiles WHERE company_id = $1 AND employee_id = $2 LIMIT 1',
        [compCtx.companyId, String(emp.id)]
      );
      const candidatePin = existingProfQ.rows?.[0]?.device_user_pin
        || [emp.biometricPin, emp.enrollmentId, emp.code, emp.id].map(v => (v !== undefined && v !== null ? String(v).trim() : '')).find(v => /^\d{1,10}$/.test(v) && Number(v) > 0)
        || null;

      let hrConflict = null;
      let orphanConflict = null;
      let devicePinCollision = null;

      if (candidatePin) {
        const profConfQ = await db.query(
          'SELECT employee_id, device_user_pin FROM public.employee_biometric_profiles WHERE company_id = $1 AND device_user_pin = $2 AND employee_id <> $3 LIMIT 1',
          [compCtx.companyId, candidatePin, String(emp.id)]
        );
        if (profConfQ.rows?.[0]) {
          const ownerId = profConfQ.rows[0].employee_id;
          const activeOwner = employees.find(e => String(e.id) === String(ownerId));
          if (activeOwner) {
            hrConflict = { employeeId: ownerId, employeeName: activeOwner.name, code: activeOwner.code, pin: candidatePin };
          } else {
            orphanConflict = { employeeId: ownerId, pin: candidatePin };
          }
        }

        const devUserQ = await db.query(
          `SELECT device_user_pin, display_name, employee_id FROM public.biometric_device_users
           WHERE device_serial = $1 AND device_user_pin = $2 AND (sync_status IS NULL OR sync_status != 'DELETED') LIMIT 1`,
          [hqDeviceSerial, candidatePin]
        );
        if (devUserQ.rows?.[0] && String(devUserQ.rows[0].employee_id || '') !== String(emp.id)) {
          devicePinCollision = devUserQ.rows[0];
        }
      }

      // البحث عن مستخدم على الماكينة غير مقترن بملف HR يحمل نفس الاسم
      const unlinkedSimilarQ = await db.query(
        `SELECT device_user_pin, display_name FROM public.biometric_device_users
         WHERE device_serial = $1 AND employee_id IS NULL AND (sync_status IS NULL OR sync_status != 'DELETED')`,
        [hqDeviceSerial]
      );
      const empFirstTwo = String(emp.name || '').trim().split(/\s+/).slice(0, 2).join(' ').toLowerCase();
      const similarUnlinkedOnDevice = (unlinkedSimilarQ.rows || []).filter(u =>
        empFirstTwo && String(u.display_name || '').toLowerCase().includes(empFirstTwo)
      );

      res.json({
        success: true,
        candidatePin,
        hasExistingProfile: Boolean(existingProfQ.rows?.[0]),
        hrConflict,
        orphanConflict,
        devicePinCollision,
        similarUnlinkedOnDevice
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.11 مصفوفة التدقيق والمزامنة الذكية (Sync Matrix & Drift Detector)
  app.get('/api/biometrics/sync-matrix', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const compCtx = await resolveCompanyContext(ctx.companyId, db);
      const state = await getSettingsFromStorage(compCtx.storageKey).catch(() => getSettingsFromStorage(STORAGE_KEY));
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      const empById = new Map(employees.map(e => [String(e.id), e]));

      const [profQ, devUsersQ, tplsQ] = await Promise.all([
        db.query('SELECT * FROM public.employee_biometric_profiles WHERE company_id = $1', [compCtx.companyId]),
        db.query(
          `SELECT u.*, d.device_name, d.branch_name
           FROM public.biometric_device_users u
           LEFT JOIN public.biometric_devices d ON d.serial_number = u.device_serial
           WHERE COALESCE(u.company_id, 'comp_primary_default') = $1
             AND (u.sync_status IS NULL OR u.sync_status != 'DELETED')`,
          [compCtx.companyId]
        ),
        db.query('SELECT id, employee_id, device_user_pin, template_type, finger_id FROM public.biometric_templates WHERE company_id = $1', [compCtx.companyId])
      ]);

      const profiles = profQ.rows || [];
      const devUsers = devUsersQ.rows || [];
      const tpls = tplsQ.rows || [];

      // 1. بروفايلات يتيمة (PIN محجوز لموظف محذوف/غير موجود في HR)
      const orphanProfiles = profiles.filter(p => !empById.has(String(p.employee_id)));

      // 2. مستخدمون على الماكينات غير مقترنين بملف HR
      const unlinkedDeviceUsers = devUsers.filter(u => !u.employee_id || !empById.has(String(u.employee_id)));

      // 3. موظفون مكررو الـ PIN على الماكينات (مثل PIN 4 و PIN 107 لنفس الموظف 107)
      const pinsByEmpDevice = new Map();
      for (const u of devUsers) {
        if (!u.employee_id) continue;
        const k = `${u.device_serial}__${u.employee_id}`;
        const list = pinsByEmpDevice.get(k) || [];
        list.push(u);
        pinsByEmpDevice.set(k, list);
      }
      const duplicateEmployeePins = [];
      for (const list of pinsByEmpDevice.values()) {
        if (list.length > 1) {
          const emp = empById.get(String(list[0].employee_id));
          duplicateEmployeePins.push({
            device_serial: list[0].device_serial,
            device_name: list[0].device_name,
            employee_id: list[0].employee_id,
            employee_name: emp?.name || list[0].display_name,
            employee_code: emp?.code || '',
            pins: list.map(x => ({ pin: x.device_user_pin, display_name: x.display_name }))
          });
        }
      }

      // 4. موظفون منتهية خدمتهم ما زالوا نشطين على الأجهزة
      const terminatedOnDevices = devUsers.filter(u => {
        const emp = u.employee_id ? empById.get(String(u.employee_id)) : null;
        return emp && (emp.status === 'terminated' || emp.status === 'resigned' || emp.isDeleted) && u.is_active !== false;
      });

      res.json({
        success: true,
        summary: {
          totalHrEmployees: employees.length,
          totalProfiles: profiles.length,
          totalTemplates: tpls.length,
          fpTemplates: tpls.filter(t => t.template_type === 'FINGERPRINT').length,
          faceTemplates: tpls.filter(t => t.template_type === 'FACE').length,
          orphanProfilesCount: orphanProfiles.length,
          unlinkedDeviceUsersCount: unlinkedDeviceUsers.length,
          duplicateEmployeePinsCount: duplicateEmployeePins.length,
          terminatedOnDevicesCount: terminatedOnDevices.length
        },
        orphanProfiles,
        unlinkedDeviceUsers,
        duplicateEmployeePins,
        terminatedOnDevices
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.12 تحرير الأكواد اليتيمة لموظفين محذوفين من HR بأرشفة آمنة دون مسح أي قوالب أو حركات
  app.post('/api/biometrics/sync-matrix/cleanup-orphans', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const compCtx = await resolveCompanyContext(ctx.companyId, db);
      const state = await getSettingsFromStorage(compCtx.storageKey).catch(() => getSettingsFromStorage(STORAGE_KEY));
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      if (employees.length === 0) {
        return res.status(400).json({ success: false, error: 'تعذر التحقق من قائمة موظفي HR — تم إيقاف التحرير حفاظاً على البيانات' });
      }
      const empIdSet = new Set(employees.map(e => String(e.id)));
      const profQ = await db.query('SELECT * FROM public.employee_biometric_profiles WHERE company_id = $1', [compCtx.companyId]);
      const orphans = (profQ.rows || []).filter(p => !empIdSet.has(String(p.employee_id)));

      let freedCount = 0;
      for (const orp of orphans) {
        await db.query(
          `INSERT INTO public.biometric_pin_history
           (company_id, employee_id, employee_name, old_pin, new_pin, changed_by, reason)
           VALUES ($1, $2, $3, $4, $5, 'ADMIN_CLEANUP', 'تحرير كود PIN يتيم لموظف غير موجود في HR')`,
          [compCtx.companyId, String(orp.employee_id), `موظف سابق (${orp.employee_id})`, orp.device_user_pin, orp.device_user_pin]
        ).catch(() => {});
        await db.query(
          'DELETE FROM public.employee_biometric_profiles WHERE id = $1 AND company_id = $2',
          [orp.id, compCtx.companyId]
        );
        freedCount++;
      }

      res.json({
        success: true,
        freedCount,
        message: freedCount > 0
          ? `تم تحرير وأرشفة (${freedCount}) كود PIN يتيم لموظفين غير موجودين في HR بنجاح مع حفظ كل القوالب والسجلات`
          : 'لا توجد أكواد يتيمة متعارضة حالياً'
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 13.13 ربط مستخدم جهاز غير مقترن بملف HR (أو دمج PIN مكرر بأمان)
  app.post('/api/biometrics/devices/:serialNumber/users/bind', async (req, res) => {
    try {
      const { serialNumber } = req.params;
      const ctx = getBiometricTenantContext(req);
      const { pin, employeeId, migrateToEmployeeCode = false } = parseReqBody(req);
      if (!pin || !employeeId) {
        return res.status(400).json({ success: false, error: 'رقم الـ PIN ومعرف الموظف مطلوبان' });
      }
      const compId = (await getCompanyIdFromDevice(serialNumber, db)) || ctx.companyId || 'comp_primary_default';
      const compCtx = await resolveCompanyContext(compId, db);
      const state = await getSettingsFromStorage(compCtx.storageKey).catch(() => getSettingsFromStorage(STORAGE_KEY));
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      const emp = employees.find(e => String(e.id) === String(employeeId));
      if (!emp) return res.status(404).json({ success: false, error: 'الموظف غير موجود' });

      const cleanOldPin = String(pin).trim();
      const targetPin = (migrateToEmployeeCode && emp.code && /^\d{1,10}$/.test(String(emp.code).trim()))
        ? String(emp.code).trim()
        : cleanOldPin;

      await upsertEmployeeBiometricProfile(db, {
        companyId: compCtx.companyId,
        employeeId: String(emp.id),
        preferredPin: targetPin,
        notes: 'ربط يدوي من مستكشف الماكينة',
        employees
      });

      if (targetPin !== cleanOldPin) {
        // ترحيل القوالب من الـ PIN القديم إلى الـ PIN الرسمي وحذف القديم من الماكينة
        const tplsQ = await db.query(
          'SELECT * FROM public.biometric_templates WHERE company_id = $1 AND device_user_pin = $2',
          [compCtx.companyId, cleanOldPin]
        );
        const now = Date.now();
        const screenName = (transliterateArabicToEnglish(emp.name) || emp.name || '').slice(0, 24);
        await queueDeviceCommandAsync(serialNumber, `C:${now}:DATA UPDATE USERINFO PIN=${targetPin}\tName=${screenName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tVerify=0`, 'USER_UPDATE', db, compCtx.companyId);
        let seq = 1;
        for (const tpl of (tplsQ.rows || [])) {
          if (tpl.template_type === 'FINGERPRINT') {
            await queueDeviceCommandAsync(serialNumber, `C:${now + seq++}:DATA UPDATE FINGERTMP PIN=${targetPin}\tFID=${tpl.finger_id}\tSize=${tpl.size || tpl.template_data.length}\tValid=1\tTMP=${tpl.template_data}`, 'FP_REINDEX', db, compCtx.companyId);
          } else if (tpl.template_type === 'FACE') {
            await queueDeviceCommandAsync(serialNumber, `C:${now + seq++}:DATA UPDATE BIODATA Pin=${targetPin}\tNo=${tpl.finger_id || 0}\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=${tpl.major_ver || '7'}\tMinorVer=0\tFormat=0\tTmp=${tpl.template_data}`, 'FACE_REINDEX', db, compCtx.companyId);
          }
        }
        await queueDeviceCommandAsync(serialNumber, `C:${now + seq++}:DATA DELETE FINGERTMP PIN=${cleanOldPin}`, 'FP_DELETE', db, compCtx.companyId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + seq++}:DATA DELETE BIODATA Pin=${cleanOldPin}`, 'BIO_DELETE', db, compCtx.companyId);
        await queueDeviceCommandAsync(serialNumber, `C:${now + seq++}:DATA DELETE USERINFO PIN=${cleanOldPin}`, 'USER_MIGRATE_DELETE_OLD', db, compCtx.companyId);

        await db.query(
          `UPDATE public.biometric_device_users SET sync_status = 'DELETED', updated_at = CURRENT_TIMESTAMP WHERE device_serial = $1 AND device_user_pin = $2`,
          [serialNumber, cleanOldPin]
        );
        await db.query(
          `INSERT INTO public.biometric_device_users (company_id, device_serial, employee_id, device_user_pin, display_name, is_active, sync_status, updated_at)
           VALUES ($1, $2, $3, $4, $5, TRUE, 'MIGRATED', CURRENT_TIMESTAMP)
           ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
             employee_id = EXCLUDED.employee_id, display_name = EXCLUDED.display_name, sync_status = 'MIGRATED', updated_at = CURRENT_TIMESTAMP`,
          [compCtx.companyId, serialNumber, String(emp.id), targetPin, emp.name]
        );
        await db.query(
          `UPDATE public.biometric_templates SET employee_id = $1, employee_name = $2, device_user_pin = $3, updated_at = CURRENT_TIMESTAMP
           WHERE company_id = $4 AND device_user_pin = $5`,
          [String(emp.id), emp.name, targetPin, compCtx.companyId, cleanOldPin]
        ).catch(() => {});
      } else {
        await db.query(
          `UPDATE public.biometric_device_users SET employee_id = $1, updated_at = CURRENT_TIMESTAMP
           WHERE device_serial = $2 AND device_user_pin = $3`,
          [String(emp.id), serialNumber, targetPin]
        );
        await db.query(
          `UPDATE public.biometric_templates SET employee_id = $1, employee_name = $2, updated_at = CURRENT_TIMESTAMP
           WHERE company_id = $3 AND device_user_pin = $4`,
          [String(emp.id), emp.name, compCtx.companyId, targetPin]
        );
      }

      io.emit('biometric:device_users_updated', { serialNumber, companyId: compCtx.companyId });
      io.emit('biometric:templates_updated', { count: 1, companyId: compCtx.companyId });
      res.json({
        success: true,
        pin: targetPin,
        message: targetPin !== cleanOldPin
          ? `تم دمج وترحيل الـ PIN (${cleanOldPin} ➔ ${targetPin}) وربطه بالموظف (${emp.name}) بنجاح`
          : `تم ربط المستخدم (PIN: ${targetPin}) بالموظف (${emp.name}) بنجاح`
      });
    } catch (err) {
      const statusCode = err.statusCode || (err.code === 'PIN_CONFLICT' ? 409 : 500);
      res.status(statusCode).json({ success: false, error: err.message, code: err.code || undefined });
    }
  });

  // 14. قائمة أكواد الفروع المتعددة للموظفين (Multi-Branch PINs)
  app.get('/api/biometrics/branch-pins', async (req, res) => {
    try {
      const q = await db.query('SELECT * FROM public.employee_branch_pins ORDER BY created_at DESC');
      res.json({ success: true, branchPins: q.rows || [] });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 15. تخصيص أو تحديث كود فرع لموظف وترحيله للماكينة
  app.post('/api/biometrics/branch-pins', async (req, res) => {
    try {
      const ctx = getBiometricTenantContext(req);
      const { employeeId, branchId, deviceUserPin, notes, autoDispatch = true, companyId } = parseReqBody(req);
      if (!employeeId || !branchId || !deviceUserPin) {
        return res.status(400).json({ success: false, error: 'الموظف والفرع ورقم الـ PIN حقول مطلوبة' });
      }

      const targetCompId = companyId || ctx.companyId || 'comp_primary_default';
      const compCtx = await resolveCompanyContext(targetCompId, db);
      const pin = String(deviceUserPin).trim();

      const q = await db.query(
        `INSERT INTO public.employee_branch_pins (company_id, employee_id, branch_id, device_user_pin, notes, updated_at)
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
         ON CONFLICT (company_id, employee_id, branch_id) DO UPDATE SET
           device_user_pin = EXCLUDED.device_user_pin,
           notes = EXCLUDED.notes,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [compCtx.companyId, String(employeeId), String(branchId), pin, notes || '']
      );

      // إذا طُلب الترحيل التلقائي لماكينة هذا الفرع
      if (autoDispatch) {
        const devQ = await db.query(
          'SELECT serial_number, company_id FROM public.biometric_devices WHERE branch_id = $1 AND (company_id = $2 OR company_id IS NULL) LIMIT 1',
          [branchId, compCtx.companyId]
        );
        const devSn = devQ.rows?.[0]?.serial_number;
        if (devSn) {
          const state = await getSettingsFromStorage(compCtx.storageKey).catch(() => getSettingsFromStorage(STORAGE_KEY));
          const employees = Array.isArray(state?.employees) ? state.employees : [];
          const emp = employees.find(e => String(e.id) === String(employeeId));
          const cleanName = (emp?.name || `Emp ${pin}`).slice(0, 24);

          queueDeviceCommand(devSn, `C:${Date.now()}:DATA UPDATE USERINFO PIN=${pin}\tName=${cleanName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tVerify=0`, 'USER_MULTI_BRANCH');

          // إدراج في جدول مستخدمي الماكينة للفرع
          await db.query(
            `INSERT INTO public.biometric_device_users 
             (company_id, device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, is_active, sync_status, updated_at)
             VALUES ($1, $2, $3, $4, $5, 0, 0, TRUE, 'DISPATCHED', CURRENT_TIMESTAMP)
             ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
               company_id = EXCLUDED.company_id,
               employee_id = EXCLUDED.employee_id,
               display_name = EXCLUDED.display_name,
               is_active = TRUE,
               updated_at = CURRENT_TIMESTAMP`,
            [compCtx.companyId, devSn, String(employeeId), String(pin), cleanName]
          );

          // سحب قوالب الإصبع والوجه من الخزنة وربطها بالـ PIN الجديد
          const tplsQ = await db.query(
            'SELECT * FROM public.biometric_templates WHERE company_id = $1 AND (employee_id = $2 OR device_user_pin = $3) LIMIT 20',
            [compCtx.companyId, employeeId, emp?.code || pin]
          );

          for (let i = 0; i < (tplsQ.rows || []).length; i++) {
            const t = tplsQ.rows[i];
            if (t.template_type === 'FINGERPRINT') {
              await queueDeviceCommandAsync(devSn, `C:${Date.now() + 10 + i}:DATA UPDATE BIODATA Pin=${pin}\tNo=0\tIndex=${t.finger_id}\tValid=1\tDuress=0\tType=1\tMajorVer=${t.major_ver || '10'}\tMinorVer=0\tFormat=0\tTmp=${t.template_data}`, 'FP_DISPATCH_BIO', db, compCtx.companyId);
              await queueDeviceCommandAsync(devSn, `C:${Date.now() + 50 + i}:DATA UPDATE FINGERTMP PIN=${pin}\tFID=${t.finger_id}\tSize=${t.size || t.template_data.length}\tValid=1\tTMP=${t.template_data}`, 'FP_DISPATCH_SINGLE', db, compCtx.companyId);
            } else if (t.template_type === 'FACE') {
              await queueDeviceCommandAsync(devSn, `C:${Date.now() + 100 + i}:DATA UPDATE BIODATA Pin=${pin}\tNo=${t.finger_id || 0}\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=${t.major_ver || '7'}\tMinorVer=0\tFormat=0\tTmp=${t.template_data}`, 'FACE_DISPATCH_SINGLE', db, compCtx.companyId);
            }
          }

          io.emit('biometric:device_users_updated', { serialNumber: devSn });
        }
      }

      res.json({ success: true, mapping: q.rows[0], message: 'تم حفظ كود الفرع بنجاح وترحيله للماكينة' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 16. حذف كود فرع مخصص لموظف
  app.delete('/api/biometrics/branch-pins/:id', async (req, res) => {
    try {
      const { id } = req.params;
      await db.query('DELETE FROM public.employee_branch_pins WHERE id = $1', [id]);
      res.json({ success: true, message: 'تم حذف تخصيص كود الفرع بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── 17. مسارات وحركات الانتداب والنقل التلقائي بين الفروع (Employee Secondments & Branch IoT Automation) ───

  // دالة مساعدة لدفع البصمات لماكينة الفرع المنتدب إليه
  async function dispatchSecondmentToDevices({ employeeId, targetBranchId, secondmentId }) {
    try {
      const devQ = await db.query('SELECT serial_number FROM public.biometric_devices WHERE branch_id = $1 AND is_active = TRUE', [String(targetBranchId)]);
      const devices = devQ.rows || [];
      if (devices.length === 0) return { dispatched: 0 };

      const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => ({}));
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      const emp = employees.find(e => String(e.id) === String(employeeId) || (e.code && String(e.code) === String(employeeId)));
      const pin = emp?.code || emp?.deviceUserPin || employeeId;
      const cleanName = (emp?.name || `Emp ${pin}`).slice(0, 24);

      let dispatchedCount = 0;
      for (const dev of devices) {
        const sn = dev.serial_number;
        const now = Date.now();
        // 1. أمر إنشاء المستخدم وتفعيله
        const cmdUser = `C:${now}:DATA UPDATE USERINFO PIN=${pin}\tName=${cleanName}\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tDisable=0\tVerify=0`;
        queueDeviceCommand(sn, cmdUser, 'SECONDMENT_USER_ENABLE');

        // 2. سحب قوالب البصمة ودفعها
        const tplsQ = await db.query(
          'SELECT * FROM public.biometric_templates WHERE employee_id = $1 OR device_user_pin = $2 LIMIT 10',
          [String(employeeId), String(pin)]
        );

        (tplsQ.rows || []).forEach((t, i) => {
          if (t.template_type === 'FINGERPRINT') {
            queueDeviceCommand(sn, `C:${now + 10 + i}:DATA UPDATE BIODATA Pin=${pin}\tNo=0\tIndex=${t.finger_id}\tValid=1\tDuress=0\tType=1\tMajorVer=${t.major_ver || '10'}\tMinorVer=0\tFormat=0\tTmp=${t.template_data}`, 'SECONDMENT_FP_BIO');
            queueDeviceCommand(sn, `C:${now + 50 + i}:DATA UPDATE FINGERTMP PIN=${pin}\tFID=${t.finger_id}\tSize=${t.size || t.template_data.length}\tValid=1\tTMP=${t.template_data}`, 'SECONDMENT_FP_TMP');
          } else if (t.template_type === 'FACE') {
            queueDeviceCommand(sn, `C:${now + 100 + i}:DATA UPDATE BIODATA Pin=${pin}\tNo=0\tIndex=0\tValid=1\tDuress=0\tType=9\tMajorVer=7\tMinorVer=0\tFormat=0\tTmp=${t.template_data}`, 'SECONDMENT_FACE_BIO');
          }
        });

        // 3. توثيق في biometric_device_users
        await db.query(
          `INSERT INTO public.biometric_device_users 
           (device_serial, employee_id, device_user_pin, display_name, privilege, verify_mode, is_active, sync_status, updated_at)
           VALUES ($1, $2, $3, $4, 0, 0, TRUE, 'SECONDED', CURRENT_TIMESTAMP)
           ON CONFLICT (device_serial, device_user_pin) DO UPDATE SET
             employee_id = EXCLUDED.employee_id,
             display_name = EXCLUDED.display_name,
             is_active = TRUE,
             sync_status = 'SECONDED',
             updated_at = CURRENT_TIMESTAMP`,
          [sn, String(employeeId), String(pin), cleanName]
        );

        dispatchedCount++;
      }

      if (io) {
        devices.forEach(d => io.emit('biometric:device_users_updated', { serialNumber: d.serial_number }));
      }
      return { dispatched: dispatchedCount };
    } catch (e) {
      console.error('Error dispatching secondment biometrics:', e);
      return { dispatched: 0, error: e.message };
    }
  }

  // دالة مساعدة لتعطيل الموظف في أجهزة الفرع بعد انتهاء الانتداب
  async function revokeSecondmentFromDevices({ employeeId, targetBranchId }) {
    try {
      const devQ = await db.query('SELECT serial_number FROM public.biometric_devices WHERE branch_id = $1', [String(targetBranchId)]);
      const devices = devQ.rows || [];
      if (devices.length === 0) return { revoked: 0 };

      const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => ({}));
      const employees = Array.isArray(state?.employees) ? state.employees : [];
      const emp = employees.find(e => String(e.id) === String(employeeId) || (e.code && String(e.code) === String(employeeId)));
      const pin = emp?.code || emp?.deviceUserPin || employeeId;
      const blockedScreenName = `OFF_${pin}`.slice(0, 24);

      let revokedCount = 0;
      for (const dev of devices) {
        const sn = dev.serial_number;
        const now = Date.now();
        // أمر إيقاف الوصول للجهاز
        const cmdDisable = `C:${now}:DATA UPDATE USERINFO PIN=${pin}\tName=${blockedScreenName}\tPri=0\tPasswd=LOCK_9999\tCard=99999999\tGrp=0\tTZ=0000000000000000\tDisable=1\tVerify=4`;
        queueDeviceCommand(sn, cmdDisable, 'USER_DISABLE');

        await db.query(
          `UPDATE public.biometric_device_users 
           SET is_active = FALSE, sync_status = 'REVOKED', verify_mode = 4, updated_at = CURRENT_TIMESTAMP
           WHERE device_serial = $1 AND device_user_pin = $2`,
          [sn, String(pin)]
        );
        revokedCount++;
      }

      if (io) {
        devices.forEach(d => io.emit('biometric:device_users_updated', { serialNumber: d.serial_number }));
      }
      return { revoked: revokedCount };
    } catch (e) {
      console.error('Error revoking secondment biometrics:', e);
      return { revoked: 0, error: e.message };
    }
  }

  // 💬 إرسال رسائل الواتساب الثلاثية الفورية عند تأكيد الانتداب (الموظف، مدير الفرع الأصلي، مدير الفرع المستضيف، الإدارة)
  async function sendThreePartySecondmentWhatsAppAlert({ secondment, emp, homeBranch, targetBranch, state }) {
    try {
      const org = state?.orgSettings || {};
      const companyName = org.companyName || org.orgName || 'مجموعة الصيدليات';
      const empName = emp?.name || secondment?.employeeName || 'الموظف';
      const empCode = emp?.code || secondment?.employeeCode || '';
      const empJob = emp?.jobTitle || 'موظف';
      const homeBName = homeBranch?.name || secondment?.homeBranchName || 'الفرع الأساسي';
      const targetBName = targetBranch?.name || secondment?.targetBranchName || 'الفرع المستضيف';
      const startDate = secondment?.startDate || getEgyptDate();
      const endDate = secondment?.endDate ? secondment.endDate : (secondment?.assignmentType === 'open_ended' ? 'فترة مفتوحة مستمرة' : 'غير محدد');
      const isFixed = secondment?.scheduleType === 'fixed';
      const scheduleSummary = isFixed ? 'وردية محددة ملزمة (تحسب عليها التأخيرات)' : 'مواعيد متغيرة (ساعات عمل فعلية)';

      // 1. رسالة الموظف المنتدب
      const empPhone = emp?.phone || emp?.whatsapp || emp?.mobile;
      if (empPhone) {
        const empMsg =
          `📋 *إشعار قرار انتداب إداري رسمي*\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `عزيزنا الزميل/ة: *${empName}* (${empJob})\n` +
          `نحيطكم علماً بصدور قرار إداري بانتدابكم مؤقتاً:\n` +
          `🏢 *الفرع المنتدب إليه:* *${targetBName}*\n` +
          `🏛️ *الفرع الأساسي:* ${homeBName}\n` +
          `📅 *فترة الانتداب:* من *${startDate}* وحتى *${endDate}*\n` +
          `⚙️ *نظام الدوام:* ${scheduleSummary}\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `🧬 *تعليمات الحضور والبصمة:*\n` +
          `• تم إرسال وتفعيل بيانات بصمتكم على جهاز بصمة *${targetBName}*.\n` +
          `• يُتاح لكم الدوام التبادلي وتوثيق الحضور والانصراف بانتظام.\n` +
          `• خاضع لسياسة ولوائح الصيدلية.\n\n` +
          `مع تمنياتنا لكم بكامل التوفيق والتميز.\n` +
          `🏢 *${companyName}*`;
        await sendWhatsAppMessageDirect(empPhone, empMsg).catch(() => {});
      }

      // 2. رسالة مدير الفرع الأصلي (المُعير)
      const homeManagerPhone = homeBranch?.managerPhone || homeBranch?.phone;
      if (homeManagerPhone) {
        const homeMsg =
          `🏢 *إشعار إداري: قرار انتداب موظف من فرعكم*\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `الزميل مدير *${homeBName}* المحترم،\n` +
          `نحيطكم علماً بصدور قرار انتداب مؤقت للزميل:\n` +
          `👤 *الموظف:* *${empName}* (كود: ${empCode})\n` +
          `🏢 *الفرع المنتدب إليه:* *${targetBName}*\n` +
          `📅 *الفترة:* من *${startDate}* إلى *${endDate}*\n` +
          `📝 *سبب الانتداب:* ${secondment?.reason || 'تغطية متطلبات العمل'}\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `📌 بصمة الموظف تظل فعالة بفرعكم لدعم الدوام التبادلي والشفتات المشتركة.\n` +
          `🏢 *${companyName} - إدارة الموارد البشرية*`;
        await sendWhatsAppMessageDirect(homeManagerPhone, homeMsg).catch(() => {});
      }

      // 3. رسالة مدير الفرع المستضيف (المستقبل)
      const targetManagerPhone = targetBranch?.managerPhone || targetBranch?.phone;
      if (targetManagerPhone) {
        const targetMsg =
          `🏢 *إشعار إداري: استضافة موظف منتدب لفرعكم*\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `الزميل مدير *${targetBName}* المحترم،\n` +
          `نحيطكم علماً بانضمام الزميل لفرعكم على سبيل الانتداب:\n` +
          `👤 *الموظف:* *${empName}* (كود: ${empCode} - ${empJob})\n` +
          `🏛️ *معار من فرع:* ${homeBName}\n` +
          `📅 *فترة الانتداب:* من *${startDate}* إلى *${endDate}*\n` +
          `⚙️ *نظام العمل:* ${scheduleSummary}\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `🧬 تم تفعيل بصمة الزميل تلقائياً على ماكينة بصمة فرعكم لتسجيل الحضور والانصراف.\n` +
          `🏢 *${companyName} - إدارة الموارد البشرية*`;
        await sendWhatsAppMessageDirect(targetManagerPhone, targetMsg).catch(() => {});
      }

      // 4. نسخة المراقبة (الإدارة العامة / المالك)
      const alertConfig = org.biometricWhatsAppAlerts || {};
      const ownerPhone = alertConfig.ownerWhatsAppNumber || alertConfig.recipientPhones?.[0] || org.ownerPhone || org.adminPhone;
      if (ownerPhone && ownerPhone !== empPhone && ownerPhone !== homeManagerPhone && ownerPhone !== targetManagerPhone) {
        const ownerMsg =
          `🚨 *تنبيه إداري: إصدار قرار انتداب بين الفروع*\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `👤 *الموظف:* ${empName} (كود: ${empCode})\n` +
          `🏛️ *من:* ${homeBName} ➔ 🏢 *إلى:* ${targetBName}\n` +
          `📅 *الفترة:* ${startDate} إلى ${endDate}\n` +
          `📝 *السبب:* ${secondment?.reason || 'تغطية العمل'}\n` +
          `🧬 *حالة البصمة:* تم إرسال أمر المزامنة التلقائية للأجهزة بنجاح.`;
        await sendWhatsAppMessageDirect(ownerPhone, ownerMsg).catch(() => {});
      }
    } catch (e) {
      console.warn('[WhatsApp Secondment Alert] Error:', e.message);
    }
  }

  // 💬 إرسال رسائل الواتساب الثلاثية الفورية عند اعتماد أو جدولة النقل النهائي (الموظف، مدير الفرع القديم، مدير الفرع الجديد، الإدارة)
  async function sendThreePartyPermanentTransferWhatsAppAlert({ employee, oldBranch, targetBranch, transferDate, notes, state, isScheduled = false }) {
    try {
      const org = state?.orgSettings || {};
      const companyName = org.companyName || org.orgName || 'مجموعة الصيدليات';
      const empName = employee?.name || 'الموظف';
      const empCode = employee?.code || '';
      const empJob = employee?.jobTitle || 'موظف';
      const oldBName = oldBranch?.name || employee?.previousBranchName || 'الفرع السابق';
      const targetBName = targetBranch?.name || employee?.branchName || 'الفرع الجديد';
      const dateStr = transferDate || getEgyptDate();

      // 1. رسالة الموظف المنقول نهائياً
      const empPhone = employee?.phone || employee?.whatsapp || employee?.mobile;
      if (empPhone) {
        const empMsg = isScheduled
          ? `📋 *قرار إداري رسمي: جدولة النقل النهائي بين الفروع*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `عزيزنا الزميل/ة: *${empName}* (${empJob})\n` +
            `نحيطكم علماً بصدور قرار إداري بجدولة نقلكم نهائياً:\n` +
            `🏢 *الفرع الجديد المعتمد:* *${targetBName}*\n` +
            `🏛️ *الفرع الحالي:* ${oldBName}\n` +
            `📅 *تاريخ نفاذ النقل المقرر:* *${dateStr}*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `🧬 *تعليمات الحضور والبصمة:*\n` +
            `• ستستمرون بالعمل في فرعكم الحالي بصورة طبيعية حتى حلول تاريخ النقل المقرر.\n` +
            `• في صباح يوم (${dateStr})، سيتم تفعيل بصمتكم تلقائياً على جهاز بصمة *${targetBName}* وإيقافها بالفرع السابق مع الاحتفاظ التام بكافة مستحقاتكم.\n\n` +
            `مع أطيب تمنياتنا لكم بمسيرة مهنية موفقة.\n` +
            `🏢 *${companyName}*`
          : `📋 *قرار إداري رسمي: اعتماد النقل النهائي بين الفروع*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `عزيزنا الزميل/ة: *${empName}* (${empJob})\n` +
            `نحيطكم علماً بصدور قرار إداري بنقلكم نهائياً:\n` +
            `🏢 *الفرع الجديد المعتمد:* *${targetBName}*\n` +
            `🏛️ *الفرع السابق:* ${oldBName}\n` +
            `📅 *تاريخ سريان النقل:* *${dateStr}*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `🧬 *تعليمات الحضور والبصمة:*\n` +
            `• تم تفعيل بصمتكم رسمياً على جهاز بصمة *${targetBName}*.\n` +
            `• تم إيقاف بصمتكم بالفرع السابق مع الاحتفاظ التام بكافة مستحقاتكم وسجلاتكم السابقة.\n\n` +
            `مع أطيب تمنياتنا لكم بمسيرة مهنية موفقة في فرعكم الجديد.\n` +
            `🏢 *${companyName}*`;
        await sendWhatsAppMessageDirect(empPhone, empMsg).catch(() => {});
      }

      // 2. رسالة مدير الفرع القديم (إخلاء طرف أو جدولة نقل)
      const oldManagerPhone = oldBranch?.managerPhone || oldBranch?.phone;
      if (oldManagerPhone) {
        const oldMsg = isScheduled
          ? `🏢 *إشعار إداري: جدولة نقل نهائي لموظف*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `الزميل مدير *${oldBName}* المحترم،\n` +
            `نحيطكم علماً بأنه قد تمت جدولة النقل النهائي للزميل:\n` +
            `👤 *الموظف:* *${empName}* (كود: ${empCode})\n` +
            `🏢 *الفرع المنقول إليه:* *${targetBName}*\n` +
            `📅 *تاريخ السريان المقرر:* *${dateStr}*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `⏳ يستمر الموظف بالعمل بفرعكم حتى تاريخ السريان، وسيتم تحويل بصمته تلقائياً بالموعد المحدد.\n` +
            `🏢 *${companyName} - إدارة الموارد البشرية*`
          : `🏢 *إشعار إداري: إخلاء طرف ونقل نهائي لموظف*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `الزميل مدير *${oldBName}* المحترم،\n` +
            `نحيطكم علماً بأنه قد تم اعتماد النقل النهائي للزميل:\n` +
            `👤 *الموظف:* *${empName}* (كود: ${empCode})\n` +
            `🏢 *منقول نهائياً إلى:* *${targetBName}*\n` +
            `📅 *تاريخ السريان:* *${dateStr}*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `🔒 تم إيقاف بصمة الموظف تلقائياً من جهاز بصمة فرعكم، وكافة سجلاته وشفتاته السابقة محفوظة.\n` +
            `🏢 *${companyName} - إدارة الموارد البشرية*`;
        await sendWhatsAppMessageDirect(oldManagerPhone, oldMsg).catch(() => {});
      }

      // 3. رسالة مدير الفرع الجديد (استلام وتسكين)
      const targetManagerPhone = targetBranch?.managerPhone || targetBranch?.phone;
      if (targetManagerPhone) {
        const targetMsg = isScheduled
          ? `🏢 *إشعار إداري: جدولة انضمام موظف بالانتقال الدائم*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `الزميل مدير *${targetBName}* المحترم،\n` +
            `نحيطكم علماً بجدولة انضمام الزميل لكادر فرعكم الدائم:\n` +
            `👤 *الموظف:* *${empName}* (كود: ${empCode} - ${empJob})\n` +
            `🏛️ *منقول من فرع:* ${oldBName}\n` +
            `📅 *تاريخ بدء العمل المقرر:* *${dateStr}*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `🧬 سيتم إدراج بصمة الزميل على جهاز فرعكم آلياً في موعد السريان.\n` +
            `🏢 *${companyName} - إدارة الموارد البشرية*`
          : `🏢 *إشعار إداري: انضمام موظف بالانتقال الدائم لفرعكم*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `الزميل مدير *${targetBName}* المحترم،\n` +
            `نحيطكم علماً بانضمام الزميل رسمياً لكادر فرعكم الدائم:\n` +
            `👤 *الموظف:* *${empName}* (كود: ${empCode} - ${empJob})\n` +
            `🏛️ *منقول من فرع:* ${oldBName}\n` +
            `📅 *تاريخ بدء العمل:* *${dateStr}*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `🧬 تم تفعيل بصمة الزميل على جهاز بصمة فرعكم، وأصبح بإمكانه تسجيل الحضور والانصراف بانتظام.\n` +
            `🏢 *${companyName} - إدارة الموارد البشرية*`;
        await sendWhatsAppMessageDirect(targetManagerPhone, targetMsg).catch(() => {});
      }

      // 4. نسخة المراقبة (الإدارة / المالك)
      const alertConfig = org.biometricWhatsAppAlerts || {};
      const ownerPhone = alertConfig.ownerWhatsAppNumber || alertConfig.recipientPhones?.[0] || org.ownerPhone || org.adminPhone;
      if (ownerPhone && ownerPhone !== empPhone && ownerPhone !== oldManagerPhone && ownerPhone !== targetManagerPhone) {
        const ownerMsg = isScheduled
          ? `🚨 *تنبيه إداري: جدولة نقل دائم بين الفروع*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `👤 *الموظف:* ${empName} (كود: ${empCode})\n` +
            `🏛️ *من:* ${oldBName} ➔ 🏢 *إلى:* ${targetBName}\n` +
            `📅 *تاريخ السريان:* ${dateStr}\n` +
            `⏳ الحالة: مجدول للتنفيذ الآلي في الموعد المحدد.`
          : `🚨 *تنبيه إداري: اعتماد نقل دائم بين الفروع*\n` +
            `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
            `👤 *الموظف:* ${empName} (كود: ${empCode})\n` +
            `🏛️ *من:* ${oldBName} ➔ 🏢 *إلى:* ${targetBName}\n` +
            `📅 *تاريخ السريان:* ${dateStr}\n` +
            `🔒 *أجهزة البصمة:* تم إلغاء البصمة بالفرع القديم وتفعيلها بالفرع الجديد بنجاح.`;
        await sendWhatsAppMessageDirect(ownerPhone, ownerMsg).catch(() => {});
      }
    } catch (e) {
      console.warn('[WhatsApp Transfer Alert] Error:', e.message);
    }
  }

  function mapDbSecondmentToCamel(row) {
    if (!row) return null;
    return {
      id: String(row.id),
      employeeId: row.employee_id,
      employeeCode: row.employee_code,
      employeeName: row.employee_name,
      homeBranchId: row.home_branch_id,
      homeBranchName: row.home_branch_name,
      targetBranchId: row.target_branch_id,
      targetBranchName: row.target_branch_name,
      assignmentType: row.assignment_type || 'temporary',
      startDate: row.start_date ? String(row.start_date).slice(0, 10) : '',
      endDate: row.end_date ? String(row.end_date).slice(0, 10) : null,
      scheduleType: row.schedule_type || 'variable',
      schedule: typeof row.schedule === 'string' ? JSON.parse(row.schedule) : (row.schedule || null),
      hourlyRate: parseFloat(row.hourly_rate) || 0,
      secondmentAllowance: parseFloat(row.secondment_allowance) || 0,
      allowanceType: row.allowance_type || 'monthly',
      reason: row.reason || '',
      notes: row.notes || '',
      status: row.status || 'ACTIVE',
      biometricSynced: Boolean(row.biometric_synced),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      recalledAt: row.recalled_at,
      recallReason: row.recall_reason
    };
  }

  // 17.1 جلب قائمة الانتدابات
  app.get('/api/secondments', async (req, res) => {
    try {
      const q = await db.query('SELECT * FROM public.employee_secondments ORDER BY created_at DESC');
      res.json({ success: true, secondments: (q.rows || []).map(mapDbSecondmentToCamel) });
    } catch (err) {
      try {
        const state = await getSettingsFromStorage(STORAGE_KEY);
        res.json({ success: true, secondments: state?.secondments || [] });
      } catch (stateErr) {
        res.status(500).json({ success: false, error: err.message });
      }
    }
  });

  // 17.2 إنشاء انتداب أو نقل موظف جديد
  app.post('/api/secondments', async (req, res) => {
    try {
      const body = req.body || {};
      const {
        employeeId,
        homeBranchId,
        targetBranchId,
        assignmentType = 'temporary',
        startDate,
        endDate = null,
        scheduleType = 'variable',
        schedule = null,
        hourlyRate = 0,
        secondmentAllowance = 0,
        allowanceType = 'monthly',
        reason = '',
        notes = '',
        autoDispatchBiometrics = true
      } = body;

      if (!employeeId || !targetBranchId || !startDate) {
        return res.status(400).json({ success: false, error: 'البيانات غير مكتملة (الموظف، الفرع المستهدف، وتاريخ البدء إلزامية)' });
      }

      const state = await getSettingsFromStorage(STORAGE_KEY);
      const employees = state.employees || [];
      const branches = state.branches || [];

      const emp = employees.find(e => String(e.id) === String(employeeId) || (e.code && String(e.code) === String(employeeId)));
      if (!emp) {
        return res.status(404).json({ success: false, error: 'الموظف غير موجود بالنظام' });
      }

      const hBranch = branches.find(b => String(b.id) === String(homeBranchId || emp.branchId));
      const tBranch = branches.find(b => String(b.id) === String(targetBranchId));
      const targetBName = tBranch?.name || 'الفرع المستهدف';
      const homeBName = hBranch?.name || emp.branchName || 'الفرع الأساسي';

      const secId = `sec_${Date.now()}_${emp.id}`;

      // إذا كان نقل نهائي (Permanent Transfer)
      if (assignmentType === 'permanent_transfer') {
        const todayStr = getEgyptDate();
        const isImmediate = !startDate || startDate <= todayStr;
        const handoverHours = parseInt(body.handoverWindowHours) || 0;

        if (isImmediate) {
          let transferredEmp = null;
          const updatedEmployees = employees.map(e => {
            if (String(e.id) === String(emp.id)) {
              const oldBranchId = e.branchId || hBranch?.id || '';
              const oldBranchName = e.branchName || homeBName;
              const archiveRecord = {
                id: `arch_${oldBranchId}_${Date.now()}`,
                branchId: oldBranchId,
                branchName: oldBranchName,
                transferredAt: new Date().toISOString(),
                effectiveDate: startDate,
                salary: e.salary,
                hourlyRate: e.hourlyRate,
                role: e.jobTitle || 'موظف',
                reason: reason || 'نقل نهائي معتمد بين الفروع'
              };
              const nextArchived = Array.isArray(e.archivedBranchesDetails)
                ? [archiveRecord, ...e.archivedBranchesDetails.filter(ab => String(ab.branchId) !== String(oldBranchId))]
                : [archiveRecord];

              transferredEmp = {
                ...e,
                branchId: targetBranchId,
                branchName: targetBName,
                previousBranchId: oldBranchId,
                previousBranchName: oldBranchName,
                archivedBranchesDetails: nextArchived,
                branchesDetails: Array.isArray(e.branchesDetails)
                  ? e.branchesDetails.filter(bd => String(bd.branchId) !== String(oldBranchId))
                  : [],
                transferredAt: new Date().toISOString()
              };
              return transferredEmp;
            }
            return e;
          });

          const newSecDoc = {
            id: secId,
            employeeId: emp.id,
            employeeCode: emp.code,
            employeeName: emp.name,
            homeBranchId: hBranch?.id || emp.branchId,
            homeBranchName: homeBName,
            targetBranchId,
            targetBranchName: targetBName,
            assignmentType: 'permanent_transfer',
            startDate,
            endDate: null,
            scheduleType: 'fixed',
            reason: reason || 'نقل نهائي إلى الفرع',
            notes,
            handoverWindowHours: handoverHours,
            status: 'TRANSFERRED',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };

          try {
            await db.query(
              `INSERT INTO public.employee_secondments
               (id, employee_id, employee_code, employee_name, home_branch_id, home_branch_name, target_branch_id, target_branch_name, assignment_type, start_date, end_date, schedule_type, reason, notes, status, biometric_synced, handover_window_hours, old_device_revoked, transferred_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, CURRENT_TIMESTAMP)
               ON CONFLICT (id) DO UPDATE SET status = 'TRANSFERRED', updated_at = CURRENT_TIMESTAMP`,
              [secId, String(emp.id), emp.code, emp.name, String(hBranch?.id || emp.branchId), homeBName, String(targetBranchId), targetBName, 'permanent_transfer', startDate, null, 'fixed', reason, notes, 'TRANSFERRED', autoDispatchBiometrics, handoverHours, handoverHours === 0]
            );
          } catch (dbErr) { console.warn('⚠️ [Secondment Permanent Transfer Warn]:', dbErr.message); /* intentional: non-fatal db save */ }

          const updatedSecondments = [newSecDoc, ...(state.secondments || []).filter(s => String(s.id) !== String(secId))];
          state.employees = updatedEmployees;
          state.secondments = updatedSecondments;
          await saveSettingsToStorage(STORAGE_KEY, state, 'permanent-transfer');

          if (autoDispatchBiometrics) {
            // 1. تفعيل في جهاز الفرع الجديد
            await dispatchSecondmentToDevices({ employeeId: emp.id, targetBranchId, secondmentId: secId });
            // 2. إذا كانت فترة التسليم فورية (0 ساعات)، يتم الإيقاف الفوري بالفرع السابق
            if (handoverHours === 0 && (hBranch?.id || emp.branchId)) {
              await revokeSecondmentFromDevices({ employeeId: emp.id, targetBranchId: hBranch?.id || emp.branchId });
            }
          }

          // إرسال رسائل الواتساب الثلاثية لقرار النقل النهائي
          sendThreePartyPermanentTransferWhatsAppAlert({
            employee: transferredEmp || { ...emp, branchId: targetBranchId, branchName: targetBName },
            oldBranch: hBranch,
            targetBranch: tBranch,
            transferDate: startDate,
            notes,
            state,
            isScheduled: false
          });

          if (io) {
            io.emit('entity:changed', { entityType: 'employees', action: 'transferred', employee: transferredEmp });
            io.emit('entity:changed', { entityType: 'secondments', entityId: secId, action: 'transferred', data: newSecDoc, secondment: newSecDoc });
          }
          return res.json({ success: true, secondment: newSecDoc, employee: transferredEmp, message: `تم نقل الموظف نهائياً إلى ${targetBName} بنجاح` });
        } else {
          // النقل المجدول لتاريخ مستقبلي: لا نغير فرع الموظف الآن، بل نجدوله
          const scheduledSecDoc = {
            id: secId,
            employeeId: emp.id,
            employeeCode: emp.code,
            employeeName: emp.name,
            homeBranchId: hBranch?.id || emp.branchId,
            homeBranchName: homeBName,
            targetBranchId,
            targetBranchName: targetBName,
            assignmentType: 'permanent_transfer',
            startDate,
            endDate: null,
            scheduleType: 'fixed',
            reason: reason || 'نقل نهائي مجدول',
            notes,
            handoverWindowHours: handoverHours,
            status: 'SCHEDULED',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };

          try {
            await db.query(
              `INSERT INTO public.employee_secondments
               (id, employee_id, employee_code, employee_name, home_branch_id, home_branch_name, target_branch_id, target_branch_name, assignment_type, start_date, end_date, schedule_type, reason, notes, status, biometric_synced, handover_window_hours, old_device_revoked)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
               ON CONFLICT (id) DO UPDATE SET status = 'SCHEDULED', updated_at = CURRENT_TIMESTAMP`,
              [secId, String(emp.id), emp.code, emp.name, String(hBranch?.id || emp.branchId), homeBName, String(targetBranchId), targetBName, 'permanent_transfer', startDate, null, 'fixed', reason, notes, 'SCHEDULED', autoDispatchBiometrics, handoverHours, false]
            );
          } catch (dbErr) { console.warn('⚠️ [Secondment Scheduled Transfer DB Warn]:', dbErr.message); }

          const updatedSecondments = [scheduledSecDoc, ...(state.secondments || []).filter(s => String(s.id) !== String(secId))];
          state.secondments = updatedSecondments;
          await saveSettingsToStorage(STORAGE_KEY, state, 'scheduled-transfer');

          // إرسال إشعار الجدولة المسبق
          sendThreePartyPermanentTransferWhatsAppAlert({
            employee: emp,
            oldBranch: hBranch,
            targetBranch: tBranch,
            transferDate: startDate,
            notes: (notes ? notes + ' | ' : '') + 'قرار مجدول للتنفيذ الآلي بتاريخ ' + startDate,
            state,
            isScheduled: true
          });

          if (io) {
            io.emit('entity:changed', { entityType: 'secondments', entityId: secId, action: 'scheduled', data: scheduledSecDoc, secondment: scheduledSecDoc });
          }
          return res.json({
            success: true,
            secondment: scheduledSecDoc,
            employee: emp,
            scheduled: true,
            message: `تمت جدولة قرار النقل النهائي للزميل ${emp.name} إلى ${targetBName} ليُنفذ آلياً بتاريخ ${startDate}`
          });
        }
      }

      // إذا كان انتداباً مؤقتاً أو مفتوحاً
      const newSecDoc = {
        id: secId,
        employeeId: emp.id,
        employeeCode: emp.code,
        employeeName: emp.name,
        homeBranchId: hBranch?.id || emp.branchId,
        homeBranchName: homeBName,
        targetBranchId,
        targetBranchName: targetBName,
        assignmentType,
        startDate,
        endDate: assignmentType === 'open_ended' ? null : endDate,
        scheduleType,
        schedule: scheduleType === 'fixed' ? schedule : null,
        hourlyRate: parseFloat(hourlyRate) || 0,
        secondmentAllowance: parseFloat(secondmentAllowance) || 0,
        allowanceType,
        reason,
        notes,
        status: 'ACTIVE',
        biometricSynced: autoDispatchBiometrics,
        createdAt: new Date().toISOString()
      };

      let updatedRosters = [...(state.rosters || [])];
      if (scheduleType === 'fixed' && schedule && Object.keys(schedule).length > 0) {
        const monthKey = startDate.slice(0, 7);
        const rosterId = `roster_sec_${emp.id}_${targetBranchId}_${monthKey}`;
        const secRoster = {
          id: rosterId,
          employeeId: emp.id,
          employeeCode: emp.code,
          employeeName: emp.name,
          branchId: targetBranchId,
          branchName: targetBName,
          month: monthKey,
          isSecondmentRoster: true,
          secondmentId: secId,
          schedule,
          status: 'approved',
          adminApproved: true,
          updatedAt: new Date().toISOString()
        };
        updatedRosters = [secRoster, ...updatedRosters.filter(r => r.id !== rosterId)];
      }

      try {
        await db.query(
          `INSERT INTO public.employee_secondments
           (id, employee_id, employee_code, employee_name, home_branch_id, home_branch_name, target_branch_id, target_branch_name, assignment_type, start_date, end_date, schedule_type, schedule, hourly_rate, secondment_allowance, allowance_type, reason, notes, status, biometric_synced)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
          [secId, String(emp.id), emp.code, emp.name, String(hBranch?.id || emp.branchId), homeBName, String(targetBranchId), targetBName, assignmentType, startDate, endDate, scheduleType, schedule ? JSON.stringify(schedule) : null, parseFloat(hourlyRate) || 0, parseFloat(secondmentAllowance) || 0, allowanceType, reason, notes, 'ACTIVE', autoDispatchBiometrics]
        );
      } catch (dbErr) { console.warn('⚠️ [Secondment Insert Warn]:', dbErr.message); /* intentional: non-fatal db save */ }

      const updatedSecondments = [newSecDoc, ...(state.secondments || []).filter(s => s.id !== secId)];
      state.secondments = updatedSecondments;
      state.rosters = updatedRosters;
      await saveSettingsToStorage(STORAGE_KEY, state, 'secondment-create');

      if (autoDispatchBiometrics) {
        dispatchSecondmentToDevices({ employeeId: emp.id, targetBranchId, secondmentId: secId });
      }

      // إرسال رسائل الواتساب الثلاثية الفورية لقرار الانتداب
      sendThreePartySecondmentWhatsAppAlert({
        secondment: newSecDoc,
        emp,
        homeBranch: hBranch,
        targetBranch: tBranch,
        state
      });

      if (io) io.emit('entity:changed', { entityType: 'secondments', entityId: secId, action: 'created', data: newSecDoc, secondment: newSecDoc });
      res.json({ success: true, secondment: newSecDoc, message: `تم تسجيل انتداب الموظف إلى ${targetBName} بنجاح` });
    } catch (err) {
      console.error('Error creating secondment:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 17.3 إنهاء الانتداب واستدعاء الموظف لفرعه الأصلي
  app.post('/api/secondments/recall', async (req, res) => {
    try {
      const { secondmentId, recallReason = '' } = req.body;
      if (!secondmentId) {
        return res.status(400).json({ success: false, error: 'رقم الانتداب مطلوب' });
      }

      const state = await getSettingsFromStorage(STORAGE_KEY);
      const secondments = state.secondments || [];
      const targetSec = secondments.find(s => String(s.id) === String(secondmentId));

      if (!targetSec) {
        return res.status(404).json({ success: false, error: 'لم يتم العثور على سجل الانتداب' });
      }

      const updatedSecondments = secondments.map(s => {
        if (String(s.id) === String(secondmentId)) {
          return {
            ...s,
            status: 'RECALLED',
            recalledAt: new Date().toISOString(),
            recallReason: recallReason || 'استدعاء إداري مبكر للفرع الأساسي'
          };
        }
        return s;
      });

      try {
        await db.query(
          `UPDATE public.employee_secondments
           SET status = 'RECALLED', recalled_at = CURRENT_TIMESTAMP, recall_reason = $1, updated_at = CURRENT_TIMESTAMP
           WHERE id = $2`,
          [recallReason || 'استدعاء إداري مبكر', secondmentId]
        );
      } catch (dbErr) { console.warn('⚠️ [Secondment Recall Warn]:', dbErr.message); /* intentional: non-fatal db save */ }

      state.secondments = updatedSecondments;
      await saveSettingsToStorage(STORAGE_KEY, state, 'secondment-recall');

      await revokeSecondmentFromDevices({
        employeeId: targetSec.employeeId,
        targetBranchId: targetSec.targetBranchId
      });

      if (io) io.emit('entity:changed', { entityType: 'secondments', entityId: secondmentId, action: 'recalled', data: { id: secondmentId, status: 'RECALLED', recalledAt: new Date().toISOString(), recallReason: recallReason || 'استدعاء إداري مبكر للفرع الأساسي' }, secondmentId });
      res.json({ success: true, message: 'تم استدعاء الموظف بنجاح وإيقاف صلاحية البصمة بالفرع المستضيف' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 17.4 تمديد فترة الانتداب
  app.post('/api/secondments/extend', async (req, res) => {
    try {
      const { secondmentId, newEndDate, extendReason = '' } = req.body;
      if (!secondmentId || !newEndDate) {
        return res.status(400).json({ success: false, error: 'رقم الانتداب وتاريخ الانتهاء الجديد مطلوبان' });
      }

      const state = await getSettingsFromStorage(STORAGE_KEY);
      const secondments = state.secondments || [];
      const updatedSecondments = secondments.map(s => {
        if (String(s.id) === String(secondmentId)) {
          return {
            ...s,
            endDate: newEndDate,
            assignmentType: 'temporary',
            status: 'ACTIVE',
            notes: (s.notes ? s.notes + ' | ' : '') + `تم التمديد حتى ${newEndDate} (${extendReason || 'قرار إداري'})`,
            updatedAt: new Date().toISOString()
          };
        }
        return s;
      });

      try {
        await db.query(
          `UPDATE public.employee_secondments
           SET end_date = $1, status = 'ACTIVE', updated_at = CURRENT_TIMESTAMP
           WHERE id = $2`,
          [newEndDate, secondmentId]
        );
      } catch (dbErr) { console.warn('⚠️ [Secondment Extension Warn]:', dbErr.message); /* intentional: non-fatal db save */ }

      state.secondments = updatedSecondments;
      await saveSettingsToStorage(STORAGE_KEY, state, 'secondment-extend');

      if (io) io.emit('entity:changed', { entityType: 'secondments', entityId: secondmentId, action: 'extended', data: { id: secondmentId, endDate: newEndDate, status: 'ACTIVE' }, secondmentId, newEndDate });
      res.json({ success: true, message: `تم تمديد الانتداب بنجاح حتى ${newEndDate}` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 17.5 تعديل بيانات وتاريخ الانتداب القائم
  app.put('/api/secondments/:id', async (req, res) => {
    try {
      const secondmentId = req.params.id;
      const body = req.body || {};
      const {
        startDate,
        endDate,
        assignmentType = 'temporary',
        scheduleType = 'variable',
        schedule = null,
        hourlyRate = 0,
        secondmentAllowance = 0,
        allowanceType = 'monthly',
        reason = '',
        notes = ''
      } = body;

      if (!secondmentId) {
        return res.status(400).json({ success: false, error: 'معرف الانتداب مطلوب' });
      }

      const state = await getSettingsFromStorage(STORAGE_KEY);
      const secondments = state.secondments || [];
      const idx = secondments.findIndex(s => String(s.id) === String(secondmentId));
      if (idx === -1) {
        return res.status(404).json({ success: false, error: 'سجل الانتداب غير موجود' });
      }

      const existingSec = secondments[idx];
      const updatedSec = {
        ...existingSec,
        startDate: startDate || existingSec.startDate,
        endDate: assignmentType === 'open_ended' ? null : (endDate !== undefined ? endDate : existingSec.endDate),
        assignmentType,
        scheduleType,
        schedule: scheduleType === 'fixed' ? (schedule || existingSec.schedule) : null,
        hourlyRate: parseFloat(hourlyRate) || 0,
        secondmentAllowance: parseFloat(secondmentAllowance) || 0,
        allowanceType,
        reason: reason !== undefined ? reason : existingSec.reason,
        notes: notes !== undefined ? notes : existingSec.notes,
        updatedAt: new Date().toISOString()
      };

      secondments[idx] = updatedSec;
      state.secondments = secondments;

      // تحديث أو إزالة الروستر المرتبط إذا تغير نظام الدوام
      if (Array.isArray(state.rosters)) {
        if (scheduleType === 'fixed' && updatedSec.schedule) {
          const monthKey = (updatedSec.startDate || '').slice(0, 7);
          const rId = `roster_sec_${updatedSec.employeeId}_${updatedSec.targetBranchId}_${monthKey}`;
          const existingRosterIdx = state.rosters.findIndex(r => r && (r.id === rId || r.secondmentId === secondmentId));
          const newRosterObj = {
            id: rId,
            employeeId: updatedSec.employeeId,
            employeeCode: updatedSec.employeeCode,
            employeeName: updatedSec.employeeName,
            branchId: updatedSec.targetBranchId,
            branchName: updatedSec.targetBranchName,
            month: monthKey,
            isSecondmentRoster: true,
            secondmentId,
            schedule: updatedSec.schedule,
            status: 'approved',
            adminApproved: true,
            updatedAt: new Date().toISOString()
          };
          if (existingRosterIdx >= 0) {
            state.rosters[existingRosterIdx] = newRosterObj;
          } else {
            state.rosters.push(newRosterObj);
          }
        } else if (scheduleType === 'variable') {
          state.rosters = state.rosters.filter(r => r && r.secondmentId !== secondmentId);
        }
      }

      try {
        await db.query(
          `UPDATE public.employee_secondments
           SET start_date = $1, end_date = $2, assignment_type = $3, schedule_type = $4,
               schedule = $5, hourly_rate = $6, secondment_allowance = $7, allowance_type = $8,
               reason = $9, notes = $10, updated_at = CURRENT_TIMESTAMP
           WHERE id = $11`,
          [
            updatedSec.startDate,
            updatedSec.endDate,
            assignmentType,
            scheduleType,
            updatedSec.schedule ? JSON.stringify(updatedSec.schedule) : null,
            updatedSec.hourlyRate,
            updatedSec.secondmentAllowance,
            allowanceType,
            updatedSec.reason,
            updatedSec.notes,
            secondmentId
          ]
        );
      } catch (dbErr) { console.warn('⚠️ [Secondment Update Warn]:', dbErr.message); /* intentional: non-fatal db save */ }

      await saveSettingsToStorage(STORAGE_KEY, state, 'secondment-update');

      if (io) io.emit('entity:changed', { entityType: 'secondments', entityId: secondmentId, action: 'updated', data: updatedSec, secondment: updatedSec });
      res.json({ success: true, secondment: updatedSec, message: 'تم تحديث بيانات الانتداب بنجاح' });
    } catch (err) {
      console.error('Error updating secondment:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 17.6 الحذف المنطقي الآمن للانتداب (Soft Delete & Device Revoke)
  app.delete('/api/secondments/:id', async (req, res) => {
    try {
      const secondmentId = req.params.id;
      if (!secondmentId) {
        return res.status(400).json({ success: false, error: 'معرف الانتداب مطلوب' });
      }

      const state = await getSettingsFromStorage(STORAGE_KEY);
      const secondments = state.secondments || [];
      const targetSec = secondments.find(s => String(s.id) === String(secondmentId));

      if (!targetSec) {
        return res.status(404).json({ success: false, error: 'سجل الانتداب غير موجود' });
      }

      // إلغاء الانتداب منطقياً من الحالة
      const updatedSecondments = secondments.filter(s => String(s.id) !== String(secondmentId));
      state.secondments = updatedSecondments;

      // سحب أي روستر مرتبط بهذا الانتداب
      if (Array.isArray(state.rosters)) {
        state.rosters = state.rosters.filter(r => r && r.secondmentId !== secondmentId);
      }

      try {
        await db.query(
          `UPDATE public.employee_secondments
           SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [secondmentId]
        );
      } catch (dbErr) { console.warn('⚠️ [Secondment Delete Warn]:', dbErr.message); /* intentional: non-fatal db save */ }

      await saveSettingsToStorage(STORAGE_KEY, state, 'secondment-delete');

      // إرسال أمر فوري لإلغاء وتعطيل البصمة بالفرع المستهدف
      await revokeSecondmentFromDevices({
        employeeId: targetSec.employeeId,
        targetBranchId: targetSec.targetBranchId
      });

      if (io) io.emit('entity:changed', { entityType: 'secondments', entityId: secondmentId, action: 'deleted', secondmentId });
      res.json({ success: true, message: 'تم إلغاء الانتداب وسحب البصمة من جهاز الفرع بنجاح' });
    } catch (err) {
      console.error('Error deleting secondment:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 17.7 استخراج ملخص حساب الموظف بالفرع القديم قبل النقل النهائي (Settlement Review)
  app.get('/api/secondments/:id/settlement-review', async (req, res) => {
    try {
      const secondmentId = req.params.id;
      const state = await getSettingsFromStorage(STORAGE_KEY);
      const employees = state.employees || [];
      const branches = state.branches || [];
      const secondments = state.secondments || [];

      let targetSec = secondments.find(s => String(s.id) === String(secondmentId));
      let emp = null;
      let homeBranch = null;
      let targetBranch = null;

      if (targetSec) {
        emp = employees.find(e => String(e.id) === String(targetSec.employeeId) || (e.code && String(e.code) === String(targetSec.employeeCode)));
        homeBranch = branches.find(b => String(b.id) === String(targetSec.homeBranchId || emp?.branchId));
        targetBranch = branches.find(b => String(b.id) === String(targetSec.targetBranchId));
      } else {
        // دعم البحث بـ Query Params
        const { employeeId, targetBranchId } = req.query;
        if (employeeId) {
          emp = employees.find(e => String(e.id) === String(employeeId) || (e.code && String(e.code) === String(employeeId)));
          if (emp) {
            homeBranch = branches.find(b => String(b.id) === String(emp.branchId));
            targetBranch = branches.find(b => String(b.id) === String(targetBranchId));
          }
        }
      }

      if (!emp) {
        return res.status(404).json({ success: false, error: 'الموظف غير موجود بالنظام' });
      }

      const oldBranchId = String(homeBranch?.id || emp.branchId || '');
      const shifts = state.shifts || [];
      const currentMonthStr = getEgyptDate().slice(0, 7);

      // استخراج الشفتات المنجزة بالفرع القديم للشهر الحالي
      const oldBranchShifts = shifts.filter(s => {
        if (!s || !s.date || !s.date.startsWith(currentMonthStr)) return false;
        const matchEmp = String(s.employeeId) === String(emp.id) || (emp.code && String(s.employeeCode) === String(emp.code));
        if (!matchEmp) return false;
        return String(s.branchId || emp.branchId) === oldBranchId;
      });

      const totalOldBranchHours = oldBranchShifts.reduce((acc, s) => {
        const h = parseFloat(s.hours || s.actualWorkedHours || s.regularHours) || 0;
        return acc + h;
      }, 0);

      // حساب أجر الساعة الأساسي
      const baseSal = parseFloat(emp.salary) || 0;
      const workDays = parseFloat(emp.workDaysPerMonth || emp.workDays) || 26;
      const workHours = parseFloat(emp.workHoursPerDay || emp.workHours) || 8;
      const hourlyRate = baseSal >= 200 ? (workDays > 0 ? (baseSal / workDays) / workHours : 0) : baseSal;
      const accruedOldBranchPay = Math.round(totalOldBranchHours * hourlyRate * 100) / 100;

      // السلف والخصومات المعلقة
      const adjustments = state.adjustments || [];
      const empAdjustments = adjustments.filter(a => {
        if (!a) return false;
        const matchEmp = String(a.employeeId) === String(emp.id) || (emp.code && String(a.employeeCode) === String(emp.code));
        if (!matchEmp) return false;
        return a.date && a.date.startsWith(currentMonthStr);
      });

      const totalLoans = empAdjustments
        .filter(a => a.type === 'loan' || a.type === 'advance')
        .reduce((sum, a) => sum + (parseFloat(a.amount) || 0), 0);

      const totalDeductions = empAdjustments
        .filter(a => a.type === 'deduction' || a.type === 'penalty')
        .reduce((sum, a) => sum + (parseFloat(a.amount) || 0), 0);

      res.json({
        success: true,
        settlement: {
          employeeId: emp.id,
          employeeCode: emp.code,
          employeeName: emp.name,
          jobTitle: emp.jobTitle || 'موظف',
          currentSalary: baseSal,
          hourlyRate: Math.round(hourlyRate * 100) / 100,
          workDaysPerMonth: workDays,
          workHoursPerDay: workHours,
          annualLeaveBalance: emp.annualLeaveBalance || 21,
          oldBranchId,
          oldBranchName: homeBranch?.name || emp.branchName || 'الفرع السابق',
          targetBranchId: targetBranch?.id || targetSec?.targetBranchId || '',
          targetBranchName: targetBranch?.name || targetSec?.targetBranchName || 'الفرع المستهدف',
          currentMonth: currentMonthStr,
          oldBranchShiftsCount: oldBranchShifts.length,
          totalOldBranchHours: Math.round(totalOldBranchHours * 100) / 100,
          accruedOldBranchPay,
          totalLoans,
          totalDeductions,
          secondmentId: targetSec?.id || null
        }
      });
    } catch (err) {
      console.error('Error fetching settlement review:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 17.8 تأكيد النقل النهائي وترحيل الحساب وإيقاف بصمة الفرع القديم
  app.post('/api/secondments/transfer-confirm', async (req, res) => {
    try {
      const {
        secondmentId,
        employeeId,
        targetBranchId,
        effectiveDate,
        newSalary,
        newHourlyRate,
        notes = ''
      } = req.body || {};

      if (!employeeId || !targetBranchId) {
        return res.status(400).json({ success: false, error: 'الموظف والفرع المنقول إليه إلزاميان' });
      }

      const state = await getSettingsFromStorage(STORAGE_KEY);
      const employees = state.employees || [];
      const branches = state.branches || [];
      const secondments = state.secondments || [];

      const empIdx = employees.findIndex(e => String(e.id) === String(employeeId) || (e.code && String(e.code) === String(employeeId)));
      if (empIdx === -1) {
        return res.status(404).json({ success: false, error: 'الموظف غير موجود بالنظام' });
      }

      const emp = employees[empIdx];
      const oldBranchId = String(emp.branchId || '');
      const oldBranch = branches.find(b => String(b.id) === oldBranchId);
      const targetBranch = branches.find(b => String(b.id) === String(targetBranchId));
      const targetBName = targetBranch?.name || 'الفرع الجديد';
      const oldBName = oldBranch?.name || emp.branchName || 'الفرع السابق';
      const transferDate = effectiveDate || getEgyptDate();

      // 1. تحديث الفرع الأساسي للموظف وأرشفة الفرع السابق في archivedBranchesDetails لحفظ السجلات التاريخية
      const archiveRecord = {
        id: `arch_${oldBranchId}_${Date.now()}`,
        branchId: oldBranchId,
        branchName: oldBName,
        transferredAt: new Date().toISOString(),
        effectiveDate: transferDate,
        salary: emp.salary,
        hourlyRate: emp.hourlyRate,
        role: emp.jobTitle || 'موظف',
        reason: notes || 'نقل نهائي معتمد بين الفروع'
      };
      const nextArchived = Array.isArray(emp.archivedBranchesDetails)
        ? [archiveRecord, ...emp.archivedBranchesDetails.filter(ab => String(ab.branchId) !== String(oldBranchId))]
        : [archiveRecord];

      const updatedEmp = {
        ...emp,
        branchId: targetBranchId,
        branchName: targetBName,
        previousBranchId: oldBranchId,
        previousBranchName: oldBName,
        archivedBranchesDetails: nextArchived,
        branchesDetails: Array.isArray(emp.branchesDetails)
          ? emp.branchesDetails.filter(bd => String(bd.branchId) !== String(oldBranchId))
          : [],
        transferredAt: new Date().toISOString(),
        transferEffectiveDate: transferDate,
        notes: (emp.notes ? emp.notes + ' | ' : '') + `تم نقله نهائياً من ${oldBName} إلى ${targetBName} بتاريخ ${transferDate}`
      };

      if (newSalary !== undefined && newSalary !== '' && parseFloat(newSalary) > 0) {
        updatedEmp.salary = parseFloat(newSalary);
      }
      if (newHourlyRate !== undefined && newHourlyRate !== '' && parseFloat(newHourlyRate) > 0) {
        updatedEmp.hourlyRate = parseFloat(newHourlyRate);
      }

      employees[empIdx] = updatedEmp;
      state.employees = employees;

      // 2. تحديث سجل الانتداب إن وجد أو إنشاء وثيقة نقل نهائي
      const secId = secondmentId || `sec_transfer_${Date.now()}_${emp.id}`;
      let targetSecFound = false;
      const updatedSecondments = secondments.map(s => {
        if (String(s.id) === String(secondmentId)) {
          targetSecFound = true;
          return {
            ...s,
            status: 'TRANSFERRED',
            assignmentType: 'permanent_transfer',
            targetBranchId,
            targetBranchName: targetBName,
            updatedAt: new Date().toISOString(),
            notes: (s.notes ? s.notes + ' | ' : '') + `نقل نهائي معتمد بتاريخ ${transferDate} (${notes || 'اعتماد إداري'})`
          };
        }
        return s;
      });

      if (!targetSecFound) {
        updatedSecondments.unshift({
          id: secId,
          employeeId: emp.id,
          employeeCode: emp.code,
          employeeName: emp.name,
          homeBranchId: oldBranchId,
          homeBranchName: oldBName,
          targetBranchId,
          targetBranchName: targetBName,
          assignmentType: 'permanent_transfer',
          startDate: transferDate,
          endDate: null,
          scheduleType: 'fixed',
          reason: notes || 'قرار نقل دائم ونهائي بين الفروع',
          status: 'TRANSFERRED',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
      }

      state.secondments = updatedSecondments;
      await saveSettingsToStorage(STORAGE_KEY, state, 'permanent-transfer-confirm');

      // 3. تحديث PostgreSQL
      try {
        await db.query(
          `INSERT INTO public.employee_secondments
           (id, employee_id, employee_code, employee_name, home_branch_id, home_branch_name, target_branch_id, target_branch_name, assignment_type, start_date, end_date, schedule_type, reason, notes, status, biometric_synced, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, 'fixed', $11, $12, 'TRANSFERRED', TRUE, CURRENT_TIMESTAMP)
           ON CONFLICT (id) DO UPDATE SET
             status = 'TRANSFERRED',
             assignment_type = 'permanent_transfer',
             updated_at = CURRENT_TIMESTAMP`,
          [secId, String(emp.id), emp.code, emp.name, oldBranchId, oldBName, String(targetBranchId), targetBName, 'permanent_transfer', transferDate, notes || 'نقل نهائي', notes]
        );
      } catch (dbErr) { console.warn('⚠️ [Secondment Old Branch Transfer Warn]:', dbErr.message); /* intentional: non-fatal db save */ }

      // 4. إرسال أمر إيقاف البصمة فوراً لجهاز الفرع القديم
      if (oldBranchId) {
        await revokeSecondmentFromDevices({
          employeeId: emp.id,
          targetBranchId: oldBranchId
        });
      }

      // 5. تأكيد إرسال وتفعيل البصمة على جهاز الفرع الجديد
      await dispatchSecondmentToDevices({
        employeeId: emp.id,
        targetBranchId,
        secondmentId: secId
      });

      // 6. إرسال رسائل الواتساب الثلاثية لقرار النقل النهائي
      sendThreePartyPermanentTransferWhatsAppAlert({
        employee: updatedEmp,
        oldBranch,
        targetBranch,
        transferDate,
        notes,
        state
      });

      if (io) {
        io.emit('entity:changed', { entityType: 'employees', action: 'transferred', employee: updatedEmp });
        io.emit('entity:changed', { entityType: 'secondments', action: 'transferred', secondmentId: secId });
      }

      res.json({
        success: true,
        message: `تم نقل الموظف نهائياً إلى فرع ${targetBName} بنجاح وإيقاف بصمته بالفرع السابق`,
        employee: updatedEmp
      });
    } catch (err) {
      console.error('Error confirming transfer:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // إرسال قرار الانتداب أو النقل مع مستند PDF رسمي عبر الواتساب
  app.post('/api/secondments/:id/send-whatsapp', async (req, res) => {
    try {
      const { id } = req.params;
      const { phone, message, pdfHtml, fileName } = req.body;
      if (!phone) {
        return res.status(400).json({ success: false, error: 'رقم هاتف المستلم مطلوب.' });
      }

      const sent = await sendWhatsAppMessageDirect(phone, message, {
        pdfHtml,
        fileName: fileName || `قرار_إداري_${id}.pdf`
      });

      if (!sent) {
        return res.status(502).json({
          success: false,
          error: 'تعذر إرسال المستند عبر خادم الواتساب. تأكد من تشغيل جلسة الواتساب وسلامة رقم الهاتف.'
        });
      }

      // توثيق وقت وعدد مرات الإرسال في قاعدة البيانات
      await db.query(
        `UPDATE public.employee_secondments 
         SET last_whatsapp_sent_at = CURRENT_TIMESTAMP, 
             whatsapp_sent_count = COALESCE(whatsapp_sent_count, 0) + 1 
         WHERE id = $1`,
        [id]
      ).catch(() => {});

      res.json({
        success: true,
        message: 'تم إرسال القرار الإداري ومستند الـ PDF بنجاح عبر الواتساب',
        sentAt: new Date().toISOString()
      });
    } catch (err) {
      console.error('Error in send-whatsapp for secondment:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // استعلام الانتداب الجغرافي الذكي لتطبيق الموظفين (Smart Geofenced Roaming)
  app.get('/api/secondments/active-geofence/:employeeId', async (req, res) => {
    try {
      const { employeeId } = req.params;
      const todayStr = getEgyptDate();
      const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
      if (!state) return res.json({ hasSecondmentToday: false });

      const empIdStr = String(employeeId);
      const emp = (state.employees || []).find(e => String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr));
      if (!emp) return res.json({ hasSecondmentToday: false });

      // فحص الانتداب النشط
      const secondments = state.secondments || [];
      const activeSec = secondments.find(s => {
        if (!s || s.status !== 'ACTIVE') return false;
        const matchEmp = String(s.employeeId) === empIdStr || (emp.code && String(s.employeeCode) === String(emp.code));
        if (!matchEmp) return false;
        if (s.startDate && s.startDate > todayStr) return false;
        if (s.endDate && s.endDate < todayStr) return false;
        return true;
      });

      if (!activeSec) {
        return res.json({ hasSecondmentToday: false });
      }

      const targetBranch = (state.branches || []).find(b => String(b.id) === String(activeSec.targetBranchId));
      if (!targetBranch) {
        return res.json({ hasSecondmentToday: false });
      }

      res.json({
        hasSecondmentToday: true,
        secondmentId: activeSec.id,
        assignmentType: activeSec.assignmentType,
        targetBranch: {
          id: targetBranch.id,
          name: targetBranch.name,
          latitude: targetBranch.latitude || targetBranch.lat || null,
          longitude: targetBranch.longitude || targetBranch.lng || null,
          radius: targetBranch.radius || targetBranch.geofenceRadius || 150
        }
      });
    } catch (err) {
      console.error('Error fetching secondment geofence:', err);
      res.status(500).json({ hasSecondmentToday: false, error: err.message });
    }
  });

  // 17.5 الفاحص الآلي لانتهاء فترات الانتداب والتنبيه الاستباقي (Automated Expiry & 48h Watchdog)
  async function runSecondmentExpiryCheck() {
    try {
      const todayStr = getEgyptDate();

      // 🌟 تنبيه استباقي قبل 48 ساعة من انتهاء الانتداب (المقترح 2)
      const afterTwoDays = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      const preExpiryQuery = await db.query(
        `SELECT s.*
         FROM public.employee_secondments s
         WHERE s.status = 'ACTIVE' 
           AND s.assignment_type = 'temporary' 
           AND s.end_date IS NOT NULL 
           AND s.end_date <= $1 
           AND s.end_date >= $2
           AND (s.notified_48h IS NOT TRUE)`,
        [afterTwoDays, todayStr]
      ).catch(() => ({ rows: [] }));

      const preExpiryList = preExpiryQuery.rows || [];
      for (const sec of preExpiryList) {
        try {
          const ownerPhone = activeBiometricTimeConfig?.whatsapp_phone;
          const msg = `⏳ *[تنبيه إداري استباقي - اقتراب انتهاء انتداب رسمي]*\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `👤 الموظف: *${sec.employee_name || sec.employee_id}*\n` +
            `🏢 الفرع الأساسي: *${sec.home_branch_name || 'الفرع المعير'}*\n` +
            `🏥 الفرع المنتدب إليه: *${sec.target_branch_name || 'الفرع المستضيف'}*\n` +
            `📅 تاريخ الانتهاء المقرر: *${sec.end_date}* (خلال 48 ساعة)\n\n` +
            `⚠️ يرجى الدخول لمنظومة الموارد البشرية لاتخاذ الإجراء المطلوب:\n` +
            `• تمديد فترة الانتداب.\n` +
            `• إنهاء واستدعاء الموظف لفرعه الأصلي.\n` +
            `• أو تحويله إلى نقل نهائي معتمد.`;

          if (ownerPhone) await sendWhatsAppMessageDirect(ownerPhone, msg).catch(() => {});
          if (sec.target_branch_phone) await sendWhatsAppMessageDirect(sec.target_branch_phone, msg).catch(() => {});

          await db.query(
            `UPDATE public.employee_secondments SET notified_48h = true, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
            [sec.id]
          ).catch(() => {});
        } catch (errPre) {
          console.warn(`[Secondment 48h Watchdog] Warning for ${sec.id}:`, errPre.message);
        }
      }

      // 🌟 فحص وسحب الانتدابات المنتهية فعلياً
      const q = await db.query(
        `SELECT s.*
         FROM public.employee_secondments s
         WHERE s.status = 'ACTIVE' AND s.assignment_type = 'temporary' AND s.end_date IS NOT NULL AND s.end_date < $1`,
        [todayStr]
      );
      const expiredList = q.rows || [];
      if (expiredList.length === 0) return;

      console.log(`⏱️ [Secondment Watchdog] عثر على (${expiredList.length}) انتداب منتهي الصلاحية، جاري إيقاف البصمات وإغلاق الانتداب...`);
      for (const sec of expiredList) {
        await revokeSecondmentFromDevices({
          employeeId: sec.employee_id,
          targetBranchId: sec.target_branch_id
        });
        await db.query(
          `UPDATE public.employee_secondments SET status = 'EXPIRED', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [sec.id]
        );

        // إشعار واتساب للإدارة بإتمام السحب والانتهاء تلقائياً
        const ownerPhone = activeBiometricTimeConfig?.whatsapp_phone;
        if (ownerPhone) {
          const completionMsg = `✅ *[تأكيد إداري آلي - اكتمال انتهاء انتداب رسمي]*\n` +
            `━━━━━━━━━━━━━━━━━━━━\n` +
            `👤 الموظف: *${sec.employee_name || sec.employee_id}*\n` +
            `🏥 الفرع المستضيف: *${sec.target_branch_name || 'الفرع'}*\n` +
            `📅 تاريخ الانتهاء: *${sec.end_date}*\n` +
            `⚡ تم بنجاح سحب البصمة من ماكينة الفرع المستضيف وتنظيف جداول التشغيل آلياً.`;
          await sendWhatsAppMessageDirect(ownerPhone, completionMsg).catch(() => {});
        }
      }

      const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
      if (state && Array.isArray(state.secondments)) {
        const expiredIds = new Set(expiredList.map(s => String(s.id)));
        state.secondments = state.secondments.map(s => {
          if (expiredIds.has(String(s.id))) {
            return { ...s, status: 'EXPIRED', updatedAt: new Date().toISOString() };
          }
          return s;
        });

        // 🌟 تنظيف روسترات الأشباح فوراً من state.rosters
        if (Array.isArray(state.rosters)) {
          state.rosters = state.rosters.filter(r => {
            if (!r) return false;
            const matchesExpired = expiredIds.has(String(r.secondmentId)) || Array.from(expiredIds).some(sid => r.id === `roster_sec_${sid}`);
            return !matchesExpired;
          });
        }
        await saveSettingsToStorage(STORAGE_KEY, state, 'secondment-watchdog-expiry');
      }

      if (io) {
        io.emit('entity:changed', { entityType: 'secondments', action: 'expired_auto', count: expiredList.length });
        io.emit('entity:changed', { entityType: 'rosters', action: 'purged_expired_secondments' });
      }
    } catch (e) {
      console.error('Error in secondment expiry check:', e.message);
    }
  }

  const secondmentInterval = setInterval(runSecondmentExpiryCheck, 5 * 60 * 1000); // كل 5 دقائق
  const secondmentStartup = setTimeout(runSecondmentExpiryCheck, 5000);
  if (typeof secondmentInterval?.unref === 'function') secondmentInterval.unref();
  if (typeof secondmentStartup?.unref === 'function') secondmentStartup.unref();

  // 17.6 الفاحص الآلي لقرارات النقل المجدولة وفترات تسليم العهدة (Scheduled Transfers & Handover Watchdog)
  async function runScheduledTransfersCheck() {
    try {
      const todayStr = getEgyptDate();

      // 1. فحص قرارات النقل المجدولة المستحقة
      let matureList = [];
      try {
        const q = await db.query(
          `SELECT s.*
           FROM public.employee_secondments s
           WHERE s.status = 'SCHEDULED' 
             AND s.assignment_type = 'permanent_transfer'
             AND s.start_date <= $1`,
          [todayStr]
        );
        matureList = q.rows || [];
      } catch (dbErr) {
        console.warn('⚠️ [runScheduledTransfersCheck DB query warn]:', dbErr.message);
      }

      const state = await getSettingsFromStorage(STORAGE_KEY).catch(() => null);
      if (!state) return;

      const employees = state.employees || [];
      const secondments = state.secondments || [];
      const branches = state.branches || [];

      // فحص الحالة المزدوجة من التخزين أيضاً لضمان المتانة 100%
      const storageMature = secondments.filter(s =>
        s && s.assignmentType === 'permanent_transfer' &&
        s.status === 'SCHEDULED' &&
        s.startDate && s.startDate <= todayStr
      );

      const combinedMatureIds = new Set([
        ...matureList.map(s => String(s.id)),
        ...storageMature.map(s => String(s.id))
      ]);

      if (combinedMatureIds.size > 0) {
        console.log(`🚀 [Scheduled Transfers Watchdog] تنفيذ (${combinedMatureIds.size}) قرار نقل مستحق اليوم (${todayStr})...`);

        let stateModified = false;

        for (const secId of combinedMatureIds) {
          const sec = secondments.find(s => String(s.id) === secId) || matureList.find(s => String(s.id) === secId);
          if (!sec) continue;

          const emp = employees.find(e => String(e.id) === String(sec.employeeId || sec.employee_id));
          if (!emp) continue;

          const oldBranchId = String(emp.branchId || sec.homeBranchId || sec.home_branch_id || '');
          const targetBranchId = String(sec.targetBranchId || sec.target_branch_id);
          const tBranch = branches.find(b => String(b.id) === targetBranchId);
          const hBranch = branches.find(b => String(b.id) === oldBranchId);
          const targetBName = tBranch?.name || sec.targetBranchName || sec.target_branch_name || 'الفرع الجديد';
          const oldBName = hBranch?.name || emp.branchName || sec.homeBranchName || sec.home_branch_name || 'الفرع السابق';
          const handoverHours = parseInt(sec.handoverWindowHours || sec.handover_window_hours) || 0;

          // أرشفة الفرع السابق وتحديث فرع الموظف
          const archiveRecord = {
            id: `arch_${oldBranchId}_${Date.now()}`,
            branchId: oldBranchId,
            branchName: oldBName,
            transferredAt: new Date().toISOString(),
            effectiveDate: sec.startDate || sec.start_date,
            salary: emp.salary,
            hourlyRate: emp.hourlyRate,
            role: emp.jobTitle || 'موظف',
            reason: sec.reason || 'نقل نهائي مجدول تم تنفيذه آلياً'
          };
          const nextArchived = Array.isArray(emp.archivedBranchesDetails)
            ? [archiveRecord, ...emp.archivedBranchesDetails.filter(ab => String(ab.branchId) !== oldBranchId)]
            : [archiveRecord];

          emp.branchId = targetBranchId;
          emp.branchName = targetBName;
          emp.previousBranchId = oldBranchId;
          emp.previousBranchName = oldBName;
          emp.archivedBranchesDetails = nextArchived;
          emp.transferredAt = new Date().toISOString();

          // تحديث حالة وثيقة النقل إلى TRANSFERRED
          sec.status = 'TRANSFERRED';
          sec.transferredAt = new Date().toISOString();
          sec.updatedAt = new Date().toISOString();

          // إرسال أوامر البصمة (تفعيل في الجديد وإيقاف في القديم إذا كانت المهلة 0)
          await dispatchSecondmentToDevices({ employeeId: emp.id, targetBranchId, secondmentId: sec.id });
          if (handoverHours === 0 && oldBranchId) {
            await revokeSecondmentFromDevices({ employeeId: emp.id, targetBranchId: oldBranchId });
            sec.oldDeviceRevoked = true;
          }

          // تحديث قاعدة البيانات
          try {
            await db.query(
              `UPDATE public.employee_secondments 
               SET status = 'TRANSFERRED', 
                   transferred_at = CURRENT_TIMESTAMP, 
                   old_device_revoked = $2, 
                   updated_at = CURRENT_TIMESTAMP 
               WHERE id = $1`,
              [sec.id, handoverHours === 0]
            );
          } catch (dbUpErr) {
            console.warn('⚠️ [Scheduled Transfer DB update warn]:', dbUpErr.message);
          }

          // إرسال رسائل الواتساب الثلاثية
          sendThreePartyPermanentTransferWhatsAppAlert({
            employee: emp,
            oldBranch: hBranch,
            targetBranch: tBranch,
            transferDate: sec.startDate || sec.start_date,
            notes: sec.notes || 'تم التنفيذ الآلي لقرار النقل بتاريخ اليوم',
            state,
            isScheduled: false
          });

          stateModified = true;
        }

        if (stateModified) {
          await saveSettingsToStorage(STORAGE_KEY, state, 'scheduled-transfers-executed');
          if (io) {
            io.emit('entity:changed', { entityType: 'employees', action: 'transferred_auto' });
            io.emit('entity:changed', { entityType: 'secondments', action: 'transferred_auto' });
          }
        }
      }

      // 2. فحص انتهاء فترات تسليم العهدة (Handover Window Expiry)
      try {
        const handoverExpQ = await db.query(
          `SELECT s.*
           FROM public.employee_secondments s
           WHERE s.assignment_type = 'permanent_transfer'
             AND s.status = 'TRANSFERRED'
             AND (s.old_device_revoked IS NOT TRUE)
             AND s.handover_window_hours > 0
             AND (COALESCE(s.transferred_at, s.created_at) + (s.handover_window_hours || ' hours')::interval) <= CURRENT_TIMESTAMP`
        ).catch(() => ({ rows: [] }));
        const handoverExpiredList = handoverExpQ.rows || [];
        for (const hSec of handoverExpiredList) {
          if (hSec.home_branch_id) {
            console.log(`🔒 [Handover Watchdog] انتهاء مهلة تسليم العهدة (${hSec.handover_window_hours}h) للموظف ${hSec.employee_name || hSec.employee_id}، جاري إيقاف بصمته بالفرع السابق...`);
            await revokeSecondmentFromDevices({
              employeeId: hSec.employee_id,
              targetBranchId: hSec.home_branch_id
            });
            await db.query(
              `UPDATE public.employee_secondments SET old_device_revoked = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
              [hSec.id]
            ).catch(() => {});
          }
        }
      } catch (hErr) {
        // non-fatal
      }
    } catch (e) {
      console.error('Error in scheduled transfers check:', e.message);
    }
  }

  const transfersInterval = setInterval(runScheduledTransfersCheck, 5 * 60 * 1000); // كل 5 دقائق
  const transfersStartup = setTimeout(runScheduledTransfersCheck, 6000);
  if (typeof transfersInterval?.unref === 'function') transfersInterval.unref();
  if (typeof transfersStartup?.unref === 'function') transfersStartup.unref();

  // 17. استعلام إعدادات إشعارات واتساب للإدارة العليا والموظفين
  app.get('/api/biometrics/whatsapp-config', async (req, res) => {
    try {
      const state = await getSettingsFromStorage(STORAGE_KEY);
      const org = state?.orgSettings || {};
      const rawConfig = org.biometricWhatsAppAlerts || {};

      // 🛡️ استرجاع موثوق للأرقام مع فحص التخزين الثابت في outstock_settings قبل الرجوع للافتراضيات
      let authoritativeRecipients = Array.isArray(rawConfig.recipientPhones) && rawConfig.recipientPhones.length > 0
        ? rawConfig.recipientPhones
        : null;

      let authoritativeOwnerPhone = rawConfig.ownerWhatsAppNumber || org.ownerPhone || '';

      if (globalDb) {
        try {
          if (!authoritativeRecipients) {
            const dbRes = await globalDb.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'biometric_whatsapp_recipient_phones' LIMIT 1");
            if (dbRes.rows.length > 0 && dbRes.rows[0].setting_value) {
              const parsed = typeof dbRes.rows[0].setting_value === 'string' ? JSON.parse(dbRes.rows[0].setting_value) : dbRes.rows[0].setting_value;
              if (Array.isArray(parsed) && parsed.length > 0) {
                authoritativeRecipients = parsed;
              }
            }
          }
          if (!authoritativeOwnerPhone) {
            const ownerRes = await globalDb.query("SELECT setting_value FROM public.outstock_settings WHERE setting_key = 'owner_whatsapp_phone' LIMIT 1");
            if (ownerRes.rows.length > 0 && ownerRes.rows[0].setting_value) {
              const parsedOwner = typeof ownerRes.rows[0].setting_value === 'string' ? JSON.parse(ownerRes.rows[0].setting_value) : ownerRes.rows[0].setting_value;
              if (parsedOwner) {
                authoritativeOwnerPhone = String(parsedOwner).replace(/\D/g, '');
              }
            }
          }
        } catch (dbErr) {
          console.warn('[Biometric WA] Read recipients/owner from outstock_settings warn:', dbErr.message);
        }
      }

      const config = {
        enabled: rawConfig.enabled !== false,
        notifyBiometricDevices: rawConfig.notifyBiometricDevices !== false, // 🧬 مفتاح مستقل لماكينات البصمة MB20
        notifyKioskPunches: rawConfig.notifyKioskPunches !== false,         // 📱 مفتاح مستقل لكشك البصمة الإلكترونية
        notifyCheckIn: rawConfig.notifyCheckIn !== false,
        notifyCheckOut: rawConfig.notifyCheckOut !== false,
        notifyBreakStart: rawConfig.notifyBreakStart !== false,             // ☕ بدء الاستراحة (كشك البصمة فقط)
        notifyBreakEnd: rawConfig.notifyBreakEnd !== false,                 // ⚡ إنهاء الاستراحة والعودة (كشك البصمة فقط)
        notifyEmployee: rawConfig.notifyEmployee !== false,
        recipientPhones: authoritativeRecipients || [
          org.generalManagerPhone,
          org.adminPhone,
          org.ownerPhone
        ].filter(Boolean),
        // 👑 هاتف المالك وشكاوى النواقص
        ownerWhatsAppNumber: authoritativeOwnerPhone,
        notifyOwnerOnOutstockComplaints: rawConfig.notifyOwnerOnOutstockComplaints !== false,
        // 🛰️ نظام المراقبة الذكي للأجهزة
        watchdogEnabled: rawConfig.watchdogEnabled !== false,
        watchdogTimeoutMinutes: parseInt(rawConfig.watchdogTimeoutMinutes || '10', 10) || 10,
        watchdogRecipientPhones: Array.isArray(rawConfig.watchdogRecipientPhones) ? rawConfig.watchdogRecipientPhones : [],
        // 📊 تقرير التسوية التلقائي بعد الاسترداد
        reconciliationEnabled: rawConfig.reconciliationEnabled !== false,
        reconciliationMinBatchSize: parseInt(rawConfig.reconciliationMinBatchSize || '3', 10) || 3,
        reconciliationRecipientPhones: Array.isArray(rawConfig.reconciliationRecipientPhones) ? rawConfig.reconciliationRecipientPhones : [],
        // 🛡️ صمامات الأمان والمزامنة
        antiBounceEnabled: rawConfig.antiBounceEnabled !== false,
        antiBounceSeconds: parseInt(rawConfig.antiBounceSeconds || '90', 10) || 90,
        autoTimeSyncOnReconnect: rawConfig.autoTimeSyncOnReconnect !== false,
        // 🌟 محرك الورديات الذكي العابر للزمن (Universal Event-Driven Shift Engine)
        universalShiftEngine: rawConfig.universalShiftEngine !== false,
        shiftMaxHoursSafetyValve: parseFloat(rawConfig.shiftMaxHoursSafetyValve || '15') || 15,
        minCheckoutMinutes: parseInt(rawConfig.minCheckoutMinutes || '15', 10) || 15,
        configRevision: Number(rawConfig.configRevision) || 1,
        templates: Object.keys(DEFAULT_ATTENDANCE_TEMPLATES).reduce((acc, k) => {
          acc[k] = resolveBiometricTemplateWithUpgrade(rawConfig.templates, k);
          return acc;
        }, { ...(rawConfig.templates || {}) })
      };

      // توافق عكسي مع القالب القديم
      if (rawConfig.adminMessageTemplate && !rawConfig.templates?.admin_check_in) {
        config.templates.admin_check_in = resolveBiometricTemplateWithUpgrade({ admin_check_in: rawConfig.adminMessageTemplate }, 'admin_check_in');
      }

      res.json({ success: true, config });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 18. حفظ وتحديث إعدادات إشعارات واتساب
  app.post('/api/biometrics/whatsapp-config', async (req, res) => {
    try {
      const { config } = parseReqBody(req);
      const state = await getSettingsFromStorage(STORAGE_KEY);
      const org = state?.orgSettings || {};

      // تنظيف وتوحيد أرقام الهواتف (Auto-Sanitize & Normalization)
      const sanitizePhone = (p) => {
        if (!p) return '';
        let c = String(p).replace(/\D/g, '');
        if (c.startsWith('01') && c.length === 11) c = '2' + c;
        else if (c.startsWith('1') && c.length === 10) c = '20' + c;
        return c;
      };

      const cleanRecipients = Array.isArray(config?.recipientPhones)
        ? [...new Set(config.recipientPhones.map(sanitizePhone).filter(p => p.length >= 9))]
        : (org.biometricWhatsAppAlerts?.recipientPhones || []);

      const cleanWatchdogRecipients = Array.isArray(config?.watchdogRecipientPhones)
        ? [...new Set(config.watchdogRecipientPhones.map(sanitizePhone).filter(p => p.length >= 9))]
        : (org.biometricWhatsAppAlerts?.watchdogRecipientPhones || []);

      const cleanReconciliationRecipients = Array.isArray(config?.reconciliationRecipientPhones)
        ? [...new Set(config.reconciliationRecipientPhones.map(sanitizePhone).filter(p => p.length >= 9))]
        : (org.biometricWhatsAppAlerts?.reconciliationRecipientPhones || []);

      const cleanOwnerPhone = config?.ownerWhatsAppNumber !== undefined
        ? sanitizePhone(config.ownerWhatsAppNumber)
        : (org.biometricWhatsAppAlerts?.ownerWhatsAppNumber || sanitizePhone(org.ownerPhone) || '');

      const cleanConfig = {
        ...(config || {}),
        recipientPhones: cleanRecipients,
        watchdogRecipientPhones: cleanWatchdogRecipients,
        reconciliationRecipientPhones: cleanReconciliationRecipients,
        ownerWhatsAppNumber: cleanOwnerPhone,
        notifyOwnerOnOutstockComplaints: config?.notifyOwnerOnOutstockComplaints !== false
      };

      const nextRevision = Math.max(
        Number(org.biometricWhatsAppAlerts?.configRevision) || 0,
        Number(cleanConfig?.configRevision) || 0
      ) + 1;

      org.biometricWhatsAppAlerts = {
        ...(org.biometricWhatsAppAlerts || {}),
        ...cleanConfig,
        configRevision: nextRevision,
        templates: {
          ...DEFAULT_ATTENDANCE_TEMPLATES,
          ...(org.biometricWhatsAppAlerts?.templates || {}),
          ...(cleanConfig?.templates || {})
        },
        updatedAt: new Date().toISOString()
      };

      // مزامنة رقم هاتف المالك مع إعدادات المنشأة العامة ونظام النواقص لمنع التشتت
      if (cleanOwnerPhone) {
        org.ownerPhone = cleanOwnerPhone;
        if (globalDb) {
          try {
            await globalDb.query(`
              INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
              VALUES ('owner_whatsapp_phone', $1::jsonb, NOW())
              ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
            `, [JSON.stringify(cleanOwnerPhone)]);
          } catch (dbErr) {
            console.warn('[Biometric WA] Sync owner phone to outstock_settings warning:', dbErr.message);
          }
        }
      }

      // 🛡️ مزامنة وتثبيت أرقام هواتف الإدارة العليا المستلمة في outstock_settings لحمايتها من أي تفريغ كاش
      if (globalDb) {
        try {
          await globalDb.query(`
            INSERT INTO public.outstock_settings (setting_key, setting_value, updated_at)
            VALUES ('biometric_whatsapp_recipient_phones', $1::jsonb, NOW())
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
          `, [JSON.stringify(cleanRecipients)]);
        } catch (dbErr) {
          console.warn('[Biometric WA] Sync recipients to outstock_settings warning:', dbErr.message);
        }
      }

      state.orgSettings = org;
      await saveSettingsToStorage(STORAGE_KEY, state, req.ip || 'system');
      res.json({ success: true, config: org.biometricWhatsAppAlerts, message: 'تم حفظ إعدادات إشعارات واتساب بنجاح' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 19. إرسال إشعار تجريبي فوري للإدارة العليا عبر واتساب
  app.post('/api/biometrics/whatsapp-test', async (req, res) => {
    try {
      const {
        testPhone,
        actionType = 'check_in',
        target = 'admin',
        source = 'biometric_device',
        customTemplate
      } = parseReqBody(req);

      const state = await getSettingsFromStorage(STORAGE_KEY);
      const org = state?.orgSettings || {};
      const baseAlertConfig = org.biometricWhatsAppAlerts || {};

      // معالجة تجربة تنبيهات المراقبة (Watchdog: device_offline / device_online)
      if (actionType === 'device_offline' || actionType === 'device_online') {
        const targetPhone = testPhone ||
          baseAlertConfig.watchdogRecipientPhones?.[0] ||
          baseAlertConfig.recipientPhones?.[0] ||
          org.adminPhone ||
          org.generalManagerPhone;

        if (!targetPhone) {
          return res.status(400).json({ success: false, error: 'يرجى إدخال رقم هاتف لاستلام التجربة أو إضافة رقم في قائمة أرقام المراقبة' });
        }

        const template = customTemplate || baseAlertConfig.templates?.[actionType] || DEFAULT_ATTENDANCE_TEMPLATES[actionType];
        const msg = formatAttendanceAlert(template, {
          device_name: 'جهاز بصمة ZKTeco MB20 (فرع المدينة الجامعية)',
          branch_name: 'فرع المدينة الجامعية',
          device_serial: 'EUF7242701836',
          last_seen: new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }),
          offline_duration: '15 دقيقة',
          time: getEgyptTime(),
          date: getEgyptDate(),
          client_ip: req.ip || '192.168.1.150',
          time_sync_status: '✅ تم ضبط توقيت الماكينة تلقائياً بدقة',
          company_name: org.companyName || org.orgName || 'مجموعة الصيدليات'
        });

        const sent = await sendWhatsAppMessageDirect(targetPhone, msg);
        if (sent) {
          return res.json({ success: true, message: `تم إرسال إشعار تجريبي فوري (${actionType}) عبر واتساب بنجاح إلى ${targetPhone}` });
        } else {
          return res.status(500).json({ success: false, error: 'فشل إرسال رسالة الواتساب عبر خادم hr_main' });
        }
      }

      // معالجة تجربة تقرير التسوية التلقائي (reconciliation_report)
      if (actionType === 'reconciliation_report') {
        const targetPhone = testPhone ||
          baseAlertConfig.reconciliationRecipientPhones?.[0] ||
          baseAlertConfig.recipientPhones?.[0] ||
          org.adminPhone ||
          org.generalManagerPhone;

        if (!targetPhone) {
          return res.status(400).json({ success: false, error: 'يرجى إدخال رقم هاتف لاستلام التجربة أو إضافة رقم في قائمة أرقام تقرير التسوية' });
        }

        const template = customTemplate || baseAlertConfig.templates?.['reconciliation_report'] || DEFAULT_ATTENDANCE_TEMPLATES['reconciliation_report'];
        const msg = formatAttendanceAlert(template, {
          branch_name: 'فرع المدينة الجامعية',
          device_name: 'جهاز بصمة ZKTeco MB20',
          sync_time: getEgyptTime(),
          sync_date: getEgyptDate(),
          total_punches: '12 حركة',
          period_from: '09:00 ص',
          period_to: '04:30 م',
          check_in_count: '7 حضور',
          check_out_count: '5 انصراف',
          employees_summary: '• *د. أنس خالد*: حضور 09:00 ص | انصراف 02:00 م\n• *د. شيماء محمد*: حضور 09:15 ص | انصراف 04:30 م\n• *د. سيف الدين*: حضور 10:00 ص',
          company_name: org.companyName || org.orgName || 'مجموعة الصيدليات'
        });

        const sent = await sendWhatsAppMessageDirect(targetPhone, msg);
        if (sent) {
          return res.json({ success: true, message: `تم إرسال تقرير تسوية تجريبي فوري عبر واتساب بنجاح إلى ${targetPhone}` });
        } else {
          return res.status(500).json({ success: false, error: 'فشل إرسال تقرير التسوية عبر خادم hr_main' });
        }
      }

      // معالجة تجربة تنبيه المالك لشكاوى النواقص (outstock_complaint)
      if (actionType === 'outstock_complaint') {
        const targetPhone = testPhone ||
          baseAlertConfig.ownerWhatsAppNumber ||
          org.ownerPhone;

        if (!targetPhone) {
          return res.status(400).json({ success: false, error: 'يرجى إدخال رقم هاتف المالك لاستلام التجربة أولاً' });
        }

        const dateStr = getEgyptDate();
        const timeStr = getEgyptTime();
        const msg = `🚨 *تنبيه سيادي تجريبي - تصعيد شكوى تأخر رد المشتريات*\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `🏢 *الفرع المُصعّد:* فرع المدينة الجامعية\n` +
          `💊 *اسم الصنف المستعلم عنه:* *بانادول إكسترا 500 مجم*\n` +
          `👤 *الصيدلي محرر الشكوى:* د. سيف الدين (فحص تجريبي)\n` +
          `⏰ *وقت التصعيد:* ${dateStr} - ${timeStr}\n` +
          `📝 *نوع الشكوى:* تأخر غير مبرر في الرد وتوفير الصنف للعميل\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `✅ هذه رسالة تجريبية لتأكيد ضبط هاتف المالك بنجاح لاستلام شكاوى النواقص الفورية.`;

        const sent = await sendWhatsAppMessageDirect(targetPhone, msg);
        if (sent) {
          return res.json({ success: true, message: `تم إرسال إشعار شكوى تجريبي بنجاح إلى هاتف المالك (${targetPhone})` });
        } else {
          return res.status(500).json({ success: false, error: 'فشل إرسال الرسالة عبر خادم hr_main' });
        }
      }

      const isKiosk = source === 'kiosk' || actionType === 'break_start' || actionType === 'break_end';

      const payload = {
        employeeName: 'د. سيف الدين (تجربة إشعار)',
        employeeCode: req.body?.employeeCode || '1146',
        employeeId: 'emp_test',
        branchName: 'الفرع الرئيسي',
        actionType,
        time: getEgyptTime(),
        date: getEgyptDate(),
        verifyType: isKiosk ? 'KIOSK' : 'FINGERPRINT',
        deviceName: isKiosk ? 'كشك البصمة الإلكترونية الذكي 📱' : 'ZKTeco MB20 (تجريبي) 🧬',
        punchSource: isKiosk ? 'kiosk' : 'biometric_device',
        source: isKiosk ? 'kiosk' : 'biometric_device',
        isKiosk,
        shiftHours: '8.5 ساعة',
        breakDuration: '30 دقيقة'
      };

      const customState = JSON.parse(JSON.stringify(state || {}));
      customState.orgSettings = customState.orgSettings || {};

      const testConfig = {
        ...baseAlertConfig,
        enabled: true,
        notifyBiometricDevices: true,
        notifyKioskPunches: true,
        notifyCheckIn: true,
        notifyCheckOut: true,
        notifyBreakStart: true,
        notifyBreakEnd: true,
        notifyEmployee: target === 'employee',
        recipientPhones: testPhone ? [testPhone] : (baseAlertConfig.recipientPhones || [org.generalManagerPhone || org.adminPhone].filter(Boolean)),
        templates: {
          ...DEFAULT_ATTENDANCE_TEMPLATES,
          ...(baseAlertConfig.templates || {})
        }
      };

      if (customTemplate) {
        testConfig.templates[`${target}_${actionType}`] = customTemplate;
      }

      customState.orgSettings.biometricWhatsAppAlerts = testConfig;

      // عند تجربة إشعار الموظف، نضيف بيانات الموظف التجريبي بالرقم المحدد
      if (target === 'employee') {
        const empTargetPhone = testPhone || (baseAlertConfig.recipientPhones?.[0]) || '01000000000';
        customState.employees = [
          ...(customState.employees || []),
          { id: 'emp_test', name: 'د. سيف الدين (تجربة إشعار)', phone: empTargetPhone }
        ];
      }

      await sendUniversalAttendanceWhatsAppAlert(payload, customState);

      res.json({
        success: true,
        message: `تم إرسال إشعار تجريبي فوري (${actionType}) عبر واتساب بنجاح إلى الرقم المحدد!`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 20. مسار فحص وترميم الورديات الليلية المتضررة تلقائياً من السجل الخام
  app.post('/api/biometrics/repair-overnight-shifts', async (req, res) => {
    try {
      const result = await repairOvernightShiftsFromRawLogs(db, getSettingsFromStorage, saveSettingsToStorage, io);
      res.json(result);
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 21. نظام المزامنة والمسح الذكي للبصمات غير المعرفة لتوليد طلبات "تعديل بصمه جهاز البصمه"
  async function syncUnmappedPunchesToRequests() {
    try {
      const q = await db.query(`
        SELECT p.*, d.device_name, d.branch_id AS dev_branch_id, d.branch_name AS dev_branch_name
        FROM public.biometric_raw_punches p
        LEFT JOIN public.biometric_devices d ON d.serial_number = p.device_serial
        WHERE p.process_status = 'UNMAPPED'
          AND p.punch_time >= CURRENT_DATE - INTERVAL '7 days'
        ORDER BY p.punch_time DESC
        LIMIT 50
      `);

      if (!q.rows || q.rows.length === 0) return { count: 0 };

      const state = await getSettingsFromStorage(STORAGE_KEY);
      if (!state) return { count: 0 };

      let currentRequests = Array.isArray(state.requests) ? [...state.requests] : [];
      const employees = Array.isArray(state.employees) ? state.employees : [];
      const currentActiveShifts = { ...(state.activeShifts || {}) };
      let stateChanged = false;
      let createdCount = 0;

      for (const row of q.rows) {
        const pin = String(row.device_user_pin || '').trim();
        const sn = row.device_serial;
        const pDate = new Date(row.punch_time);
        const punchDate = row.raw_payload && row.raw_payload.includes('-')
          ? (row.raw_payload.split(/[\t\s]+/)[1] || getEgyptDate(pDate))
          : getEgyptDate(pDate);
        const punchTime = row.raw_payload && row.raw_payload.includes(':')
          ? (row.raw_payload.split(/[\t\s]+/)[2]?.slice(0, 5) || getEgyptTime(pDate))
          : getEgyptTime(pDate);

        const branchId = row.branch_id || row.dev_branch_id;
        const branchName = row.dev_branch_name || 'فرع غير محدد';

        // تم إيقاف توليد طلبات تعديل بصمة جهاز البصمة (الكشف الذكي) نهائياً
        continue;
      }

      if (stateChanged) {
        state.requests = currentRequests;
        await saveSettingsToStorage(STORAGE_KEY, state, 'unmapped-punch-scanner');
        io.emit('requests:updated', currentRequests);
        console.log(`[Biometric Auto-Heuristic] 🔍 تم توليد ${createdCount} طلب 'تعديل بصمه جهاز البصمه' بنجاح!`);
      }

      return { count: createdCount };
    } catch (e) {
      console.warn('[Biometric Auto-Heuristic Sync Warn]:', e.message);
      return { count: 0, error: e.message };
    }
  }

  app.get('/api/biometrics/sync-unmapped-requests', async (req, res) => {
    try {
      const resData = await syncUnmappedPunchesToRequests();
      res.json({ success: true, ...resData });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // تشغيل الفحص الذكي عند الإقلاع ودورياً
  const unmappedStartup = setTimeout(() => { syncUnmappedPunchesToRequests(); }, 4000);
  const unmappedInterval = setInterval(() => { syncUnmappedPunchesToRequests(); }, 5 * 60 * 1000);
  if (typeof unmappedStartup?.unref === 'function') unmappedStartup.unref();
  if (typeof unmappedInterval?.unref === 'function') unmappedInterval.unref();

  // ══════════════════════════════════════════════════════════════════════════════
  // ⏰ منظومة إدارة وتعديل وجدولة توقيت أجهزة البصمة (Biometric Time & Clocks API)
  // ══════════════════════════════════════════════════════════════════════════════

  // 1. استعلام الحالة اللحظية لتوقيت كافة أجهزة البصمة مع محاكاة الساعات الحية
  app.get('/api/biometrics/time/status', async (req, res) => {
    try {
      await loadBiometricTimeSettings(db);
      const nowEgypt = getEgyptDateTime();
      const nowUtc = new Date().toISOString();

      const devRes = await db.query(
        'SELECT * FROM public.biometric_devices ORDER BY branch_name ASC, created_at DESC'
      );
      const devs = devRes.rows || [];

      const punchRes = await db.query(`
        SELECT DISTINCT ON (device_serial)
          device_serial, punch_time, created_at, raw_payload, employee_name
        FROM public.biometric_raw_punches
        ORDER BY device_serial, punch_time DESC
      `);
      const punchesMap = new Map((punchRes.rows || []).map(p => [p.device_serial, p]));

      const cmdRes = await db.query(`
        SELECT DISTINCT ON (device_serial)
          device_serial, command_text, status, response_code, acknowledged_at, created_at
        FROM public.biometric_device_commands
        WHERE command_type = 'TIME_SYNC' OR command_text LIKE '%DateTime=%'
        ORDER BY device_serial, id DESC
      `);
      const cmdsMap = new Map((cmdRes.rows || []).map(c => [c.device_serial, c]));

      const devicesStatus = devs.map(d => {
        const lastPunch = punchesMap.get(d.serial_number);
        const lastCmd = cmdsMap.get(d.serial_number);

        let driftSeconds = 0;
        let rawPunchTime = null;
        let serverArrivalUtc = null;

        // 🛡️ فحص حرج: هل تم تنفيذ أمر مزامنة توقيت بنجاح (SUCCESS) بعد تسجيل آخر بصمة؟
        const lastSyncAckEpoch = (lastCmd && lastCmd.status === 'SUCCESS' && lastCmd.acknowledged_at)
          ? new Date(lastCmd.acknowledged_at).getTime()
          : 0;
        const lastPunchCreatedEpoch = (lastPunch && lastPunch.created_at)
          ? new Date(lastPunch.created_at).getTime()
          : 0;

        const isSyncNewerThanPunch = lastSyncAckEpoch > 0 && lastSyncAckEpoch >= lastPunchCreatedEpoch;

        if (lastPunch && lastPunch.raw_payload) {
          const pStr = lastPunch.raw_payload.split('\t')[1];
          rawPunchTime = pStr;
          serverArrivalUtc = lastPunch.created_at;

          // إذا تم ضبط وتأكيد الماكينة بنجاح بعد توقيت تلك البصمة القديمة، فإن انزلاق البصمة القديمة لا يُعتد به
          if (!isSyncNewerThanPunch && pStr && pStr.includes(':')) {
            const ptMs = new Date(pStr.replace(' ', 'T') + '+00:00').getTime();
            const stMs = new Date(lastPunch.created_at).getTime();
            const expectedArrivalMs = stMs + activeBiometricTimeZoneOffset * 3600000;
            driftSeconds = Math.round((ptMs - expectedArrivalMs) / 1000);
          }
        }

        // محاكاة الساعة الحية الحالية للشاشة
        let simulatedEpoch = Date.now() + (activeBiometricTimeZoneOffset - 2) * 3600000;
        if (driftSeconds !== 0 && Math.abs(driftSeconds) < 7200) {
          simulatedEpoch += driftSeconds * 1000;
        }

        let syncBadge = 'SYNCED';
        let syncBadgeLabel = 'متطابق بنسبة 100% ✅';
        if (Math.abs(driftSeconds) >= 3500 && Math.abs(driftSeconds) <= 3700) {
          if (driftSeconds > 0) {
            syncBadge = 'SUMMER_AHEAD';
            syncBadgeLabel = 'مقدم 1 ساعة (توقيت صيفي) ☀️';
          } else {
            syncBadge = 'WINTER_BEHIND';
            syncBadgeLabel = 'متأخر 1 ساعة (توقيت شتوي) ❄️';
          }
        } else if (Math.abs(driftSeconds) > 60) {
          syncBadge = 'DRIFTED';
          syncBadgeLabel = `انزلاق (${driftSeconds > 0 ? '+' : ''}${driftSeconds} ثانية) ⚠️`;
        }

        return {
          serialNumber: d.serial_number,
          deviceName: d.device_name,
          branchName: d.branch_name,
          branchId: d.branch_id,
          ipAddress: d.ip_address,
          status: d.status,
          lastHeartbeat: d.last_heartbeat,
          firmwareVersion: d.firmware_version,
          deviceType: d.device_type,
          simulatedCurrentTime: getEgyptTimeWithSeconds(new Date(simulatedEpoch)),
          simulatedCurrentDate: getEgyptDate(new Date(simulatedEpoch)),
          driftSeconds,
          syncBadge,
          syncBadgeLabel,
          lastPunch: lastPunch ? {
            time: rawPunchTime,
            employee: lastPunch.employee_name,
            recordedAt: lastPunch.created_at
          } : null,
          lastTimeSync: lastCmd ? {
            status: lastCmd.status,
            commandText: lastCmd.command_text,
            acknowledgedAt: lastCmd.acknowledged_at,
            sentAt: lastCmd.created_at
          } : null
        };
      });

      res.json({
        success: true,
        serverTimeEgypt: nowEgypt,
        serverTimeUtc: nowUtc,
        activeMode: activeBiometricTimeMode,
        activeTimeZoneOffset: activeBiometricTimeZoneOffset,
        timeZoneLabel: activeBiometricTimeZoneOffset === 2 ? 'التوقيت الشتوي الرسمي (GMT+2)' : 'التوقيت الصيفي (GMT+3)',
        config: activeBiometricTimeConfig,
        devices: devicesStatus
      });
    } catch (err) {
      console.error('[Biometric Time Status Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 2. حفظ وتحديث إعدادات التوقيت وجدولة الأوامر المستقبلية ورقم الواتساب
  app.post('/api/biometrics/time/settings', async (req, res) => {
    try {
      const body = parseReqBody(req);
      const {
        whatsappPhone,
        whatsappNotifyOnSync,
        autoEgyptDst,
        autoDriftCorrection,
        driftThresholdSeconds,
        scheduledEnabled,
        scheduledDatetime,
        scheduledMode,
        scheduledDeviceSn,
        scheduledCustomDatetime
      } = body;

      let cleanPhone = String(whatsappPhone || '').replace(/\D/g, '');
      if (cleanPhone.startsWith('01') && cleanPhone.length === 11) cleanPhone = '2' + cleanPhone;
      else if (cleanPhone.startsWith('1') && cleanPhone.length === 10) cleanPhone = '20' + cleanPhone;

      await db.query(`
        UPDATE public.biometric_time_settings
        SET whatsapp_phone = $1,
            whatsapp_notify_on_sync = $2,
            auto_egypt_dst = $3,
            auto_drift_correction = $4,
            drift_threshold_seconds = $5,
            scheduled_enabled = $6,
            scheduled_datetime = $7,
            scheduled_mode = $8,
            scheduled_device_sn = $9,
            scheduled_custom_datetime = $10,
            scheduled_executed = CASE WHEN $6 = true AND (scheduled_datetime IS NULL OR scheduled_datetime != $7) THEN false ELSE scheduled_executed END,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = 'default'
      `, [
        cleanPhone,
        whatsappNotifyOnSync !== false,
        autoEgyptDst !== false,
        autoDriftCorrection !== false,
        parseInt(driftThresholdSeconds || '120', 10),
        Boolean(scheduledEnabled),
        scheduledDatetime || null,
        scheduledMode || 'winter',
        scheduledDeviceSn || 'ALL',
        scheduledCustomDatetime || null
      ]);

      await loadBiometricTimeSettings(db);

      io.emit('biometric:time_settings_updated', {
        config: activeBiometricTimeConfig,
        updatedAt: new Date().toISOString()
      });

      res.json({
        success: true,
        message: 'تم حفظ إعدادات وجدولة توقيت أجهزة البصمة بنجاح',
        config: activeBiometricTimeConfig
      });
    } catch (err) {
      console.error('[Save Biometric Time Settings Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. التبديل الفوري والشامل بين التوقيت الصيفي والتوقيت الشتوي
  app.post('/api/biometrics/time/apply-mode', async (req, res) => {
    try {
      const { mode, targetDevice = 'ALL' } = parseReqBody(req);
      if (mode !== 'winter' && mode !== 'summer') {
        return res.status(400).json({ success: false, error: 'النمط يجب أن يكون winter (شتوي) أو summer (صيفي)' });
      }

      const newOffset = mode === 'winter' ? 2 : 3;
      activeBiometricTimeZoneOffset = newOffset;
      activeBiometricTimeMode = mode;

      await db.query(`
        UPDATE public.biometric_time_settings
        SET mode = $1, timezone_offset = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = 'default'
      `, [mode, newOffset]);
      await loadBiometricTimeSettings(db);

      const nowEgypt = getEgyptDateTime();

      let devQuery = 'SELECT serial_number, device_name, branch_name FROM public.biometric_devices WHERE status = $1';
      const params = ['ONLINE'];
      if (targetDevice !== 'ALL') {
        devQuery += ' AND serial_number = $2';
        params.push(targetDevice);
      }
      const devs = await db.query(devQuery, params);

      let queuedCount = 0;
      for (const d of (devs.rows || [])) {
        queueTimeSyncCommand(d.serial_number, nowEgypt, newOffset);
        queuedCount++;
      }

      io.emit('biometric:time_mode_applied', {
        mode,
        offset: newOffset,
        targetDevice,
        queuedCount,
        time: nowEgypt,
        timestamp: new Date().toISOString()
      });

      res.json({
        success: true,
        message: `تم اعتماد ${mode === 'winter' ? 'التوقيت الشتوي (GMT+2)' : 'التوقيت الصيفي (GMT+3)'} وإرسال أمر التعديل لعدد ${queuedCount} جهاز بصمة`,
        mode,
        offset: newOffset,
        queuedCount,
        targetTime: nowEgypt
      });
    } catch (err) {
      console.error('[Apply Time Mode Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. ضبط وقت وتاريخ مخصص لجهاز بصمة محدد أو لكافة الأجهزة
  app.post('/api/biometrics/time/set-custom', async (req, res) => {
    try {
      const { targetDevice = 'ALL', customDateTime, timeZoneOffset } = parseReqBody(req);
      if (!customDateTime || !/^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}(:\d{2})?$/.test(customDateTime.trim())) {
        return res.status(400).json({ success: false, error: 'صيغة التاريخ والوقت غير صحيحة، الصيغة المطلوبة: YYYY-MM-DD HH:mm:ss' });
      }

      const formattedDateTime = customDateTime.trim().length === 16 ? `${customDateTime.trim()}:00` : customDateTime.trim();
      const targetTz = parseInt(timeZoneOffset, 10) || activeBiometricTimeZoneOffset || 2;

      let devQuery = 'SELECT serial_number, device_name, branch_name FROM public.biometric_devices';
      const params = [];
      if (targetDevice !== 'ALL') {
        devQuery += ' WHERE serial_number = $1';
        params.push(targetDevice);
      }
      const devs = await db.query(devQuery, params);

      let queuedCount = 0;
      for (const d of (devs.rows || [])) {
        queueTimeSyncCommand(d.serial_number, formattedDateTime, targetTz);
        queuedCount++;
      }

      io.emit('biometric:custom_time_queued', {
        targetDevice,
        customDateTime: formattedDateTime,
        timeZoneOffset: targetTz,
        queuedCount,
        timestamp: new Date().toISOString()
      });

      res.json({
        success: true,
        message: `تم إرسال أمر الضبط المخصص (${formattedDateTime}) لعدد ${queuedCount} جهاز بصمة بنجاح`,
        customDateTime: formattedDateTime,
        timeZoneOffset: targetTz,
        queuedCount
      });
    } catch (err) {
      console.error('[Set Custom Time Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. المزامنة الذرية الشاملة لكافة الأجهزة مع توقيت مصر الحالي بضغطة زر
  app.post('/api/biometrics/time/sync-all', async (req, res) => {
    try {
      const nowEgypt = getEgyptDateTime();
      const devs = await db.query('SELECT serial_number FROM public.biometric_devices WHERE status = $1', ['ONLINE']);
      let count = 0;
      for (const d of (devs.rows || [])) {
        queueTimeSyncCommand(d.serial_number, nowEgypt, activeBiometricTimeZoneOffset);
        count++;
      }
      res.json({
        success: true,
        message: `تم إرسال أوامر المزامنة الذرية لكافة أجهزة البصمة النشطة (${count} جهاز) بنجاح`,
        targetTime: nowEgypt,
        timeZoneOffset: activeBiometricTimeZoneOffset,
        count
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. اختبار إرسال رسالة واتساب للرقم المحدد للتحقق من الاتصال
  app.post('/api/biometrics/time/whatsapp-test', async (req, res) => {
    try {
      const { phone } = parseReqBody(req);
      const targetPhone = phone || activeBiometricTimeConfig?.whatsapp_phone;
      if (!targetPhone) {
        return res.status(400).json({ success: false, error: 'يرجى إدخال رقم هاتف واتساب للاختبار' });
      }

      const cTime = getEgyptTimeWithSeconds();
      const cDate = getEgyptDate();
      const tzLabel = activeBiometricTimeZoneOffset === 2 ? 'التوقيت الشتوي الرسمي (GMT+2)' : 'التوقيت الصيفي (GMT+3)';
      const msg = `🔔 *رسالة اختبار إشعارات توقيت ماكينات البصمة* 🧪\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `✅ تم التحقق من صحة الرقم واستقبال الإشارة بنجاح!\n` +
        `📱 هذا الرقم معتمد الآن لإرسال إشعارات تأكيد تحديث وتعديل ساعات أجهزة البصمة بالفروع.\n` +
        `🕒 *وقت الاختبار:* ${cTime}\n` +
        `📅 *تاريخ اليوم:* ${cDate}\n` +
        `🌐 *النطاق المعتمد:* ${tzLabel}\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `🏛️ *منظومة إدارة الصيدليات والموارد البشرية*`;

      const sent = await sendWhatsAppMessageDirect(targetPhone, msg);
      if (sent) {
        res.json({ success: true, message: `تم إرسال رسالة الاختبار بنجاح إلى الرقم (${targetPhone})` });
      } else {
        res.status(500).json({ success: false, error: 'تعذر إرسال رسالة واتساب، يرجى التأكد من تشغيل خادم واتساب' });
      }
    } catch (err) {
      console.error('[WhatsApp Time Test Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 7. دالة الجدولة التلقائية لتنفيذ الأوامر في الوقت والتاريخ المحددين
  async function checkAndExecuteScheduledTimeJobs() {
    if (!db) return;
    try {
      const q = await db.query(
        `SELECT * FROM public.biometric_time_settings 
         WHERE id = 'default' AND scheduled_enabled = TRUE AND scheduled_executed = FALSE 
           AND scheduled_datetime <= CURRENT_TIMESTAMP 
         LIMIT 1`
      );
      if (q.rows && q.rows.length > 0) {
        const job = q.rows[0];
        console.log(`⏰ [Biometric Time Scheduler] حان موعد تنفيذ الأمر المجدول لتوقيت أجهزة البصمة: نمط=${job.scheduled_mode}`);

        const targetMode = job.scheduled_mode || 'winter';
        const targetOffset = targetMode === 'winter' ? 2 : 3;
        activeBiometricTimeZoneOffset = targetOffset;
        activeBiometricTimeMode = targetMode;

        const nowEgypt = getEgyptDateTime();
        const targetDateTime = job.scheduled_custom_datetime || nowEgypt;

        let devQ = 'SELECT serial_number, device_name, branch_name FROM public.biometric_devices WHERE status = $1';
        const params = ['ONLINE'];
        if (job.scheduled_device_sn && job.scheduled_device_sn !== 'ALL') {
          devQ += ' AND serial_number = $2';
          params.push(job.scheduled_device_sn);
        }
        const devs = await db.query(devQ, params);

        let count = 0;
        for (const d of (devs.rows || [])) {
          queueTimeSyncCommand(d.serial_number, targetDateTime, targetOffset);
          count++;
        }

        await db.query(
          `UPDATE public.biometric_time_settings 
           SET scheduled_executed = TRUE, scheduled_enabled = FALSE, scheduled_last_run = CURRENT_TIMESTAMP,
               mode = $1, timezone_offset = $2, updated_at = CURRENT_TIMESTAMP
           WHERE id = 'default'`,
          [targetMode, targetOffset]
        );
        await loadBiometricTimeSettings(db);

        io.emit('biometric:scheduled_time_executed', {
          scheduledMode: targetMode,
          targetDevice: job.scheduled_device_sn,
          targetTime: targetDateTime,
          executedCount: count,
          timestamp: new Date().toISOString()
        });

        if (job.whatsapp_phone) {
          const msg = `⏰ *تم تنفيذ التغيير التلقائي المجدول لتوقيت أجهزة البصمة* 🚀\n` +
            `━━━━━━━━━━━━━━━━━━━━━━\n` +
            `✅ تم إرسال أوامر تغيير وتعديل الوقت لعدد ${count} جهاز بصمة بنجاح.\n` +
            `🌐 *النمط الجديد:* ${targetMode === 'winter' ? 'التوقيت الشتوي (GMT+2)' : 'التوقيت الصيفي (GMT+3)'}\n` +
            `🕒 *الوقت المضبوط:* ${targetDateTime}\n` +
            `━━━━━━━━━━━━━━━━━━━━━━\n` +
            `🏛️ *منظومة أجهزة بصمة الوجه والإصبع (ZKTeco ADMS)*`;
          await sendWhatsAppMessageDirect(job.whatsapp_phone, msg).catch(() => {});
        }
      }
    } catch (schedErr) {
      console.warn('[Biometric Time Scheduler Warn]:', schedErr.message);
    }
  }

  // تشغيل فاحص الجدولة التلقائية كل 30 ثانية
  const timeSchedInterval = setInterval(() => { checkAndExecuteScheduledTimeJobs(); }, 30000);
  if (typeof timeSchedInterval?.unref === 'function') timeSchedInterval.unref();

  // 🛡️ تم تعطيل الترميم التلقائي الأعمى عند الإقلاع لمنع التدخل العشوائي في ورديات الموظفين
  // يمكن تشغيل الترميم يدوياً عند الحاجة عبر المسار المخصص POST /api/biometrics/repair-overnight-shifts
  console.log('📡 [Biometric Manager] مسارات ADMS ومسارات الواجهة البرمجية للأجهزة مسجلة بنجاح (صمام الأمان: 15 ساعة نشط).');
}

/**
 * دالة فحص وترميم الورديات العابرة لمنتصف الليل المفقودة أو الممسوحة من واقع السجل الخام
 */
export async function repairOvernightShiftsFromRawLogs(db, getSettingsFromStorage, saveSettingsToStorage, io) {
  if (!db || typeof getSettingsFromStorage !== 'function') {
    return { success: false, error: 'تعذر الوصول لقاعدة البيانات أو مخزن الإعدادات' };
  }
  try {
    console.log('🔄 [Biometric Self-Healing] بدء فحص وترميم الورديات العابرة لمنتصف الليل من السجل الخام...');
    const state = await getSettingsFromStorage(STORAGE_KEY);
    if (!state) {
      return { success: false, error: 'لم يتم العثور على بيانات المنظومة في قاعدة البيانات' };
    }

    const employees = Array.isArray(state.employees) ? state.employees : [];
    let currentShifts = Array.isArray(state.shifts) ? [...state.shifts] : [];
    const currentActiveShifts = { ...(state.activeShifts || {}) };

    // 1. جلب سجلات البصمات الخام خلال آخر 14 يوماً (باستثناء الحركات المكررة أو المرفوضة)
    const rawQ = await db.query(
      `SELECT id, device_serial, device_user_pin, punch_time, verify_type, raw_punch_state,
              employee_id, employee_name, branch_id, action_type, raw_payload
       FROM public.biometric_raw_punches
       WHERE employee_id IS NOT NULL 
         AND punch_time >= CURRENT_DATE - INTERVAL '14 days'
         AND action_type NOT IN ('ignored_duplicate', 'ignored_manual_override', 'suspended_user')
       ORDER BY employee_id ASC, punch_time ASC`
    );

    const punches = rawQ.rows || [];
    if (punches.length === 0) {
      return { success: true, repairedCount: 0, message: 'لا توجد بصمات خام مسجلة خلال آخر 14 يوماً للفحص' };
    }

    // تجميع البصمات لكل موظف
    const empPunchesMap = new Map();
    for (const p of punches) {
      const empId = String(p.employee_id);
      if (!empPunchesMap.has(empId)) empPunchesMap.set(empId, []);
      empPunchesMap.get(empId).push(p);
    }

    let repairedCount = 0;
    const repairedDetails = [];

    for (const [empId, empPunches] of empPunchesMap.entries()) {
      const empObj = employees.find(e => String(e.id) === empId || (e.code && String(e.code) === empId));
      const possibleKeys = [empId, empObj?.id ? String(empObj.id) : null, empObj?.code ? String(empObj.code) : null].filter(Boolean);

      for (let i = 0; i < empPunches.length; i++) {
        const pA = empPunches[i];
        const parsedA = parseStoredRawPunchCairo(pA);
        const dtA = new Date(parsedA.epoch);
        const dateA = parsedA.dateStr;
        const timeA = parsedA.timeStr;

        // 🛡️ درع صارم: pA يجب ألا تكون بصمة خروج! بصمة الخروج تنهي العمل ولا تبدأ وردية ليلية
        const isExitA = pA.action_type === 'check_out' || pA.raw_punch_state === 1;
        if (isExitA) continue;

        if (i + 1 < empPunches.length) {
          const pB = empPunches[i + 1];
          const parsedB = parseStoredRawPunchCairo(pB);
          const dtB = new Date(parsedB.epoch);
          const dateB = parsedB.dateStr;
          const timeB = parsedB.timeStr;

          const todayStr = getEgyptDate();

          // 🛡️ درع صارم: إذا كانت pB تخص اليوم الحالي وكانت بصمة حضور (check_in)، فهي حتماً بداية عمل اليوم ولا يمكن أن تكون انصرافاً للأمس!
          if (dateB === todayStr && (pB.action_type === 'check_in' || pB.raw_punch_state === 0)) {
            continue;
          }

          // 🛡️ درع صارم: pB لا يمكن أن تكون بصمة حضور (check_in) تنهي وردية بالأمس إلا إذا كانت بصمة فجرية مبكرة (قبل 06:00 ص)
          const hourB = parseInt(timeB.split(':')[0], 10) || 0;
          if (pB.action_type === 'check_in' && hourB >= 7) {
            continue;
          }

          // فحص ما إذا كان هناك بصمة انصراف أخرى تخص dateA بعد pA (أي أن وردية dateA اكتملت وانتهت بالفعل في نفس اليوم)
          const hasSameDayCheckout = empPunches.some((pMid, idxMid) => {
            if (idxMid <= i) return false;
            const dateMid = parseStoredRawPunchCairo(pMid).dateStr;
            return dateMid === dateA && (pMid.action_type === 'check_out' || pMid.raw_punch_state === 1);
          });
          if (hasSameDayCheckout) {
            continue;
          }

          const diffMinutes = calculatePunchMinutesDiff(dateA, timeA, dateB, timeB);
          const diffHours = diffMinutes / 60;
          const hourA = parseInt(timeA.split(':')[0], 10) || 0;

          // 🛡️ معايير الوردية الليلية الحقيقية (بين 15 دقيقة و 16 ساعة كحد أقصى):
          // 1. ورديات المساء/الإغلاق/الدليفري: تبدأ ظهراً أو عصراً أو مساءً (hourA >= 11) وتنتهي بعد منتصف الليل (hourB <= 6)
          const isEveningOvernight = hourA >= 11 && hourB <= 6 && diffHours >= 0.25 && diffHours <= 16;
          // 2. ورديات الليل الكاملة: تبدأ ليلاً (21:00 - 04:00) وتنتهي صباحاً أو ظهراً (hourB <= 14)
          const isNightOvernight = (hourA >= 21 || hourA <= 4) && hourB <= 14 && diffHours >= 0.25 && diffHours <= 16;
          const isOvernightPair = dateB > dateA && (isEveningOvernight || isNightOvernight);

          if (isOvernightPair) {
            // التحقق أولاً: إذا كانت البصمة B متبوعة ببصمة لاحقة في نفس اليوم dateB تفصلها مدة عمل حقيقية (أكثر من ساعتين)،
            // فهذا يعني أن البصمة B قد تكون بداية يوم عمل نهاري مستقل.
            const hasSubsequentDayPunch = empPunches.some((pC, idxC) => {
              if (idxC <= i + 1) return false;
              const parsedC = parseStoredRawPunchCairo(pC);
              const diffMsBC = parsedC.epoch - dtB.getTime();
              return parsedC.dateStr === dateB && diffMsBC > 2 * 60 * 60 * 1000;
            });

            if (hasSubsequentDayPunch) {
              continue; // تخطي: البصمة B جزء من يوم عمل نهاري مستقل
            }

            // فحص حالة الوردية في currentShifts
            const alreadyFixed = currentShifts.some(s =>
              possibleKeys.some(k => String(s.employeeId) === String(k)) &&
              s.date === dateA &&
              s.timeIn === timeA &&
              s.timeOut === timeB
            );

            if (!alreadyFixed) {
              console.log(`[Biometric Repair] 🩹 اكتشاف وردية ليلية شرعية للموظف ${pA.employee_name || empId}: (${dateA} ${timeA} -> ${dateB} ${timeB})`);

              // حساب الساعات بدقة
              const [inH, inM] = String(timeA).split(':').map(Number);
              const [outH, outM] = String(timeB).split(':').map(Number);
              let calcH = 0;
              if (!isNaN(inH) && !isNaN(outH)) {
                let startM = inH * 60 + (inM || 0);
                let endM = outH * 60 + (outM || 0);
                if (endM <= startM) endM += 24 * 60;
                calcH = Math.max(0, Math.round(((endM - startM) / 60) * 100) / 100);
              }
              const schedH = parseFloat(empObj?.workHoursPerDay || empObj?.workHours || 8);
              const regH = Math.min(calcH, schedH);
              const otH = Math.max(0, Math.round((calcH - regH) * 100) / 100);

              // 🛡️ درع حماية البصمات اليدوية: منع الكتابة فوق أو تكرار أي وردية معتمدة يدوياً من الإدارة
              const hasManualShift = currentShifts.some(s =>
                possibleKeys.some(k => String(s.employeeId) === String(k)) &&
                s.date === dateA &&
                (s.isManual || s.manualPunch || s.adminApproved)
              );
              if (hasManualShift) {
                break;
              }

              // إيجاد أو إنشاء سجل الوردية الصحيحة لـ dateA
              const existingIdx = currentShifts.findIndex(s =>
                possibleKeys.some(k => String(s.employeeId) === String(k)) &&
                s.date === dateA
              );

              const restoredShift = {
                ...(existingIdx >= 0 ? currentShifts[existingIdx] : {}),
                id: (existingIdx >= 0 && currentShifts[existingIdx].id) || `shift_${empId}_${dtA.getTime()}`,
                employeeId: empId,
                employeeCode: empObj?.code || '',
                employeeName: pA.employee_name || empObj?.name || 'موظف',
                branchId: pA.branch_id || pB.branch_id || empObj?.branchId || '',
                date: dateA,
                timeIn: timeA,
                timeOut: timeB,
                timeOutDate: dateB,
                hours: calcH,
                actualWorkedHours: calcH,
                netHours: calcH,
                regularHours: regH,
                overtimeHours: otH,
                overtimeStatus: otH > 0 ? 'pending' : 'none',
                scheduledHours: schedH,
                isOvernight: true,
                isLiveActive: false,
                status: 'completed',
                statusLabel: 'حضور حي (وردية عابرة لمنتصف الليل)',
                punchSource: 'biometric_device',
                source: 'biometric_device',
                punchOutSource: 'biometric_device',
                repairNote: 'تم استعادة وترميم الوردية الليلية بنجاح من سجل البصمات الخام (Overnight Shift Restored)',
                updatedAt: new Date().toISOString()
              };

              // 🛡️ حظر مسح ورديات اليوم الحالي: يُمنع منعاً باتاً حذف أو تفريغ أي وردية أو حالة نشطة لليوم الحالي dateB === todayStr
              if (dateB !== todayStr) {
                currentShifts = currentShifts.filter(s => {
                  const isMatchEmp = possibleKeys.some(k => String(s.employeeId) === String(k));
                  const isPhantomNextDay = isMatchEmp && s.date === dateB && (s.timeIn === timeB || (s.timeIn >= timeB && (!s.timeOut || s.hours <= 0.1)));
                  return !isPhantomNextDay;
                });

                possibleKeys.forEach(k => {
                  if (currentActiveShifts[k]?.timeIn === timeB || currentActiveShifts[k]?.date === dateB) {
                    delete currentActiveShifts[k];
                  }
                });
              }

              if (existingIdx >= 0) {
                currentShifts[existingIdx] = restoredShift;
              } else {
                currentShifts = [restoredShift, ...currentShifts];
              }

              repairedCount++;
              repairedDetails.push({
                employeeId: empId,
                employeeName: pA.employee_name || empObj?.name,
                date: dateA,
                timeIn: timeA,
                timeOut: timeB,
                timeOutDate: dateB
              });
            }
          }
        }
      }
    }

    // ── المرحلة الثانية: محرك الفرز والتطهير ومنع تكرار الورديات (Master Deduplication Engine) ──
    let deduplicatedCount = 0;
    let pass = 0;
    while (pass < 2) {
      pass++;
      const groupedByEmpDate = new Map();
      for (const shift of currentShifts) {
        if (!shift || !shift.employeeId || !shift.date) continue;
        const key = `${shift.employeeId}_${shift.date}`;
        if (!groupedByEmpDate.has(key)) groupedByEmpDate.set(key, []);
        groupedByEmpDate.get(key).push(shift);
      }

      let hasDupsInPass = false;
      const nextCleanShifts = [];

      for (const [key, list] of groupedByEmpDate.entries()) {
        if (list.length === 1) {
          nextCleanShifts.push(list[0]);
          continue;
        }

        hasDupsInPass = true;
        // 1. تصفية الورديات الشبحية الصفرية (ساعات = 0 أو دخول=خروج بدون خروج حقيقي)
        const todayDateStr = getEgyptDate();
        const validShifts = list.filter(s => {
          if (s.date === todayDateStr && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive || s.status === 'active')) {
            return true;
          }
          const h = parseFloat(s.hours || s.actualWorkedHours || 0);
          const isPhantom = h <= 0.1 && (s.timeIn === s.timeOut || !s.timeOut || s.timeOut === '—');
          return !isPhantom;
        });

        if (validShifts.length === 0) {
          nextCleanShifts.push(list[0]);
          deduplicatedCount += (list.length - 1);
          continue;
        }

        if (validShifts.length === 1) {
          nextCleanShifts.push(validShifts[0]);
          deduplicatedCount += (list.length - 1);
          continue;
        }

        // فحص إذا كانت إحدى الورديات بعد منتصف الليل (00:00 - 05:00) وتعود ليوم الأمس
        const postMidnightIdx = validShifts.findIndex(s => {
          const [inH] = String(s.timeIn || '99').split(':').map(Number);
          return inH < 5;
        });

        if (postMidnightIdx >= 0 && validShifts.length === 2 && pass === 1) {
          const pmShift = validShifts[postMidnightIdx];
          const yesterday = getPreviousDateStr(pmShift.date);
          const empId = pmShift.employeeId;
          const empObj = employees.find(e => String(e.id) === String(empId) || (e.code && String(e.code) === String(empId)));
          const yesterdaySched = getEmployeeScheduledDayDetails(empObj, yesterday, state);

          // لا ننسب للأمس إذا كان الأمس راحة أسبوعية (OFF)
          if (!yesterdaySched.isOff) {
            const yesterdayShift = currentShifts.find(s => s.employeeId === empId && s.date === yesterday && parseFloat(s.hours || 0) > 2);
            if (!yesterdayShift) {
              pmShift.date = yesterday;
              pmShift.isOvernight = true;
              pmShift.isPostMidnightInForYesterday = true;
              pmShift.notes = ((pmShift.notes || '') + ` [تم نسب الوردية للأمس ${yesterday} كوردية سهر ليلية بدأت بعد منتصف الليل]`).trim();
              nextCleanShifts.push(pmShift);
              const otherShift = validShifts[1 - postMidnightIdx];
              nextCleanShifts.push(otherShift);
              deduplicatedCount++;
              continue;
            }
          }
        }

        // حماية الفترات المنفصلة المشروعة (Split shifts / الوردية الصباحية + الوردية الليلية في نفس اليوم أو الورديات اليدوية)
        const sortedByIn = [...validShifts].sort((a,b) => (a.timeIn || '99:99').localeCompare(b.timeIn || '99:99'));
        const hasDistinctNonOverlappingShifts = sortedByIn.some((sCurr, idx) => {
          if (idx === 0) return false;
          const sPrev = sortedByIn[idx - 1];
          if (sCurr.isSplitShift || sPrev.isSplitShift || sCurr.isManual || sPrev.isManual) {
            if (sPrev.timeOut && sCurr.timeIn) {
              const prevEndDate = sPrev.timeOutDate || (sPrev.timeOut <= sPrev.timeIn ? getNextDateStr(sPrev.date) : sPrev.date);
              const gapMins = calculatePunchMinutesDiff(prevEndDate, sPrev.timeOut, sCurr.actualPunchDate || sCurr.date, sCurr.timeIn);
              if (gapMins >= 120) return true;
            }
          }
          if (sPrev.timeOut && sCurr.timeIn) {
            const prevEndDate = sPrev.timeOutDate || (sPrev.timeOut <= sPrev.timeIn ? getNextDateStr(sPrev.date) : sPrev.date);
            const gapMins = calculatePunchMinutesDiff(prevEndDate, sPrev.timeOut, sCurr.actualPunchDate || sCurr.date, sCurr.timeIn);
            if (gapMins >= 180) return true;
          }
          return false;
        });
        if (hasDistinctNonOverlappingShifts) {
          for (const vs of validShifts) nextCleanShifts.push(vs);
          continue;
        }

        // دمج الورديات المتعددة المكررة في نفس اليوم في وردية واحدة موحدة نظيفة
        const sortedByOut = [...validShifts].sort((a,b) => (b.timeOut || '00:00').localeCompare(a.timeOut || '00:00'));

        const earliestIn = sortedByIn[0].timeIn || '09:00';
        const latestOut = sortedByOut[0].timeOut || '18:00';
        const totalH = validShifts.reduce((acc, s) => acc + (parseFloat(s.hours || s.actualWorkedHours || 0) || 0), 0);
        const schedH = parseFloat(sortedByIn[0].scheduledHours || 8);
        const regH = Math.min(totalH, schedH);
        const otH = Math.max(0, Math.round((totalH - regH) * 100) / 100);

        const consolidated = {
          ...sortedByIn[0],
          timeIn: earliestIn,
          timeOut: latestOut,
          hours: Math.round(totalH * 100) / 100,
          actualWorkedHours: Math.round(totalH * 100) / 100,
          netHours: Math.round(totalH * 100) / 100,
          regularHours: Math.round(regH * 100) / 100,
          overtimeHours: otH,
          overtimeStatus: (sortedByIn.some(s => s.overtimeStatus === 'approved') || otH === 0) ? (otH > 0 ? 'approved' : 'none') : 'pending',
          notes: (validShifts.map(s => s.notes || s.note).filter(Boolean).join(' | ') || 'دمج وتنسيق تلقائي للورديات المكررة في نفس اليوم').trim(),
          isConsolidated: true,
          updatedAt: new Date().toISOString()
        };

        nextCleanShifts.push(consolidated);
        deduplicatedCount += (list.length - 1);
      }

      currentShifts = nextCleanShifts;
      if (!hasDupsInPass) break;
    }

    // ── المرحلة الثالثة: محرك ضبط وتدقيق ساعات العمل واسترداد بصمات الانصراف (Precision Hours & Recovery Engine) ──
    let hoursAdjustedCount = 0;
    currentShifts = currentShifts.map(s => {
      if (!s || !s.date) return s;

      const emp = employees.find(e => String(e.id) === String(s.employeeId) || (e.code && String(e.code) === String(s.employeeCode)));
      const schedHours = parseFloat(s.scheduledHours || emp?.workHoursPerDay || emp?.workHours || 8);

      // 🛡️ صمام الأمان الفولاذي: تخطي أي وردية نشطة حالياً (سواء لليوم الحالي أو وردية ليلية عابرة لمنتصف الليل لم يمر عليها 18 ساعة)
      const todayStr = getEgyptDate();
      const nowTimeStr = getEgyptTime();
      const isTodayShift = s.date === todayStr;
      const isActiveNow = Boolean(
        currentActiveShifts[s.employeeId] ||
        currentActiveShifts[s.employeeCode] ||
        s.isLiveActive ||
        s.status === 'active' ||
        s.timeOut === 'قيد العمل الآن'
      );
      if (isActiveNow) {
        const sPunchDate = s.actualPunchDate || s.date;
        const activeAgeHours = s.timeIn ? calculatePunchMinutesDiff(sPunchDate, s.timeIn, todayStr, nowTimeStr) / 60 : 0;
        if (isTodayShift || activeAgeHours < 18) {
          // الموظف يباشر عمله الآن (نهاري أو وردية ليلية نشطة) - يُمنع منعاً باتاً وضع أي انصراف اصطناعي له!
          return s;
        }
      }

      // استرداد بصمات الانصراف من سجل الماكينات الخام للورديات السابقة غير المكتملة
      if ((!s.timeOut || s.timeOut === '—' || s.timeOut === '' || parseFloat(s.hours || 0) <= 0.1) && s.timeIn && s.date < todayStr) {
        const empId = s.employeeId;
        const empPin = s.employeeCode || emp?.code;
        const nextDate = getNextDateStr(s.date);

        const candidatePunches = (punches || []).filter(rp => {
          const matchEmp = (empId && String(rp.employee_id) === String(empId)) ||
                           (empPin && String(rp.device_user_pin) === String(empPin));
          if (!matchEmp) return false;
          // حصر الاسترداد في بصمات الانصراف الفعلية (check_out أو state=1 أو بصمة تالية باليوم التالي قبل 13:00)
          const parsedRp = parseStoredRawPunchCairo(rp);
          const pDate = parsedRp.dateStr;
          const pTime = parsedRp.timeStr;

          const isRealCheckout = rp.action_type === 'check_out' || 
                                 rp.raw_punch_state === 1 || 
                                 (pDate === nextDate && pTime < '13:00') ||
                                 (pDate === s.date && pTime > s.timeIn);
          if (!isRealCheckout) return false;

          if (pDate === s.date) {
            const [pInH, pInM] = s.timeIn.split(':').map(Number);
            const [pOutH, pOutM] = pTime.split(':').map(Number);
            return (pOutH * 60 + pOutM) - (pInH * 60 + pInM) >= 30; // 30 دقيقة على الأقل
          }
          if (pDate === nextDate && pTime < '13:00') return true;
          return false;
        });

        if (candidatePunches.length > 0) {
          const chosen = candidatePunches[candidatePunches.length - 1];
          const parsedChosen = parseStoredRawPunchCairo(chosen);
          const pDate = parsedChosen.dateStr;
          const pTime = parsedChosen.timeStr;

          s.timeOut = pTime;
          s.timeOutDate = pDate;
          s.isOvernight = (pDate > s.date) || (s.timeIn > pTime);
          s.notes = ((s.notes || '')
            .replace(/\[أغلقت بواسطة مكنسة الأمان لتجاوز \d+ ساعة بدون انصراف\]/g, '')
            .replace(/\[تم استكمال الانصراف وفق ساعات العمل المقررة لعدم وجود بصمة خروج\]/g, '')
            + ' [تم استرداد بصمة الانصراف الفعلية من جهاز البصمة]').trim();
          hoursAdjustedCount++;
        }
      }

      // إغلاق الورديات المفتوحة القديمة
      if (!s.timeOut || s.timeOut === '—' || s.timeOut === '' || s.timeOut === 'قيد العمل الآن') {
        const todayStr = getEgyptDate();
        if (s.date < todayStr) {
          const [inH, inM] = (s.timeIn || '09:00').split(':').map(Number);
          const outH = (inH + Math.floor(schedHours)) % 24;
          const outTimeStr = `${String(outH).padStart(2, '0')}:${String(inM).padStart(2, '0')}`;
          s.timeOut = outTimeStr;
          s.timeOutDate = (inH + schedHours >= 24) ? getNextDateStr(s.date) : s.date;
          s.isOvernight = s.timeOutDate > s.date;
          s.hours = schedHours;
          s.actualWorkedHours = schedHours;
          s.netHours = schedHours;
          s.regularHours = schedHours;
          s.overtimeHours = 0;
          s.overtimeStatus = 'none';
          s.status = 'completed';
          s.notes = ((s.notes || '') + ' [تم استكمال الانصراف وفق ساعات العمل المقررة لعدم وجود بصمة خروج]').trim();
          hoursAdjustedCount++;
          return s;
        }
      }

      // ضبط الورديات والساعات
      if (s.timeIn && s.timeOut && s.timeOut !== '—' && s.timeOut !== '') {
        const [inH, inM] = s.timeIn.split(':').map(Number);
        const [outH, outM] = s.timeOut.split(':').map(Number);
        const inMins = inH * 60 + inM;
        const outMins = outH * 60 + outM;

        const isInverted = inMins > outMins;

        if (isInverted) {
          s.isOvernight = true;
          if (!s.timeOutDate) s.timeOutDate = getNextDateStr(s.date);

          const actualMins = (24 * 60 - inMins) + outMins;
          let calculatedHours = Math.round((actualMins / 60) * 100) / 100;

          const currHours = parseFloat(s.hours);
          const needsHoursCorrection = isNaN(currHours) || currHours <= 0.1 || Math.abs(currHours - calculatedHours) > 0.5;

          if (needsHoursCorrection) {
            if (calculatedHours > 16) {
              calculatedHours = Math.min(schedHours, 10);
              s.notes = ((s.notes || '') + ` [تم ضبط ساعات العمل على ${calculatedHours} ساعة لتجاوز الفارق 16 ساعة ناتج عن تأخر تسجيل الانصراف]`).trim();
            }
            s.hours = calculatedHours;
            s.actualWorkedHours = calculatedHours;
            s.netHours = calculatedHours;
            const regH = Math.min(calculatedHours, schedHours);
            s.regularHours = Math.round(regH * 100) / 100;
            const otH = Math.max(0, Math.round((calculatedHours - regH) * 100) / 100);
            s.overtimeHours = otH;
            s.overtimeStatus = otH > 0 ? (s.overtimeStatus || 'approved') : 'none';
            hoursAdjustedCount++;
          }
        } else {
          s.isOvernight = false;
          s.timeOutDate = s.date;

          const actualMins = outMins - inMins;
          let calculatedHours = Math.round((actualMins / 60) * 100) / 100;
          const currHours = parseFloat(s.hours);

          if (calculatedHours > 16) {
            calculatedHours = Math.min(schedHours, 10);
            s.notes = ((s.notes || '') + ` [تم ضبط ساعات العمل على ${calculatedHours} ساعة لتجاوز الفارق 16 ساعة ناتج عن تأخر تسجيل الانصراف]`).trim();
            s.hours = calculatedHours;
            s.actualWorkedHours = calculatedHours;
            s.netHours = calculatedHours;
            const regH = Math.min(calculatedHours, schedHours);
            s.regularHours = Math.round(regH * 100) / 100;
            s.overtimeHours = Math.max(0, Math.round((calculatedHours - regH) * 100) / 100);
            hoursAdjustedCount++;
          } else if (isNaN(currHours) || (currHours <= 0.1 && calculatedHours > 0.5) || currHours > 16) {
            s.hours = calculatedHours;
            s.actualWorkedHours = calculatedHours;
            s.netHours = calculatedHours;
            const regH = Math.min(calculatedHours, schedHours);
            s.regularHours = Math.round(regH * 100) / 100;
            s.overtimeHours = Math.max(0, Math.round((calculatedHours - regH) * 100) / 100);
            hoursAdjustedCount++;
          }
        }
      }

      return s;
    });

    if (repairedCount > 0 || deduplicatedCount > 0 || hoursAdjustedCount > 0) {
      state.shifts = currentShifts;
      state.activeShifts = currentActiveShifts;
      state._punchSource = 'biometric_overnight_repair';
      await saveSettingsToStorage(STORAGE_KEY, state, 'system-repair');

      if (io) {
        io.emit('entity:changed', {
          entityType: 'shifts',
          action: 'repaired',
          repairedCount,
          deduplicatedCount,
          timestamp: new Date().toISOString()
        });
        io.emit('entity:changed', {
          entityType: 'activeShifts',
          action: 'repaired',
          timestamp: new Date().toISOString()
        });
      }
      console.log(`[Biometric Self-Healing] ✅ تم ترميم وإصلاح ${repairedCount} وردية ليلية وتطهير ${deduplicatedCount} وردية مكررة بنجاح!`);
    } else {
      console.log('[Biometric Self-Healing] ℹ️ تم فحص السجلات ولا توجد ورديات بحاجة لترميم أو تطهير.');
    }

    return { success: true, repairedCount, deduplicatedCount, repairedDetails };
  } catch (err) {
    console.error('[Biometric Self-Healing Error]:', err.message);
    return { success: false, error: err.message };
  }
}

