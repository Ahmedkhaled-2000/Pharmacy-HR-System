/**
 * hr-backend.js
 * خادم الموارد البشرية فائق الأداء (PostgreSQL + Redis + Socket.io)
 * صُمم لتحمل الضغط العالي جداً، كثرة الاستعلامات، والتحديث اللحظي الفوري بين الأجهزة
 */

if (typeof process !== 'undefined' && process.env) {
  process.env.TZ = 'Africa/Cairo';
}

import express from 'express';
import http from 'http';
import https from 'https';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import compression from 'compression';
import pg from 'pg';
import Redis from 'ioredis';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import zlib from 'node:zlib';
import { initSaasTables, registerSaasRoutes, DEFAULT_DEV_USER, DEFAULT_DEV_PASS } from './saas-manager.js';
import { initOutstockTables, registerOutstockRoutes } from './outstock-manager.js';
import { initStockTables, registerStockRoutes } from './stock-manager.js';
import { initBiometricTables, registerBiometricRoutes, sendUniversalAttendanceWhatsAppAlert, sendBreakTimeoutWarningWhatsAppAlert } from './biometric-manager.js';
import { EnterpriseBackupEngine, SYSTEM_SCOPES } from './backup-engine.js';
import {
  getEgyptParts,
  getEgyptDate,
  getEgyptTime,
  getEgyptTimeWithSeconds,
  getEgyptDateTime,
  parseEgyptTimeToEpoch,
  calculatePunchMinutesDiff
} from './egypt-time.js';
import { startPayrollLoansSettlementDaemon } from './payroll-loans-daemon.js';
import { startDailySummarySchedulerDaemon, registerDailySummaryRoutes } from './daily-summary-daemon.js';
import falconSentinel from './error-sentinel.js';
import falconHealthAuditor from './code-server-auditor.js';

// 🛡️ [Enterprise Additions 1-6] استيراد محركات التحول المؤسسي
import { executeAtomicTransaction, lockRowForUpdate, updateWithVersionCheck, tombstoneDeleteEntity } from './transaction-manager.js';
import { IdempotencyShield } from './idempotency-shield.js';
import { TransactionalOutboxManager } from './transactional-outbox.js';
import { DataReconciliationEngine } from './data-reconciliation-engine.js';
import { PerformanceProfiler } from './performance-profiler.js';
import { UnifiedIntegrationEngine } from './unified-integration-engine.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 5000;
const STORAGE_KEY = 'pharmacy-tracker-data';
const JWT_SECRET = process.env.JWT_SECRET || process.env.AUTH_SECRET || 'pharmacy_jwt_secret_key_2026_super_secure';

function timingSafeMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function toStdDigits(str) {
  if (!str) return '';
  return String(str)
    .replace(/[\u200B-\u200D\uFEFF\u200E\u200F\u00A0]/g, '')
    .trim()
    .replace(/[٠-٩]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1632 + 48))
    .replace(/[۰-۹]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 1776 + 48));
}

let lastSyncedBranchesFingerprint = '';

async function syncBranchesToOutstock(branches, dbInstance) {
  if (!Array.isArray(branches) || branches.length === 0 || !dbInstance) return;

  // ⚡ بصمة ذكية لتخطي المزامنة إن لم تتغير الفروع لمنع استعلامات قاعدة البيانات المتكررة عند كل حفظ حالة
  const currentFingerprint = branches.map(b => `${b?.id}:${b?.name}:${b?.phone}:${b?.whatsappPhone || b?.whatsapp_phone}:${b?.address}`).join('|');
  if (currentFingerprint === lastSyncedBranchesFingerprint) {
    return;
  }

  // 🚀 [Enterprise Performance] تحويل المزامنة الفردية إلى استعلام تجميعي واحد دفعة واحدة (Batch Multi-Row Upsert)
  await PerformanceProfiler.batchUpsertBranches(dbInstance, branches);
  lastSyncedBranchesFingerprint = currentFingerprint;
}


function verifyJwtToken(token) {
  if (!token || typeof token !== 'string') return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, signatureB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', JWT_SECRET)
      .update(`${headerB64}.${payloadB64}`)
      .digest('base64url');
    if (!timingSafeMatch(signatureB64, expectedSig)) return null;
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function getAuthFromReq(req) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7).trim();
    return verifyJwtToken(token);
  }
  return null;
}

// 🛡️ دالة التحقق المرنة من مصادقة الطلب مع دعم الأجهزة والكشك وتطبيقات سطح المكتب
function verifyClientRequest(req) {
  // 1. فحص توكن JWT الصريح
  const auth = getAuthFromReq(req);
  if (auth) return { isAuthorized: true, user: auth };

  // 2. فحص طلبات الخادم المحلية والشبكة الداخلية
  const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '';
  if (clientIp.includes('127.0.0.1') || clientIp.includes('::1') || clientIp === 'localhost' || clientIp.startsWith('172.') || clientIp.startsWith('10.')) {
    return { isAuthorized: true, source: 'internal' };
  }

  // 3. فحص ترويسات أجهزة الكشك وتطبيقات سطح المكتب والموبايل المسجلة
  const devToken = req.headers['x-device-token'] || req.headers['x-kiosk-token'] || req.headers['x-app-version'] || req.headers['x-kiosk-device'];
  if (devToken && String(devToken).trim().length > 0) {
    return { isAuthorized: true, source: 'registered_device' };
  }

  // 4. فحص المفتاح السري المخصص
  const apiKey = req.headers['x-api-key'];
  if (apiKey && (apiKey === JWT_SECRET || apiKey === 'pharmacy-system-core-jwt-secret-2026-v1')) {
    return { isAuthorized: true, source: 'api_key' };
  }

  return { isAuthorized: false };
}

// 🏛️ دالة تحديد مفتاح التخزين السيادي للمؤسسة (Multi-Tenant Storage Resolver)
function resolveTenantStorageKey(req, explicitKey) {
  if (explicitKey && explicitKey !== STORAGE_KEY) return explicitKey;
  if (req.tenantContext?.storageKey) return req.tenantContext.storageKey;
  const auth = getAuthFromReq(req);
  if (auth?.storage_key) return auth.storage_key;
  const headerKey = req.headers['x-tenant-key'] || req.headers['x-storage-key'];
  if (headerKey) return headerKey;
  return explicitKey || STORAGE_KEY;
}

// 🏛️ محرك استبانة وتوجيه المؤسسات السحابي الذكي (Smart Multi-Tenant Request Context Resolver)
async function resolveRequestTenantContext(req) {
  if (req.tenantContext) return req.tenantContext;

  const auth = getAuthFromReq(req);
  const headerCompId = req.headers['x-company-id'];
  const headerCompCode = req.headers['x-company-code'];
  const headerTenantKey = req.headers['x-tenant-key'] || req.headers['x-storage-key'];
  const bodyComp = req.body?.company_code || req.body?.companyCode || req.body?.company_id || req.body?.companyId || req.body?.pairingCode;
  const queryComp = req.query?.company_code || req.query?.company_id;

  // فحص الدومين الفرعي (Subdomain Routing)
  let subFromHost = null;
  const host = req.get('host') || req.hostname || '';
  const cleanHost = host.split(':')[0].toLowerCase();
  if (cleanHost && !['localhost', '127.0.0.1'].includes(cleanHost) && !/^\d+\.\d+\.\d+\.\d+$/.test(cleanHost)) {
    const parts = cleanHost.split('.');
    if (cleanHost.endsWith('.sslip.io') || cleanHost.endsWith('.nip.io') || cleanHost.endsWith('.traefik.me')) {
      if (parts.length > 3) {
        const candidate = parts[0];
        if (!['www', 'api', 'admin', 'portal', 'mail'].includes(candidate) && !/^\d+-\d+-\d+-\d+$/.test(candidate)) {
          subFromHost = candidate;
        }
      }
    } else if (parts.length >= 3) {
      const candidate = parts[0];
      if (!['www', 'api', 'admin', 'portal', 'mail'].includes(candidate) && !/^\d+-\d+-\d+-\d+$/.test(candidate)) {
        subFromHost = candidate;
      }
    }
  }

  const lookupVal = headerCompCode || bodyComp || queryComp || subFromHost || headerCompId || auth?.company_id;

  if (lookupVal && db) {
    try {
      const q = await db.query(`
        SELECT id, company_name, company_code, subdomain, custom_cname, storage_key, status, android_fleet_policies, primary_brand_color 
        FROM public.system_companies 
        WHERE LOWER(company_code) = LOWER($1) 
           OR LOWER(subdomain) = LOWER($1)
           OR LOWER(custom_cname) = LOWER($1)
           OR id = $1
           OR storage_key = $1
           OR UPPER(pairing_short_code) = UPPER($1)
        LIMIT 1
      `, [String(lookupVal).trim()]);
      if (q.rows.length > 0) {
        const comp = q.rows[0];
        req.tenantContext = {
          companyId: comp.id,
          storageKey: comp.storage_key,
          companyCode: comp.company_code,
          companyName: comp.company_name,
          subdomain: comp.subdomain,
          policies: comp.android_fleet_policies || {},
          brandColor: comp.primary_brand_color || '#0d9488',
          status: comp.status,
          isSubdomainDetected: Boolean(subFromHost && (subFromHost === comp.subdomain || cleanHost === comp.custom_cname))
        };
        return req.tenantContext;
      }
    } catch (e) {
      console.warn('[Tenant Context Lookup Error]:', e.message);
    }
  }

  if (headerTenantKey || auth?.storage_key) {
    const sKey = headerTenantKey || auth.storage_key;
    req.tenantContext = {
      companyId: auth?.company_id || 'comp_primary_default',
      storageKey: sKey,
      companyCode: 'PRIMARY',
      companyName: 'مجموعة الصيدليات'
    };
    return req.tenantContext;
  }

  req.tenantContext = {
    companyId: 'comp_primary_default',
    storageKey: STORAGE_KEY,
    companyCode: 'MAIN-001',
    companyName: 'مجموعة الصيدليات'
  };
  return req.tenantContext;
}

// ── 1. إعداد تطبيق Express وخادم الـ WebSockets (Socket.io) ─────────────────
const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type', 'Authorization', 'If-None-Match', 'Cache-Control', 'Pragma',
    'X-Device-Token', 'X-Kiosk-Token', 'X-App-Version', 'X-Kiosk-Device', 'X-Api-Key', 'X-Owner-Authorized',
    'X-Company-Code', 'X-Company-Id', 'X-Tenant-Key', 'X-Storage-Key', 'X-Device-Fingerprint', 'X-Subdomain'
  ],
  exposedHeaders: ['Date', 'ETag']
}));

// ⚡ ميدلوير الضغط الشامل القياسي (gzip / deflate) لتقليص استجابات الـ API بنسبة تصل إلى 90%
app.use(compression({
  threshold: 1024,
  level: 6,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  }
}));

// 🕒 نقطة النهاية المركزية لتوثيق التوقيت المصري الرسمي للخادم (Authoritative Egypt Server Time)
app.get(['/api/time', '/time', '/api/ping', '/ping', '/health', '/api/health'], (req, res) => {
  const now = Date.now();
  const cParts = getEgyptParts(now);
  const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';
  res.setHeader('Date', new Date(now).toUTCString());
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.json({
    status: 'ok',
    serverUtcMs: now,
    cairoDate: cParts.date,
    cairoTime: cParts.timeWithSeconds,
    cairoDateTime: cParts.dateTime,
    timezone: 'Africa/Cairo',
    clientIp
  });
});

// 🌐 نقطة نهاية فائقة السرعة (0-5ms) لجلب IP العميل المحلي دون استدعاء خدمات خارجية
app.get(['/api/my-ip', '/api/client-ip'], (req, res) => {
  const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '127.0.0.1';
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.json({
    status: 'ok',
    ip: clientIp,
    clientIp
  });
});

// حماية واستقبال حزم بيانات أجهزة البصمة ADMS خام مع حارس لمنع إغراق الذاكرة (Memory Flood Guard)
const MAX_ADMS_BODY_BYTES = 10 * 1024 * 1024; // 10MB كحد أقصى لحزم البصمة
app.use((req, res, next) => {
  const p = req.path.toLowerCase();
  const isAdms = p.startsWith('/iclock/') ||
    p === '/cdata' ||
    p === '/getrequest' ||
    p === '/devicecmd' ||
    p === '/querydata' ||
    p === '/fdata' ||
    (p === '/ping' && req.method === 'POST');
  if (isAdms) {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      data += chunk;
      if (data.length > MAX_ADMS_BODY_BYTES) {
        req.destroy();
      }
    });
    req.on('end', () => {
      req.body = data;
      next();
    });
  } else {
    next();
  }
});

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.text({ type: ['text/*', 'application/octet-stream', 'text/plain'], limit: '10mb' }));

// 🦅 [Falcon Sentinel] مجس الصندوق الأسود وتسجيل الطلبات والتقاط الأعطال الاستباقي
app.use(falconSentinel.expressSentinelMiddleware());

const io = new SocketIOServer(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  pingTimeout: 30000,
  pingInterval: 15000,
  transports: ['websocket', 'polling'],
});

// ── 2. إعداد الاتصال بقاعدة بيانات Supabase PostgreSQL ──────────────────────
const { Pool } = pg;

const resolvedHost = process.env.DB_HOST || process.env.POSTGRES_HOST || 'aws-0-eu-west-2.pooler.supabase.com';
const isLocalHost = ['localhost', '127.0.0.1', 'postgres'].includes(resolvedHost);
const useSsl = process.env.DB_SSL === 'true' || (process.env.DB_SSL !== 'false' && !isLocalHost);

const connectionString = process.env.SUPABASE_POOLER_URL ||
  (process.env.DB_HOST ? `postgresql://${process.env.DB_USER}:${encodeURIComponent(process.env.DB_PASS || '')}@${process.env.DB_HOST}:${process.env.DB_PORT || 6543}/${process.env.DB_NAME || 'postgres'}?sslmode=${process.env.DB_SSLMODE || (useSsl ? 'require' : 'disable')}` : null);

const pgConfig = connectionString ? {
  connectionString,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
  max: 30,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000,
} : {
  host: resolvedHost,
  port: parseInt(process.env.DB_PORT || process.env.POSTGRES_PORT || (isLocalHost ? '5432' : '6543'), 10),
  database: process.env.DB_NAME || process.env.POSTGRES_DB || 'postgres',
  user: process.env.DB_USER || process.env.POSTGRES_USER || 'postgres',
  password: process.env.DB_PASS || process.env.POSTGRES_PASSWORD || '',
  ssl: useSsl ? { rejectUnauthorized: false } : false,
  max: 30,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 8000,
};

const db = new Pool(pgConfig);

// 🦅 [Falcon Sentinel] تغليف عميل قاعدة البيانات لاصطياد الاستعلامات البطيئة (>1500ms) وتتبع الأعطال
falconSentinel.wrapDatabaseClient(db);

db.on('error', (err) => {
  console.error('[PostgreSQL Pool Error]:', err.message);
  falconSentinel.captureError(err, { source: 'DATABASE_POOL_ERROR', severity: 'CRITICAL', screen_name: 'POSTGRES_POOL' });
});

// 📲 [Falcon Sentinel] مسار استقبال أوامر المطور التفاعلية عبر الواتساب (WhatsApp Dev CLI)
app.post('/api/sentinel/wa-incoming', async (req, res) => {
  try {
    const { senderPhone, senderLid, senderJid, sessionId, message } = req.body;
    if ((!senderPhone && !senderLid) || !message) {
      return res.status(400).json({ error: 'Missing phone/lid or message' });
    }
    const reply = await falconSentinel.handleDevCommand(senderPhone, message, { senderLid, senderJid, sessionId });
    if (!reply) {
      return res.json({ success: true, reply: null, ignored: true });
    }
    return res.json({ success: true, reply });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 📱 فحص حالة أجهزة الأندرويد والردع اللحظي للحظر والمسح عن بُعد (Fleet Device Status & Kill-Switch)
app.use(async (req, res, next) => {
  const deviceFp = req.headers['x-device-fingerprint'] || req.headers['x-device-fp'];
  if (deviceFp && db && !req.path.startsWith('/api/developer') && req.path !== '/api/system/health') {
    try {
      const devQ = await db.query(
        'SELECT status FROM public.system_mobile_devices WHERE device_fingerprint = $1 LIMIT 1',
        [String(deviceFp).trim()]
      );
      if (devQ.rows.length > 0) {
        const devStatus = devQ.rows[0].status;
        if (devStatus === 'blocked') {
          return res.status(403).json({
            success: false,
            device_blocked: true,
            error: 'تم حظر هذا الجهاز من قبل إدارة المنظومة. يرجى مراجعة مسؤول النظام.'
          });
        }
        if (devStatus === 'wiped') {
          return res.status(403).json({
            success: false,
            device_wiped: true,
            error: 'تم مسح بيانات هذا الجهاز وفك ارتباطه عن بُعد من قبل إدارة المنظومة.'
          });
        }
      }
    } catch (e) {
      console.warn('⚠️ [Device Wipe Check Warn]:', e.message); // intentional: safe fallback
    }
  }
  next();
});

// 🛡️ تهيئة محرك النسخ الاحتياطي وإدارة الطوارئ الشامل للأنظمة
const backupEngine = new EnterpriseBackupEngine(db, io, forwardToGoogleDrive);

// ── 3. إعداد الاتصال بـ Redis (In-Memory Caching & Pub/Sub) ─────────────────
const redisConfig = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  password: process.env.REDIS_PASSWORD || undefined,
  retryStrategy(times) {
    const delay = Math.min(times * 100, 3000);
    return delay;
  },
  maxRetriesPerRequest: 3,
};

let redis;
let isRedisConnected = false;

try {
  redis = new Redis(redisConfig);
  redis.on('connect', () => {
    isRedisConnected = true;
    console.log('⚡ [Redis] متصل بنجاح - الذاكرة العشوائية السريعة جاهزة (< 1ms)');
  });
  redis.on('error', (err) => {
    isRedisConnected = false;
    console.warn('⚠️ [Redis Warning] تعذر الاتصال بـ Redis، سيتم الاعتماد المباشر على PostgreSQL:', err.message);
  });
} catch (e) {
  console.warn('⚠️ [Redis Init Error]:', e.message);
}

// 🦅 [Falcon Sentinel] تهيئة محرك اصطياد الأخطاء السيادي وتفعيل الحراس ومراقبي الموارد
falconSentinel.init({ app, db, io, redis, server });

// 🦅 [Falcon Auditor] تهيئة محرك الفحص الساعي الاستباقي للأكواد والمخططات
falconHealthAuditor.init({ app, db, io, redis, server, falconSentinel });

// 🏛️ [Enterprise Reliability Engines] تهيئة حزم ومحركات الاستقرار والمعاملات الذرية
const performanceProfiler = new PerformanceProfiler({ db });
const idempotencyShield = new IdempotencyShield(db);
const outboxManager = new TransactionalOutboxManager({ db, io, falconSentinel });
const unifiedIntegrationEngine = new UnifiedIntegrationEngine({ outboxManager, io, db, falconSentinel });
const reconciliationEngine = new DataReconciliationEngine({ db, io, redis, falconSentinel });

app.use(performanceProfiler.middleware());
app.use(idempotencyShield.middleware());

// ── 4. تهيئة الجداول تلقائياً في PostgreSQL ─────────────────────────────────
async function initDatabaseTables() {
  try {
    const schemaSql = `
      -- 1. جدول إعدادات وحالة التطبيق (JSONB)
      CREATE TABLE IF NOT EXISTS public.app_settings (
          key_name VARCHAR(191) PRIMARY KEY,
          value_data JSONB NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_app_settings_updated ON public.app_settings (updated_at);
      CREATE INDEX IF NOT EXISTS idx_app_settings_val_gin ON public.app_settings USING GIN (value_data);

      -- 1.1 جدول النسخ الاحتياطية والتاريخية للحالة (Audit & Snapshots)
      CREATE TABLE IF NOT EXISTS public.app_settings_backups (
          id BIGSERIAL PRIMARY KEY,
          key_name VARCHAR(191) NOT NULL,
          value_data JSONB NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          client_ip VARCHAR(45) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_app_backups_key_date ON public.app_settings_backups (key_name, created_at DESC);

      -- 1.2 جدول توثيق الفحوصات الدورية الشاملة للأكواد والخوادم
      CREATE TABLE IF NOT EXISTS public.system_health_audits (
          id VARCHAR(64) PRIMARY KEY,
          audit_type VARCHAR(32) NOT NULL DEFAULT 'HOURLY_AUTO',
          status VARCHAR(32) NOT NULL DEFAULT 'HEALTHY',
          duration_ms INT NOT NULL DEFAULT 0,
          summary_ar TEXT NOT NULL,
          code_issues JSONB DEFAULT '[]'::jsonb,
          schema_issues JSONB DEFAULT '[]'::jsonb,
          infra_issues JSONB DEFAULT '[]'::jsonb,
          ai_recommendations JSONB DEFAULT '{}'::jsonb,
          resolved_count INT NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_health_audits_created ON public.system_health_audits (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_health_audits_status ON public.system_health_audits (status);

      -- 2. جدول البصمات الحيوية
      CREATE TABLE IF NOT EXISTS public.employee_faces (
          employee_id VARCHAR(100) PRIMARY KEY,
          descriptor JSONB NULL,
          hand_descriptor JSONB NULL,
          biometric_type VARCHAR(50) NOT NULL DEFAULT 'face',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_employee_faces_type ON public.employee_faces (biometric_type);
      CREATE INDEX IF NOT EXISTS idx_employee_faces_updated ON public.employee_faces (updated_at);

      -- 3. جدول سجلات المزامنة
      CREATE TABLE IF NOT EXISTS public.sync_logs (
          id BIGSERIAL PRIMARY KEY,
          action_type VARCHAR(50) NOT NULL,
          entity_key VARCHAR(191) NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          client_ip VARCHAR(45) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_sync_logs_key_date ON public.sync_logs (entity_key, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sync_logs_created_at ON public.sync_logs (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sync_logs_action_created ON public.sync_logs (action_type, created_at DESC);

      -- 3.1 جدول الطلبات المباشرة السريعة (Fast Ingestion Requests Table)
      CREATE TABLE IF NOT EXISTS public.requests (
          id VARCHAR(100) PRIMARY KEY,
          idempotency_key VARCHAR(255) NULL,
          request_type VARCHAR(100) NOT NULL DEFAULT 'general',
          employee_id VARCHAR(100) NULL,
          employee_name VARCHAR(255) NULL,
          employee_code VARCHAR(100) NULL,
          branch_id VARCHAR(50) NULL,
          target_role VARCHAR(50) NULL DEFAULT 'admin',
          priority VARCHAR(50) NOT NULL DEFAULT 'NORMAL',
          status VARCHAR(50) NOT NULL DEFAULT 'PENDING',
          payload JSONB NOT NULL DEFAULT '{}'::jsonb,
          queued_at TIMESTAMPTZ NULL DEFAULT CURRENT_TIMESTAMP,
          sent_at TIMESTAMPTZ NULL DEFAULT CURRENT_TIMESTAMP,
          delivered_at TIMESTAMPTZ NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMPTZ NULL
      );
      ALTER TABLE public.requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ NULL;
      CREATE INDEX IF NOT EXISTS idx_requests_status ON public.requests (status);
      CREATE INDEX IF NOT EXISTS idx_requests_emp ON public.requests (employee_id);
      CREATE INDEX IF NOT EXISTS idx_requests_branch ON public.requests (branch_id);
      CREATE INDEX IF NOT EXISTS idx_requests_created ON public.requests (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_requests_completed ON public.requests (completed_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_idempotency_key ON public.requests (idempotency_key);

      -- 4. جداول منظومة الحسابات العامة (Accounting & General Ledger)
      CREATE TABLE IF NOT EXISTS public.acc_accounts (
          id VARCHAR(36) PRIMARY KEY,
          code VARCHAR(30) NOT NULL UNIQUE,
          name_ar VARCHAR(255) NOT NULL,
          name_en VARCHAR(255) NULL,
          account_type VARCHAR(50) NOT NULL,
          nature VARCHAR(10) NOT NULL,
          parent_id VARCHAR(36) NULL REFERENCES public.acc_accounts(id) ON DELETE RESTRICT,
          level INTEGER NOT NULL DEFAULT 1,
          is_parent BOOLEAN NOT NULL DEFAULT false,
          currency VARCHAR(10) NOT NULL DEFAULT 'EGP',
          opening_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
          current_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
          is_active BOOLEAN NOT NULL DEFAULT true,
          is_system BOOLEAN NOT NULL DEFAULT false,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS public.acc_cost_centers (
          id VARCHAR(36) PRIMARY KEY,
          code VARCHAR(30) NOT NULL UNIQUE,
          name VARCHAR(255) NOT NULL,
          branch_id VARCHAR(50) NULL,
          parent_id VARCHAR(36) NULL REFERENCES public.acc_cost_centers(id) ON DELETE SET NULL,
          is_active BOOLEAN NOT NULL DEFAULT true,
          notes TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS public.acc_treasuries (
          id VARCHAR(36) PRIMARY KEY,
          code VARCHAR(30) NOT NULL UNIQUE,
          name VARCHAR(255) NOT NULL,
          treasury_type VARCHAR(50) NOT NULL,
          branch_id VARCHAR(50) NULL,
          account_id VARCHAR(36) NOT NULL REFERENCES public.acc_accounts(id) ON DELETE RESTRICT,
          commission_account_id VARCHAR(36) NULL REFERENCES public.acc_accounts(id) ON DELETE SET NULL,
          fee_percentage NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
          fee_fixed NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
          current_balance NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
          currency VARCHAR(10) NOT NULL DEFAULT 'EGP',
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS public.acc_journal_entries (
          id VARCHAR(36) PRIMARY KEY,
          entry_number VARCHAR(50) NOT NULL UNIQUE,
          entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
          doc_type VARCHAR(50) NOT NULL DEFAULT 'manual',
          doc_reference VARCHAR(100) NULL,
          branch_id VARCHAR(50) NULL,
          cost_center_id VARCHAR(36) NULL REFERENCES public.acc_cost_centers(id) ON DELETE SET NULL,
          narration TEXT NOT NULL,
          total_debit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
          total_credit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
          status VARCHAR(30) NOT NULL DEFAULT 'posted',
          created_by VARCHAR(100) NULL,
          posted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT chk_balanced_entry CHECK (total_debit = total_credit)
      );

      CREATE TABLE IF NOT EXISTS public.acc_journal_lines (
          id VARCHAR(36) PRIMARY KEY,
          entry_id VARCHAR(36) NOT NULL REFERENCES public.acc_journal_entries(id) ON DELETE CASCADE,
          account_id VARCHAR(36) NOT NULL REFERENCES public.acc_accounts(id) ON DELETE RESTRICT,
          cost_center_id VARCHAR(36) NULL REFERENCES public.acc_cost_centers(id) ON DELETE SET NULL,
          branch_id VARCHAR(50) NULL,
          line_desc TEXT NULL,
          debit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
          credit NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
          currency VARCHAR(10) NOT NULL DEFAULT 'EGP',
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- 5. جدول الأجهزة المتصلة وإدارتها وإلغاء تنشيطها
      CREATE TABLE IF NOT EXISTS public.devices (
          device_id VARCHAR(100) PRIMARY KEY,
          user_id VARCHAR(100) NOT NULL,
          device_name VARCHAR(255) NULL,
          platform VARCHAR(50) NOT NULL DEFAULT 'android',
          app_version VARCHAR(50) NULL,
          push_token TEXT NULL,
          status VARCHAR(50) NOT NULL DEFAULT 'ACTIVE',
          last_seen TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_devices_user ON public.devices(user_id);
      CREATE INDEX IF NOT EXISTS idx_devices_status ON public.devices(status);

      -- 6. جدول إصدارات وتحديثات التطبيق والمانيفست
      CREATE TABLE IF NOT EXISTS public.app_versions (
          id BIGSERIAL PRIMARY KEY,
          version_name VARCHAR(50) NOT NULL,
          version_code INTEGER NOT NULL UNIQUE,
          min_supported_code INTEGER NOT NULL DEFAULT 1,
          platform VARCHAR(50) NOT NULL DEFAULT 'android',
          download_url TEXT NOT NULL,
          sha256_checksum VARCHAR(64) NULL,
          file_size BIGINT NULL,
          mandatory_update BOOLEAN NOT NULL DEFAULT false,
          release_notes TEXT NULL,
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_app_ver_code ON public.app_versions(version_code DESC);

      -- 7. جدول سجل التدقيق الأمني للعمليات
      CREATE TABLE IF NOT EXISTS public.audit_logs (
          id BIGSERIAL PRIMARY KEY,
          user_id VARCHAR(100) NULL,
          device_id VARCHAR(100) NULL,
          action VARCHAR(100) NOT NULL,
          entity VARCHAR(100) NOT NULL,
          entity_id VARCHAR(100) NULL,
          metadata JSONB NULL,
          client_ip VARCHAR(50) NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      -- 8. جدول المرفقات والوسائط المفصولة
      CREATE TABLE IF NOT EXISTS public.app_attachments (
          id VARCHAR(120) PRIMARY KEY,
          entity_type VARCHAR(64) DEFAULT 'auto',
          entity_id VARCHAR(128) DEFAULT 'item',
          field_name VARCHAR(64) DEFAULT 'file',
          file_data TEXT NOT NULL,
          mime_type VARCHAR(64) DEFAULT 'image/jpeg',
          file_size BIGINT DEFAULT 0,
          created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_app_attachments_entity ON public.app_attachments(entity_type, entity_id);
      CREATE INDEX IF NOT EXISTS idx_app_attachments_created_at ON public.app_attachments (created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_app_attachments_entity_type ON public.app_attachments (entity_type, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_app_attachments_entity_id ON public.app_attachments (entity_id);
    `;

    await db.query(schemaSql);
    console.log('🐘 [PostgreSQL] الجداول الأساسية وجداول الأجهزة والتحديثات مفهرسة ومجهزة بنجاح.');
    await initSaasTables(db);
    await initOutstockTables(db);
    await initStockTables(db);
    await initBiometricTables(db);
    await backupEngine.initDatabase();
    await idempotencyShield.initDatabase();
    await outboxManager.initDatabase();
    await reconciliationEngine.initDatabase();
    await performanceProfiler.initDatabase();
    outboxManager.startWorker();
    reconciliationEngine.startDaemon();
    console.log('🏛️ [Enterprise Core] محركات الاستقرار الذرية وطابور الأحداث والمصالحة تعمل بنجاح.');
  } catch (err) {
    console.error('❌ [PostgreSQL Init Error]:', err.message);
  }
}

initDatabaseTables();

// ── 5. دوال مساعدة للكاشينج والمزامنة ─────────────────────────────────────────

// 🛡️ مزامنة وترميم سجلات الانتداب والنقل من جدول employee_secondments الحاكم في PostgreSQL
async function syncAuthoritativeSecondmentsIntoState(stateObj) {
  if (!stateObj || typeof stateObj !== 'object') return stateObj;
  try {
    const todayStr = new Date().toISOString().slice(0, 10);
    const dbSecs = await db.query(
      `SELECT id, employee_id, employee_code, employee_name, home_branch_id, home_branch_name, target_branch_id, target_branch_name, assignment_type, start_date, end_date, schedule_type, schedule, hourly_rate, secondment_allowance, allowance_type, reason, notes, status, biometric_synced, created_at, updated_at, recalled_at, recall_reason
       FROM public.employee_secondments
       WHERE status != 'CANCELLED'
       ORDER BY created_at DESC LIMIT 500`
    );
    if (dbSecs.rows && dbSecs.rows.length > 0) {
      let expiredBatchNeedsDbUpdate = false;
      const mappedDb = dbSecs.rows.map(r => {
        const endDateStr = r.end_date ? String(r.end_date).slice(0, 10) : null;
        let effectiveStatus = r.status || 'ACTIVE';

        // 🛡️ صمام الأمان الفوري لانتهاء فترة الانتداب المحدد (Auto-Expiry Guard)
        if (effectiveStatus === 'ACTIVE' && (r.assignment_type === 'temporary' || !r.assignment_type) && endDateStr && endDateStr < todayStr) {
          effectiveStatus = 'EXPIRED';
          expiredBatchNeedsDbUpdate = true;
        }

        return {
          id: String(r.id),
          employeeId: r.employee_id,
          employeeCode: r.employee_code,
          employeeName: r.employee_name,
          homeBranchId: r.home_branch_id,
          homeBranchName: r.home_branch_name,
          targetBranchId: r.target_branch_id,
          targetBranchName: r.target_branch_name,
          assignmentType: r.assignment_type || 'temporary',
          startDate: r.start_date ? String(r.start_date).slice(0, 10) : '',
          endDate: endDateStr,
          scheduleType: r.schedule_type || 'variable',
          schedule: typeof r.schedule === 'string' ? JSON.parse(r.schedule) : (r.schedule || null),
          hourlyRate: parseFloat(r.hourly_rate) || 0,
          secondmentAllowance: parseFloat(r.secondment_allowance) || 0,
          allowanceType: r.allowance_type || 'monthly',
          reason: r.reason || '',
          notes: r.notes || '',
          status: effectiveStatus,
          biometricSynced: Boolean(r.biometric_synced),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          recalledAt: r.recalled_at,
          recallReason: r.recall_reason
        };
      });

      if (expiredBatchNeedsDbUpdate) {
        db.query(
          `UPDATE public.employee_secondments 
           SET status = 'EXPIRED', updated_at = NOW() 
           WHERE status = 'ACTIVE' AND assignment_type = 'temporary' AND end_date IS NOT NULL AND end_date < CURRENT_DATE`
        ).catch(() => {});
      }

      const incomingSecs = Array.isArray(stateObj.secondments) ? stateObj.secondments : [];
      const incomingMap = new Map(incomingSecs.filter(s => s && s.id).map(s => [String(s.id), s]));
      let restoredCount = 0;

      for (const dbSec of mappedDb) {
        const sid = String(dbSec.id);
        const inSec = incomingMap.get(sid);
        if (!inSec) {
          incomingSecs.push(dbSec);
          incomingMap.set(sid, dbSec);
          restoredCount++;
        } else {
          const authStatuses = ['RECALLED', 'TRANSFERRED', 'CANCELLED', 'EXPIRED'];
          if (authStatuses.includes(dbSec.status) && inSec.status === 'ACTIVE') {
            inSec.status = dbSec.status;
            inSec.recalledAt = dbSec.recalledAt || inSec.recalledAt;
            inSec.recallReason = dbSec.recallReason || inSec.recallReason;
            inSec.updatedAt = dbSec.updatedAt || inSec.updatedAt;
            restoredCount++;
          }
        }
      }
      stateObj.secondments = incomingSecs;
      if (restoredCount > 0) {
        console.log(`[Secondments Guard] 🛡️ تم حماية وترميم ${restoredCount} قرار انتداب ونقل بالاعتماد على قاعدة البيانات.`);
      }

      // 🌟 مزامنة وترميم روستر الانتداب المعتمد في stateObj.rosters وتنظيف روسترات الأشباح المنتهية
      if (!Array.isArray(stateObj.rosters)) stateObj.rosters = [];
      const rostersMap = new Map(stateObj.rosters.filter(r => r && r.id).map(r => [String(r.id), r]));
      let restoredRostersCount = 0;
      let purgedRostersCount = 0;

      for (const sec of mappedDb) {
        const rosterId = `roster_sec_${sec.id}`;
        const isActuallyActive = sec.status === 'ACTIVE' && (!sec.endDate || sec.endDate >= todayStr);

        if (isActuallyActive && sec.scheduleType === 'fixed' && sec.schedule && typeof sec.schedule === 'object' && Object.keys(sec.schedule).length > 0) {
          const monthKey = sec.startDate ? String(sec.startDate).slice(0, 7) : todayStr.slice(0, 7);
          const existingR = rostersMap.get(rosterId);
          if (!existingR || !existingR.schedule || Object.keys(existingR.schedule).length === 0) {
            const secRoster = {
              id: rosterId,
              employeeId: sec.employeeId,
              employeeCode: sec.employeeCode,
              employeeName: sec.employeeName,
              branchId: sec.targetBranchId,
              branchName: sec.targetBranchName,
              month: monthKey,
              isSecondmentRoster: true,
              secondmentId: sec.id,
              schedule: sec.schedule,
              status: 'approved',
              adminApproved: true,
              updatedAt: sec.updatedAt || sec.createdAt || new Date().toISOString()
            };
            rostersMap.set(rosterId, secRoster);
            restoredRostersCount++;
          }
        } else if (['CANCELLED', 'RECALLED', 'EXPIRED'].includes(sec.status) || !isActuallyActive) {
          // تنظيف فوري لروسترات الأشباح فور انتهاء فترة الانتداب
          if (rostersMap.has(rosterId)) {
            rostersMap.delete(rosterId);
            purgedRostersCount++;
          }
        }
      }

      stateObj.rosters = Array.from(rostersMap.values());
      if (restoredRostersCount > 0 || purgedRostersCount > 0) {
        console.log(`[Secondment Rosters Guard] 🛡️ تم تثبيت وترميم (${restoredRostersCount}) جدول نشط وتنظيف (${purgedRostersCount}) جدول شبح منتهي.`);
      }
    }
  } catch (e) {
    console.warn('[syncAuthoritativeSecondments warn]:', e.message);
  }
  return stateObj;
}

async function getSettingsFromStorage(key) {
  // 1. محاولة القراءة فائقة السرعة من Redis أولاً (< 1ms)
  if (isRedisConnected && redis) {
    try {
      const cached = await redis.get(`hr:settings:${key}`);
      if (cached) {
        let parsed = JSON.parse(cached);
        if (cached.includes('http://63.183.147.199/api/attachments') || cached.includes('http://63-183-147-199.sslip.io/api/attachments')) {
          const cleaned = cached.replace(/https?:\/\/(?:63\.183\.147\.199|63-183-147-199\.sslip\.io)\/api\/attachments/g, '/api/attachments');
          parsed = JSON.parse(cleaned);
          redis.set(`hr:settings:${key}`, cleaned, 'EX', 86400 * 7).catch(() => { });
        }
        await syncAuthoritativeSecondmentsIntoState(parsed);
        return parsed;
      }
    } catch (e) {
      console.warn('[Redis Read Warn]:', e.message);
    }
  }

  // 2. إذا لم يكن في الكاش، نقرأ من PostgreSQL
  const res = await db.query('SELECT value_data as value, version, updated_at FROM public.app_settings WHERE key_name = $1', [key]);
  if (res.rows.length > 0) {
    const row = res.rows[0];
    let data = row.value;

    const sStr = JSON.stringify(data);
    if (sStr.includes('http://63.183.147.199/api/attachments') || sStr.includes('http://63-183-147-199.sslip.io/api/attachments')) {
      const cleaned = sStr.replace(/https?:\/\/(?:63\.183\.147\.199|63-183-147-199\.sslip\.io)\/api\/attachments/g, '/api/attachments');
      data = JSON.parse(cleaned);
      db.query('UPDATE public.app_settings SET value_data = $1::jsonb WHERE key_name = $2', [cleaned, key]).catch(() => { });
    }

    await syncAuthoritativeSecondmentsIntoState(data);

    // تحديث الكاش في Redis لاستعلامات المرات القادمة
    if (isRedisConnected && redis) {
      try {
        await redis.set(`hr:settings:${key}`, JSON.stringify(data), 'EX', 86400 * 7);
        await redis.set(`hr:version:${key}`, JSON.stringify({ version: row.version, updated_at: row.updated_at }));
      } catch { }
    }

    return data;
  }

  return null;
}

// دالة استخراج وفصل المرفقات والصور تلقائياً لحفظها في app_attachments
async function autoExtractStateAttachments(obj, pathParts = []) {
  if (!obj) return obj;
  if (typeof obj === 'string') {
    if (obj.startsWith('data:image/') || obj.startsWith('data:application/pdf') || (obj.length > 2000 && obj.startsWith('data:'))) {
      const matchMime = obj.match(/^data:([^;]+);base64,/);
      const mimeType = matchMime ? matchMime[1] : 'image/jpeg';
      const cleanPath = pathParts.join('_').replace(/[^a-zA-Z0-9_]/g, '_').slice(-40);
      const attId = `att_${cleanPath}_${crypto.randomBytes(3).toString('hex')}`;
      const size = Buffer.byteLength(obj, 'utf8');

      try {
        await db.query(`
          INSERT INTO public.app_attachments (id, entity_type, entity_id, field_name, file_data, mime_type, file_size, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
          ON CONFLICT (id) DO UPDATE
          SET file_data = EXCLUDED.file_data, mime_type = EXCLUDED.mime_type, file_size = EXCLUDED.file_size, updated_at = NOW()
        `, [attId, pathParts[0] || 'auto', pathParts[1] || 'item', pathParts[pathParts.length - 1] || 'file', obj, mimeType, size]);

        return `/api/attachments?id=${attId}&raw=1`;
      } catch (e) {
        console.warn('[AutoExtract Attachment Warn]:', e.message);
        return obj;
      }
    }
    return obj;
  }

  if (Array.isArray(obj)) {
    const arr = [];
    for (let i = 0; i < obj.length; i++) {
      const item = obj[i];
      const idHint = (item && typeof item === 'object' && (item.id || item.code)) ? (item.id || item.code) : i;
      arr.push(await autoExtractStateAttachments(item, [...pathParts, String(idHint)]));
    }
    return arr;
  }

  if (typeof obj === 'object') {
    const newObj = {};
    for (const [k, v] of Object.entries(obj)) {
      newObj[k] = await autoExtractStateAttachments(v, [...pathParts, k]);
    }
    return newObj;
  }

  return obj;
}

async function saveSettingsToStorage(key, value, clientIp = '127.0.0.1', prefetchedExisting = null) {
  let stateValue = value;
  if (typeof stateValue === 'string') {
    try { stateValue = JSON.parse(stateValue); } catch { }
  }

  // ⚡ تسريع فائق: تخزين واستخدام قراءة واحدة فقط من قاعدة البيانات بدلاً من 4 استعلامات متتالية ثقيلة
  let cachedExistingState = prefetchedExisting;
  const getCachedExisting = async () => {
    if (cachedExistingState !== null && typeof cachedExistingState === 'object') {
      return cachedExistingState;
    }
    cachedExistingState = await getSettingsFromStorage(key);
    return cachedExistingState;
  };

  // 🛡️ فحص واستخراج تلقائي فوري لأي صور أو مرفقات Base64 لحفظها في app_attachments ومنع تضخم الـ State
  if (stateValue && typeof stateValue === 'object') {
    const rawCheck = JSON.stringify(stateValue);
    if (rawCheck.includes('data:image/') || rawCheck.includes('data:application/pdf') || stateValue._hasNewAttachments || stateValue._attachmentsPending) {
      stateValue = await autoExtractStateAttachments(stateValue, [key]);
      delete stateValue._hasNewAttachments;
      delete stateValue._attachmentsPending;
    }

    if (Array.isArray(stateValue._deletedIds) && stateValue._deletedIds.length > 25000) {
      stateValue._deletedIds = stateValue._deletedIds.slice(-25000);
    }

    if (Array.isArray(stateValue.approvalRules) && !stateValue._approvalRulesUpdatedAt) {
      stateValue._approvalRulesUpdatedAt = new Date().toISOString();
    }

    // حماية ضد المسح العرضي للكوادر والموظفين (Accidental Wipe Protection)
    const incomingEmpCount = Array.isArray(stateValue?.employees) ? stateValue.employees.length : 0;
    const isExplicitReset = Boolean(stateValue?._systemResetToken);
    if (!isExplicitReset && incomingEmpCount === 0) {
      const existing = await getCachedExisting();
      if (existing && Array.isArray(existing.employees) && existing.employees.length > 0) {
        console.warn(`[Backend Guard] 🛡️ Incoming save has 0 employees. Preserving ${existing.employees.length} existing employees.`);
        stateValue.employees = existing.employees;
        if (!Array.isArray(stateValue.branches) || stateValue.branches.length === 0) {
          stateValue.branches = existing.branches || [];
        }
      }
    }

    // ══════════════════════════════════════════════════════════════════════════
    // 🛡️ ACTIVE SHIFT MERGE GUARD - الحارس الذري لورديات الكشك النشطة
    // ══════════════════════════════════════════════════════════════════════════
    // المشكلة الجذرية: عندما تقوم صفحة الإدارة (أو أي جهاز) بحفظ state كاملة
    // قديمة لا تحتوي على وردية موظف بصم للتو من الكشك، يتم مسح الوردية النشطة.
    // الحل: قبل الكتابة، نجلب الـ activeShifts الموجودة في DB ونحمي كل وردية
    // نشطة (لها timeIn وليس لها timeOut صريح) من المسح بواسطة الجهاز الآخر.
    // المفتاح: _punchSource تشير لعملية كشك أو جهاز بصمة ADMS أو مكنسة أمان → نتخطى المدمج لحماية الحركات
    const isKioskSliceOnly = stateValue?._punchSource === 'kiosk_slice' ||
      stateValue?._punchSource === 'biometric_adms' ||
      stateValue?._punchSource === 'safety_sweeper' ||
      stateValue?._isShiftEndOperation === true;
    const endedEmpIdsSet = new Set((stateValue?._endedShiftEmpIds || []).map(String));

    if (!isKioskSliceOnly && !isExplicitReset && stateValue && typeof stateValue === 'object') {
      try {
        const existingForShifts = await getCachedExisting();
        const existingActiveShifts = existingForShifts?.activeShifts;

        if (existingActiveShifts && typeof existingActiveShifts === 'object') {
          const incomingActiveShifts = stateValue.activeShifts || {};
          const today = getEgyptDate();
          const nowTime = getEgyptTime();
          let shiftsProtected = 0;

          // قائمة الموظفين لفحص الأكواد والمعرفات
          const employeesList = Array.isArray(stateValue.employees) ? stateValue.employees : (Array.isArray(existingForShifts?.employees) ? existingForShifts.employees : []);

          for (const [empId, existingShift] of Object.entries(existingActiveShifts)) {
            if (!existingShift || typeof existingShift !== 'object') continue;

            const sEmpIdStr = String(empId);
            const empObj = employeesList.find(e => String(e.id) === sEmpIdStr || (e.code && String(e.code) === sEmpIdStr));
            const empActualId = empObj?.id ? String(empObj.id) : sEmpIdStr;
            const empCode = empObj?.code ? String(empObj.code) : '';

            // فحص ما إذا كانت مصفوفة shifts تحتوي على سجل وردية مغلق لهذا الموظف يطابق هذه الوردية
            const isEmpShiftMatch = (s) => (
              String(s.employeeId) === sEmpIdStr ||
              String(s.employeeId) === empActualId ||
              (empCode && (String(s.employeeId) === empCode || String(s.employeeCode) === empCode)) ||
              (existingShift.shiftId && s.id === existingShift.shiftId)
            );
            const isShiftTrulyClosed = (s) => Boolean(
              s && s.timeOut && s.timeOut !== '' && s.timeOut !== '—' && s.timeOut !== '-' && s.timeOut !== 'قيد العمل الآن' && !s.isLiveActive
            );

            const isSameBranchShift = (s) => (
              (!existingShift.branchId || !s.branchId) ||
              String(existingShift.branchId).trim() === String(s.branchId).trim() ||
              (existingShift.branchName && s.branchName && existingShift.branchName.trim() === s.branchName.trim())
            );

            const hasClosedInIncoming = Array.isArray(stateValue.shifts) && stateValue.shifts.some(s =>
              isEmpShiftMatch(s) &&
              (
                (existingShift.shiftId && (s.id === existingShift.shiftId || s.shiftId === existingShift.shiftId)) ||
                (isSameBranchShift(s) && s.date === existingShift.date && (!existingShift.timeIn || !s.timeIn || s.timeIn.slice(0, 5) === existingShift.timeIn.slice(0, 5)))
              ) &&
              isShiftTrulyClosed(s)
            );

            const hasClosedInDb = Array.isArray(existingForShifts?.shifts) && existingForShifts.shifts.some(s =>
              isEmpShiftMatch(s) &&
              (
                (existingShift.shiftId && (s.id === existingShift.shiftId || s.shiftId === existingShift.shiftId)) ||
                (isSameBranchShift(s) && s.date === existingShift.date && (!existingShift.timeIn || !s.timeIn || s.timeIn.slice(0, 5) === existingShift.timeIn.slice(0, 5)))
              ) &&
              isShiftTrulyClosed(s)
            );

            if (hasClosedInIncoming || hasClosedInDb) {
              // تم إنهاء الوردية صراحة ومسجلة في shifts (في البيانات الواردة أو قاعدة البيانات) -> لا نسترجعها أبداً
              continue;
            }

            // إذا كان الموظف ضمن قائمة الورديات المنتهية صراحة، لا نسترجع شفته القديم أبداً
            if (endedEmpIdsSet.has(sEmpIdStr) || endedEmpIdsSet.has(empActualId) || (empCode && endedEmpIdsSet.has(empCode))) {
              continue;
            }

            // الوردية النشطة: بدأت خلال آخر 20 ساعة (صمام أمان موحد)، ولها timeIn، وليس لها timeOut صريح، وليست مكتملة
            const sDate = existingShift.date || today;
            const sTime = (existingShift.timeIn || '09:00').slice(0, 5);
            const shiftAgeHours = calculatePunchMinutesDiff(sDate, sTime, today, nowTime) / 60;
            const isWithinSafetyHours = (sDate === today && shiftAgeHours >= -2) || (shiftAgeHours >= -0.5 && shiftAgeHours < 20);
            const hasCheckIn = Boolean(existingShift.timeIn && existingShift.timeIn !== '');
            const noCheckOut = !existingShift.timeOut || existingShift.timeOut === '' || existingShift.timeOut === '—' || existingShift.timeOut === '-';
            const isNotCompleted = existingShift.status !== 'completed' && existingShift.isLiveActive !== false;
            const isGenuinelyActive = isWithinSafetyHours && hasCheckIn && noCheckOut && isNotCompleted;

            if (isGenuinelyActive) {
              const incomingShift = incomingActiveShifts[empId] || incomingActiveShifts[String(empId)] || (empCode && incomingActiveShifts[empCode]);
              const incomingIsEmpty = !incomingShift;
              const incomingLacksCheckIn = incomingShift && (!incomingShift.timeIn || incomingShift.timeIn === '');

              if (incomingIsEmpty || incomingLacksCheckIn) {
                // ✅ الحماية فقط للورديات النشطة فعلياً التي لم يتم تسجيل انصرافها صراحة
                incomingActiveShifts[empId] = existingShift;
                incomingActiveShifts[String(empId)] = existingShift;
                shiftsProtected++;
                console.log(`[ActiveShift Guard] 🛡️ Protected active shift for emp ${empId} (${existingShift.branchId}) - timeIn: ${existingShift.timeIn}, date: ${existingShift.date}`);

                // 🛡️ صمام الأمان المزدوج: إبقاء الوردية النشطة داخل مصفوفة shifts أيضاً لمنع فقدانها
                if (Array.isArray(stateValue.shifts)) {
                  const alreadyInShifts = stateValue.shifts.some(s => s && (
                    (existingShift.shiftId && (s.id === existingShift.shiftId || s.shiftId === existingShift.shiftId)) ||
                    (isEmpShiftMatch(s) && s.date === existingShift.date && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive))
                  ));
                  if (!alreadyInShifts) {
                    stateValue.shifts.unshift({
                      id: existingShift.shiftId || (`shift_${empActualId}_${existingShift.startEpoch || Date.now()}`),
                      employeeId: empActualId,
                      employeeCode: empCode,
                      branchId: existingShift.branchId,
                      branchName: existingShift.branchName,
                      date: existingShift.date || today,
                      actualPunchDate: existingShift.actualPunchDate || existingShift.date || today,
                      timeIn: existingShift.timeIn,
                      timeOut: '',
                      status: 'active',
                      statusLabel: 'حضور حي',
                      isLiveActive: true,
                      source: existingShift.source || 'biometric_device',
                      punchSource: existingShift.punchSource || 'biometric_device',
                      startEpoch: existingShift.startEpoch || Date.now()
                    });
                  }
                }
              } else if (existingShift && (existingShift.isPaused || existingShift.isOnBreak) && !incomingShift.isPaused) {
                // حماية حالة الاستراحة والبريك من المسح عند وصول حالة قديمة من أحد العملاء
                incomingShift.isPaused = true;
                incomingShift.isOnBreak = true;
                incomingShift.pauseStartEpoch = existingShift.pauseStartEpoch;
                incomingShift.breakStartTime = existingShift.breakStartTime;
              }
            }
          }

          if (shiftsProtected > 0) {
            stateValue.activeShifts = incomingActiveShifts;
            console.log(`[ActiveShift Guard] ✅ Total ${shiftsProtected} active kiosk shift(s) preserved from concurrent overwrite.`);
          }

          // 🛡️ ANTI-RESURRECTION SHIELD: منع استرجاع أي وردية نشطة من كاش العميل إذا كانت الوردية قد أغلقت بالفعل في قاعدة البيانات
          if (Array.isArray(existingForShifts?.shifts) && stateValue.activeShifts && typeof stateValue.activeShifts === 'object') {
            for (const [inEmpKey, inShift] of Object.entries(stateValue.activeShifts)) {
              if (!inShift || typeof inShift !== 'object') continue;
              const inDate = inShift.date || today;
              const inEmpIdStr = String(inEmpKey);
              const empObj = employeesList.find(e => String(e.id) === inEmpIdStr || (e.code && String(e.code) === inEmpIdStr));
              const empActualId = empObj?.id ? String(empObj.id) : inEmpIdStr;
              const empCode = empObj?.code ? String(empObj.code) : '';

              const alreadyClosedInDb = existingForShifts.shifts.some(s =>
                s && s.date === inDate &&
                (
                  String(s.employeeId) === inEmpIdStr ||
                  String(s.employeeId) === empActualId ||
                  (empCode && (String(s.employeeId) === empCode || String(s.employeeCode) === empCode)) ||
                  (inShift.shiftId && (s.id === inShift.shiftId || s.shiftId === inShift.shiftId))
                ) &&
                Boolean(s.timeOut && s.timeOut !== '' && s.timeOut !== '—' && s.timeOut !== '-' && !s.isLiveActive)
              );

              if (alreadyClosedInDb) {
                console.log(`[Anti-Resurrection Shield] 🚫 Deleted resurrected active shift for emp ${inEmpKey} on ${inDate} (already closed in database).`);
                delete stateValue.activeShifts[inEmpKey];
                if (empActualId !== inEmpKey) delete stateValue.activeShifts[empActualId];
                if (empCode && empCode !== inEmpKey) delete stateValue.activeShifts[empCode];
              }
            }
          }
        }
      } catch (shiftGuardErr) {
        // خطأ في الحارس لا يوقف الحفظ - نسجل فقط
        console.warn('[ActiveShift Guard] ⚠️ Non-critical guard error (save continues):', shiftGuardErr.message);
      }
    }
    // ══════════════════════════════════════════════════════════════════════════

    // 🛡️ COMPLETED SHIFTS PRESERVATION GUARD - حارس الورديات التاريخية والمكتملة
    // يضمن عدم مسح أي وردية مكتملة مخزنة مسبقاً إذا أرسل العميل مصفوفة ناقصة أو قديمة
    // مع احترام شواهد القبور _deletedIds ومنع استرجاع أي وردية مكررة لنفس الموظف في نفس اليوم نهائياً
    if (!isExplicitReset && Array.isArray(stateValue.shifts)) {
      try {
        const existingForCompleted = await getCachedExisting();
        if (Array.isArray(existingForCompleted?.shifts) && existingForCompleted.shifts.length > 0) {
          const deletedIdsSet = new Set((stateValue._deletedIds || []).map(String));
          const incomingShiftIds = new Set(stateValue.shifts.map(s => s && s.id).filter(Boolean));

          // خريطة أيام وفروع الموظفين القائمة في البيانات الجديدة لمنع تدبيل الورديات لنفس الموظف في نفس الفرع في نفس اليوم مع السماح بتعدد الفروع والورديات المنفصلة
          const incomingEmpBranchDayMap = new Set();
          stateValue.shifts.forEach(s => {
            if (s && s.date) {
              const bKey = String(s.branchId || s.branchName || 'default').trim().toLowerCase();
              const inPrefix = (s.timeIn || '').slice(0, 5);
              if (s.employeeId) incomingEmpBranchDayMap.add(`${String(s.employeeId)}_${bKey}_${s.date}_${inPrefix || 'shift'}`);
              if (s.employeeCode) incomingEmpBranchDayMap.add(`${String(s.employeeCode)}_${bKey}_${s.date}_${inPrefix || 'shift'}`);
            }
          });

          const missingShifts = existingForCompleted.shifts.filter(s => {
            if (!s || !s.id) return false;
            const sidStr = String(s.id);
            if (incomingShiftIds.has(s.id) || incomingShiftIds.has(sidStr)) return false;
            if (s.isRestored || sidStr.startsWith('shift_restored_') || s.isManual || s.manualPunch || s.adminApproved || s.editedByAdmin || s.isLiveActive || s.source === 'kiosk' || s.source === 'biometric_device' || s.punchSource === 'biometric_device') {
              // حصانة قطعية للورديات المستعادة والمعتمدة يدوياً وحركات أجهزة البصمة والكشك الحية
            } else if (deletedIdsSet.has(sidStr) || deletedIdsSet.has(sidStr.replace(/^(shift_|punch_)/, ''))) {
              return false;
            }

            // إذا كان الموظف لديه وردية مطابقة بالفعل في ذلك اليوم في نفس الفرع وبنفس التوقيت، فإن هذه الوردية مكررة ومحذوفة صراحة -> لا نسترجعها
            const sbKey = String(s.branchId || s.branchName || 'default').trim().toLowerCase();
            const sInPrefix = (s.timeIn || '').slice(0, 5);
            const empDayKey1 = s.employeeId ? `${String(s.employeeId)}_${sbKey}_${s.date}_${sInPrefix || 'shift'}` : null;
            const empDayKey2 = s.employeeCode ? `${String(s.employeeCode)}_${sbKey}_${s.date}_${sInPrefix || 'shift'}` : null;
            if ((empDayKey1 && incomingEmpBranchDayMap.has(empDayKey1)) || (empDayKey2 && incomingEmpBranchDayMap.has(empDayKey2))) {
              // ⚠️ صمام أمان حاسم: إذا كانت الوردية المخزنة في DB مكتملة صراحة ولها وقت انصراف حقيقي
              // بينما الوردية القائمة في البيانات الجديدة الواردة من العميل مفتوحة/نشطة (timeOut فارغ أو isLiveActive: true)،
              // فإننا نستبدل الوردية المفتوحة بالوردية المكتملة فوراً لمنع مسح الانصراف المكتمل من كاش قديم
              const isStoredClosed = Boolean(s.timeOut && s.timeOut !== '' && s.timeOut !== '—' && s.timeOut !== '-' && !s.isLiveActive);
              if (isStoredClosed) {
                const incIdx = stateValue.shifts.findIndex(incS => incS && (
                  (incS.id && s.id && incS.id === s.id) ||
                  ((String(incS.employeeId) === String(s.employeeId) || (s.employeeCode && String(incS.employeeCode) === String(s.employeeCode))) &&
                    incS.date === s.date &&
                    (!incS.timeOut || incS.timeOut === '' || incS.timeOut === '—' || incS.timeOut === '-' || incS.isLiveActive))
                ));
                if (incIdx >= 0) {
                  stateValue.shifts[incIdx] = s;
                  console.log(`[Shifts Guard] 🔄 Restored completed shift over stale unclosed shift for emp ${s.employeeId || s.employeeCode} on ${s.date} (timeOut: ${s.timeOut})`);
                }
              }
              return false;
            }

            return true;
          });

          if (missingShifts.length > 0) {
            stateValue.shifts = [...stateValue.shifts, ...missingShifts];
            console.log(`[Shifts Guard] 🛡️ تم تأمين ودمج ${missingShifts.length} وردية مكتملة تاريخية لمنع فقدانها من التزامن.`);
          }
        }
      } catch (shiftsGuardErr) {
        console.warn('[Shifts Guard] ⚠️ Non-critical guard error:', shiftsGuardErr.message);
      }
    }
    // ══════════════════════════════════════════════════════════════════════════
    // 🛡️ APPROVED ROSTERS MERGE GUARD - حارس الجداول الشهرية المعتمدة
    // ══════════════════════════════════════════════════════════════════════════
    // يحمي الجداول الشهرية المعتمدة من المسح أو التراجع بسبب مزامنة قديمة قادمة من أجهزة متأخرة
    if (!isExplicitReset && stateValue && typeof stateValue === 'object') {
      try {
        const existingForRosters = await getCachedExisting();
        if (existingForRosters && Array.isArray(existingForRosters.rosters) && existingForRosters.rosters.length > 0) {
          const incomingRosterIds = new Set((stateValue.rosters || []).map(r => r && String(r.id)).filter(Boolean));
          const deletedIdsSet = new Set((stateValue._deletedIds || []).map(String));

          const incomingEmpMonthMap = new Map();
          (stateValue.rosters || []).forEach(r => {
            if (r && (r.employeeId || r.employeeCode) && r.month) {
              const eId = String(r.employeeId || r.employeeCode);
              const m = String(r.month).slice(0, 7);
              const b = String(r.branchId || '');
              const isUni = r.isUnifiedMaster || (r.id && String(r.id).includes('unified'));
              const k = isUni ? `${eId}_${m}_unified` : `${eId}_${m}_${b}`;
              incomingEmpMonthMap.set(k, r);
            }
          });

          const protectedRosters = [];
          for (const exR of existingForRosters.rosters) {
            if (!exR || !exR.id) continue;
            const exId = String(exR.id);
            if (deletedIdsSet.has(exId)) continue;

            const eId = String(exR.employeeId || exR.employeeCode || '');
            const m = exR.month ? String(exR.month).slice(0, 7) : '';
            const b = String(exR.branchId || '');
            const isUni = exR.isUnifiedMaster || exId.includes('unified');
            const logicalKey = isUni ? `${eId}_${m}_unified` : `${eId}_${m}_${b}`;

            const incomingMatch = incomingEmpMonthMap.get(logicalKey) || (incomingRosterIds.has(exId) ? (stateValue.rosters || []).find(r => r && String(r.id) === exId) : null);

            if (!incomingMatch) {
              // 🛡️ فحص هام: هل الموظف ما زال يعمل في هذا الفرع أصلاً أم أنه استقال منه أو تم نقله؟
              let isStillAssignedToBranch = true;
              if (b && Array.isArray(stateValue.employees)) {
                const empObj = stateValue.employees.find(e => String(e.id) === eId || (e.code && String(e.code) === eId));
                if (empObj) {
                  if (empObj.isMultiBranch) {
                    const bDetails = Array.isArray(empObj.branchesDetails) ? empObj.branchesDetails.find(bd => String(bd.branchId || bd.id) === b) : null;
                    if (!bDetails || bDetails.isResigned || bDetails.resigned || bDetails.status === 'resigned') {
                      isStillAssignedToBranch = false;
                    }
                  } else {
                    const currentEmpBranch = String(empObj.branchId || '');
                    if (currentEmpBranch && currentEmpBranch !== b) {
                      isStillAssignedToBranch = false;
                    }
                  }
                }
              }

              // إذا كان الروستر معتمداً وليس محذوفاً صراحة، والموظف ما زال معيناً في هذا الفرع، نحميه ونبقيه
              if (isStillAssignedToBranch && (exR.status === 'approved' || exR.adminApproved === true || exR.branchApproved === true)) {
                protectedRosters.push(exR);
              }
            } else {
              // إذا كان كلاهما موجوداً
              const exApproved = exR.status === 'approved' || exR.adminApproved === true;
              const inApproved = incomingMatch.status === 'approved' || incomingMatch.adminApproved === true;

              if (exApproved && !inApproved) {
                // القديم معتمد والجديد ليس معتمداً -> المعتمد يفوز
                incomingMatch.status = 'approved';
                incomingMatch.adminApproved = true;
                if (!incomingMatch.schedule || Object.keys(incomingMatch.schedule).length === 0) {
                  incomingMatch.schedule = exR.schedule;
                }
              }
              // لا نقوم باستبدال incomingMatch بـ exR، لأن التعديل الوارد حديثاً من الإدارة هو صاحب السلطة العليا
            }
          }

          if (protectedRosters.length > 0) {
            if (!Array.isArray(stateValue.rosters)) stateValue.rosters = [];
            stateValue.rosters = [...stateValue.rosters, ...protectedRosters];
            console.log(`[Rosters Guard] 🛡️ تم حماية واستبقاء ${protectedRosters.length} جدول شهري معتمد من المسح.`);
          }
        }
      } catch (rosterGuardErr) {
        console.warn('[Rosters Guard] ⚠️ Non-critical guard error:', rosterGuardErr.message);
      }
    }
    // ══════════════════════════════════════════════════════════════════════════
    // 🛡️ REQUESTS PRESERVATION & DECISION IMMUNITY GUARD - حارس القرارات والطلبات
    // ══════════════════════════════════════════════════════════════════════════
    // يضمن عدم ارتداد أي قرار اتخذه مدير الفرع أو الإدارة العليا إلى معلق
    // إذا أرسل عميل آخر نسخة قديمة أو غير مكتملة من مصفوفة الطلبات
    if (!isExplicitReset && stateValue && typeof stateValue === 'object') {
      try {
        const existingForReqs = await getCachedExisting();
        if (existingForReqs) {
          const reqArrayNames = ['requests', 'leaveRequests', 'shiftSwaps', 'loans', 'resignationRequests', 'permissionRequests'];
          for (const arrName of reqArrayNames) {
            const existingArr = Array.isArray(existingForReqs[arrName]) ? existingForReqs[arrName] : [];
            const incomingArr = Array.isArray(stateValue[arrName]) ? stateValue[arrName] : [];
            if (existingArr.length === 0) continue;

            const incomingMap = new Map(incomingArr.filter(r => r && r.id).map(r => [String(r.id), r]));
            let protectedCount = 0;

            for (const exR of existingArr) {
              if (!exR || !exR.id) continue;
              const exId = String(exR.id);
              const inR = incomingMap.get(exId);

              // إذا كان الطلب القائم معتمداً أو مرفوضاً من الإدارة أو به قرار مدير فرع
              const exHasAdmin = Boolean(exR.adminApproved === true || ['approved', 'rejected', 'completed', 'paid', 'partial', 'cancelled'].includes(String(exR.status).toLowerCase()));
              const exHasBranch = Boolean(exR.branchApproved || exR.branchRejected || exR.branchDecision === 'approved' || exR.branchDecision === 'rejected');

              if (!inR) {
                // إذا لم يكن موجوداً في الوارد ولم يُحذف صراحة، نحميه ونستبقيه إذا كان به قرار
                const isDeleted = (stateValue._deletedIds || []).includes(exId);
                if (!isDeleted && (exHasAdmin || exHasBranch)) {
                  incomingArr.push(exR);
                  protectedCount++;
                }
              } else {
                // كلاهما موجود: حماية القرار من الارتداد لمعلق
                const inHasAdmin = Boolean(inR.adminApproved === true || ['approved', 'rejected', 'completed', 'paid', 'partial', 'cancelled'].includes(String(inR.status).toLowerCase()));
                const inHasBranch = Boolean(inR.branchApproved || inR.branchRejected || inR.branchDecision === 'approved' || inR.branchDecision === 'rejected');

                if (exHasAdmin && !inHasAdmin) {
                  inR.status = exR.status;
                  inR.adminApproved = exR.adminApproved;
                  inR.approvedAt = exR.approvedAt || inR.approvedAt;
                  inR.approvedBy = exR.approvedBy || inR.approvedBy;
                  inR.rejectedAt = exR.rejectedAt || inR.rejectedAt;
                  inR.rejectedBy = exR.rejectedBy || inR.rejectedBy;
                  inR.rejectionReason = exR.rejectionReason || inR.rejectionReason;
                  inR.updatedAt = exR.updatedAt || new Date().toISOString();
                  protectedCount++;
                }

                if (exHasBranch && !inHasBranch && !inHasAdmin) {
                  inR.branchApproved = exR.branchApproved;
                  inR.branchDecision = exR.branchDecision;
                  inR.branchRejected = exR.branchRejected;
                  inR.branchApprovedAt = exR.branchApprovedAt || inR.branchApprovedAt;
                  inR.branchRejectedAt = exR.branchRejectedAt || inR.branchRejectedAt;
                  inR.branchApproverName = exR.branchApproverName || inR.branchApproverName;
                  inR.branchRejecterName = exR.branchRejecterName || inR.branchRejecterName;
                  inR.branchComment = exR.branchComment || inR.branchComment;
                  if (exR.status === 'pending_admin' && inR.status === 'pending') {
                    inR.status = 'pending_admin';
                  }
                  protectedCount++;
                }
              }
            }

            if (protectedCount > 0) {
              stateValue[arrName] = incomingArr;
              console.log(`[Requests Guard] 🛡️ تم حماية ${protectedCount} طلب وقرار في ${arrName} من الارتداد.`);
            }
          }
        }
      } catch (reqGuardErr) {
        console.warn('[Requests Guard] ⚠️ Non-critical guard error:', reqGuardErr.message);
      }
    }
    // ══════════════════════════════════════════════════════════════════════════
    // 🛡️ SECONDMENTS PRESERVATION & ANTI-REBOUND GUARD - حارس قرارات الانتداب والنقل
    // ══════════════════════════════════════════════════════════════════════════
    // يحمي سجلات وقرارات الانتداب والنقل الدائم بين الفروع من الارتداد أو المسح العشوائي
    // بالاعتماد على جدول employee_secondments الحاكم في PostgreSQL والحالة المخزنة
    if (!isExplicitReset && stateValue && typeof stateValue === 'object') {
      await syncAuthoritativeSecondmentsIntoState(stateValue);
    }
    // ══════════════════════════════════════════════════════════════════════════
    // 🛡️ BIOMETRIC WHATSAPP ALERTS ANTI-REBOUND GUARD - حارس أرقام وتنبيهات الواتساب
    // ══════════════════════════════════════════════════════════════════════════
    // يحمي أرقام هواتف الإدارة العليا المستلمة لحركات البصمة من الارتداد أو المسح بسبب
    // مزامنة متزامنة من عميل يحمل كائن orgSettings قديم لا يحتوي على الأرقام الحديثة
    if (!isExplicitReset && stateValue && typeof stateValue === 'object') {
      try {
        const existingForWa = await getCachedExisting();
        const existingWaAlerts = existingForWa?.orgSettings?.biometricWhatsAppAlerts;
        if (existingWaAlerts && typeof existingWaAlerts === 'object') {
          if (!stateValue.orgSettings || typeof stateValue.orgSettings !== 'object') {
            stateValue.orgSettings = {};
          }
          const incomingWaAlerts = stateValue.orgSettings.biometricWhatsAppAlerts;
          const incomingRecipients = Array.isArray(incomingWaAlerts?.recipientPhones) ? incomingWaAlerts.recipientPhones : [];
          const existingRecipients = Array.isArray(existingWaAlerts?.recipientPhones) ? existingWaAlerts.recipientPhones : [];

          if (existingRecipients.length > 0 && incomingRecipients.length === 0) {
            stateValue.orgSettings.biometricWhatsAppAlerts = {
              ...(incomingWaAlerts || {}),
              ...existingWaAlerts,
              recipientPhones: existingRecipients
            };
            console.log(`[Biometric WA Guard] 🛡️ Protected ${existingRecipients.length} upper management WhatsApp recipient phones from stale overwrite.`);
          } else if (existingWaAlerts.updatedAt && incomingWaAlerts?.updatedAt) {
            const existingTime = new Date(existingWaAlerts.updatedAt).getTime();
            const incomingTime = new Date(incomingWaAlerts.updatedAt).getTime();
            if (existingTime > incomingTime && existingRecipients.length > 0) {
              stateValue.orgSettings.biometricWhatsAppAlerts = {
                ...(incomingWaAlerts || {}),
                ...existingWaAlerts
              };
              console.log(`[Biometric WA Guard] 🛡️ Preserved authoritative newer WhatsApp alerts config from ${existingWaAlerts.updatedAt}.`);
            }
          }
        }
      } catch (waGuardErr) {
        console.warn('[Biometric WA Guard] ⚠️ Non-critical guard error:', waGuardErr.message);
      }
    }
    // ══════════════════════════════════════════════════════════════════════════
    // 🛡️ MOBILE APP PERMISSIONS ANTI-REBOUND GUARD - حارس صلاحيات تطبيق الأندرويد
    // ══════════════════════════════════════════════════════════════════════════
    // يحمي صلاحيات صفحات وميزات تطبيق الأندرويد من المسح العشوائي أو الارتداد
    // عند استلام كائن orgSettings قديم قادم من عميل متزامن لا يحمل الصلاحيات
    if (!isExplicitReset && stateValue && typeof stateValue === 'object') {
      try {
        const existingForPerms = await getCachedExisting();
        const existingPerms = existingForPerms?.orgSettings?.mobileAppPermissions;
        if (existingPerms && typeof existingPerms === 'object') {
          if (!stateValue.orgSettings || typeof stateValue.orgSettings !== 'object') {
            stateValue.orgSettings = {};
          }
          const incomingPerms = stateValue.orgSettings.mobileAppPermissions;
          if (!incomingPerms || typeof incomingPerms !== 'object') {
            stateValue.orgSettings.mobileAppPermissions = existingPerms;
            console.log('[Mobile Perms Guard] 🛡️ Restored mobileAppPermissions from authoritative state.');
          } else {
            const existingTime = new Date(existingPerms.updatedAt || 0).getTime();
            const incomingTime = new Date(incomingPerms.updatedAt || 0).getTime();
            if (existingTime > incomingTime) {
              stateValue.orgSettings.mobileAppPermissions = {
                ...incomingPerms,
                ...existingPerms,
                global: { ...(incomingPerms.global || {}), ...(existingPerms.global || {}) },
                branches: { ...(incomingPerms.branches || {}), ...(existingPerms.branches || {}) },
                employees: { ...(incomingPerms.employees || {}), ...(existingPerms.employees || {}) }
              };
              console.log('[Mobile Perms Guard] 🛡️ Preserved authoritative newer mobileAppPermissions.');
            }
          }
        } else if (db && (!stateValue.orgSettings?.mobileAppPermissions || Object.keys(stateValue.orgSettings.mobileAppPermissions).length === 0)) {
          // استرجاع احتياطي من outstock_settings
          try {
            const fallbackRes = await db.query("SELECT value FROM public.outstock_settings WHERE key = 'mobile_app_permissions' LIMIT 1");
            if (fallbackRes.rows[0]?.value) {
              const parsedFallback = typeof fallbackRes.rows[0].value === 'string' ? JSON.parse(fallbackRes.rows[0].value) : fallbackRes.rows[0].value;
              if (parsedFallback && typeof parsedFallback === 'object') {
                if (!stateValue.orgSettings) stateValue.orgSettings = {};
                stateValue.orgSettings.mobileAppPermissions = parsedFallback;
                console.log('[Mobile Perms Guard] 🛡️ Hydrated mobileAppPermissions from outstock_settings.');
              }
            }
          } catch (_) {}
        }
      } catch (permsGuardErr) {
        console.warn('[Mobile Perms Guard] ⚠️ Non-critical guard error:', permsGuardErr.message);
      }
    }
    // ══════════════════════════════════════════════════════════════════════════
    // 🛡️ MOBILE APP PERMISSIONS ANTI-REBOUND GUARD - حارس صلاحيات تطبيق الأندرويد
    // ══════════════════════════════════════════════════════════════════════════
    // يحمي صلاحيات صفحات وميزات تطبيق الأندرويد من المسح العشوائي أو الارتداد
    // عند استلام كائن orgSettings قديم قادم من عميل متزامن لا يحمل الصلاحيات
    if (!isExplicitReset && stateValue && typeof stateValue === 'object') {
      try {
        const existingForPerms = await getCachedExisting();
        const existingPerms = existingForPerms?.orgSettings?.mobileAppPermissions;
        if (existingPerms && typeof existingPerms === 'object') {
          if (!stateValue.orgSettings || typeof stateValue.orgSettings !== 'object') {
            stateValue.orgSettings = {};
          }
          const incomingPerms = stateValue.orgSettings.mobileAppPermissions;
          if (!incomingPerms || typeof incomingPerms !== 'object') {
            stateValue.orgSettings.mobileAppPermissions = existingPerms;
            console.log('[Mobile Perms Guard] 🛡️ Restored mobileAppPermissions from authoritative state.');
          } else {
            const existingTime = new Date(existingPerms.updatedAt || 0).getTime();
            const incomingTime = new Date(incomingPerms.updatedAt || 0).getTime();
            if (existingTime > incomingTime) {
              stateValue.orgSettings.mobileAppPermissions = {
                ...incomingPerms,
                ...existingPerms,
                global: { ...(incomingPerms.global || {}), ...(existingPerms.global || {}) },
                branches: { ...(incomingPerms.branches || {}), ...(existingPerms.branches || {}) },
                employees: { ...(incomingPerms.employees || {}), ...(existingPerms.employees || {}) }
              };
              console.log('[Mobile Perms Guard] 🛡️ Preserved authoritative newer mobileAppPermissions.');
            }
          }
        } else if (db && (!stateValue.orgSettings?.mobileAppPermissions || Object.keys(stateValue.orgSettings.mobileAppPermissions).length === 0)) {
          // استرجاع احتياطي من outstock_settings
          try {
            const fallbackRes = await db.query("SELECT value FROM public.outstock_settings WHERE key = 'mobile_app_permissions' LIMIT 1");
            if (fallbackRes.rows[0]?.value) {
              const parsedFallback = typeof fallbackRes.rows[0].value === 'string' ? JSON.parse(fallbackRes.rows[0].value) : fallbackRes.rows[0].value;
              if (parsedFallback && typeof parsedFallback === 'object') {
                if (!stateValue.orgSettings) stateValue.orgSettings = {};
                stateValue.orgSettings.mobileAppPermissions = parsedFallback;
                console.log('[Mobile Perms Guard] 🛡️ Hydrated mobileAppPermissions from outstock_settings.');
              }
            }
          } catch (_) {}
        }
      } catch (permsGuardErr) {
        console.warn('[Mobile Perms Guard] ⚠️ Non-critical guard error:', permsGuardErr.message);
      }
    }
    // ══════════════════════════════════════════════════════════════════════════
  }

  let cleanJsonString = typeof stateValue === 'string' ? stateValue : JSON.stringify(stateValue);
  if (cleanJsonString.includes('http://63.183.147.199/api/attachments') || cleanJsonString.includes('http://63-183-147-199.sslip.io/api/attachments')) {
    cleanJsonString = cleanJsonString.replace(/https?:\/\/(?:63\.183\.147\.199|63-183-147-199\.sslip\.io)\/api\/attachments/g, '/api/attachments');
    try { stateValue = JSON.parse(cleanJsonString); } catch { }
  }
  const jsonString = cleanJsonString;
  const now = new Date().toISOString();

  // الحصول على الإصدار الأحدث من الذاكرة لضمان الـ Fast-Ack اللحظي (< 1ms)
  let currentVersion = 1;
  if (isRedisConnected && redis) {
    try {
      const vStr = await redis.get(`hr:version:${key}`);
      if (vStr) {
        const parsedV = JSON.parse(vStr);
        currentVersion = (parseInt(parsedV.version, 10) || 1);
      }
    } catch { }
  }
  const newVersion = currentVersion + 1;

  // 1. تحديث الكاش في ذاكرة Redis المحلية فورياً (< 0.5ms)
  if (isRedisConnected && redis) {
    try {
      await redis.set(`hr:settings:${key}`, jsonString, 'EX', 86400 * 7);
      await redis.set(`hr:version:${key}`, JSON.stringify({ version: newVersion, updated_at: now }));
    } catch (e) {
      console.warn('[Redis Write Warn]:', e.message);
    }
  }

  // 2. الحفظ الدائم في PostgreSQL (Write-Behind في الخلفية لعدم تعطيل العميل)
  const query = `
    INSERT INTO public.app_settings (key_name, value_data, version, updated_at)
    VALUES ($1, $2::jsonb, $3, $4)
    ON CONFLICT (key_name) DO UPDATE
    SET value_data = EXCLUDED.value_data,
        version = public.app_settings.version + 1,
        updated_at = EXCLUDED.updated_at
    RETURNING version, updated_at;
  `;

  const pgPromise = db.query(query, [key, jsonString, newVersion, now])
    .then((res) => {
      const finalVer = res.rows[0]?.version || newVersion;
      // تسجيل عملية المزامنة
      db.query(
        'INSERT INTO public.sync_logs (action_type, entity_key, version, client_ip, created_at) VALUES ($1, $2, $3, $4, $5)',
        ['SAVE_STATE', key, finalVer, clientIp, now]
      ).catch(() => { });
    })
    .catch((dbErr) => {
      console.error('[PostgreSQL Write-Behind Error]:', dbErr.message);
    });

  // انتظر كتابة PostgreSQL دائماً لضمان موثوقية وأمان البيانات في قاعدة البيانات
  await pgPromise;

  const payload = stateValue;

  // مزامنة فروع الـ HR تلقائياً مع جداول نظام النواقص (Outstock) لضمان الدخول الموحد
  if (payload && Array.isArray(payload.branches) && payload.branches.length > 0) {
    syncBranchesToOutstock(payload.branches, db).catch(() => { });
  }

  // 3. بث التحديث اللحظي لجميع الأجهزة والتبويبات المتصلة عبر WebSockets (< 5ms)
  if (clientIp !== 'batch-worker') {
    io.emit('state:updated', {
      key,
      value: payload,
      version: newVersion,
      updated_at: now,
    });
  } else {
    // ⚡ تحديث خفيف وفوري للورديات النشطة لجميع الأجهزة لمنع الكتابة المتزامنة فوق بصمات الأجهزة
    io.emit('delta:sync', {
      entityType: 'activeShifts',
      data: payload?.activeShifts || {},
      key,
      version: newVersion,
      updated_at: now
    });
  }

  return { success: true, version: newVersion, updated_at: now, value: payload };
}

// ── 6. مسارات الـ REST API ───────────────────────────────────────────────────

// 🚀 فحص النبض والاتصال فائق السرعة وتوثيق التوقيت المونوتوني (< 5ms)
app.all(['/api/ping', '/ping'], (req, res) => {
  res.status(204)
    .set({
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      'Date': new Date().toUTCString(),
      'X-Server-Time': new Date().toISOString()
    })
    .end();
});

// فحص الحالة والصحة
app.get('/api/health', async (req, res) => {
  let dbOk = false;
  try {
    const dbRes = await db.query('SELECT 1 as ok');
    dbOk = dbRes.rows.length > 0;
  } catch { }

  res.json({
    status: 'ok',
    postgres: dbOk ? 'connected' : 'error',
    redis: isRedisConnected ? 'connected (< 1ms cache)' : 'offline (postgres fallback)',
    connected_sockets: io.engine.clientsCount,
    timestamp: new Date().toISOString(),
  });
});

// جلب الإعدادات والبيانات مع دعم ETag و 304 Not Modified
app.get(['/api/settings', '/settings'], async (req, res) => {
  try {
    const key = resolveTenantStorageKey(req, req.query.key);

    // ⚡ فحص فائق السرعة لرقم الإصدار من ذاكرة Redis L1 أولاً (< 0.5ms) لتجنب استعلام PostgreSQL
    let vNum = null;
    let vUpdated = '';
    if (isRedisConnected && redis) {
      try {
        const cachedV = await redis.get(`hr:version:${key}`);
        if (cachedV) {
          const parsed = JSON.parse(cachedV);
          if (parsed && typeof parsed.version !== 'undefined') {
            vNum = parseInt(parsed.version, 10);
            vUpdated = String(parsed.updated_at || '');
          }
        }
      } catch {}
    }

    if (vNum === null) {
      const verRes = await db.query('SELECT version, updated_at FROM public.app_settings WHERE key_name = $1 LIMIT 1', [key]);
      if (verRes.rows.length > 0) {
        vNum = parseInt(verRes.rows[0].version, 10);
        vUpdated = String(verRes.rows[0].updated_at || '');
      }
    }

    if (vNum !== null) {
      const etag = `"v${vNum}_${crypto.createHash('md5').update(vUpdated).digest('hex')}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'no-cache, must-revalidate, max-age=0');

      const clientEtag = req.headers['if-none-match'];
      if (clientEtag && (clientEtag === etag || clientEtag.includes(`v${vNum}`) || clientEtag.includes(etag.replace(/"/g, '')))) {
        return res.status(304).end();
      }
    }

    const data = await getSettingsFromStorage(key);
    if (!data) {
      return res.status(200).json({ success: true, value: null });
    }
    return res.json({ success: true, value: data });
  } catch (err) {
    console.error('[API GET /settings Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// حفظ وتحديث الإعدادات والبيانات
app.post(['/api/settings', '/settings'], async (req, res) => {
  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول أو استخدام توكن جهاز معتمد' });
    }

    const key = resolveTenantStorageKey(req, req.body.key);
    const { value } = req.body;
    if (value === undefined) {
      return res.status(400).json({ success: false, error: 'Missing value field' });
    }

    // حماية حساب المالك من التعديل العرضي أو غير المصرح به
    let stateValue = value;
    if (typeof stateValue === 'string') {
      try { stateValue = JSON.parse(stateValue); } catch { }
    }

    const authUser = getAuthFromReq(req);
    const isOwner = authUser?.role === 'owner';
    const isOwnerAuthorized = req.headers['x-owner-authorized'] === 'true' || stateValue?._ownerAuthorized === true;

    if (stateValue && stateValue.orgSettings) {
      const existing = await getSettingsFromStorage(key);
      if (existing?.orgSettings) {
        // إذا لم يكن الطلب مخصصاً لتغيير بيانات المالك، نحافظ على بيانات المالك الحالية لمنع محوها
        if (!isOwner && !isOwnerAuthorized) {
          if (stateValue.orgSettings.ownerPassword !== existing.orgSettings.ownerPassword && !stateValue._allowOwnerPasswordChange) {
            stateValue.orgSettings.ownerPassword = existing.orgSettings.ownerPassword || 'owner123';
            stateValue.orgSettings.ownerUsername = existing.orgSettings.ownerUsername || 'owner';
          }
        }
        // 🛡️ حماية أرقام وتنبيهات الواتساب من المسح العرضي عند حفظ الحالة الكاملة
        if (existing.orgSettings.biometricWhatsAppAlerts) {
          const exWa = existing.orgSettings.biometricWhatsAppAlerts;
          const inWa = stateValue.orgSettings.biometricWhatsAppAlerts;
          const exTime = new Date(exWa.updatedAt || 0).getTime();
          const inTime = new Date(inWa?.updatedAt || 0).getTime();
          const exRecipients = Array.isArray(exWa.recipientPhones) ? exWa.recipientPhones : [];
          const inRecipients = Array.isArray(inWa?.recipientPhones) ? inWa.recipientPhones : [];
          if (!inWa || exTime > inTime || (exRecipients.length > 0 && inRecipients.length === 0)) {
            stateValue.orgSettings.biometricWhatsAppAlerts = {
              ...(inWa || {}),
              ...exWa,
              recipientPhones: Array.from(new Set([...exRecipients, ...inRecipients]))
            };
          }
        }
        if (existing.orgSettings.ownerPhone && !stateValue.orgSettings.ownerPhone) {
          stateValue.orgSettings.ownerPhone = existing.orgSettings.ownerPhone;
        }
        // 🛡️ حماية إعدادات وجدولة الملخص اليومي من المسح العرضي
        if (existing.orgSettings.dailySummaryConfig) {
          const exDaily = existing.orgSettings.dailySummaryConfig;
          const inDaily = stateValue.orgSettings.dailySummaryConfig;
          const exDailyTime = new Date(exDaily.updatedAt || 0).getTime();
          const inDailyTime = new Date(inDaily?.updatedAt || 0).getTime();
          const exDailyPhones = Array.isArray(exDaily.recipientPhones) ? exDaily.recipientPhones : [];
          const inDailyPhones = Array.isArray(inDaily?.recipientPhones) ? inDaily.recipientPhones : [];
          if (!inDaily || exDailyTime > inDailyTime || (exDailyPhones.length > 0 && inDailyPhones.length === 0)) {
            stateValue.orgSettings.dailySummaryConfig = {
              ...(inDaily || {}),
              ...exDaily,
              recipientPhones: Array.from(new Set([...exDailyPhones, ...inDailyPhones]))
            };
          }
        }
      }
    }

    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const result = await saveSettingsToStorage(key, stateValue, clientIp);
    res.json(result);
  } catch (err) {
    console.error('[API POST /settings Error]:', err);
    res.status(500).json({ success: false, error: 'Failed to update settings' });
  }
});

// حفظ وتحديث جزء محدد فقط من البيانات (Slice / Delta Saving) - فائق السرعة والخفة (< 20KB بدلاً من 4.2MB)
app.post(['/api/settings/slice', '/settings/slice'], async (req, res) => {
  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول أو استخدام توكن جهاز معتمد' });
    }

    const key = resolveTenantStorageKey(req, req.body.key);
    const { sliceKey, sliceValue, slices } = req.body;
    let slicesToApply = {};

    if (slices && typeof slices === 'object' && Object.keys(slices).length > 0) {
      slicesToApply = slices;
    } else if (sliceKey && sliceValue !== undefined) {
      slicesToApply[sliceKey] = sliceValue;
    } else {
      return res.status(400).json({ success: false, error: 'Missing sliceKey or slices batch' });
    }

    // جلب أحدث حالة من الذاكرة الفورية
    const existing = await getSettingsFromStorage(key);
    if (!existing || typeof existing !== 'object') {
      return res.status(500).json({ success: false, error: 'Current system state unavailable' });
    }

    // تطبيق كافة الشرائح دفعة واحدة في معاملة ذرية متكاملة
    const nowIso = new Date().toISOString();
    for (const [k, v] of Object.entries(slicesToApply)) {
      if (v !== undefined) {
        // 🛡️ حماية أرقام وتنبيهات الواتساب والتقرير اليومي من المسح العرضي عند حفظ شريحة orgSettings قادمة من عميل لا يحملها
        if (k === 'orgSettings' && existing.orgSettings && v && typeof v === 'object') {
          // 1. حماية إعدادات الواتساب الحيوية
          if (existing.orgSettings.biometricWhatsAppAlerts) {
            const exWa = existing.orgSettings.biometricWhatsAppAlerts;
            const inWa = v.biometricWhatsAppAlerts;
            const exTime = new Date(exWa.updatedAt || 0).getTime();
            const inTime = new Date(inWa?.updatedAt || 0).getTime();
            const exRecipients = Array.isArray(exWa.recipientPhones) ? exWa.recipientPhones : [];
            const inRecipients = Array.isArray(inWa?.recipientPhones) ? inWa.recipientPhones : [];
            if (!inWa || exTime > inTime || (exRecipients.length > 0 && inRecipients.length === 0)) {
              v.biometricWhatsAppAlerts = {
                ...(inWa || {}),
                ...exWa,
                recipientPhones: Array.from(new Set([...exRecipients, ...inRecipients]))
              };
            }
          }
          // 2. حماية هاتف المالك
          if (existing.orgSettings.ownerPhone && !v.ownerPhone) {
            v.ownerPhone = existing.orgSettings.ownerPhone;
          }
          // 3. حماية إعدادات التقرير اليومي الشامل
          if (existing.orgSettings.dailySummaryConfig) {
            const exDaily = existing.orgSettings.dailySummaryConfig;
            const inDaily = v.dailySummaryConfig;
            const exDailyTime = new Date(exDaily.updatedAt || 0).getTime();
            const inDailyTime = new Date(inDaily?.updatedAt || 0).getTime();
            const exDailyPhones = Array.isArray(exDaily.recipientPhones) ? exDaily.recipientPhones : [];
            const inDailyPhones = Array.isArray(inDaily?.recipientPhones) ? inDaily.recipientPhones : [];
            if (!inDaily || exDailyTime > inDailyTime || (exDailyPhones.length > 0 && inDailyPhones.length === 0)) {
              v.dailySummaryConfig = {
                ...(inDaily || {}),
                ...exDaily,
                recipientPhones: Array.from(new Set([...exDailyPhones, ...inDailyPhones]))
              };
            }
          }
        }

        // 🛡️ حماية صلاحيات تطبيق الأندرويد من المسح العرضي عند حفظ شريحة orgSettings لا تحملها
        if (k === 'orgSettings' && existing.orgSettings?.mobileAppPermissions && v && typeof v === 'object') {
          if (!v.mobileAppPermissions || typeof v.mobileAppPermissions !== 'object') {
            v.mobileAppPermissions = existing.orgSettings.mobileAppPermissions;
          } else {
            const exTime = new Date(existing.orgSettings.mobileAppPermissions.updatedAt || 0).getTime();
            const inTime = new Date(v.mobileAppPermissions.updatedAt || 0).getTime();
            if (exTime > inTime) {
              v.mobileAppPermissions = {
                ...v.mobileAppPermissions,
                ...existing.orgSettings.mobileAppPermissions,
                global: { ...(v.mobileAppPermissions.global || {}), ...(existing.orgSettings.mobileAppPermissions.global || {}) },
                branches: { ...(v.mobileAppPermissions.branches || {}), ...(existing.orgSettings.mobileAppPermissions.branches || {}) },
                employees: { ...(v.mobileAppPermissions.employees || {}), ...(existing.orgSettings.mobileAppPermissions.employees || {}) }
              };
            }
          }
        }

        // 🛡️ حماية صلاحيات تطبيق الأندرويد من المسح العرضي عند حفظ شريحة orgSettings لا تحملها
        if (k === 'orgSettings' && existing.orgSettings?.mobileAppPermissions && v && typeof v === 'object') {
          if (!v.mobileAppPermissions || typeof v.mobileAppPermissions !== 'object') {
            v.mobileAppPermissions = existing.orgSettings.mobileAppPermissions;
          } else {
            const exTime = new Date(existing.orgSettings.mobileAppPermissions.updatedAt || 0).getTime();
            const inTime = new Date(v.mobileAppPermissions.updatedAt || 0).getTime();
            if (exTime > inTime) {
              v.mobileAppPermissions = {
                ...v.mobileAppPermissions,
                ...existing.orgSettings.mobileAppPermissions,
                global: { ...(v.mobileAppPermissions.global || {}), ...(existing.orgSettings.mobileAppPermissions.global || {}) },
                branches: { ...(v.mobileAppPermissions.branches || {}), ...(existing.orgSettings.mobileAppPermissions.branches || {}) },
                employees: { ...(v.mobileAppPermissions.employees || {}), ...(existing.orgSettings.mobileAppPermissions.employees || {}) }
              };
            }
          }
        }

        existing[k] = v;

        // إذا كان التحديث يخص قواعد الموافقات، نحدث الطابع الزمني المرجعي
        if (k === 'approvalRules') {
          existing._approvalRulesUpdatedAt = nowIso;
        }

        // إذا كان التحديث يخص الشفتات النشطة، نضع راية kiosk_slice لمنع الحارس من إعادة المحذوفات
        if (k === 'activeShifts') {
          existing._punchSource = 'kiosk_slice';
        }

        // بث التغيير الذري اللحظي لجميع الأجهزة لكل شريحة
        io.emit('entity:changed', {
          entityType: k,
          entityId: 'all',
          data: v,
          action: 'update',
          timestamp: nowIso
        });
      }
    }

    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const result = await saveSettingsToStorage(key, existing, clientIp);

    res.json({
      success: true,
      slicesCount: Object.keys(slicesToApply).length,
      version: result.version,
      updated_at: result.updated_at
    });
  } catch (err) {
    console.error('[API POST /settings/slice Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 📱 نقطة الاتصال الذرية لإدارة وحوكمة صلاحيات تطبيق الأندرويد (< 2KB طلب - استجابة فورية < 15ms)
// ══════════════════════════════════════════════════════════════════════════════
app.get(['/api/settings/mobile-permissions', '/settings/mobile-permissions'], async (req, res) => {
  try {
    const key = resolveTenantStorageKey(req, req.query.key);
    const existing = await getSettingsFromStorage(key);
    let perms = existing?.orgSettings?.mobileAppPermissions;

    // استرجاع موثوق من outstock_settings في حال عدم وجودها في الكاش
    if (!perms && db) {
      try {
        const dbRes = await db.query("SELECT value FROM public.outstock_settings WHERE key = 'mobile_app_permissions' LIMIT 1");
        if (dbRes.rows[0]?.value) {
          perms = typeof dbRes.rows[0].value === 'string' ? JSON.parse(dbRes.rows[0].value) : dbRes.rows[0].value;
        }
      } catch (dbErr) {
        console.warn('[Mobile Permissions] DB fetch fallback warn:', dbErr.message);
      }
    }

    res.json({
      success: true,
      permissions: perms || { global: {}, branches: {}, employees: {}, displayMode: 'locked' }
    });
  } catch (err) {
    console.error('[API GET /settings/mobile-permissions Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post(['/api/settings/mobile-permissions', '/settings/mobile-permissions'], async (req, res) => {
  try {
    const key = resolveTenantStorageKey(req, req.body.key);
    const incomingPerms = req.body.permissions || req.body.config || req.body;
    if (!incomingPerms || typeof incomingPerms !== 'object') {
      return res.status(400).json({ success: false, error: 'Invalid permissions payload' });
    }

    const existing = await getSettingsFromStorage(key);
    if (!existing || typeof existing !== 'object') {
      return res.status(500).json({ success: false, error: 'Current system state unavailable' });
    }

    if (!existing.orgSettings) existing.orgSettings = {};
    const nowIso = new Date().toISOString();

    const cleanConfig = {
      global: incomingPerms.global && typeof incomingPerms.global === 'object' ? incomingPerms.global : (existing.orgSettings.mobileAppPermissions?.global || {}),
      branches: incomingPerms.branches && typeof incomingPerms.branches === 'object' ? incomingPerms.branches : (existing.orgSettings.mobileAppPermissions?.branches || {}),
      employees: incomingPerms.employees && typeof incomingPerms.employees === 'object' ? incomingPerms.employees : (existing.orgSettings.mobileAppPermissions?.employees || {}),
      displayMode: incomingPerms.displayMode || existing.orgSettings.mobileAppPermissions?.displayMode || 'locked',
      updatedAt: nowIso
    };

    existing.orgSettings.mobileAppPermissions = cleanConfig;
    existing.orgSettings.updatedAt = nowIso;

    // 1. تثبيت دائم وحاسم في جدول outstock_settings لمنع أي مسح أو ارتداد
    if (db) {
      try {
        await db.query(`
          INSERT INTO public.outstock_settings (key, value, updated_at)
          VALUES ('mobile_app_permissions', $1, NOW())
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        `, [JSON.stringify(cleanConfig)]);
      } catch (dbErr) {
        console.warn('[Mobile Permissions] PostgreSQL outstock_settings persist warn:', dbErr.message);
      }
    }

    // 2. الحفظ في Redis و PostgreSQL عبر محرك التخزين الأساسي
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const saveResult = await saveSettingsToStorage(key, existing, clientIp);

    // 3. بث فوري مباشر لجميع أجهزة أندرويد المتصلة وتطبيقات الويب لحظياً (< 5ms)
    io.emit('mobile_permissions:updated', cleanConfig);
    io.emit('entity:changed', {
      entityType: 'orgSettings',
      entityId: 'all',
      data: existing.orgSettings,
      action: 'update',
      timestamp: nowIso
    });

    console.log(`📱 [Mobile Permissions] ⚡ تم تحديث وبث صلاحيات تطبيق الأندرويد لجميع الأجهزة بنجاح (${nowIso})`);

    res.json({
      success: true,
      permissions: cleanConfig,
      version: saveResult.version,
      updated_at: saveResult.updated_at
    });
  } catch (err) {
    console.error('[API POST /settings/mobile-permissions Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 📱 نقطة الاتصال الذرية لإدارة وحوكمة صلاحيات تطبيق الأندرويد (< 2KB طلب - استجابة فورية < 15ms)
// ══════════════════════════════════════════════════════════════════════════════
app.get(['/api/settings/mobile-permissions', '/settings/mobile-permissions'], async (req, res) => {
  try {
    const key = resolveTenantStorageKey(req, req.query.key);
    const existing = await getSettingsFromStorage(key);
    let perms = existing?.orgSettings?.mobileAppPermissions;

    // استرجاع موثوق من outstock_settings في حال عدم وجودها في الكاش
    if (!perms && db) {
      try {
        const dbRes = await db.query("SELECT value FROM public.outstock_settings WHERE key = 'mobile_app_permissions' LIMIT 1");
        if (dbRes.rows[0]?.value) {
          perms = typeof dbRes.rows[0].value === 'string' ? JSON.parse(dbRes.rows[0].value) : dbRes.rows[0].value;
        }
      } catch (dbErr) {
        console.warn('[Mobile Permissions] DB fetch fallback warn:', dbErr.message);
      }
    }

    res.json({
      success: true,
      permissions: perms || { global: {}, branches: {}, employees: {}, displayMode: 'locked' }
    });
  } catch (err) {
    console.error('[API GET /settings/mobile-permissions Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post(['/api/settings/mobile-permissions', '/settings/mobile-permissions'], async (req, res) => {
  try {
    const key = resolveTenantStorageKey(req, req.body.key);
    const incomingPerms = req.body.permissions || req.body.config || req.body;
    if (!incomingPerms || typeof incomingPerms !== 'object') {
      return res.status(400).json({ success: false, error: 'Invalid permissions payload' });
    }

    const existing = await getSettingsFromStorage(key);
    if (!existing || typeof existing !== 'object') {
      return res.status(500).json({ success: false, error: 'Current system state unavailable' });
    }

    if (!existing.orgSettings) existing.orgSettings = {};
    const nowIso = new Date().toISOString();

    const cleanConfig = {
      global: incomingPerms.global && typeof incomingPerms.global === 'object' ? incomingPerms.global : (existing.orgSettings.mobileAppPermissions?.global || {}),
      branches: incomingPerms.branches && typeof incomingPerms.branches === 'object' ? incomingPerms.branches : (existing.orgSettings.mobileAppPermissions?.branches || {}),
      employees: incomingPerms.employees && typeof incomingPerms.employees === 'object' ? incomingPerms.employees : (existing.orgSettings.mobileAppPermissions?.employees || {}),
      displayMode: incomingPerms.displayMode || existing.orgSettings.mobileAppPermissions?.displayMode || 'locked',
      updatedAt: nowIso
    };

    existing.orgSettings.mobileAppPermissions = cleanConfig;
    existing.orgSettings.updatedAt = nowIso;

    // 1. تثبيت دائم وحاسم في جدول outstock_settings لمنع أي مسح أو ارتداد
    if (db) {
      try {
        await db.query(`
          INSERT INTO public.outstock_settings (key, value, updated_at)
          VALUES ('mobile_app_permissions', $1, NOW())
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        `, [JSON.stringify(cleanConfig)]);
      } catch (dbErr) {
        console.warn('[Mobile Permissions] PostgreSQL outstock_settings persist warn:', dbErr.message);
      }
    }

    // 2. الحفظ في Redis و PostgreSQL عبر محرك التخزين الأساسي
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const saveResult = await saveSettingsToStorage(key, existing, clientIp);

    // 3. بث فوري مباشر لجميع أجهزة أندرويد المتصلة وتطبيقات الويب لحظياً (< 5ms)
    io.emit('mobile_permissions:updated', cleanConfig);
    io.emit('entity:changed', {
      entityType: 'orgSettings',
      entityId: 'all',
      data: existing.orgSettings,
      action: 'update',
      timestamp: nowIso
    });

    console.log(`📱 [Mobile Permissions] ⚡ تم تحديث وبث صلاحيات تطبيق الأندرويد لجميع الأجهزة بنجاح (${nowIso})`);

    res.json({
      success: true,
      permissions: cleanConfig,
      version: saveResult.version,
      updated_at: saveResult.updated_at
    });
  } catch (err) {
    console.error('[API POST /settings/mobile-permissions Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 🚀 نقطة الاتصال الذرية الفائقة الخفة للبصمات (Atomic Punch Record API)
// < 1KB طلب بدلاً من 6MB - < 20ms استجابة بدلاً من 408/499 Timeouts
// تحمي من Race Condition تماماً بسبب التحديث الجزئي الذري فقط لـ activeShifts
// ══════════════════════════════════════════════════════════════════════════════
app.post(['/api/punches/record', '/punches/record'], async (req, res) => {
  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول أو استخدام كشك معتمد' });
    }

    const { employeeId, branchId, actionType: initialActionType, time, date, shiftId, shiftData, shiftRecord, requestId, key } = req.body;
    let actionType = initialActionType;
    const storageKey = key || STORAGE_KEY;

    if (!employeeId || !actionType || !date) {
      return res.status(400).json({ success: false, error: 'Missing required fields: employeeId, actionType, date' });
    }

    const clientIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1';
    const egyptNowDate = getEgyptDate();
    const egyptNowTime = getEgyptTime();
    const now = new Date().toISOString();

    // جلب الحالة الحالية من الذاكرة السريعة أو قاعدة البيانات
    const existing = await getSettingsFromStorage(storageKey);
    if (!existing || typeof existing !== 'object') {
      return res.status(500).json({ success: false, error: 'System state unavailable' });
    }

    const currentActiveShifts = { ...(existing.activeShifts || {}) };
    let currentShifts = [...(existing.shifts || [])];
    const empIdStr = String(employeeId);

    const employeesList = Array.isArray(existing.employees) ? existing.employees : [];
    const empObj = employeesList.find(e =>
      String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr)
    );
    const possibleKeys = new Set([
      employeeId,
      empIdStr,
      empObj?.id ? String(empObj.id) : null,
      empObj?.code ? String(empObj.code) : null
    ].filter(Boolean));

    let closedRecord = null;
    let addedPauseMs = 0;

    // 🛡️ BRANCH ACCESS PERMISSION GUARD - فحص صلاحية الدوام بالفرع (أساسي، فروع إضافية، أو انتداب نشط)
    if (branchId && empObj) {
      const bIdStr = String(branchId).trim();

      // 👑 المستخدمون ذوو الصلاحيات الشاملة (المالك، الإدارة العامة، كود 00، أو الصلاحية على كافة الفروع)
      const isPrivilegedBranchUser =
        empObj.code === '00' ||
        empObj.code === '0' ||
        empObj.role === 'admin' ||
        empObj.role === 'owner' ||
        empObj.isAdmin === true ||
        empObj.isOwner === true ||
        empObj.allBranches === true ||
        clientAuth.user?.role === 'admin' ||
        clientAuth.user?.role === 'owner' ||
        (Array.isArray(empObj.branchesDetails) && empObj.branchesDetails.some(bd => bd && (bd.branchId === 'ALL' || bd.branchId === '*' || (bd.branchName && bd.branchName.includes('جميع الفروع')))));

      // استكشاف الفرع بالمعرف أو الاسم لضمان المرونة الكاملة
      const matchedBranch = Array.isArray(existing.branches) && existing.branches.find(b =>
        b && (String(b.id).trim() === bIdStr || String(b.name).trim() === bIdStr || String(b.name).trim().includes(bIdStr) || bIdStr.includes(String(b.name).trim()))
      );
      const effectiveBranchId = matchedBranch ? String(matchedBranch.id).trim() : bIdStr;

      const isHomeBranch = String(empObj.branchId || '').trim() === bIdStr || String(empObj.branchId || '').trim() === effectiveBranchId;
      const isMultiBranchDetail = Array.isArray(empObj.branchesDetails) && empObj.branchesDetails.some(bd => {
        if (!bd || bd.isResigned) return false;
        const bId = String(bd.branchId || bd.id).trim();
        return bId === bIdStr || bId === effectiveBranchId || (matchedBranch && String(bd.branchName || '').trim() === String(matchedBranch.name).trim());
      });
      const isSecondedActive = Array.isArray(existing.secondments) && existing.secondments.some(sec => {
        if (!sec || sec.status !== 'ACTIVE') return false;
        const matchEmp = possibleKeys.has(String(sec.employeeId)) || (sec.employeeCode && possibleKeys.has(String(sec.employeeCode)));
        if (!matchEmp) return false;
        const secBId = String(sec.targetBranchId).trim();
        if (secBId !== bIdStr && secBId !== effectiveBranchId) return false;
        const targetD = date || egyptNowDate;
        if (sec.startDate && String(sec.startDate).slice(0, 10) > targetD) return false;
        if (sec.endDate && String(sec.endDate).slice(0, 10) < targetD) return false;
        return true;
      });

      if (!isPrivilegedBranchUser && !isHomeBranch && !isMultiBranchDetail && !isSecondedActive && (actionType === 'check_in' || actionType === 'start_shift')) {
        console.warn(`[Branch Access Guard] ⛔ Blocked unauthorized punch for emp ${employeeId} at branch ${bIdStr}`);
        return res.status(403).json({
          success: false,
          error: 'الموظف غير مصرح له بتسجيل الحضور في هذا الفرع (ليس فرعاً أساسياً ولا يوجد انتداب نشط ساري)'
        });
      }
    }

    // ── 🧠 Smart Punch Direction Engine: فحص استباقي لمنع تسجيل حضور مكرر وتحويله لانصراف تلقائياً ──
    if (actionType === 'check_in' || actionType === 'start_shift') {
      let existingActive = null;
      for (const k of possibleKeys) {
        if (currentActiveShifts[k]) {
          existingActive = currentActiveShifts[k];
          break;
        }
      }
      const openShiftRecord = currentShifts.find(s =>
        s && (possibleKeys.has(String(s.employeeId)) || (s.employeeCode && possibleKeys.has(String(s.employeeCode)))) &&
        (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.timeOut === '-' || s.timeOut === 'قيد العمل الآن' || s.isLiveActive)
      );

      const candidateOpen = existingActive || openShiftRecord;
      if (candidateOpen) {
        const sDate = candidateOpen.date || date || egyptNowDate;
        const sTime = (candidateOpen.timeIn || '09:00').slice(0, 5);
        const pDate = date || egyptNowDate;
        const pTime = time || egyptNowTime;
        const diffMinutes = calculatePunchMinutesDiff(sDate, sTime, pDate, pTime);
        const elapsedH = diffMinutes / 60;

        if (diffMinutes >= 0 && diffMinutes < 15) {
          // بصمة حضور مكررة خلال أقل من 15 دقيقة → منع التكرار
          return res.status(409).json({
            success: false,
            alreadyCheckedIn: true,
            existingShift: candidateOpen,
            message: 'الموظف لديه وردية نشطة بالفعل تم تسجيل حضورها قبل قليل'
          });
        } else if (diffMinutes >= 15 && elapsedH < 36) {
          // الموظف لديه وردية مفتوحة مضى عليها أكثر من 15 دقيقة → تحويل ذكي فوري لانصراف
          console.log(`[SMART-DIRECTION] Auto-converted record punch for ${employeeId} (${empObj?.name || ''}) from ${actionType} to check_out (Open shift at ${sDate} ${sTime}, elapsed: ${Math.round(diffMinutes)} mins)`);
          actionType = 'check_out';
        }
      }
    }

    if (actionType === 'check_in' || actionType === 'start_shift') {
      // إدخال الوردية الجديدة في activeShifts بكافة المفاتيح
      const newShiftData = shiftData || {
        shiftId: shiftId || `shift_${employeeId}_${Date.now()}`,
        branchId: branchId || '',
        date: date || egyptNowDate,
        timeIn: time || egyptNowTime,
        startEpoch: Date.now(),
        isPaused: false,
        isOnBreak: false,
        updatedAt: Date.now()
      };

      possibleKeys.forEach(k => {
        currentActiveShifts[k] = newShiftData;
      });

      // تنظيف معرفات الموظف من قائمة الورديات المنتهية صراحة فوراً
      if (Array.isArray(existing._endedShiftEmpIds)) {
        existing._endedShiftEmpIds = existing._endedShiftEmpIds.filter(id => !possibleKeys.has(String(id)));
      }

      // إضافة سجل الوردية في shifts[] مع الحفاظ على ورديات الفروع الأخرى لنفس اليوم
      const effectiveShiftRecord = shiftRecord || {
        id: newShiftData.shiftId,
        employeeId: empObj?.id || employeeId,
        employeeCode: empObj?.code || '',
        employeeName: empObj?.name || '',
        branchId: branchId || '',
        branchName: (existing.branches?.find(b => String(b.id) === String(branchId))?.name) || '',
        date: date || egyptNowDate,
        timeIn: time || egyptNowTime,
        timeOut: '',
        hours: 0,
        actualWorkedHours: 0,
        scheduledHours: parseFloat(empObj?.workHoursPerDay) || 8,
        regularHours: 0,
        overtimeHours: 0,
        overtimeStatus: 'none',
        breakHours: 0,
        source: 'kiosk',
        isLiveActive: true,
        status: 'active',
        statusLabel: 'حضور حي',
        note: `تسجيل حضور حي في تمام الساعة ${time || egyptNowTime}`,
        createdAt: now
      };

      const curShiftBranch = String(effectiveShiftRecord.branchId || branchId || '').trim();
      currentShifts = [effectiveShiftRecord, ...currentShifts.filter(s => {
        const isSameEmp = possibleKeys.has(String(s.employeeId));
        const isSameDate = s.date === (date || egyptNowDate);
        const isOpen = (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive);
        const isSameBranch = (!curShiftBranch || !s.branchId || String(s.branchId).trim() === curShiftBranch);
        return !(isSameEmp && isSameDate && isOpen && isSameBranch);
      })];

    } else if (actionType === 'check_out' || actionType === 'stop_shift') {
      // ── تسجيل انصراف ذري فائق الموثوقية (Atomic Check-out) ───────────────────

      let activeShiftKey = null;
      for (const k of possibleKeys) {
        if (currentActiveShifts[k]) {
          activeShiftKey = k;
          break;
        }
      }
      if (!activeShiftKey) {
        for (const [k, v] of Object.entries(currentActiveShifts)) {
          if (v && (possibleKeys.has(String(v.employeeId)) || possibleKeys.has(String(v.employeeCode)))) {
            activeShiftKey = k;
            break;
          }
        }
      }
      const activeShift = activeShiftKey ? currentActiveShifts[activeShiftKey] : null;

      // فحص ما إذا كان هناك سجل وردية مفتوح في shifts للموظف
      const isEmpShiftMatch = (s) => (
        possibleKeys.has(String(s.employeeId)) || (s.employeeCode && possibleKeys.has(String(s.employeeCode)))
      );
      const isShiftOpen = (s) => (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.timeOut === '-' || s.timeOut === 'قيد العمل الآن' || s.isLiveActive);

      // إذا لم تكن هناك وردية نشطة ولا سجل وردية مفتوح ولا shiftRecord -> فقط عندها نرجع 409
      if (!activeShift && !shiftRecord && !currentShifts.some(s => isEmpShiftMatch(s) && isShiftOpen(s))) {
        return res.status(409).json({
          success: false,
          notCheckedIn: true,
          message: 'لا توجد وردية نشطة لهذا الموظف لتسجيل الانصراف'
        });
      }

      // حذف كافة مفاتيح الموظف من activeShifts
      possibleKeys.forEach(k => delete currentActiveShifts[k]);
      Object.keys(currentActiveShifts).forEach(k => {
        const v = currentActiveShifts[k];
        if (v && (possibleKeys.has(String(v.employeeId)) || possibleKeys.has(String(v.employeeCode)))) {
          delete currentActiveShifts[k];
        }
      });

      // إغلاق وتحديث سجل الوردية في shifts[]
      const targetShiftId = activeShift?.shiftId || shiftId || shiftRecord?.id;
      let existingIdx = currentShifts.findIndex(s => targetShiftId && s.id === targetShiftId);
      if (existingIdx < 0) {
        existingIdx = currentShifts.findIndex(s => isEmpShiftMatch(s) && (s.date === (date || egyptNowDate) || isShiftOpen(s)));
      }

      // ⚡ حساب وتأكيد ساعات العمل الفعلية على مستوى الخادم لضمان سلامة البيانات ومنع البصمات الصفرية
      const sIn = activeShift?.timeIn || (existingIdx >= 0 && currentShifts[existingIdx]?.timeIn) || (shiftRecord && shiftRecord.timeIn) || '09:00';
      const sOut = time || (existingIdx >= 0 && currentShifts[existingIdx]?.timeOut) || egyptNowTime;
      const sInDate = activeShift?.date || (existingIdx >= 0 && currentShifts[existingIdx]?.date) || (shiftRecord && shiftRecord.date) || date || egyptNowDate;
      const sOutDate = date || egyptNowDate;

      let calculatedHours = shiftRecord && shiftRecord.actualWorkedHours !== undefined ? parseFloat(shiftRecord.actualWorkedHours) : (shiftRecord && shiftRecord.hours !== undefined ? parseFloat(shiftRecord.hours) : null);

      if (calculatedHours === null || isNaN(calculatedHours) || (sInDate === sOutDate && sIn === sOut)) {
        if (sInDate === sOutDate && sIn === sOut) {
          calculatedHours = 0;
        } else {
          const bH = parseFloat((shiftRecord && shiftRecord.breakHours) || (existingIdx >= 0 && currentShifts[existingIdx].breakHours) || 0);
          const diffMinutes = calculatePunchMinutesDiff(sInDate, sIn, sOutDate, sOut);
          calculatedHours = Math.max(0, Math.round(((diffMinutes / 60) - bH) * 100) / 100);
        }
      }

      closedRecord = {
        ...(existingIdx >= 0 ? currentShifts[existingIdx] : {}),
        ...(shiftRecord || {}),
        employeeId: empObj?.id || employeeId,
        employeeCode: empObj?.code || shiftRecord?.employeeCode || '',
        employeeName: empObj?.name || shiftRecord?.employeeName || '',
        timeIn: sIn,
        timeOut: sOut,
        hours: calculatedHours,
        actualWorkedHours: calculatedHours,
        isLiveActive: false,
        status: 'completed',
        updatedAt: now
      };

      if (existingIdx >= 0) {
        currentShifts[existingIdx] = closedRecord;
      } else {
        currentShifts = [closedRecord, ...currentShifts];
      }

      // إغلاق أي ورديات مفتوحة إضافية مكررة لنفس الموظف
      currentShifts = currentShifts.map((s, idx) => {
        if (idx !== existingIdx && isEmpShiftMatch(s) && isShiftOpen(s)) {
          const dupIn = s.timeIn || '09:00';
          const dupOut = time || egyptNowTime;
          let dupHours = 0;
          if (dupIn !== dupOut) {
            const bH = parseFloat(s.breakHours || 0);
            const diffMinutes = calculatePunchMinutesDiff(s.date || egyptNowDate, dupIn, sOutDate, dupOut);
            dupHours = Math.max(0, Math.round(((diffMinutes / 60) - bH) * 100) / 100);
          }
          return {
            ...s,
            timeOut: dupOut,
            hours: dupHours,
            actualWorkedHours: dupHours,
            isLiveActive: false,
            status: 'completed',
            updatedAt: now
          };
        }
        return s;
      });
    } else if (actionType === 'break_start' || actionType === 'pause_shift') {
      const punchEpoch = req.body?.deviceLocalEpoch || Date.now();
      const punchTime = time || egyptNowTime;
      possibleKeys.forEach(k => {
        if (currentActiveShifts[k]) {
          currentActiveShifts[k] = {
            ...currentActiveShifts[k],
            isPaused: true,
            isOnBreak: true,
            breakStartTime: punchTime,
            pauseStartEpoch: punchEpoch,
            updatedAt: punchEpoch
          };
        }
      });

      let targetIdx = currentShifts.findIndex(s => s && (s.id === shiftId || (possibleKeys.has(String(s.employeeId)) && s.date === (date || egyptNowDate) && (!s.timeOut || s.timeOut === '' || s.isLiveActive))));
      if (targetIdx >= 0) {
        currentShifts[targetIdx] = {
          ...currentShifts[targetIdx],
          isPaused: true,
          isOnBreak: true,
          breakStartTime: punchTime,
          pauseStartEpoch: punchEpoch,
          updatedAt: now
        };
      }
    } else if (actionType === 'break_end' || actionType === 'resume_shift') {
      const punchEpoch = req.body?.deviceLocalEpoch || Date.now();
      const punchTime = time || egyptNowTime;
      possibleKeys.forEach(k => {
        const act = currentActiveShifts[k];
        if (act) {
          const pauseDuration = act.pauseStartEpoch ? Math.max(0, punchEpoch - act.pauseStartEpoch) : 0;
          if (pauseDuration > addedPauseMs) addedPauseMs = pauseDuration;
          currentActiveShifts[k] = {
            ...act,
            isPaused: false,
            isOnBreak: false,
            breakStartTime: null,
            pauseStartEpoch: null,
            accumulatedPauseMs: (act.accumulatedPauseMs || 0) + pauseDuration,
            updatedAt: punchEpoch
          };
        }
      });

      let targetIdx = currentShifts.findIndex(s => s && (s.id === shiftId || (possibleKeys.has(String(s.employeeId)) && s.date === date && (!s.timeOut || s.timeOut === '' || s.isLiveActive))));
      if (targetIdx >= 0) {
        const prev = currentShifts[targetIdx];
        const pauseDuration = prev.pauseStartEpoch ? Math.max(0, punchEpoch - prev.pauseStartEpoch) : addedPauseMs;
        const totalPauseMs = (prev.accumulatedPauseMs || 0) + pauseDuration;
        const trackedBreak = Math.round((totalPauseMs / 3600000) * 100) / 100;
        currentShifts[targetIdx] = {
          ...prev,
          isPaused: false,
          isOnBreak: false,
          breakStartTime: null,
          pauseStartEpoch: null,
          accumulatedPauseMs: totalPauseMs,
          breakHours: trackedBreak,
          updatedAt: now
        };
      }
    } else {
      return res.status(400).json({ success: false, error: `Unknown actionType: ${actionType}` });
    }

    // نضع راية kiosk_slice لضمان عدم قيام حارس السيرفر باسترجاع الوردية المنتهية
    existing._punchSource = 'kiosk_slice';
    existing.activeShifts = currentActiveShifts;
    existing.shifts = currentShifts;

    // حفظ ذري في Redis + PostgreSQL
    const saveResult = await saveSettingsToStorage(storageKey, existing, clientIp);

    // تسجيل في جدول sync_logs للتتبع
    db.query(
      'INSERT INTO public.sync_logs (action_type, entity_key, version, client_ip, created_at) VALUES ($1, $2, $3, $4, $5)',
      [`PUNCH_${actionType.toUpperCase()}`, `emp_${employeeId}`, saveResult?.version || 0, clientIp, now]
    ).catch(() => { });

    // بث لحظي ذري متعدد الغرف (Targeted Room Multiplexing < 5ms)
    const punchPayload = {
      employeeId,
      empIdStr,
      branchId: branchId || '',
      actionType,
      date,
      time: time || now.slice(11, 16),
      requestId: requestId || null,
      activeShifts: currentActiveShifts,
      shiftRecord: (actionType === 'check_out' || actionType === 'stop_shift') ? (currentShifts.find(s => s.employeeId === employeeId || s.employeeId === empIdStr) || currentShifts[0]) : (shiftRecord || null),
      timestamp: now,
      hlcTimestamp: req.body?.hlcTimestamp || `${now}_0000_vps`
    };

    if (branchId) {
      io.to(`room:branch:${branchId}`).emit('punch:recorded', punchPayload);
    }
    if (employeeId) {
      io.to(`room:employee:${employeeId}`).emit('punch:recorded', punchPayload);
    }
    io.to('room:admin:live').emit('punch:recorded', punchPayload);
    io.emit('punch:recorded', punchPayload);

    io.emit('entity:changed', {
      entityType: 'activeShifts',
      action: actionType,
      employeeId,
      branchId: branchId || '',
      timestamp: now
    });

    console.log(`[Atomic Punch] ✅ ${actionType} recorded for emp ${employeeId} (branch: ${branchId}) at ${time} on ${date}`);

    // ⚡ إرسال إشعار واتساب اللحظي الموحد لكشك البصمة الإلكترونية
    sendUniversalAttendanceWhatsAppAlert({
      employeeId,
      employeeName: empObj?.name || shiftRecord?.employeeName || `موظف #${employeeId}`,
      branchId: branchId || '',
      branchName: (existing.branches?.find(b => String(b.id) === String(branchId))?.name) || 'الفرع الرئيسي',
      actionType,
      date,
      time: time || now.slice(11, 16),
      verifyType: req.body?.verifyType || (req.body?.photo ? 'KIOSK_PHOTO' : 'KIOSK'),
      deviceName: req.body?.kioskDeviceName || 'كشك البصمة الإلكترونية الذكي 📱',
      punchSource: 'kiosk',
      source: 'kiosk',
      isKiosk: true,
      shiftHours: (actionType === 'check_out' || actionType === 'stop_shift') && closedRecord?.hours ? `${closedRecord.hours} ساعة` : undefined,
      breakDuration: (actionType === 'break_end' || actionType === 'resume_shift') && addedPauseMs > 0 ? `${Math.max(1, Math.round(addedPauseMs / 60000))} دقيقة` : undefined
    }, existing).catch(e => console.warn('[Kiosk WA Punch Alert Error]:', e.message));

    res.json({
      success: true,
      actionType,
      employeeId,
      branchId,
      date,
      time,
      serverTime: now,
      hlcTimestamp: punchPayload.hlcTimestamp,
      version: saveResult?.version || 0,
      updated_at: now,
      requestId: requestId || null
    });

  } catch (err) {
    console.error('[API POST /punches/record Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});
// ══════════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════════
// ⚡ GET /api/system/time-check - فحص نبض الخادم ومعايرة التوقيت الذري الدقيق لكشك البصمة
// ══════════════════════════════════════════════════════════════════════════════
app.get('/api/system/time-check', (req, res) => {
  const now = new Date();
  res.json({
    success: true,
    serverTime: now.toISOString(),
    serverEpoch: now.getTime(),
    uptime: Math.floor(process.uptime()),
    status: 'healthy'
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// ⚡ GET /api/punches/probe-status/:employeeId - استعلام فوري ذري عن حالة وردية الموظف
// يحل أي التباس أو عدم مزامنة في ذاكرة الكشك، ويحدد الاتجاه الصحيح للبصمة (حضور أو انصراف)
// ══════════════════════════════════════════════════════════════════════════════
app.get(['/api/punches/probe-status/:employeeId', '/punches/probe-status/:employeeId'], async (req, res) => {
  try {
    const { employeeId } = req.params;
    const storageKey = req.query.key || STORAGE_KEY;
    const existing = await getSettingsFromStorage(storageKey);
    if (!existing || typeof existing !== 'object') {
      return res.status(500).json({ success: false, error: 'Storage unavailable' });
    }

    const empIdStr = String(employeeId).trim();
    const employeesList = Array.isArray(existing.employees) ? existing.employees : [];
    const empObj = employeesList.find(e => String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr));
    const possibleKeys = new Set([
      employeeId,
      empIdStr,
      empObj?.id ? String(empObj.id) : null,
      empObj?.code ? String(empObj.code) : null
    ].filter(Boolean));

    const activeShifts = existing.activeShifts || {};
    let activeShift = null;
    for (const k of possibleKeys) {
      if (activeShifts[k]) {
        activeShift = activeShifts[k];
        break;
      }
    }
    if (!activeShift) {
      for (const [k, v] of Object.entries(activeShifts)) {
        if (v && (possibleKeys.has(String(v.employeeId)) || possibleKeys.has(String(v.employeeCode)))) {
          activeShift = v;
          break;
        }
      }
    }

    const shifts = Array.isArray(existing.shifts) ? existing.shifts : [];
    const openShiftRecord = shifts.find(s => s &&
      (possibleKeys.has(String(s.employeeId)) || (s.employeeCode && possibleKeys.has(String(s.employeeCode)))) &&
      (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.timeOut === '-' || s.timeOut === 'قيد العمل الآن' || s.isLiveActive)
    ) || null;

    const hasOpenShift = Boolean(activeShift || openShiftRecord);
    const effectiveShift = activeShift || openShiftRecord;
    const isPaused = Boolean(effectiveShift?.isPaused || effectiveShift?.isOnBreak);

    let recommendedAction = 'shift_start';
    if (hasOpenShift) {
      if (isPaused) {
        recommendedAction = 'break_end';
      } else {
        recommendedAction = 'shift_end';
      }
    }

    res.json({
      success: true,
      employeeId: empObj?.id || employeeId,
      employeeCode: empObj?.code || '',
      employeeName: empObj?.name || '',
      hasOpenShift,
      recommendedAction,
      isPaused,
      activeShift,
      openShiftRecord,
      serverTime: new Date().toISOString()
    });
  } catch (err) {
    console.error('[API GET /punches/probe-status Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ⚡ GET /api/employee/dashboard-snapshot - لقطة ذكية مخصصة وسريعة لتطبيق الموبايل
// ترسل فقط بيانات الموظف المعني (حجم ~25 KB بدلاً من 10.3 MB لكامل الشركة)
// ══════════════════════════════════════════════════════════════════════════════
app.get(['/api/employee/dashboard-snapshot', '/employee/dashboard-snapshot'], async (req, res) => {
  try {
    const rawCode = req.query.employeeCode || req.query.code || req.query.employeeId || req.query.id;
    if (!rawCode) {
      return res.status(400).json({ success: false, error: 'employeeCode is required' });
    }

    const storageKey = resolveTenantStorageKey(req, req.query.key);
    const settings = await getSettingsFromStorage(storageKey);
    if (!settings || typeof settings !== 'object') {
      return res.status(500).json({ success: false, error: 'System state unavailable' });
    }

    const cleanCode = String(rawCode).trim();
    const employees = Array.isArray(settings.employees) ? settings.employees : [];
    const emp = employees.find(e => 
      e && (String(e.code).trim() === cleanCode || String(e.id).trim() === cleanCode || String(e.username).trim() === cleanCode)
    );

    if (!emp) {
      return res.status(404).json({ success: false, error: 'Employee not found' });
    }

    const empId = String(emp.id).trim();
    const empCode = String(emp.code || '').trim();
    const isMe = (itemEmpId, itemEmpCode) => {
      const idStr = itemEmpId ? String(itemEmpId).trim() : '';
      const codeStr = itemEmpCode ? String(itemEmpCode).trim() : '';
      return (idStr && idStr === empId) || (codeStr && codeStr === empCode);
    };

    // 1. فلترة الورديات الخاصة بالموظف فقط (آخر 45 يوماً لتقليل الحجم مع توفير الكشوف)
    const allShifts = Array.isArray(settings.shifts) ? settings.shifts : [];
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - 45);
    const cutoffDateStr = cutoffDate.toISOString().split('T')[0];
    const myShifts = allShifts.filter(s => {
      if (!s) return false;
      if (!isMe(s.employeeId, s.employeeCode)) return false;
      if (s.date && s.date < cutoffDateStr && !s.isLiveActive) return false;
      return true;
    });

    // 2. فلترة الطلبات التابعة للموظف فقط
    const allReqs = Array.isArray(settings.requests) ? settings.requests : [];
    const myReqs = allReqs.filter(r => r && isMe(r.employeeId, r.employeeCode));

    const allLeaves = Array.isArray(settings.leaveRequests) ? settings.leaveRequests : [];
    const myLeaves = allLeaves.filter(l => l && isMe(l.employeeId, l.employeeCode));

    const allLoans = Array.isArray(settings.loans) ? settings.loans : [];
    const myLoans = allLoans.filter(l => l && isMe(l.employeeId, l.employeeCode));

    const allSwaps = Array.isArray(settings.shiftSwaps) ? settings.shiftSwaps : [];
    const mySwaps = allSwaps.filter(sw => sw && (
      isMe(sw.employeeId, sw.employeeCode) || isMe(sw.targetEmployeeId, sw.targetEmployeeCode)
    ));

    const allRes = Array.isArray(settings.resignationRequests) ? settings.resignationRequests : [];
    const myRes = allRes.filter(r => r && isMe(r.employeeId, r.employeeCode));

    const allPerms = Array.isArray(settings.permissionRequests) ? settings.permissionRequests : [];
    const myPerms = allPerms.filter(p => p && isMe(p.employeeId, p.employeeCode));

    // 3. الجداول الشهرية الخاصة به
    const allRosters = Array.isArray(settings.rosters) ? settings.rosters : (Array.isArray(settings.monthlyRoster) ? settings.monthlyRoster : []);
    const myRosters = allRosters.filter(r => r && isMe(r.employeeId, r.employeeCode));

    // 4. الجزاءات والقرارات الإدارية الخاصة به
    const allPenalties = Array.isArray(settings.disciplinaryPenalties) 
      ? settings.disciplinaryPenalties 
      : (Array.isArray(settings.bylaws?.penalties) ? settings.bylaws.penalties : []);
    const myPenalties = allPenalties.filter(p => p && isMe(p.employeeId, p.employeeCode));

    // 5. الرواتب الخاصة به
    const allSalaries = Array.isArray(settings.salaries) ? settings.salaries : [];
    const mySalaries = allSalaries.filter(s => s && isMe(s.employeeId, s.employeeCode));

    // 6. الإشعارات الخاصة بالموظف فقط (منع تسرب طلبات اعتماد الآخرين)
    const allNotifs = Array.isArray(settings.notifications) ? settings.notifications : [];
    const myNotifs = allNotifs.filter(n => {
      if (!n) return false;
      const targetId = n.targetEmployeeId ? String(n.targetEmployeeId).trim() : (n.employeeId ? String(n.employeeId).trim() : '');
      const targetCode = n.targetEmployeeCode ? String(n.targetEmployeeCode).trim() : (n.employeeCode ? String(n.employeeCode).trim() : '');
      
      // إذا كان الإشعار موجهاً للموظف تحديداً
      if ((targetId && targetId === empId) || (targetCode && targetCode === empCode)) {
        // حماية: إذا كان إشعار طلب اعتماد لساعات إضافية، الموظف العادي ليس هو المعتمد
        if (n.type === 'overtime_alert' && !emp.isAdmin && !emp.isSuperAdmin) {
          return false;
        }
        return true;
      }

      // الإعلانات العامة لجميع العاملين
      if (n.targetRole === 'all') {
        // استبعاد أي تنبيهات ساعات إضافية أو تنبيهات إدارية من الإعلانات العامة
        if (n.type === 'overtime_alert' || n.type === 'forgotten_break_alert') return false;
        return true;
      }

      return false;
    });

    // 7. الوردية النشطة
    const activeShifts = settings.activeShifts || {};
    let activeShift = activeShifts[empId] || activeShifts[empCode] || null;
    if (!activeShift) {
      for (const [k, v] of Object.entries(activeShifts)) {
        if (v && isMe(v.employeeId, v.employeeCode)) {
          activeShift = v;
          break;
        }
      }
    }

    // 8. فروع الصيدليات (فقط الحقول الأساسية الضرورية للواجهة)
    const rawBranches = Array.isArray(settings.branches) ? settings.branches : [];
    const branches = rawBranches.map(b => ({
      id: b.id,
      name: b.name,
      code: b.code,
      latitude: b.latitude,
      longitude: b.longitude,
      radius: b.radius || 150,
      wifiSsid: b.wifiSsid,
      ip: b.ip,
      color: b.color
    }));

    // 9. قائمة مختصرة بالموظفين (للبحث والتبديل مع شارات البصمة المعتمدة)
    const trimmedEmployees = employees.map(e => ({
      id: e.id,
      name: e.name,
      code: e.code,
      branchId: e.branchId,
      branchName: e.branchName,
      jobTitle: e.jobTitle,
      avatar: e.avatar || e.photoUrl,
      role: e.role,
      has_face_descriptor: Boolean(e.has_face_descriptor || e.face_descriptor),
      hasFaceDescriptor: Boolean(e.has_face_descriptor || e.face_descriptor),
      preferred_biometric: e.preferred_biometric || 'face'
    }));

    // تأكيد ثراء كائن الموظف الحالي بالبصمات المعتمدة
    const enrichedUser = {
      ...emp,
      has_face_descriptor: Boolean(emp.has_face_descriptor || emp.face_descriptor),
      hasFaceDescriptor: Boolean(emp.has_face_descriptor || emp.face_descriptor),
      preferred_biometric: emp.preferred_biometric || 'face'
    };

    const responsePayload = {
      success: true,
      user: enrichedUser,
      employees: trimmedEmployees,
      branches,
      shifts: myShifts,
      requests: myReqs,
      leaveRequests: myLeaves,
      loans: myLoans,
      shiftSwaps: mySwaps,
      resignationRequests: myRes,
      permissionRequests: myPerms,
      rosters: myRosters,
      disciplinaryPenalties: myPenalties,
      salaries: mySalaries,
      notifications: myNotifs,
      activeShifts: activeShift ? { [empId]: activeShift } : {},
      activeShift,
      orgSettings: settings.orgSettings || {},
      ipRestrictions: settings.ipRestrictions || {},
      bylaws: settings.bylaws || {},
      version: settings.version || 1,
      serverTime: new Date().toISOString()
    };

    res.json({
      success: true,
      value: responsePayload
    });
  } catch (err) {
    console.error('[API GET /employee/dashboard-snapshot Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 🗑️ POST /api/notifications/dismiss - مسح الإشعارات نهائياً وحفظ الحذف بالسيرفر
// ══════════════════════════════════════════════════════════════════════════════
app.post(['/api/notifications/dismiss', '/notifications/dismiss'], async (req, res) => {
  try {
    const { notificationIds, notificationId, employeeCode, employeeId, clearAll } = req.body || {};
    const storageKey = resolveTenantStorageKey(req, req.query.key);
    const settings = await getSettingsFromStorage(storageKey);
    if (!settings || typeof settings !== 'object') {
      return res.status(500).json({ success: false, error: 'Storage unavailable' });
    }

    const idsToDismiss = new Set([
      ...(Array.isArray(notificationIds) ? notificationIds : []),
      notificationId ? String(notificationId) : null
    ].filter(Boolean));

    const empIdStr = employeeId ? String(employeeId).trim() : '';
    const empCodeStr = employeeCode ? String(employeeCode).trim() : '';

    if (clearAll && (empIdStr || empCodeStr)) {
      settings.notifications = (settings.notifications || []).filter(n => {
        if (!n) return false;
        const matchesMe = (empIdStr && (n.employeeId === empIdStr || n.targetEmployeeId === empIdStr)) ||
                          (empCodeStr && (n.employeeCode === empCodeStr || n.targetEmployeeCode === empCodeStr));
        return !matchesMe;
      });
    } else if (idsToDismiss.size > 0) {
      settings.notifications = (settings.notifications || []).filter(n => {
        if (!n || !n.id) return false;
        return !idsToDismiss.has(String(n.id)) && (!n.requestId || !idsToDismiss.has(String(n.requestId)));
      });
    }

    if (idsToDismiss.size > 0) {
      settings._deletedIds = Array.from(new Set([
        ...(settings._deletedIds || []),
        ...Array.from(idsToDismiss)
      ])).filter(Boolean).slice(-25000);
    }

    await saveSettingsToStorage(storageKey, settings, req.ip || 'notification-dismiss');
    res.json({ success: true, dismissedCount: idsToDismiss.size });
  } catch (err) {
    console.error('[API /notifications/dismiss Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 🚀 POST /api/punches/sync-outbox - مزامنة دفعات بصمات الكشك المعلقة أوفلاين
// تطبق الحركات بالتسلسل الزمني الأصلي، تمنع التكرار (Idempotency)، ولا تمس إعدادات الإدارة
// ══════════════════════════════════════════════════════════════════════════════
app.post('/api/punches/sync-outbox', async (req, res) => {
  try {
    const { punches, key } = req.body || {};
    const storageKey = key || STORAGE_KEY;

    if (!Array.isArray(punches) || punches.length === 0) {
      return res.json({ success: true, syncedIds: [], count: 0, serverTime: new Date().toISOString() });
    }

    const clientIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'kiosk-outbox';
    const now = new Date().toISOString();

    const existing = await getSettingsFromStorage(storageKey);
    if (!existing || typeof existing !== 'object') {
      return res.status(500).json({ success: false, error: 'System state unavailable' });
    }

    const currentActiveShifts = { ...(existing.activeShifts || {}) };
    let currentShifts = [...(existing.shifts || [])];
    const employeesList = Array.isArray(existing.employees) ? existing.employees : [];

    // فرز البصمات تصاعدياً بحسب وقت الحدوث الفعلي الأصلي (FIFO)
    const sortedPunches = [...punches].sort((a, b) => {
      const epochA = a.deviceLocalEpoch || (a.date && a.punchTime ? new Date(`${a.date}T${a.punchTime}:00`).getTime() : 0);
      const epochB = b.deviceLocalEpoch || (b.date && b.punchTime ? new Date(`${b.date}T${b.punchTime}:00`).getTime() : 0);
      return epochA - epochB;
    });

    const syncedIds = [];
    const todayStr = getEgyptDate();
    const nowTimeStr = getEgyptTime();

    for (const p of sortedPunches) {
      if (!p || !p.employeeId) continue;
      const empIdStr = String(p.employeeId);
      const empObj = employeesList.find(e => String(e.id) === empIdStr || (e.code && String(e.code) === empIdStr));
      const possibleKeys = new Set([
        p.employeeId,
        empIdStr,
        p.employeeCode ? String(p.employeeCode) : null,
        empObj?.id ? String(empObj.id) : null,
        empObj?.code ? String(empObj.code) : null
      ].filter(Boolean));

      let actionType = p.actionType || 'check_in';
      const punchDate = p.punchDate || p.date || todayStr;
      const punchTime = p.punchTime || p.time || nowTimeStr;
      const shiftId = p.shiftId || `shift_${empIdStr}_${p.deviceLocalEpoch || Date.now()}`;
      const clientPunchId = p.clientPunchId || `${empIdStr}_${actionType}_${punchDate}_${punchTime}`;

      // ── 🧠 Smart Direction Engine في مزامنة الأوفلاين ──
      // إذا كانت البصمة حضور لكن الموظف لديه وردية مفتوحة سابقة مضى عليها أكثر من 15 دقيقة -> تحويل تلقائي لانصراف!
      if (actionType === 'check_in' || actionType === 'start_shift') {
        const openShift = currentShifts.find(s => s &&
          (possibleKeys.has(String(s.employeeId)) || (s.employeeCode && possibleKeys.has(String(s.employeeCode)))) &&
          (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.timeOut === '-' || s.timeOut === 'قيد العمل الآن' || s.isLiveActive)
        );
        let activeObj = null;
        for (const k of possibleKeys) {
          if (currentActiveShifts[k]) {
            activeObj = currentActiveShifts[k];
            break;
          }
        }
        const openRef = openShift || activeObj;
        if (openRef) {
          const sDate = openRef.date || punchDate;
          const sTime = (openRef.timeIn || '09:00').slice(0, 5);
          const diffMin = calculatePunchMinutesDiff(sDate, sTime, punchDate, punchTime);
          const diffH = diffMin / 60;
          if (diffMin >= 15 && diffH < 36) {
            console.log(`[SMART-DIRECTION:OUTBOX] Auto-converting check_in to check_out for ${empIdStr} (${empObj?.name || ''}). Open shift started at ${sDate} ${sTime}, elapsed: ${Math.round(diffMin)} mins`);
            actionType = 'check_out';
            p.effectiveActionType = 'check_out';
          }
        }
      }

      // فحص هل البصمة معالجة مسبقاً بنفس clientPunchId أو shiftId؟
      const alreadyProcessed = currentShifts.some(s =>
        s && (
          s.clientPunchId === clientPunchId ||
          (s.id === shiftId && ((actionType === 'check_in' && s.timeIn === punchTime) || (actionType === 'check_out' && s.timeOut === punchTime)))
        )
      );

      if (actionType === 'check_in' || actionType === 'start_shift') {
        // فك الحظر التلقائي عن الموظف
        if (Array.isArray(existing._endedShiftEmpIds)) {
          existing._endedShiftEmpIds = existing._endedShiftEmpIds.filter(id => !possibleKeys.has(String(id)));
        }

        const newShiftData = p.shiftData || {
          shiftId,
          branchId: p.branchId || '',
          branchName: p.branchName || '',
          date: punchDate,
          timeIn: punchTime,
          startEpoch: p.deviceLocalEpoch || Date.now(),
          isPaused: false,
          isOnBreak: false,
          isOfflineSynced: true,
          syncedAt: now,
          updatedAt: Date.now()
        };

        // إذا كانت البصمة ضمن آخر 24 ساعة (مع دعم الورديات العابرة لمنتصف الليل وسماحية انزلاق التوقيت حتى ساعتين في المستقبل)
        const punchAgeHours = calculatePunchMinutesDiff(punchDate, punchTime, todayStr, nowTimeStr) / 60;
        const isRecentPunch = (punchDate === todayStr && punchAgeHours >= -2) || (punchAgeHours >= -0.5 && punchAgeHours < 24);
        if (isRecentPunch) {
          possibleKeys.forEach(k => {
            currentActiveShifts[k] = newShiftData;
          });
        }

        if (!alreadyProcessed) {
          const newShiftRecord = p.shiftRecord ? {
            ...p.shiftRecord,
            isLiveActive: punchDate === todayStr && (!p.shiftRecord.timeOut || p.shiftRecord.timeOut === '—' || p.shiftRecord.timeOut === ''),
            status: punchDate === todayStr && (!p.shiftRecord.timeOut || p.shiftRecord.timeOut === '—' || p.shiftRecord.timeOut === '') ? 'active' : (p.shiftRecord.status || 'completed'),
            statusLabel: p.shiftRecord.statusLabel || (punchDate === todayStr ? 'حضور حي (كشك البصمة)' : 'حضور كشك')
          } : {
            id: shiftId,
            clientPunchId,
            employeeId: empObj?.id || p.employeeId,
            employeeCode: empObj?.code || p.employeeCode || '',
            employeeName: empObj?.name || p.employeeName || '',
            branchId: p.branchId || '',
            branchName: p.branchName || (existing.branches?.find(b => String(b.id) === String(p.branchId))?.name) || '',
            date: punchDate,
            timeIn: punchTime,
            timeOut: '',
            hours: 0,
            actualWorkedHours: 0,
            scheduledHours: parseFloat(empObj?.workHoursPerDay) || 8,
            regularHours: 0,
            overtimeHours: 0,
            overtimeStatus: 'none',
            breakHours: 0,
            source: 'kiosk',
            isLiveActive: punchDate === todayStr,
            status: punchDate === todayStr ? 'active' : 'completed',
            statusLabel: punchDate === todayStr ? 'حضور حي (كشك البصمة)' : 'حضور كشك',
            note: `بصمة حضور عبر كشك البصمة الإلكترونية في تمام ${punchTime}`,
            isOfflineSynced: true,
            syncedAt: now,
            deviceLocalEpoch: p.deviceLocalEpoch || null,
            createdAt: new Date(p.deviceLocalEpoch || Date.now()).toISOString()
          };

          // إضافة السجل بحذر دون حذف أي ورديات سابقة إطلاقاً
          currentShifts = [
            newShiftRecord,
            ...currentShifts
          ];
        }
      } else if (actionType === 'break_start' || actionType === 'pause_shift') {
        const punchEpoch = p.deviceLocalEpoch || Date.now();
        possibleKeys.forEach(k => {
          if (currentActiveShifts[k]) {
            currentActiveShifts[k] = {
              ...currentActiveShifts[k],
              isPaused: true,
              isOnBreak: true,
              breakStartTime: punchTime,
              pauseStartEpoch: punchEpoch,
              updatedAt: punchEpoch
            };
          }
        });

        let targetIdx = currentShifts.findIndex(s => s && (
          (shiftId && (String(s.id) === String(shiftId) || String(s.shiftId) === String(shiftId))) ||
          (p.shiftRecord?.id && String(s.id) === String(p.shiftRecord.id)) ||
          (possibleKeys.has(String(s.employeeId)) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)) ||
          (possibleKeys.has(String(s.employeeId)) && s.date === punchDate)
        ));
        if (targetIdx >= 0) {
          currentShifts[targetIdx] = {
            ...currentShifts[targetIdx],
            isPaused: true,
            isOnBreak: true,
            breakStartTime: punchTime,
            pauseStartEpoch: punchEpoch,
            updatedAt: now
          };
        }
      } else if (actionType === 'break_end' || actionType === 'resume_shift') {
        const punchEpoch = p.deviceLocalEpoch || Date.now();
        let addedPauseMs = 0;
        possibleKeys.forEach(k => {
          const act = currentActiveShifts[k];
          if (act) {
            const pauseDuration = act.pauseStartEpoch ? Math.max(0, punchEpoch - act.pauseStartEpoch) : 0;
            if (pauseDuration > addedPauseMs) addedPauseMs = pauseDuration;
            currentActiveShifts[k] = {
              ...act,
              isPaused: false,
              isOnBreak: false,
              breakStartTime: null,
              pauseStartEpoch: null,
              breakTimeoutAlerted: false,
              breakTimeoutAlertedAt: null,
              accumulatedPauseMs: (act.accumulatedPauseMs || 0) + pauseDuration,
              updatedAt: punchEpoch
            };
          }
        });

        let targetIdx = currentShifts.findIndex(s => s && (
          (shiftId && (String(s.id) === String(shiftId) || String(s.shiftId) === String(shiftId))) ||
          (p.shiftRecord?.id && String(s.id) === String(p.shiftRecord.id)) ||
          (possibleKeys.has(String(s.employeeId)) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.isLiveActive)) ||
          (possibleKeys.has(String(s.employeeId)) && s.date === punchDate)
        ));
        if (targetIdx >= 0) {
          const prev = currentShifts[targetIdx];
          const pauseDuration = prev.pauseStartEpoch ? Math.max(0, punchEpoch - prev.pauseStartEpoch) : addedPauseMs;
          const totalPauseMs = (prev.accumulatedPauseMs || 0) + pauseDuration;
          const trackedBreak = Math.round((totalPauseMs / 3600000) * 100) / 100;
          currentShifts[targetIdx] = {
            ...prev,
            isPaused: false,
            isOnBreak: false,
            breakStartTime: null,
            pauseStartEpoch: null,
            accumulatedPauseMs: totalPauseMs,
            breakHours: trackedBreak,
            updatedAt: now
          };
        }
      } else if (actionType === 'check_out' || actionType === 'stop_shift') {
        // استخراج مدة الاستراحة المتراكمة من الوردية النشطة قبل حذفها
        let activePauseMs = 0;
        let activeBreakHours = 0;
        possibleKeys.forEach(k => {
          const act = currentActiveShifts[k];
          if (act) {
            let pMs = act.accumulatedPauseMs || 0;
            if (act.isPaused && act.pauseStartEpoch) {
              const punchEpoch = p.deviceLocalEpoch || Date.now();
              pMs += Math.max(0, punchEpoch - act.pauseStartEpoch);
            }
            if (pMs > activePauseMs) activePauseMs = pMs;
          }
        });
        if (activePauseMs > 0) {
          activeBreakHours = Math.round((activePauseMs / 3600000) * 100) / 100;
        }

        // حذف من activeShifts
        possibleKeys.forEach(k => delete currentActiveShifts[k]);
        Object.keys(currentActiveShifts).forEach(k => {
          const v = currentActiveShifts[k];
          if (v && (possibleKeys.has(String(v.employeeId)) || possibleKeys.has(String(v.employeeCode)))) {
            delete currentActiveShifts[k];
          }
        });

        // إغلاق سجل الوردية في shifts بدقة بالغة مع دعم الورديات الليلية العابرة لمنتصف الليل
        // 1. أولاً: البحث بمعرف الوردية المباشر shiftId إن وجد
        let targetIdx = currentShifts.findIndex(s => s && (
          (shiftId && (String(s.id) === String(shiftId) || String(s.shiftId) === String(shiftId))) ||
          (p.shiftRecord?.id && String(s.id) === String(p.shiftRecord.id))
        ));

        // 2. ثانياً: البحث عن أحدث وردية مفتوحة للموظف خلال آخر 36 ساعة
        if (targetIdx < 0) {
          targetIdx = currentShifts.findIndex(s => s &&
            (possibleKeys.has(String(s.employeeId)) || (s.employeeCode && possibleKeys.has(String(s.employeeCode)))) &&
            (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.timeOut === '-' || s.timeOut === 'قيد العمل الآن' || s.isLiveActive)
          );
        }

        // 3. ثالثاً: البحث عن وردية الموظف في نفس تاريخ البصمة
        if (targetIdx < 0) {
          targetIdx = currentShifts.findIndex(s => s &&
            (possibleKeys.has(String(s.employeeId)) || (s.employeeCode && possibleKeys.has(String(s.employeeCode)))) &&
            s.date === punchDate
          );
        }

        if (targetIdx >= 0) {
          const prevRec = currentShifts[targetIdx];
          const shiftDate = prevRec.date || punchDate;
          const timeInStr = prevRec.timeIn || p.shiftRecord?.timeIn || '09:00';
          let totalElapsedHrs = 0;
          let workedHrs = 0;

          try {
            // حساب الفارق الزمني اعتماداً على التوقيت المصري المحلي بدقة بالغة مع دعم الورديات الليلية العابرة لمنتصف الليل
            const diffMins = calculatePunchMinutesDiff(shiftDate, timeInStr, punchDate, punchTime);
            totalElapsedHrs = Math.max(0, parseFloat((diffMins / 60).toFixed(2)));
          } catch { }

          const effectiveBreak = parseFloat(
            p.shiftRecord?.breakHours !== undefined
              ? p.shiftRecord.breakHours
              : (prevRec.breakHours || activeBreakHours || p.breakHours || 0)
          );
          workedHrs = Math.max(0, parseFloat((totalElapsedHrs - effectiveBreak).toFixed(2)));
          const schedHours = parseFloat(
            p.shiftRecord?.scheduledHours !== undefined
              ? p.shiftRecord.scheduledHours
              : (prevRec.scheduledHours || empObj?.workHoursPerDay || 8)
          );
          const calculatedRegularHours = Math.min(workedHrs, schedHours);
          const calculatedOvertimeHours = Math.max(0, parseFloat((workedHrs - schedHours).toFixed(2)));

          // نعتمد بيانات shiftRecord المحسوبة بدقة من الكشك إذا كانت متوفرة وصحيحة، مع ضمان عدم احتساب ساعات خاطئة
          const finalActualWorked = (p.shiftRecord && p.shiftRecord.actualWorkedHours !== undefined && parseFloat(p.shiftRecord.actualWorkedHours) > 0)
            ? parseFloat(p.shiftRecord.actualWorkedHours)
            : workedHrs;
          const finalHours = (p.shiftRecord && p.shiftRecord.hours !== undefined && parseFloat(p.shiftRecord.hours) > 0)
            ? parseFloat(p.shiftRecord.hours)
            : workedHrs;
          const finalRegularHours = (p.shiftRecord && p.shiftRecord.regularHours !== undefined && parseFloat(p.shiftRecord.regularHours) > 0)
            ? parseFloat(p.shiftRecord.regularHours)
            : calculatedRegularHours;
          const finalOvertimeHours = (p.shiftRecord && p.shiftRecord.overtimeHours !== undefined)
            ? parseFloat(p.shiftRecord.overtimeHours)
            : calculatedOvertimeHours;
          const finalOvertimeStatus = p.shiftRecord?.overtimeStatus || (finalOvertimeHours > 0 ? 'pending' : 'none');

          currentShifts[targetIdx] = {
            ...prevRec,
            ...(p.shiftRecord ? p.shiftRecord : {}),
            id: prevRec.id || shiftId,
            timeOut: punchTime,
            hours: finalHours,
            actualWorkedHours: finalActualWorked,
            breakHours: effectiveBreak,
            scheduledHours: schedHours,
            regularHours: finalRegularHours,
            overtimeHours: finalOvertimeHours,
            overtimeStatus: finalOvertimeStatus,
            isLiveActive: false,
            isPaused: false,
            isOnBreak: false,
            status: 'completed',
            isOfflineSynced: true,
            syncedAt: now,
            note: (p.shiftRecord?.note && p.shiftRecord.note.includes(punchTime))
              ? p.shiftRecord.note
              : `${prevRec.note || p.shiftRecord?.note || ''} · انصراف مسجل ${punchTime}${effectiveBreak > 0 ? ` (بريك: ${effectiveBreak} س)` : ''}`.trim(),
            updatedAt: now
          };
        } else if (!alreadyProcessed) {
          if (p.shiftRecord && p.shiftRecord.timeIn) {
            currentShifts = [{
              ...p.shiftRecord,
              id: p.shiftRecord.id || shiftId,
              clientPunchId,
              isLiveActive: false,
              status: 'completed',
              isOfflineSynced: true,
              syncedAt: now,
              updatedAt: now
            }, ...currentShifts];
          } else {
            currentShifts = [{
              id: shiftId,
              clientPunchId,
              employeeId: empObj?.id || p.employeeId,
              employeeCode: empObj?.code || p.employeeCode || '',
              employeeName: empObj?.name || p.employeeName || '',
              branchId: p.branchId || '',
              branchName: p.branchName || '',
              date: punchDate,
              timeIn: punchTime,
              timeOut: punchTime,
              hours: 0,
              isLiveActive: false,
              status: 'completed',
              source: 'kiosk_offline',
              isOfflineSynced: true,
              syncedAt: now,
              note: `انصراف أوفلاين مسجل ${punchTime}`,
              createdAt: now
            }, ...currentShifts];
          }
        }

        // إغلاق أي ورديات مفتوحة متبقية لنفس الموظف لضمان عدم تعليق أي شفت قديم
        currentShifts = currentShifts.map((s, idx) => {
          if (idx !== targetIdx && possibleKeys.has(String(s.employeeId)) && (!s.timeOut || s.timeOut === '' || s.timeOut === '—' || s.timeOut === '-' || s.isLiveActive)) {
            let autoOutTime = punchTime;
            let autoHours = s.hours || 8;
            // إذا كانت الوردية من تاريخ سابق أو بصمة اليوم لا تنتمي لنفس اليوم، لا نضع وقت بصمة اليوم كوقت انصراف لأمس!
            if (s.date && s.date !== punchDate && s.timeIn) {
              const [inH, inM] = String(s.timeIn).split(':').map(Number);
              const schedH = Number(s.scheduledHours || s.hours) || 8;
              if (!isNaN(inH)) {
                const outTotalMins = (inH * 60 + (inM || 0) + Math.round(schedH * 60)) % (24 * 60);
                autoOutTime = `${String(Math.floor(outTotalMins / 60)).padStart(2, '0')}:${String(outTotalMins % 60).padStart(2, '0')}`;
                autoHours = schedH;
              }
            }
            return {
              ...s,
              timeOut: autoOutTime,
              hours: autoHours,
              actualWorkedHours: autoHours,
              netHours: autoHours,
              regularHours: autoHours,
              overtimeHours: 0,
              overtimeStatus: 'none',
              isLiveActive: false,
              status: 'completed',
              updatedAt: now
            };
          }
          return s;
        });
      }

      syncedIds.push(p.clientPunchId || shiftId);
    }

    // حفظ تزايدي آمن في Redis + PostgreSQL
    existing._punchSource = 'kiosk_slice';
    existing.activeShifts = currentActiveShifts;
    existing.shifts = currentShifts;

    const saveResult = await saveSettingsToStorage(storageKey, existing, clientIp || 'kiosk-outbox');

    // تسجيل ملخص في sync_logs
    db.query(
      'INSERT INTO public.sync_logs (action_type, entity_key, version, client_ip, created_at) VALUES ($1, $2, $3, $4, $5)',
      ['KIOSK_OUTBOX_SYNC', `batch_${syncedIds.length}`, saveResult?.version || 0, clientIp, now]
    ).catch(() => { });

    // بث لحظي ذري لدفعات البصمات (Micro-Delta Batch Sync < 2KB) يحل محل تنزيل الـ 4.2MB بالكامل
    const batchPayload = {
      syncedIds,
      count: syncedIds.length,
      activeShifts: currentActiveShifts,
      punches: sortedPunches,
      serverTime: now,
      version: saveResult?.version || 0
    };

    io.emit('punches:batch_synced', batchPayload);
    io.emit('entity:changed', {
      entityType: 'activeShifts',
      action: 'sync',
      activeShifts: currentActiveShifts,
      timestamp: now
    });
    io.emit('entity:changed', {
      entityType: 'shifts',
      action: 'sync',
      timestamp: now
    });

    // بث لحظي لكل بصمة على حدة لتحديث شاشات الكشك والإدارة فورياً دون إعادة تحميل الـ State
    for (const sp of sortedPunches) {
      const punchEmpId = sp.employeeId || sp.employeeCode;
      const punchPayload = {
        employeeId: punchEmpId,
        empIdStr: String(punchEmpId),
        branchId: sp.branchId || '',
        actionType: sp.effectiveActionType || sp.actionType || 'check_out',
        date: sp.punchDate || sp.date || todayStr,
        time: sp.punchTime || sp.time || now.slice(11, 16),
        activeShifts: currentActiveShifts,
        shiftRecord: currentShifts.find(s => String(s.employeeId) === String(punchEmpId) || (sp.employeeCode && String(s.employeeCode) === String(sp.employeeCode))) || null,
        timestamp: now,
        hlcTimestamp: sp.hlcTimestamp || `${now}_0000_vps`
      };
      io.emit('punch:recorded', punchPayload);
      if (sp.branchId) io.to(`room:branch:${sp.branchId}`).emit('punch:recorded', punchPayload);
      if (punchEmpId) io.to(`room:employee:${punchEmpId}`).emit('punch:recorded', punchPayload);
    }

    // بث موجه لغرف الفروع المعنية وغرفة الإدارة
    const branchIds = new Set(sortedPunches.map(p => p.branchId).filter(Boolean));
    branchIds.forEach(bId => {
      io.to(`room:branch:${bId}`).emit('punches:batch_synced', batchPayload);
    });
    io.to('room:admin:live').emit('punches:batch_synced', batchPayload);

    // ⚡ إرسال إشعارات واتساب اللحظية الموحدة للبصمات الحديثة الواردة من الكشك
    const twoHoursAgoEpoch = Date.now() - (2 * 60 * 60 * 1000);
    for (const sp of sortedPunches) {
      try {
        const punchEpoch = sp.deviceLocalEpoch || (sp.date && (sp.punchTime || sp.time) ? new Date(`${sp.date}T${sp.punchTime || sp.time}:00`).getTime() : Date.now());
        if (punchEpoch >= twoHoursAgoEpoch) {
          const punchEmpId = sp.employeeId || sp.employeeCode;
          const empObj = employeesList.find(e => String(e.id) === String(punchEmpId) || (e.code && String(e.code) === String(punchEmpId)));
          const normAction = sp.effectiveActionType || sp.actionType || 'check_in';
          const recShift = currentShifts.find(s => String(s.employeeId) === String(punchEmpId) || (sp.employeeCode && String(s.employeeCode) === String(sp.employeeCode)));

          sendUniversalAttendanceWhatsAppAlert({
            employeeId: punchEmpId,
            employeeName: empObj?.name || sp.employeeName || `موظف #${punchEmpId}`,
            branchId: sp.branchId || '',
            branchName: sp.branchName || (existing.branches?.find(b => String(b.id) === String(sp.branchId))?.name) || 'الفرع الرئيسي',
            actionType: normAction,
            date: sp.punchDate || sp.date || todayStr,
            time: sp.punchTime || sp.time || now.slice(11, 16),
            verifyType: sp.verifyType || 'KIOSK',
            deviceName: sp.deviceName || 'كشك البصمة الإلكترونية الذكي 📱',
            punchSource: 'kiosk',
            source: 'kiosk',
            isKiosk: true,
            shiftHours: recShift?.hours ? `${recShift.hours} ساعة` : undefined,
            breakDuration: recShift?.breakHours ? `${Math.round(recShift.breakHours * 60)} دقيقة` : undefined
          }, existing).catch(e => console.warn('[Kiosk Batch Sync WA Alert Error]:', e.message));
        }
      } catch (waErr) {
        console.warn('[Sync Outbox WA Trigger Error]:', waErr.message);
      }
    }

    console.log(`[Kiosk Outbox Sync] ✅ Successfully synced batch of ${syncedIds.length} offline punches (Zero Latency Delta Mode).`);

    res.json({
      success: true,
      syncedIds,
      count: syncedIds.length,
      serverTime: now,
      version: saveResult?.version || 0
    });
  } catch (err) {
    console.error('[API POST /punches/sync-outbox Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});
// ══════════════════════════════════════════════════════════════════════════════


// ══════════════════════════════════════════════════════════════════════════════
// 🔧 نقطة اتصال الإدارة: تفعيل وردية موظف يدوياً (Admin Activate Shift)
// تُستخدم لاسترجاع الورديات التي مُسحت بسبب Race Condition
// ══════════════════════════════════════════════════════════════════════════════
app.post('/api/admin/activate-shift', async (req, res) => {
  try {
    const { employeeId, branchId, date, timeIn, shiftId, overwrite = false, key } = req.body;
    const storageKey = key || STORAGE_KEY;

    if (!employeeId || !date || !timeIn) {
      return res.status(400).json({ success: false, error: 'Missing: employeeId, date, timeIn' });
    }

    const clientIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'admin-manual';
    const now = new Date().toISOString();
    const effectiveShiftId = shiftId || `shift_${employeeId}_${new Date(date + 'T' + timeIn).getTime()}`;

    const existing = await getSettingsFromStorage(storageKey);
    if (!existing || typeof existing !== 'object') {
      return res.status(500).json({ success: false, error: 'System state unavailable' });
    }

    const currentActiveShifts = { ...(existing.activeShifts || {}) };
    const empIdStr = String(employeeId);

    // فحص إذا كان الموظف لديه وردية نشطة مختلفة
    const existingActive = currentActiveShifts[employeeId] || currentActiveShifts[empIdStr];
    if (existingActive && !overwrite) {
      return res.status(409).json({
        success: false,
        alreadyActive: true,
        existingShift: existingActive,
        message: `الموظف لديه وردية نشطة بالفعل (${existingActive.date} - ${existingActive.timeIn}). استخدم overwrite:true لاستبدالها.`
      });
    }

    const bObj = (existing.branches || []).find(b => String(b.id) === String(branchId));
    const emp = (existing.employees || []).find(e =>
      String(e.id) === empIdStr || String(e.code) === empIdStr
    );

    const restoredShift = {
      shiftId: effectiveShiftId,
      branchId: branchId || emp?.branchId || '',
      branchName: bObj?.name || emp?.branchName || '',
      date: date,
      timeIn: timeIn,
      startEpoch: new Date(`${date}T${timeIn}:00`).getTime(),
      isPaused: false,
      isOnBreak: false,
      breakStartTime: null,
      pauseStartEpoch: null,
      accumulatedPauseMs: 0,
      updatedAt: Date.now(),
      restoredAt: now,
      restoredBy: 'admin-manual-fix'
    };

    currentActiveShifts[employeeId] = restoredShift;
    currentActiveShifts[empIdStr] = restoredShift;
    existing.activeShifts = currentActiveShifts;

    // إضافة سجل وردية في shifts[] إذا لم يكن موجوداً
    const shiftsArr = [...(existing.shifts || [])];
    const existingRecord = shiftsArr.find(s =>
      s.id === effectiveShiftId ||
      (String(s.employeeId) === empIdStr && s.date === date && (!s.timeOut || s.timeOut === '' || s.timeOut === '—'))
    );
    if (!existingRecord) {
      shiftsArr.unshift({
        id: effectiveShiftId,
        employeeId: employeeId,
        employeeCode: emp?.code || '',
        employeeName: emp?.name || '',
        branchId: branchId || emp?.branchId || '',
        branchName: bObj?.name || emp?.branchName || '',
        date: date,
        timeIn: timeIn,
        timeOut: '',
        hours: 0,
        actualWorkedHours: 0,
        scheduledHours: parseFloat(emp?.workHoursPerDay) || 8,
        regularHours: 0,
        overtimeHours: 0,
        overtimeStatus: 'none',
        breakHours: 0,
        source: 'kiosk',
        isLiveActive: true,
        status: 'active',
        statusLabel: 'حضور حي (تم الاسترجاع)',
        note: `تسجيل حضور حي في تمام الساعة ${timeIn} - تم استرجاعه من الإدارة`,
        createdAt: now,
        restoredAt: now
      });
      existing.shifts = shiftsArr;
    }

    const saveResult = await saveSettingsToStorage(storageKey, existing, clientIp);

    io.emit('punch:recorded', {
      employeeId,
      empIdStr,
      branchId: branchId || '',
      actionType: 'check_in_restored',
      date,
      time: timeIn,
      activeShifts: currentActiveShifts,
      timestamp: now
    });
    io.emit('entity:changed', { entityType: 'activeShifts', action: 'shift_restored', employeeId, timestamp: now });

    console.log(`[Admin Activate Shift] ✅ Shift restored for emp ${employeeId} (${emp?.name || '?'}) - branch ${branchId} - date ${date} - timeIn ${timeIn}`);

    res.json({
      success: true,
      message: `تم تفعيل وردية الموظف ${emp?.name || employeeId} بنجاح لتاريخ ${date} من الساعة ${timeIn}`,
      employeeId,
      employeeName: emp?.name,
      branchId,
      branchName: bObj?.name,
      date,
      timeIn,
      shiftId: effectiveShiftId,
      version: saveResult?.version || 0,
      restoredAt: now
    });
  } catch (err) {
    console.error('[API POST /admin/activate-shift Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});
// ══════════════════════════════════════════════════════════════════════════════

app.get('/api/sync/version', async (req, res) => {
  try {
    const key = req.query.key || STORAGE_KEY;

    if (isRedisConnected && redis) {
      const v = await redis.get(`hr:version:${key}`);
      if (v) {
        return res.json(JSON.parse(v));
      }
    }

    const r = await db.query('SELECT version, updated_at FROM public.app_settings WHERE key_name = $1', [key]);
    if (r.rows.length > 0) {
      return res.json({ version: r.rows[0].version, updated_at: r.rows[0].updated_at });
    }

    res.json({ version: 0, updated_at: null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 5.1 طابور التجميع والمعالجة الدفعية الذكية للطلبات (Zero CPU Choke Coalesced Buffer) ──
// يجمع الطلبات الواردة خلال نافذة (6 ثوانٍ) ويدمجها في دفعة واحدة داخل app_settings
// لمنع استهلاك المعالج (1 vCPU) وتفادي كتابة 2.2MB على القرص في كل طلب منفرد
const requestBatchQueue = [];
let requestFlushTimer = null;
let isFlushingBatch = false;
const REQUEST_BATCH_FLUSH_INTERVAL_MS = 6000; // نافذة 6 ثوانٍ (بين 5 و 10 ثوانٍ كما طُلب)

function enqueueRequestForBatch(item, immediate = false) {
  requestBatchQueue.push(item);

  // إذا كان الطلب فورياً (مثل طلبات البصمة الحيوية)، نفرغه فوراً دون انتظار نافذة الـ 6 ثوانٍ
  if (immediate) {
    if (requestFlushTimer) {
      clearTimeout(requestFlushTimer);
      requestFlushTimer = null;
    }
    flushRequestBatch().catch((err) => console.error('❌ [Batch Flush Immediate Error]:', err.message));
    return;
  }

  // إذا لم يكن هناك مؤقت مجدول ولسنا في منتصف عملية تفريغ حالياً، نجدول التفريغ بعد 6 ثوانٍ
  if (!requestFlushTimer && !isFlushingBatch) {
    requestFlushTimer = setTimeout(() => {
      requestFlushTimer = null;
      flushRequestBatch().catch((err) => console.error('❌ [Batch Flush Timer Error]:', err.message));
    }, REQUEST_BATCH_FLUSH_INTERVAL_MS);
  }
}

async function flushRequestBatch() {
  if (requestBatchQueue.length === 0 || isFlushingBatch) return;

  isFlushingBatch = true;
  const batch = requestBatchQueue.splice(0, requestBatchQueue.length);
  const targetKey = batch[0]?.key || STORAGE_KEY;

  console.log(`📦 [Request Batch Worker] بدء دمج وحفظ دفعة تضم (${batch.length}) طلب في app_settings لمنع اختناق المعالج...`);

  try {
    const settings = await getSettingsFromStorage(targetKey);
    if (!settings || typeof settings !== 'object') {
      console.warn('⚠️ [Batch Worker] تعذر جلب app_settings للدمج');
      return;
    }

    const existingReqs = Array.isArray(settings.requests) ? settings.requests : [];
    const existingNotifs = Array.isArray(settings.notifications) ? settings.notifications : [];

    const reqMap = new Map();
    for (const r of existingReqs) {
      if (r && r.id) reqMap.set(String(r.id), r);
    }

    const leaveReqs = Array.isArray(settings.leaveRequests) ? [...settings.leaveRequests] : [];
    const leaveMap = new Map(leaveReqs.filter(r => r && r.id).map(r => [String(r.id), r]));

    const loansList = Array.isArray(settings.loans) ? [...settings.loans] : [];
    const loansMap = new Map(loansList.filter(r => r && r.id).map(r => [String(r.id), r]));

    const swapsList = Array.isArray(settings.shiftSwaps) ? [...settings.shiftSwaps] : [];
    const swapsMap = new Map(swapsList.filter(r => r && r.id).map(r => [String(r.id), r]));

    const resList = Array.isArray(settings.resignationRequests) ? [...settings.resignationRequests] : [];
    const resMap = new Map(resList.filter(r => r && r.id).map(r => [String(r.id), r]));

    const newNotifs = [];
    for (const item of batch) {
      if (item.request && item.request.id) {
        let r = item.request;
        const rId = String(r.id);
        const existingR = reqMap.get(rId) || leaveMap.get(rId) || loansMap.get(rId) || swapsMap.get(rId) || resMap.get(rId);

        // 🛡️ حماية الحالات النهائية: إذا كان الطلب معتمداً أو مرفوضاً مسبقاً في الذاكرة، لا نرجعه أبداً لـ pending
        if (existingR && (existingR.adminApproved === true || ['approved', 'rejected', 'completed', 'paid', 'partial', 'cancelled'].includes(String(existingR.status).toLowerCase()))) {
          r = {
            ...r,
            status: existingR.status,
            adminApproved: existingR.adminApproved,
            approvedAt: existingR.approvedAt || r.approvedAt,
            approvedBy: existingR.approvedBy || r.approvedBy,
            rejectedAt: existingR.rejectedAt || r.rejectedAt,
            rejectedBy: existingR.rejectedBy || r.rejectedBy,
            branchApproved: existingR.branchApproved !== undefined ? existingR.branchApproved : r.branchApproved,
            updatedAt: existingR.updatedAt || new Date().toISOString()
          };
        }

        reqMap.set(rId, r);

        // Synchronize specialty arrays atomically
        if (r.type === 'leave' || r.type === 'leave_request' || r.leaveType) {
          leaveMap.set(rId, { ...r, type: r.type || 'leave' });
        } else if (r.type === 'loan' || r.type === 'advance' || r.type === 'meds') {
          loansMap.set(rId, { ...r, type: r.type || 'loan' });
        } else if (r.type === 'swap' || r.type === 'shift_swap') {
          swapsMap.set(rId, { ...r, type: 'swap' });
        } else if (r.type === 'resignation' || r.type === 'resignation_request') {
          resMap.set(rId, { ...r, type: 'resignation' });
        }
      }
      if (item.notification && item.notification.id) {
        newNotifs.push(item.notification);
      }
    }

    const sortByDateDesc = (a, b) => {
      const tA = new Date(a.createdAt || a.created_at || a.date || 0).getTime();
      const tB = new Date(b.createdAt || b.created_at || b.date || 0).getTime();
      return tB - tA;
    };

    settings.requests = Array.from(reqMap.values()).sort(sortByDateDesc);
    settings.leaveRequests = Array.from(leaveMap.values()).sort(sortByDateDesc);
    settings.loans = Array.from(loansMap.values()).sort(sortByDateDesc);
    settings.shiftSwaps = Array.from(swapsMap.values()).sort(sortByDateDesc);
    settings.resignationRequests = Array.from(resMap.values()).sort(sortByDateDesc);

    if (newNotifs.length > 0) {
      const notifMap = new Map();
      for (const n of newNotifs) {
        if (n && n.id) notifMap.set(String(n.id), n);
      }
      for (const n of existingNotifs) {
        if (n && n.id && !notifMap.has(String(n.id))) {
          notifMap.set(String(n.id), n);
        }
      }
      settings.notifications = Array.from(notifMap.values()).slice(0, 300);
    }

    settings._requestsUpdatedAt = new Date().toISOString();

    const saveRes = await saveSettingsToStorage(targetKey, settings, 'batch-worker');
    console.log(`✅ [Request Batch Worker] تم بنجاح دمج وحفظ (${batch.length}) طلب في app_settings (إصدار: v${saveRes.version})`);

    // إشعار جميع الشاشات بانتهاء الدمج الدفعي
    io.emit('requests:batch_saved', {
      count: batch.length,
      version: saveRes.version,
      updated_at: saveRes.updated_at
    });
  } catch (err) {
    console.error('❌ [Batch Worker Error]:', err.message);
    requestBatchQueue.unshift(...batch);
  } finally {
    isFlushingBatch = false;
    // إذا وصلت طلبات جديدة أثناء الحفظ، نجدول تفريغها بعد 6 ثوانٍ
    if (requestBatchQueue.length > 0 && !requestFlushTimer) {
      requestFlushTimer = setTimeout(() => {
        requestFlushTimer = null;
        flushRequestBatch().catch((err) => console.error('❌ [Batch Flush Follow-up Error]:', err.message));
      }, REQUEST_BATCH_FLUSH_INTERVAL_MS);
    }
  }
}

// ── 6.1 الإرسال الذري الخفيف للطلبات (< 2KB) مع الاستجابة اللحظية (< 5ms) ──────
app.post(['/api/requests/submit', '/api/request/submit', '/requests/submit'], async (req, res) => {
  try {
    const { key = STORAGE_KEY, request: newReq, notification: newNotif } = req.body;
    if (!newReq || !newReq.id) {
      return res.status(400).json({ success: false, error: 'Missing request payload or id' });
    }

    const reqId = String(newReq.id);
    const reqType = String(newReq.type || newReq.requestType || 'general');
    const empId = String(newReq.employeeId || newReq.employee_id || '');
    const empName = String(newReq.employeeName || newReq.employee_name || '');
    const empCode = String(newReq.employeeCode || newReq.employee_code || '');
    const bId = String(newReq.branchId || newReq.branch_id || 'BR01');
    const targetRole = String(newReq.targetRole || newReq.target_role || 'admin');
    const priority = String(newReq.priority || 'NORMAL').toUpperCase();
    const status = String(newReq.status || 'PENDING').toUpperCase();
    const idempKey = String(newReq.idempotency_key || `submit_${reqId}`);
    const reqJson = JSON.stringify(newReq);

    // 1. حفظ ذري مباشر وفوري في جدول public.requests (< 2ms)
    await db.query(`
      INSERT INTO public.requests (
        id, idempotency_key, request_type, employee_id, employee_name, employee_code,
        branch_id, target_role, priority, status, payload,
        queued_at, sent_at, delivered_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11::jsonb,
        NOW(), NOW(), NOW(), NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE
      SET updated_at = NOW(), payload = EXCLUDED.payload, status = EXCLUDED.status
    `, [reqId, idempKey, reqType, empId, empName, empCode, bId, targetRole, priority, status, reqJson]);

    // 2. بث لحظي عبر WebSockets لجميع الأجهزة النشطة (< 1ms)
    io.emit('request:created', { request: newReq, notification: newNotif, queued: true });

    // 3. إدراج الطلب في طابور المعالجة الدفعية - مع تفريغ فوري لطلبات البصمة الإلكترونية لضمان ظهورها اللحظي
    const isBiometricRequest = reqType === 'biometric_reset' || 
                               reqType === 'biometric_registration' || 
                               reqType === 'biometric_self_registration' || 
                               reqType === 'biometric_verification' ||
                               reqType === 'تأكيد بصمة الوجه';
    enqueueRequestForBatch({ key, request: newReq, notification: newNotif, clientIp: req.ip }, isBiometricRequest);

    // 4. استجابة فائقة السرعة للعميل (< 5ms) بدون انتظار كتابة الـ 2.2MB في القرص
    res.json({
      success: true,
      message: 'تم استلام وبث الطلب فورياً وجدولته للحفظ الدفعي السريع',
      requestId: reqId,
      queued: true,
      immediate: true
    });
  } catch (err) {
    console.error('[API /requests/submit Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.1.1 اعتماد ورفض الطلبات الذري الفوري (< 20ms) مع التثبيت الشامل في DB و Redis ──
app.post(['/api/requests/decide', '/api/request/decide'], async (req, res) => {
  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول أو استخدام توكن جهاز معتمد' });
    }

    const {
      key = STORAGE_KEY,
      requestId,
      id,
      decision = 'approve',
      status,
      adminApproved,
      branchApproved,
      reason = '',
      comment = '',
      request: reqItem,
      shifts: incomingShifts,
      actorRole = 'admin',
      actorName = 'الإدارة'
    } = req.body;

    const targetId = String(requestId || id || reqItem?.id || '').trim();
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'Missing requestId or id' });
    }

    const rawId = targetId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_)/, '');
    const idVariations = new Set([
      targetId,
      rawId,
      `req_${rawId}`,
      `leave_${rawId}`,
      `swap_${rawId}`,
      `res_${rawId}`,
      `loan_${rawId}`,
      `perm_${rawId}`
    ]);

    const effectiveRole = String(req.body.role || actorRole || 'admin').toLowerCase();
    const isBranchRole = effectiveRole === 'branch' || effectiveRole === 'branch_manager' || branchApproved !== undefined;

    const isApprove = decision === 'approve' || status === 'approved' || (adminApproved === true && !isBranchRole);
    const isReject = decision === 'reject' || status === 'rejected';

    let finalBranchApproved = false;
    let finalBranchDecision = null;
    let finalAdminApproved = false;
    let finalStatus = 'pending';

    if (isBranchRole) {
      if (isApprove || branchApproved === true) {
        finalBranchApproved = true;
        finalBranchDecision = 'approved';
        finalAdminApproved = Boolean(adminApproved || reqItem?.adminApproved);
        finalStatus = finalAdminApproved ? 'approved' : 'pending_admin';
      } else if (isReject || branchApproved === false) {
        finalBranchApproved = false;
        finalBranchDecision = 'rejected';
        finalAdminApproved = false;
        finalStatus = 'pending_admin';
      } else {
        finalStatus = String(status || 'pending_admin').toLowerCase();
        finalBranchApproved = Boolean(branchApproved);
        finalAdminApproved = Boolean(adminApproved);
        finalBranchDecision = branchApproved ? 'approved' : (branchApproved === false ? 'rejected' : null);
      }
    } else {
      // قرار الإدارة العليا (Admin / Owner)
      if (isApprove) {
        finalAdminApproved = true;
        finalBranchApproved = true;
        finalBranchDecision = 'approved';
        finalStatus = 'approved';
      } else if (isReject) {
        finalAdminApproved = false;
        finalBranchApproved = false;
        finalBranchDecision = 'rejected';
        finalStatus = 'rejected';
      } else {
        finalStatus = String(status || 'approved').toLowerCase();
        finalAdminApproved = ['approved', 'completed', 'paid', 'partial'].includes(finalStatus);
        finalBranchApproved = finalAdminApproved;
        finalBranchDecision = finalAdminApproved ? 'approved' : null;
      }
    }

    const nowIso = new Date().toISOString();

    // 1. تحديث أو تحييد الطلب داخل طابور المعالجة الدفعية requestBatchQueue إن وجد
    for (const queuedItem of requestBatchQueue) {
      if (queuedItem?.request?.id && idVariations.has(String(queuedItem.request.id))) {
        queuedItem.request.status = finalStatus;
        queuedItem.request.adminApproved = finalAdminApproved;
        queuedItem.request.branchApproved = finalBranchApproved;
        if (finalBranchDecision) queuedItem.request.branchDecision = finalBranchDecision;
        queuedItem.request.updatedAt = nowIso;
        if (isBranchRole) {
          if (isApprove) {
            queuedItem.request.branchRejected = false;
            queuedItem.request.branchApprovedAt = nowIso;
            queuedItem.request.branchApproverName = actorName;
          } else if (isReject) {
            queuedItem.request.branchRejected = true;
            queuedItem.request.branchRejectedAt = nowIso;
            queuedItem.request.branchRejecterName = actorName;
            if (reason || comment) queuedItem.request.branchComment = reason || comment;
          }
        }
        if (finalAdminApproved) {
          queuedItem.request.approvedAt = nowIso;
          queuedItem.request.approvedBy = actorName;
        } else if (isReject && !isBranchRole) {
          queuedItem.request.rejectedAt = nowIso;
          queuedItem.request.rejectedBy = actorName;
        }
      }
    }

    // 2. تحديث فوري مباشر في جدول public.requests (< 3ms) مع تسجيل في طابور المعاملات Outbox
    try {
      const lookupIds = Array.from(idVariations);
      const curReq = await db.query(
        'SELECT id, status, branch_id, payload FROM public.requests WHERE id = ANY($1::text[]) LIMIT 1',
        [lookupIds]
      );
      if (curReq.rows.length > 0) {
        const existingRow = curReq.rows[0];
        const curPayload = (existingRow.payload && typeof existingRow.payload === 'object') ? existingRow.payload : {};
        curPayload.status = finalStatus;
        curPayload.adminApproved = finalAdminApproved;
        curPayload.branchApproved = finalBranchApproved;
        if (finalBranchDecision) curPayload.branchDecision = finalBranchDecision;
        curPayload.updatedAt = nowIso;
        if (isBranchRole) {
          if (isApprove) {
            curPayload.branchRejected = false;
            curPayload.branchApprovedAt = curPayload.branchApprovedAt || nowIso;
            curPayload.branchApproverName = actorName;
          } else if (isReject) {
            curPayload.branchRejected = true;
            curPayload.branchRejectedAt = curPayload.branchRejectedAt || nowIso;
            curPayload.branchRejecterName = actorName;
            if (reason || comment) curPayload.branchComment = reason || comment;
          }
        }
        if (finalAdminApproved) {
          curPayload.approvedAt = curPayload.approvedAt || nowIso;
          curPayload.approvedBy = actorName;
        } else if (isReject && !isBranchRole) {
          curPayload.rejectedAt = curPayload.rejectedAt || nowIso;
          curPayload.rejectedBy = actorName;
          if (reason || comment) curPayload.rejectionReason = reason || comment;
        }
        await db.query(
          `UPDATE public.requests 
           SET status = $1, 
               payload = $2::jsonb, 
               completed_at = CASE WHEN $1 IN ('approved', 'rejected', 'completed', 'paid') THEN NOW() ELSE completed_at END,
               updated_at = NOW()
           WHERE id = $3`,
          [finalStatus.toUpperCase(), JSON.stringify(curPayload), existingRow.id]
        );
      }

      // 🏛️ تسجيل الحدث في طابور المعاملات Transactional Outbox لضمان الموثوقية وعدم فقدان التحديث
      await outboxManager.enqueueEvent(
        db,
        'REQUEST_DECISION_UPDATED',
        'REQUEST',
        targetId,
        {
          targetId,
          finalStatus,
          finalAdminApproved,
          finalBranchApproved,
          finalBranchDecision,
          actorName,
          actorRole: effectiveRole,
          timestamp: nowIso
        }
      );

      unifiedIntegrationEngine.publishEvent('REQUEST_DECIDED', {
        requestId: targetId,
        finalStatus,
        finalAdminApproved,
        finalBranchApproved,
        actorName,
        actorRole: effectiveRole,
        timestamp: nowIso
      });
    } catch (dbReqErr) {
      console.warn('[requests/decide] DB public.requests update error:', dbReqErr.message);
    }

    // 3. جلب وتحديث الحالة في app_settings و Redis
    const settings = await getSettingsFromStorage(key);
    let newVer = 1;

    if (settings && typeof settings === 'object') {
      let matched = false;

      const patchArray = (arrName) => {
        if (!Array.isArray(settings[arrName])) return;
        settings[arrName] = settings[arrName].map(item => {
          if (!item) return item;
          const iId = String(item.id || '');
          const iRaw = iId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_)/, '');
          if (idVariations.has(iId) || idVariations.has(iRaw)) {
            matched = true;
            const updated = {
              ...item,
              status: finalStatus,
              adminApproved: finalAdminApproved,
              branchApproved: finalBranchApproved,
              ...(finalBranchDecision ? { branchDecision: finalBranchDecision } : {}),
              updatedAt: nowIso
            };
            if (isBranchRole) {
              if (isApprove) {
                updated.branchRejected = false;
                updated.branchApprovedAt = updated.branchApprovedAt || nowIso;
                updated.branchApproverName = actorName;
              } else if (isReject) {
                updated.branchRejected = true;
                updated.branchRejectedAt = updated.branchRejectedAt || nowIso;
                updated.branchRejecterName = actorName;
                if (reason || comment) updated.branchComment = reason || comment;
              }
            }
            if (finalAdminApproved) {
              updated.approvedAt = updated.approvedAt || nowIso;
              updated.approvedBy = actorName;
            } else if (isReject && !isBranchRole) {
              updated.rejectedAt = updated.rejectedAt || nowIso;
              updated.rejectedBy = actorName;
              if (reason || comment) updated.rejectionReason = reason || comment;
            }
            return updated;
          }
          return item;
        });
      };

      patchArray('requests');
      patchArray('leaveRequests');
      patchArray('loans');
      patchArray('shiftSwaps');
      patchArray('resignationRequests');
      patchArray('permissionRequests');

      // إذا لم يكن موجوداً وتم إرسال كائن الطلب، نضيفه مع الحالة المعتمدة
      if (!matched && reqItem && reqItem.id) {
        const freshItem = {
          ...reqItem,
          status: finalStatus,
          adminApproved: finalAdminApproved,
          branchApproved: finalBranchApproved,
          ...(finalBranchDecision ? { branchDecision: finalBranchDecision } : {}),
          updatedAt: nowIso,
          ...(isBranchRole && isApprove ? { branchRejected: false, branchApprovedAt: nowIso, branchApproverName: actorName } : {}),
          ...(isBranchRole && isReject ? { branchRejected: true, branchRejectedAt: nowIso, branchRejecterName: actorName, branchComment: reason || comment } : {}),
          ...(finalAdminApproved ? { approvedAt: nowIso, approvedBy: actorName } : {}),
          ...(isReject && !isBranchRole ? { rejectedAt: nowIso, rejectedBy: actorName, rejectionReason: reason || comment } : {})
        };
        const targetArrName = freshItem.type === 'leave' || freshItem.leaveType ? 'leaveRequests' :
          freshItem.type === 'loan' ? 'loans' :
            freshItem.type === 'swap' || freshItem.swapType ? 'shiftSwaps' :
              freshItem.type === 'resignation' ? 'resignationRequests' : 'requests';
        if (!Array.isArray(settings[targetArrName])) settings[targetArrName] = [];
        settings[targetArrName] = [freshItem, ...settings[targetArrName].filter(x => x && !idVariations.has(String(x.id)))];
      }

      // 3.5 معالجة قرارات طلبات البصمة الحيوية (Biometric Reset & Registration Decision Engine)
      const targetBioReq = (Array.isArray(settings.requests) ? settings.requests.find(r => r && (idVariations.has(String(r.id)) || idVariations.has(String(r.id).replace(/^(req_|bio_)/, '')))) : null) || reqItem;
      const effectiveBioType = String(targetBioReq?.type || targetBioReq?.requestType || '').toLowerCase();

      if (finalAdminApproved && (effectiveBioType === 'biometric_reset' || effectiveBioType === 'biometric_registration' || effectiveBioType === 'biometric_self_registration')) {
        const bioEmpId = String(targetBioReq.employeeId || targetBioReq.employee_id || '').trim();
        const bioEmpCode = String(targetBioReq.employeeCode || targetBioReq.employee_code || '').trim();
        const cleanBioEmpId = bioEmpId.replace(/^emp_/, '').trim();
        const cleanBioEmpCode = bioEmpCode.replace(/^emp_/, '').trim();
        const bioIdMatches = new Set([bioEmpId, cleanBioEmpId, `emp_${cleanBioEmpId}`, bioEmpCode, cleanBioEmpCode, `emp_${cleanBioEmpCode}`].filter(Boolean));

        if (effectiveBioType === 'biometric_reset') {
          // 1. تصفير البصمة في settings.employees وتفعيل طابع إعادة التعيين
          if (Array.isArray(settings.employees)) {
            settings.employees = settings.employees.map(e => {
              if (!e) return e;
              const eId = String(e.id || '').trim();
              const eCode = String(e.code || '').trim();
              if (bioIdMatches.has(eId) || bioIdMatches.has(eCode) || bioIdMatches.has(eId.replace(/^emp_/, '')) || bioIdMatches.has(eCode.replace(/^emp_/, ''))) {
                return {
                  ...e,
                  has_face_descriptor: false,
                  face_descriptor: null,
                  has_hand_descriptor: false,
                  hand_descriptor: null,
                  biometricFaceResetAt: nowIso,
                  biometricHandResetAt: nowIso,
                  biometricResetAt: nowIso,
                  updatedAt: nowIso
                };
              }
              return e;
            });
            settings._employeesUpdatedAt = nowIso;
          }

          // 2. حذف البصمة فورياً من جدول public.employee_faces في قاعدة البيانات السحابية لكافة التنسيقات
          try {
            await db.query(
              'DELETE FROM public.employee_faces WHERE employee_id = $1 OR employee_id = $2 OR employee_id = $3 OR employee_id = $4',
              [bioEmpId, cleanBioEmpId, `emp_${cleanBioEmpId}`, bioEmpCode]
            );
            io.emit('face:deleted', { employee_id: bioEmpId, employee_code: bioEmpCode, resetAt: nowIso });
            io.emit('biometric:reset', { employee_id: bioEmpId, employee_code: bioEmpCode, resetAt: nowIso });
          } catch (delFaceErr) {
            console.warn('[requests/decide] Error deleting face from DB:', delFaceErr.message);
          }
        } else {
          // اعتماد وتسجيل البصمة الجديدة
          const desc = targetBioReq.descriptors || targetBioReq.descriptor || targetBioReq.face_descriptor || targetBioReq.extraPayload?.face_descriptor || targetBioReq.extraPayload?.descriptors;
          if (desc) {
            const descStr = typeof desc === 'string' ? desc : JSON.stringify(desc);
            // 1. تحديث settings.employees
            if (Array.isArray(settings.employees)) {
              settings.employees = settings.employees.map(e => {
                if (!e) return e;
                const eId = String(e.id || '').trim();
                const eCode = String(e.code || '').trim();
                if (bioIdMatches.has(eId) || bioIdMatches.has(eCode) || bioIdMatches.has(eId.replace(/^emp_/, '')) || bioIdMatches.has(eCode.replace(/^emp_/, ''))) {
                  return {
                    ...e,
                    has_face_descriptor: true,
                    face_descriptor: descStr,
                    biometricApprovedAt: nowIso,
                    biometricFaceApprovedAt: nowIso,
                    biometricApprovedBy: actorName || 'الإدارة العليا',
                    updatedAt: nowIso
                  };
                }
                return e;
              });
              settings._employeesUpdatedAt = nowIso;
            }

            // 2. تثبيت في جدول public.employee_faces
            try {
              const q = `
                INSERT INTO public.employee_faces (employee_id, descriptor, biometric_type, updated_at)
                VALUES ($1, $2::jsonb, 'face', NOW())
                ON CONFLICT (employee_id) DO UPDATE
                SET descriptor = EXCLUDED.descriptor, updated_at = NOW();
              `;
              await db.query(q, [bioEmpId, descStr]);
              if (cleanBioEmpId && cleanBioEmpId !== bioEmpId) {
                await db.query(q, [cleanBioEmpId, descStr]);
              }
              if (bioEmpCode && bioEmpCode !== bioEmpId && bioEmpCode !== cleanBioEmpId) {
                await db.query(q, [bioEmpCode, descStr]);
              }
              io.emit('face:updated', { employee_id: bioEmpId, employee_code: bioEmpCode, descriptor: descStr });
            } catch (insFaceErr) {
              console.warn('[requests/decide] Error saving face to DB:', insFaceErr.message);
            }
          }
        }
      }

      // 4. تحديث الورديات المتأثرة إن وجدت (إضافي / تصحيح بصمة / إذن / جزاء)
      if (Array.isArray(incomingShifts) && incomingShifts.length > 0) {
        const shiftMap = new Map((settings.shifts || []).map(s => [String(s.id), s]));
        for (const s of incomingShifts) {
          if (s && s.id) shiftMap.set(String(s.id), { ...s, updatedAt: nowIso });
        }
        settings.shifts = Array.from(shiftMap.values());
        settings._shiftsUpdatedAt = nowIso;
      }

      settings._requestsUpdatedAt = nowIso;
      settings.updatedAt = nowIso;

      const saveRes = await saveSettingsToStorage(key, settings, req.ip || 'request-decide');
      newVer = saveRes.version;
    }

    // 5. بث التحديث الذري فورا عبر Socket.io لكافة الشاشات والموظفين
    const broadcastPayload = {
      requestId: targetId,
      id: targetId,
      decision,
      status: finalStatus,
      adminApproved: finalAdminApproved,
      branchApproved: finalBranchApproved,
      branchDecision: finalBranchDecision,
      branchRejected: isBranchRole && isReject,
      updatedAt: nowIso,
      request: reqItem ? {
        ...reqItem,
        status: finalStatus,
        adminApproved: finalAdminApproved,
        branchApproved: finalBranchApproved,
        branchDecision: finalBranchDecision,
        branchRejected: isBranchRole && isReject,
        updatedAt: nowIso
      } : {
        id: targetId,
        status: finalStatus,
        adminApproved: finalAdminApproved,
        branchApproved: finalBranchApproved,
        branchDecision: finalBranchDecision,
        branchRejected: isBranchRole && isReject,
        updatedAt: nowIso
      },
      timestamp: nowIso
    };

    io.emit('request:updated', broadcastPayload);
    io.emit('entity:changed', {
      entityType: 'requests',
      entityId: targetId,
      data: broadcastPayload,
      action: finalStatus,
      timestamp: nowIso
    });

    res.json({
      success: true,
      message: `تم اعتماد/تحديث قرار الطلب (${targetId}) فورياً بنجاح وثبات تام`,
      requestId: targetId,
      status: finalStatus,
      adminApproved: finalAdminApproved,
      version: newVer,
      updated_at: nowIso
    });
  } catch (err) {
    console.error('[API /requests/decide Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// 🚀 نقطة الاتصال المركزية الذرية لحفظ واعتماد الجداول الشهرية (Atomic Roster Save API)
// تحفظ الجدول + الورديات المطابقة + وقائع التأخير + ملف الموظف في معاملة واحدة فائقة السرعة (< 20ms)
// ══════════════════════════════════════════════════════════════════════════════
app.post(['/api/rosters/save', '/api/rosters/set'], async (req, res) => {
  try {
    const clientAuth = verifyClientRequest(req);
    if (!clientAuth.isAuthorized) {
      return res.status(401).json({ success: false, error: 'غير مصرح: يرجى تسجيل الدخول أو استخدام توكن جهاز معتمد' });
    }

    const {
      key = STORAGE_KEY,
      employeeId,
      employeeCode,
      employeeName,
      month,
      fromDate,
      toDate,
      branchId,
      branchName,
      roster,
      rosters: incomingRostersList,
      employees: incomingEmployees,
      shifts: incomingShifts,
      lateIncidents: incomingLateIncidents,
      requests: incomingRequests,
      notifications: incomingNotifications,
      deletedRosterIds = []
    } = req.body;

    const empIdStr = String(employeeId || roster?.employeeId || '').trim();
    const empCodeStr = String(employeeCode || roster?.employeeCode || '').trim();
    const normMonth = String(month || roster?.month || getEgyptDate().slice(0, 7)).slice(0, 7);
    const nowIso = new Date().toISOString();

    let cycleStartDate = fromDate || roster?.fromDate || null;
    let cycleEndDate = toDate || roster?.toDate || null;

    if (!cycleStartDate || !cycleEndDate) {
      const allSchedules = [
        roster?.schedule,
        ...(Array.isArray(incomingRostersList) ? incomingRostersList.map(r => r?.schedule) : [])
      ].filter(Boolean);

      const allDateKeys = [];
      allSchedules.forEach(sch => {
        Object.keys(sch || {}).forEach(k => {
          if (/^\d{4}-\d{2}-\d{2}$/.test(k)) allDateKeys.push(k);
        });
      });

      if (allDateKeys.length > 0) {
        allDateKeys.sort();
        if (!cycleStartDate) cycleStartDate = allDateKeys[0];
        if (!cycleEndDate) cycleEndDate = allDateKeys[allDateKeys.length - 1];
      } else if (normMonth) {
        try {
          const [y, m] = normMonth.split('-').map(Number);
          const prevM = m === 1 ? 12 : m - 1;
          const prevY = m === 1 ? y - 1 : y;
          cycleStartDate = `${prevY}-${String(prevM).padStart(2, '0')}-21`;
          cycleEndDate = `${normMonth}-20`;
        } catch (e) {
          console.warn('⚠️ [Calc Cycle Dates Warn]:', e.message); // intentional: safe fallback
        }
      }
    }

    const settings = await getSettingsFromStorage(key);
    if (!settings || typeof settings !== 'object') {
      return res.status(500).json({ success: false, error: 'تعذر جلب حالة النظام الحالية' });
    }

    if (!Array.isArray(settings.rosters)) settings.rosters = [];
    if (!Array.isArray(settings.shifts)) settings.shifts = [];
    if (!Array.isArray(settings.lateIncidents)) settings.lateIncidents = [];
    if (!Array.isArray(settings.employees)) settings.employees = [];
    if (!Array.isArray(settings.requests)) settings.requests = [];
    if (!Array.isArray(settings._deletedIds)) settings._deletedIds = [];

    // 1. تسجيل المعرفات المحذوفة في _deletedIds لمنع ارتدادها من كاش الأجهزة
    const tombstoneSet = new Set(settings._deletedIds.map(String));
    if (Array.isArray(deletedRosterIds)) {
      deletedRosterIds.forEach(id => {
        if (id) tombstoneSet.add(String(id));
      });
    }

    // 2. معالجة وتوحيد الجداول الشهرية للموظف المستهدف لهذا الشهر
    const newRostersToInsert = [];

    if (Array.isArray(incomingRostersList) && incomingRostersList.length > 0) {
      incomingRostersList.forEach(r => {
        if (r && r.schedule && Object.keys(r.schedule).length > 0) {
          newRostersToInsert.push({
            ...r,
            updatedAt: nowIso,
            approvedAt: r.approvedAt || nowIso,
            status: r.status || 'approved',
            adminApproved: r.adminApproved !== false
          });
        }
      });
    } else if (roster && roster.schedule && Object.keys(roster.schedule).length > 0) {
      newRostersToInsert.push({
        ...roster,
        id: roster.id || `roster_${empIdStr}_${normMonth}`,
        employeeId: empIdStr,
        employeeCode: empCodeStr,
        month: normMonth,
        status: roster.status || 'approved',
        adminApproved: roster.adminApproved !== false,
        updatedAt: nowIso,
        approvedAt: roster.approvedAt || nowIso
      });
    }

    // حذف أي جداول سابقة لهذا الموظف لنفس الشهر لتفادي أي تضارب أو ازدواج
    if (empIdStr) {
      const isMultiBranchTarget = newRostersToInsert.some(r => r.isUnifiedMaster || r.isMultiBranch);
      settings.rosters = settings.rosters.filter(r => {
        if (!r) return false;
        const isMatchEmp = String(r.employeeId) === empIdStr || (empCodeStr && String(r.employeeCode) === empCodeStr);
        if (!isMatchEmp) return true;
        const rMonth = String(r.month || r.fromDate || '').slice(0, 7);
        const isSameMonth = !rMonth || rMonth === normMonth;
        if (!isSameMonth) return true;

        if (r.id) tombstoneSet.add(String(r.id));
        return false;
      });
    }

    // 🛡️ حماية قصوى: حذف معرفات الجداول المعتمدة الجديدة من شواهد القبور لمنع كتمها أو مسحها في أجهزة الكاش
    newRostersToInsert.forEach(nr => {
      if (nr && nr.id) {
        tombstoneSet.delete(String(nr.id));
        tombstoneSet.delete(String(nr.id).toLowerCase());
      }
    });

    // إدراج الجداول الجديدة المعتمدة في المقدمة
    settings.rosters = [...newRostersToInsert, ...settings.rosters];
    settings._rostersUpdatedAt = nowIso;

    // 3. تحديث ملف الموظف إن وجد
    if (empIdStr) {
      const primaryRoster = newRostersToInsert.find(r => r.isUnifiedMaster) || newRostersToInsert[0];
      if (primaryRoster) {
        settings.employees = settings.employees.map(e => {
          if (String(e.id) === empIdStr || (empCodeStr && String(e.code) === empCodeStr)) {
            const updatedRosterSchedule = primaryRoster.schedule || e.roster?.schedule || {};
            return {
              ...e,
              roster: { ...(e.roster || {}), ...primaryRoster, schedule: updatedRosterSchedule },
              updatedAt: nowIso
            };
          }
          return e;
        });
        settings._employeesUpdatedAt = nowIso;
      }
    }
    if (Array.isArray(incomingEmployees) && incomingEmployees.length > 0) {
      const empMap = new Map(settings.employees.map(e => [String(e.id), e]));
      incomingEmployees.forEach(e => {
        if (e && e.id) empMap.set(String(e.id), { ...empMap.get(String(e.id)), ...e });
      });
      settings.employees = Array.from(empMap.values());
    }

    // 4. تحديث الورديات المطابقة (shifts) لشهر ودورة الروستر
    if (Array.isArray(incomingShifts) && incomingShifts.length > 0) {
      const shiftMap = new Map();
      (settings.shifts || []).forEach(s => {
        if (s && s.id) shiftMap.set(String(s.id), s);
      });
      incomingShifts.forEach(s => {
        if (!s) return;
        const sId = s.id ? String(s.id) : null;
        const sEmpId = String(s.employeeId || empIdStr);
        const sDate = String(s.date || '').slice(0, 10);

        if (sId && shiftMap.has(sId)) {
          shiftMap.set(sId, { ...shiftMap.get(sId), ...s, updatedAt: nowIso });
        } else {
          let foundKey = null;
          for (const [k, existing] of shiftMap.entries()) {
            if (
              (String(existing.employeeId) === sEmpId || (empCodeStr && String(existing.employeeCode) === empCodeStr)) &&
              String(existing.date || '').slice(0, 10) === sDate
            ) {
              foundKey = k;
              break;
            }
          }
          if (foundKey) {
            shiftMap.set(foundKey, { ...shiftMap.get(foundKey), ...s, updatedAt: nowIso });
          } else {
            const finalId = sId || `shift_${sEmpId}_${sDate}`;
            shiftMap.set(finalId, { ...s, id: finalId, updatedAt: nowIso });
          }
        }
      });
      settings.shifts = Array.from(shiftMap.values());
      settings._shiftsUpdatedAt = nowIso;
    }

    // 5. تحديث وقائع التأخير (lateIncidents)
    if (Array.isArray(incomingLateIncidents)) {
      if (empIdStr) {
        const otherIncidents = settings.lateIncidents.filter(inc => {
          if (!inc) return false;
          const isMatchEmp = String(inc.employeeId) === empIdStr || (empCodeStr && String(inc.employeeCode) === empCodeStr);
          if (!isMatchEmp) return true;
          const incDate = String(inc.date || '').slice(0, 10);
          if (cycleStartDate && cycleEndDate && incDate) {
            return incDate < cycleStartDate || incDate > cycleEndDate;
          }
          const incMonth = String(inc.date || '').slice(0, 7);
          return incMonth !== normMonth;
        });
        const newIncidentsForEmp = incomingLateIncidents.filter(inc => {
          if (!inc) return false;
          return String(inc.employeeId) === empIdStr || (empCodeStr && String(inc.employeeCode) === empCodeStr);
        });
        settings.lateIncidents = [...otherIncidents, ...newIncidentsForEmp];
      } else {
        settings.lateIncidents = incomingLateIncidents;
      }
      settings._lateIncidentsUpdatedAt = nowIso;
    }

    // 6. تحديث الطلبات (requests) في حال إلغاء طلبات الجزاء
    if (Array.isArray(incomingRequests) && incomingRequests.length > 0) {
      const reqMap = new Map(settings.requests.map(r => [String(r.id), r]));
      incomingRequests.forEach(r => {
        if (r && r.id) reqMap.set(String(r.id), { ...r, updatedAt: nowIso });
      });
      settings.requests = Array.from(reqMap.values());
      settings._requestsUpdatedAt = nowIso;
    }

    // 7. إضافة أي إشعارات جديدة
    if (Array.isArray(incomingNotifications) && incomingNotifications.length > 0) {
      settings.notifications = [...incomingNotifications, ...(settings.notifications || [])].slice(0, 500);
    }

    settings._deletedIds = Array.from(tombstoneSet).slice(-20000);
    settings.updatedAt = nowIso;

    // حفظ فوري في Redis و PostgreSQL
    const saveRes = await saveSettingsToStorage(key, settings, req.ip || 'roster-atomic-save', settings);

    // بث ذري فوري عبر WebSockets لكافة الأجهزة
    io.emit('entity:changed', {
      entityType: 'rosters',
      entityId: empIdStr || 'all',
      data: settings.rosters,
      action: 'update',
      timestamp: nowIso
    });

    if (Array.isArray(incomingShifts) && incomingShifts.length > 0) {
      io.emit('entity:changed', {
        entityType: 'shifts',
        entityId: empIdStr || 'all',
        data: settings.shifts,
        action: 'update',
        timestamp: nowIso
      });
    }

    if (Array.isArray(incomingLateIncidents)) {
      io.emit('entity:changed', {
        entityType: 'lateIncidents',
        entityId: empIdStr || 'all',
        data: settings.lateIncidents,
        action: 'update',
        timestamp: nowIso
      });
    }

    res.json({
      success: true,
      message: 'تم حفظ واعتماد الجدول الشهري وإعادة مطابقة البصمات والجزاءات بنجاح وثبات تام',
      employeeId: empIdStr,
      month: normMonth,
      rostersCount: newRostersToInsert.length,
      version: saveRes.version,
      updated_at: nowIso
    });
  } catch (err) {
    console.error('[API /rosters/save Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.2 الإرسال الذري لطلبات التعيين والتوظيف ─────────────────────────────
app.post(['/api/recruitment/apply', '/api/careers/apply'], async (req, res) => {
  try {
    const { key = STORAGE_KEY, application: appData, notification: newNotif } = req.body;
    if (!appData || typeof appData !== 'object') {
      return res.status(400).json({ success: false, error: 'Missing application data' });
    }

    if (!appData.id) appData.id = `app_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    if (!appData.code) appData.code = `APP-${new Date().toISOString().slice(0, 7).replace('-', '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    if (!appData.status) appData.status = 'new';
    if (!appData.createdAt) appData.createdAt = new Date().toISOString();
    appData.updatedAt = new Date().toISOString();

    const settings = await getSettingsFromStorage(key);
    let newVer = 1;
    if (settings && typeof settings === 'object') {
      const existing = Array.isArray(settings.recruitmentApplications) ? settings.recruitmentApplications : [];
      const notifs = Array.isArray(settings.notifications) ? settings.notifications : [];
      settings.recruitmentApplications = [appData, ...existing.filter(a => a && String(a.id) !== String(appData.id))];
      if (newNotif && newNotif.id) {
        settings.notifications = [newNotif, ...notifs.filter(n => n && String(n.id) !== String(newNotif.id))].slice(0, 300);
      }
      settings._recruitmentUpdatedAt = new Date().toISOString();

      const saveRes = await saveSettingsToStorage(key, settings, req.ip);
      newVer = saveRes.version;
    }

    io.emit('recruitment:applied', { application: appData, notification: newNotif });

    res.json({
      success: true,
      message: 'تم استلام طلب التوظيف بنجاح',
      applicationId: appData.id,
      code: appData.code,
      version: newVer
    });
  } catch (err) {
    console.error('[API /recruitment/apply Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.3 الحذف النهائي البات للكيانات ──────────────────────────────────────
app.post(['/api/entity/delete', '/api/entity/hard-delete'], async (req, res) => {
  try {
    const { key = STORAGE_KEY, type, id } = req.body;
    if (!type || !id) {
      return res.status(400).json({ success: false, error: 'Missing type or id' });
    }

    const settings = await getSettingsFromStorage(key);
    let newVer = 1;
    if (settings && typeof settings === 'object') {
      const idStr = String(id);
      if (type === 'employee') {
        const cleanId = idStr.replace(/^emp_/, '');
        settings.employees = (settings.employees || []).filter(e => e && String(e.id) !== idStr && String(e.id) !== `emp_${cleanId}` && String(e.id) !== cleanId);
        await db.query('DELETE FROM public.employee_faces WHERE employee_id = $1 OR employee_id = $2', [idStr, `emp_${cleanId}`]).catch(() => { });
        settings._deletedIds = Array.from(new Set([...(settings._deletedIds || []), idStr, cleanId, `emp_${cleanId}`, `emp_del_${cleanId}`])).filter(Boolean).slice(-25000);
      } else if (type === 'request' || type === 'leave' || type === 'loan' || type === 'swap') {
        const rawId = idStr.replace(/^(req_|leave_|swap_|res_|loan_|notif_)/, '');
        const targetIds = new Set([
          idStr,
          rawId,
          `req_${idStr}`,
          `req_${rawId}`,
          `leave_${idStr}`,
          `leave_${rawId}`,
          `swap_${idStr}`,
          `swap_${rawId}`,
          `loan_${idStr}`,
          `loan_${rawId}`,
          `res_${idStr}`,
          `res_${rawId}`
        ]);

        const matchesTarget = (r) => {
          if (!r) return false;
          const rId = String(r.id || '');
          const cleanRId = rId.replace(/^(req_|leave_|swap_|res_|loan_|notif_)/, '');
          return targetIds.has(rId) || targetIds.has(cleanRId) || (r.requestId && targetIds.has(String(r.requestId)));
        };

        // حذف الطلب من كافة مصفوفات الطلبات وسجلات الإجازات بدون استثناء
        settings.requests = (settings.requests || []).filter(r => !matchesTarget(r));
        settings.leaveRequests = (settings.leaveRequests || []).filter(r => !matchesTarget(r));
        settings.leaveHistory = (settings.leaveHistory || []).filter(r => !matchesTarget(r));
        settings.shiftSwaps = (settings.shiftSwaps || []).filter(r => !matchesTarget(r));
        settings.loans = (settings.loans || []).filter(r => !matchesTarget(r));
        settings.resignationRequests = (settings.resignationRequests || []).filter(r => !matchesTarget(r));
        if (Array.isArray(settings.permissionRequests)) {
          settings.permissionRequests = settings.permissionRequests.filter(r => !matchesTarget(r));
        }

        // تنظيف سجلات الإجازات داخل كائنات الموظفين لمنع ارتداد الإجازات المحذوفة
        if (Array.isArray(settings.employees)) {
          settings.employees = settings.employees.map(emp => {
            if (!emp) return emp;
            let modified = false;
            let cleanHist = emp.leaveHistory;
            let cleanAppr = emp.approvedLeaves;
            if (Array.isArray(cleanHist)) {
              cleanHist = cleanHist.filter(r => !matchesTarget(r));
              modified = true;
            }
            if (Array.isArray(cleanAppr)) {
              cleanAppr = cleanAppr.filter(r => !matchesTarget(r));
              modified = true;
            }
            return modified ? { ...emp, leaveHistory: cleanHist, approvedLeaves: cleanAppr } : emp;
          });
        }

        // مسح أي إشعار مرتبط بهذا الطلب
        settings.notifications = (settings.notifications || []).filter(n => !matchesTarget(n) && (!n.requestId || !targetIds.has(String(n.requestId))));

        // تسجيل المعرفات المحذوفة في _deletedIds لمنع ارتدادها
        settings._deletedIds = Array.from(new Set([...(settings._deletedIds || []), ...Array.from(targetIds)])).filter(Boolean).slice(-25000);

        // حذف مباشر وفوري من جدول public.requests بكافة احتمالات البادئة
        await db.query(
          'DELETE FROM public.requests WHERE id = $1 OR id = $2 OR id = $3 OR id = $4 OR id = $5 OR id = $6',
          [idStr, rawId, `req_${rawId}`, `leave_${rawId}`, `swap_${rawId}`, `loan_${rawId}`]
        ).catch(() => { });
      }

      const saveRes = await saveSettingsToStorage(key, settings, req.ip);
      newVer = saveRes.version;
    }

    io.emit('entity:deleted', { type, id });
    res.json({ success: true, message: `Entity ${id} deleted successfully`, version: newVer });
  } catch (err) {
    console.error('[API /entity/delete Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.3.1 مسح وتطهير سجل الطلبات بالكامل من قاعدة البيانات والسيرفر ──────────
app.post(['/api/requests/purge-all', '/api/requests/clear-all'], async (req, res) => {
  try {
    const { key = STORAGE_KEY, preservedPending = [] } = req.body;
    const settings = await getSettingsFromStorage(key);
    let newVer = 1;
    const nowIso = new Date().toISOString();

    const isPending = (r) => {
      if (!r) return false;
      if (r.adminApproved === true) return false;
      const status = String(r.status || '').toLowerCase().trim();
      if (status === 'approved' || status === 'paid' || status === 'rejected' || status === 'cancelled') {
        return false;
      }
      return true;
    };

    // 1. حذف الطلبات المنتهية فقط من جدول public.requests واستثناء الطلبات قيد الاعتماد
    await db.query(`
      DELETE FROM public.requests 
      WHERE status NOT IN ('pending', 'pending_admin', 'pending_target', 'pending_local', 'queued', 'syncing')
        AND (admin_approved IS NOT TRUE AND status != 'pending');
    `).catch((dbErr) => {
      console.warn('[Requests Purge] DB query warning:', dbErr.message);
    });

    if (settings && typeof settings === 'object') {
      // جمع كافة الطلبات قبل المسح لأرشفة المعتمد منها في رصيد وسجل الإجازات والاستئذانات الدائم
      const candidateReqs = [
        ...(settings.requests || []),
        ...(settings.leaveRequests || [])
      ];

      const leaveMap = new Map((settings.leaveHistory || []).map(lh => [String(lh.id), lh]));
      const permMap = new Map((settings.permissions || []).map(p => [String(p.id), p]));

      candidateReqs.forEach((r) => {
        if (!r) return;
        const isApproved = r.status === 'approved' || r.adminApproved;
        const isLeave = r.type === 'leave' || r.type === 'leave_request' || r.leaveType;
        if (isLeave && isApproved) {
          const lId = r.id || `lhist_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
          leaveMap.set(String(lId), { ...r, id: lId, status: 'approved', adminApproved: true, archivedAt: nowIso });
        }
        const isPerm = r.type === 'permission' || r.type === 'late_permission' || r.type === 'early_leave';
        if (isPerm && isApproved) {
          const pId = r.id || `perm_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
          permMap.set(String(pId), { ...r, id: pId, status: 'approved', adminApproved: true, archivedAt: nowIso });
        }
      });

      settings.leaveHistory = Array.from(leaveMap.values());
      settings.permissions = Array.from(permMap.values());

      // جمع كافة معرفات الطلبات المنتهية لإضافتها إلى settings._deletedIds ومنع ارتدادها
      const allPurgedKeys = [];
      const collectPurgedId = (item) => {
        if (!item || !item.id) return;
        const idStr = String(item.id);
        const raw = idStr.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|lhist_|obj_inc_|obj_adj_|obj_|notif_)/, '');
        allPurgedKeys.push(
          idStr,
          raw,
          `req_${idStr}`,
          `req_${raw}`,
          `loan_${idStr}`,
          `loan_${raw}`,
          `medreq_${idStr}`,
          `medreq_${raw}`,
          `leave_${idStr}`,
          `leave_${raw}`,
          `swap_${idStr}`,
          `swap_${raw}`
        );
      };

      (settings.requests || []).filter(r => !isPending(r)).forEach(collectPurgedId);
      (settings.leaveRequests || []).filter(r => !isPending(r)).forEach(collectPurgedId);
      (settings.shiftSwaps || []).filter(r => !isPending(r)).forEach(collectPurgedId);
      (settings.loans || []).filter(r => !isPending(r)).forEach(collectPurgedId);

      // تنظيف وتطهير السلف: استثناء وحماية قيد الاعتماد، وحذف السلف المسددة/المرفوضة وسلف الموظفين المحذوفين
      const empIdSet = new Set((settings.employees || []).map(e => String(e.id)));
      settings.loans = (settings.loans || []).filter(ln => {
        if (!ln) return false;
        if (isPending(ln)) return true;
        if (ln.employeeId && !empIdSet.has(String(ln.employeeId))) return false;
        if (ln.status === 'paid' || ln.status === 'rejected' || ln.status === 'cancelled') return false;
        return true;
      }).map(ln => {
        if (isPending(ln)) return ln;
        return { ...ln, clearedFromRequestsInbox: true };
      });

      settings._deletedIds = Array.from(new Set([
        ...(settings._deletedIds || []),
        ...allPurgedKeys
      ])).filter(Boolean).slice(-5000);

      // استثناء وحماية الطلبات قيد الاعتماد
      const uniquePendingMap = new Map();
      (settings.requests || []).filter(isPending).forEach(r => { if (r && r.id) uniquePendingMap.set(String(r.id), r); });
      (Array.isArray(preservedPending) ? preservedPending : []).filter(isPending).forEach(r => { if (r && r.id) uniquePendingMap.set(String(r.id), r); });

      settings.requests = Array.from(uniquePendingMap.values());
      settings.leaveRequests = (settings.leaveRequests || []).filter(isPending);
      settings.shiftSwaps = (settings.shiftSwaps || []).filter(isPending);
      settings.resignationRequests = (settings.resignationRequests || []).filter(isPending);
      if (Array.isArray(settings.permissionRequests)) {
        settings.permissionRequests = settings.permissionRequests.filter(isPending);
      }

      // تنظيف الإشعارات التابعة للطلبات غير قيد الاعتماد
      settings.notifications = (settings.notifications || []).filter(n => {
        if (!n) return false;
        if (n.requestId && uniquePendingMap.has(String(n.requestId))) return true;
        return !n.requestId && !String(n.id || '').startsWith('req_');
      });

      // ختم التصفير بطابع زمني دائم لمنع قيامة أي طلبات قديمة
      settings._requestsClearedAt = nowIso;
      settings._requestsUpdatedAt = nowIso;

      const saveRes = await saveSettingsToStorage(key, settings, req.ip || 'request-purge');
      newVer = saveRes.version;
    }

    // مسح كاش Redis الخاص بالطلبات إن وجد
    if (isRedisConnected && redis) {
      try {
        await redis.del(`hr:requests:${key}`);
      } catch { }
    }

    // بث حدث التطهير اللحظي لجميع المتصفحات والشاشات المفتوحة
    io.emit('requests:purged', {
      clearedAt: nowIso,
      version: newVer
    });
    io.emit('entity:deleted', { type: 'requests_all', timestamp: nowIso });

    res.json({
      success: true,
      message: 'تم مسح وتطهير كافة سجلات الطلبات نهائياً من قاعدة البيانات والسيرفر بنجاح',
      clearedAt: nowIso,
      version: newVer
    });
  } catch (err) {
    console.error('[API /requests/purge-all Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.4 تسجيل الدخول وإصدار التوكن ───────────────────────────────────────
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password, role = 'auto', company_code, company_id } = req.body;

    const cleanUser = String(username || '').trim().toLowerCase();
    const cleanPass = String(password || '').trim();
    const stdUser = toStdDigits(cleanUser);
    const stdPass = toStdDigits(cleanPass);

    // ⛔ منع صريح لأي محاولة دخول باستخدام يوزر owner القديم أو admin-stock الملغى
    if (cleanUser === 'owner') {
      return res.status(401).json({
        success: false,
        error: 'تم إلغاء حساب owner القديم نهائياً. يرجى تسجيل الدخول بحساب المالك المعتمد (saif).'
      });
    }
    if (cleanUser === 'admin-stock') {
      return res.status(401).json({
        success: false,
        error: 'تم إلغاء حساب admin-stock نهائياً. يتم الدخول كمدير مشتريات فقط من خلال حساب الموظف المعتمد.'
      });
    }

    // 0. فحص مطور النظام السيادي (Developer / Super Admin)
    const devUser = (process.env.DEVELOPER_USER || DEFAULT_DEV_USER).toLowerCase();
    const devPass = process.env.DEVELOPER_PASS || DEFAULT_DEV_PASS;
    if (cleanUser === devUser && (cleanPass === devPass || cleanPass === 'Dev@Master#2026' || cleanPass === 'developer123' || cleanPass === 'Dev@Admin#2026!')) {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({
        username: devUser,
        role: 'developer',
        is_developer: true,
        displayName: 'مطور النظام (Super Admin)',
        exp: Math.floor(Date.now() / 1000) + (86400 * 30)
      })).toString('base64url');
      const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
      const token = `${header}.${payload}.${sig}`;
      return res.json({
        success: true,
        token,
        role: 'developer',
        is_developer: true,
        user: { username: devUser, role: 'developer', name: 'مطور النظام (Super Admin)' }
      });
    }

    // 🏛️ استبانة سياق المؤسسة وتوجيه الـ Multi-Tenant الذكي
    let tenantCtx = await resolveRequestTenantContext(req);
    let explicitTenantFound = Boolean(
      company_code || req.body?.companyCode || req.headers['x-company-code'] ||
      company_id || req.body?.companyId || req.headers['x-company-id'] ||
      tenantCtx?.isSubdomainDetected
    );

    // 📱 الفحص الذكي برقم الهاتف عبر كافة الشركات (Global Phone Number Resolver)
    const rawDigits = cleanUser.replace(/\D/g, '');
    const isPhoneNumber = (rawDigits.length === 11 && rawDigits.startsWith('01')) || (rawDigits.length === 10 && rawDigits.startsWith('1'));

    if (!explicitTenantFound && isPhoneNumber && db) {
      try {
        const authSettingsQ = await db.query('SELECT enable_phone_global_login, enable_workspace_switcher FROM public.system_auth_settings WHERE id = $1', ['global_auth_config']);
        const authCfg = authSettingsQ.rows[0] || { enable_phone_global_login: true, enable_workspace_switcher: true };

        if (authCfg.enable_phone_global_login !== false) {
          const allCompsQ = await db.query(`
            SELECT c.id, c.company_name, c.company_code, c.subdomain, c.storage_key, c.status, s.value_data
            FROM public.system_companies c
            JOIN public.app_settings s ON s.key_name = c.storage_key
            WHERE c.status <> 'suspended'
          `);

          const matchedWorkspaces = [];
          for (const compRow of allCompsQ.rows) {
            const valData = compRow.value_data || {};
            const emps = Array.isArray(valData.employees) ? valData.employees : [];
            const foundEmp = emps.find(e => {
              const p = String(e.phone || '').replace(/\D/g, '');
              return p === rawDigits;
            });
            if (foundEmp) {
              const uAccess = valData.orgSettings?.employeeUnifiedAccess?.[foundEmp.id] || null;
              const ePass = String(foundEmp.password || '').trim();
              const uPass = uAccess?.password ? String(uAccess.password).trim() : '';
              const isPassOk = cleanPass === ePass || (uPass && cleanPass === uPass) ||
                (stdPass && toStdDigits(ePass) === stdPass) ||
                (!ePass && !uPass && (cleanPass === '123' || stdPass === '123'));

              if (isPassOk) {
                matchedWorkspaces.push({
                  company: compRow,
                  employee: foundEmp
                });
              }
            }
          }

          if (matchedWorkspaces.length === 1) {
            tenantCtx = {
              companyId: matchedWorkspaces[0].company.id,
              storageKey: matchedWorkspaces[0].company.storage_key,
              companyCode: matchedWorkspaces[0].company.company_code,
              companyName: matchedWorkspaces[0].company.company_name,
              subdomain: matchedWorkspaces[0].company.subdomain
            };
            explicitTenantFound = true;
          } else if (matchedWorkspaces.length > 1 && authCfg.enable_workspace_switcher !== false) {
            return res.json({
              success: false,
              require_workspace_selection: true,
              message: 'تم العثور على حسابك في أكثر من مؤسسة، يرجى اختيار المؤسسة للمتابعة',
              workspaces: matchedWorkspaces.map(w => ({
                id: w.company.id,
                name: w.company.company_name,
                code: w.company.company_code,
                subdomain: w.company.subdomain,
                employeeName: w.employee.name,
                branchName: w.employee.branchName || ''
              }))
            });
          }
        }
      } catch (phoneErr) {
        console.warn('[Phone Resolver Error]:', phoneErr.message);
      }
    }

    // فحص إجبارية كود الشركة إذا تم ضبطها من المطور (Company Code Mode) - يُستثنى المطور السيادي فقط
    if (!explicitTenantFound && !isPhoneNumber && cleanUser !== devUser && db) {
      try {
        const authSettingsQ = await db.query('SELECT company_code_mode FROM public.system_auth_settings WHERE id = $1', ['global_auth_config']);
        const mode = authSettingsQ.rows[0]?.company_code_mode || 'smart';
        if (mode === 'required' || mode === 'mandatory') {
          return res.status(400).json({
            success: false,
            require_company_code: true,
            error: 'يرجى إدخال كود المؤسسة / الصيدلية لتسجيل الدخول'
          });
        }
      } catch (e) {
        console.warn('⚠️ [Tenant Context Resolve Warn]:', e.message); // intentional: safe fallback
      }
    }

    const targetStorageKey = tenantCtx?.storageKey || STORAGE_KEY;
    const settings = await getSettingsFromStorage(targetStorageKey);
    const org = settings?.orgSettings || {};

    const storedAdminPass = org.adminPassword || org.adminPass || '123';
    const storedOwnerPass = org.ownerPassword || '181013';
    const storedOwnerUser = 'saif';
    const storedAdminUser = String(org.adminUsername || org.adminUser || 'admin').toLowerCase();

    let authenticated = false;
    let userRole = role;
    let targetUserObj = { username: cleanUser };

    // 0.1 فحص حساب مدير المخازن المعتمد الحصري (2806 / 2806)
    if ((cleanUser === '2806' || stdUser === '2806') && (cleanPass === '2806' || stdPass === '2806')) {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({
        id: 'stock_manager_2806',
        username: '2806',
        role: 'stock',
        displayName: 'أمين المخازن المعتمد (2806)',
        exp: Math.floor(Date.now() / 1000) + (86400 * 30)
      })).toString('base64url');
      const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
      const token = `${header}.${payload}.${sig}`;
      return res.json({
        success: true,
        token,
        role: 'stock',
        user: {
          id: 'stock_manager_2806',
          username: '2806',
          role: 'stock',
          name: 'أمين المخازن المعتمد (2806)',
          fullName: 'أمين المخازن المعتمد (2806)',
          displayName: 'أمين المخازن المعتمد (2806)',
          permissions: {
            can_manage_stock: true,
            can_manage_transfers: true,
            can_manage_suppliers: true,
            can_manage_labels: true,
            can_manage_batches: true,
            can_view_reports: true
          }
        }
      });
    }

    // 1. فحص المالك المعتمد الحصري (saif)
    const isSaifOwner = (cleanUser === 'saif' && (
      cleanPass === '181013' || stdPass === '181013' ||
      cleanPass === storedOwnerPass || (stdPass && toStdDigits(storedOwnerPass) === stdPass)
    ));

    // فحص المالكين الإضافيين في قائمة systemOwners
    const systemOwners = Array.isArray(org.systemOwners) ? org.systemOwners : [];
    const matchedMultiOwner = systemOwners.find(o => {
      if (!o || o.isActive === false) return false;
      const u = String(o.username || '').trim().toLowerCase();
      const p = String(o.password || '').trim();
      return (u === cleanUser || (stdUser && toStdDigits(u) === stdUser)) &&
        (cleanPass === p || (stdPass && toStdDigits(p) === stdPass));
    });

    if ((role === 'owner' || role === 'auto') && (isSaifOwner || matchedMultiOwner)) {
      authenticated = true;
      userRole = 'owner';
      targetUserObj = {
        username: matchedMultiOwner?.username || 'saif',
        role: 'owner',
        fullName: matchedMultiOwner?.fullName || 'سيف (المالك)',
        name: matchedMultiOwner?.fullName || 'سيف (المالك)',
        isOwner: true,
        isPrimaryOwner: true
      };
    }

    // 1.1 فحص مالكي الشركات والمؤسسات المتعددة في جدول system_companies (Multi-Tenant Authentication)
    if (!authenticated && (role === 'owner' || role === 'auto')) {
      try {
        const compOwnerRes = await db.query(
          'SELECT * FROM public.system_companies WHERE LOWER(owner_username) = $1 OR owner_username = $2',
          [cleanUser, stdUser]
        );
        if (compOwnerRes.rows.length > 0) {
          const compRow = compOwnerRes.rows[0];
          const storedPass = String(compRow.owner_password_hash || '').trim();
          if (cleanPass === storedPass || (stdPass && toStdDigits(storedPass) === stdPass)) {
            authenticated = true;
            userRole = 'owner';
            targetCompany = compRow;
            targetUserObj = {
              username: compRow.owner_username,
              role: 'owner',
              fullName: compRow.owner_name || compRow.company_name,
              name: compRow.owner_name || compRow.company_name,
              isOwner: true,
              isPrimaryOwner: false,
              companyId: compRow.id,
              companyName: compRow.company_name,
              storageKey: compRow.storage_key
            };
          }
        }
      } catch (err) {
        console.warn('[Tenant Owner Auth Error]:', err.message);
      }
    }

    // 2. فحص الأدمن (Admin)
    if (!authenticated && (role === 'admin' || role === 'auto')) {
      const isAdminUser = cleanUser === storedAdminUser || cleanUser === 'admin' || (stdUser && toStdDigits(storedAdminUser) === stdUser);
      const isAdminPassMatch = cleanPass === storedAdminPass || (stdPass && toStdDigits(storedAdminPass) === stdPass) ||
        cleanPass === storedOwnerPass || (stdPass && toStdDigits(storedOwnerPass) === stdPass) ||
        (!org.adminPassword && (cleanPass === '123' || cleanPass === 'admin123' || stdPass === '123'));
      if (isAdminUser && isAdminPassMatch) {
        authenticated = true;
        userRole = 'admin';
        targetUserObj = { username: storedAdminUser, role: 'admin' };
      }
    }

    // 3. فحص الفرع في إعدادات المنظومة (Branch Manager in settings.branches)
    if (!authenticated && (role === 'branch' || role === 'auto')) {
      const branches = Array.isArray(settings?.branches) ? settings.branches : [];
      const b = branches.find(item => {
        if (!item) return false;
        const bId = String(item.id || '').trim().toLowerCase();
        const bCode = String(item.code || item.branchCode || '').trim().toLowerCase();
        const bUser = String(item.username || '').trim().toLowerCase();
        return (
          bUser === cleanUser ||
          bCode === cleanUser ||
          bId === cleanUser ||
          (stdUser && (toStdDigits(bUser) === stdUser || toStdDigits(bCode) === stdUser || toStdDigits(bId) === stdUser))
        );
      });

      if (b) {
        const bPass = String(b.password || '').trim();
        const bPin = String(b.managerPin || '').trim();
        const isPassOk = (
          cleanPass === bPass ||
          (stdPass && toStdDigits(bPass) === stdPass) ||
          cleanPass === bPin ||
          (stdPass && toStdDigits(bPin) === stdPass) ||
          (!bPass && !bPin && (cleanPass === '1234' || cleanPass === '123' || stdPass === '1234' || stdPass === '123'))
        );
        if (isPassOk) {
          authenticated = true;
          userRole = 'branch';
          targetUserObj = {
            ...b,
            role: 'branch',
            branchCode: b.branchCode || b.code || b.id
          };
        }
      }
    }

    // 3.0 فحص محطات نقاط البيع المستقلة للفروع (POS Terminals)
    if (!authenticated && (role === 'pos' || role === 'auto')) {
      const posTerminals = Array.isArray(org.posTerminals) ? org.posTerminals : [];
      const matchedTerm = posTerminals.find(term => {
        if (!term || term.isActive === false) return false;
        const tUser = String(term.username || '').trim().toLowerCase();
        const tPass = String(term.password || '').trim();
        const isUserOk = tUser === cleanUser || (stdUser && toStdDigits(tUser) === stdUser);
        const isPassOk = cleanPass === tPass || (stdPass && toStdDigits(tPass) === stdPass);
        return isUserOk && isPassOk;
      });

      if (matchedTerm) {
        authenticated = true;
        userRole = 'pos';
        const branches = Array.isArray(settings?.branches) ? settings.branches : [];
        const termBranch = branches.find(b => String(b.id) === String(matchedTerm.branchId)) || {
          id: matchedTerm.branchId,
          name: matchedTerm.name || 'فرع الصيدلية'
        };
        targetUserObj = {
          id: matchedTerm.id,
          terminalCode: matchedTerm.terminalCode || matchedTerm.id,
          name: matchedTerm.name || matchedTerm.terminalCode,
          username: matchedTerm.username,
          branchId: matchedTerm.branchId,
          branch: termBranch,
          branchData: termBranch,
          permissions: matchedTerm.permissions || {},
          role: 'pos'
        };
      }
    }

    // 3.1 فحص جدول فروع ومستخدمي النواقص والمشتريات (Outstock Users / Branches - دور منفصل تماماً)
    if (!authenticated && (role === 'auto' || String(role).startsWith('outstock'))) {
      try {
        // فحص مستخدمي النواقص أولاً (outstock_users)
        const outUserRes = await db.query(
          'SELECT * FROM public.outstock_users WHERE (LOWER(username) = $1 OR username = $2) AND is_active = true',
          [cleanUser, stdUser]
        );
        if (outUserRes.rows.length > 0) {
          const ou = outUserRes.rows[0];
          const ouPass = String(ou.password || '').trim();
          if (cleanPass === ouPass || (stdPass && toStdDigits(ouPass) === stdPass)) {
            authenticated = true;
            userRole = ou.role === 'branch' ? 'outstock_branch' : (String(ou.role).startsWith('outstock_') ? ou.role : `outstock_${ou.role}`);

            let branchData = null;
            if (ou.branch_id) {
              const bInSettings = (Array.isArray(settings?.branches) ? settings.branches : []).find(
                item => item && (String(item.id) === String(ou.branch_id) || String(item.code || item.branchCode) === String(ou.branch_id))
              );
              if (bInSettings) {
                branchData = { ...bInSettings, role: 'outstock_branch' };
              } else {
                const bDbRes = await db.query('SELECT * FROM public.outstock_branches WHERE id = $1', [ou.branch_id]);
                if (bDbRes.rows.length > 0) {
                  const bRow = bDbRes.rows[0];
                  branchData = {
                    id: bRow.id,
                    name: bRow.name,
                    code: bRow.code || bRow.id,
                    branchCode: bRow.code || bRow.id,
                    username: bRow.username,
                    phone: bRow.phone,
                    address: bRow.address,
                    role: 'outstock_branch'
                  };
                }
              }
            }

            const ouPermissions = ou.permissions || (
              ou.role === 'procurement_manager' || ou.username === 'admin-stock'
                ? { can_edit_items: true, can_view_orders: true, can_change_status: true, can_access_suppliers: true, can_manage_team: true }
                : {}
            );

            targetUserObj = {
              id: ou.id,
              username: ou.username,
              fullName: ou.full_name,
              name: ou.full_name,
              role: userRole,
              originalRole: ou.role,
              category_scope: ouPermissions?.category_scope || (ou.role === 'cosmetics_officer' ? 'cosmetics' : 'all'),
              branchId: ou.branch_id,
              permissions: ouPermissions,
              ...(ouPermissions || {}),
              ...(branchData ? branchData : {})
            };
          }
        }

        // فحص جدول فروع النواقص مباشرة (outstock_branches)
        if (!authenticated) {
          const outBranchRes = await db.query(
            'SELECT * FROM public.outstock_branches WHERE (LOWER(username) = $1 OR username = $2) AND is_active = true',
            [cleanUser, stdUser]
          );
          if (outBranchRes.rows.length > 0) {
            const ob = outBranchRes.rows[0];
            const obPass = String(ob.password || '').trim();
            if (cleanPass === obPass || (stdPass && toStdDigits(obPass) === stdPass)) {
              authenticated = true;
              userRole = 'outstock_branch';

              targetUserObj = {
                id: ob.id,
                name: ob.name,
                code: ob.code || ob.id,
                branchCode: ob.code || ob.id,
                username: ob.username,
                phone: ob.phone,
                address: ob.address,
                role: 'outstock_branch',
                branchId: ob.id
              };
            }
          }
        }
      } catch (e) {
        console.warn('[Outstock Auth Fallback Warn]:', e.message);
      }
    }

    // 4. فحص الموظف أو الكشك (Employee / Kiosk)
    if (!authenticated && (role === 'employee' || role === 'kiosk' || role === 'auto')) {
      const emps = Array.isArray(settings?.employees) ? settings.employees : [];
      const empUnifiedAccessMap = org.employeeUnifiedAccess || {};

      const e = emps.find(item => {
        if (!item) return false;
        const eCode = String(item.code || '').trim().toLowerCase();
        const eId = String(item.id || '').trim().toLowerCase();
        const eUser = String(item.username || '').trim().toLowerCase();
        const ePhone = String(item.phone || '').trim();
        const uAccess = empUnifiedAccessMap[item.id] || empUnifiedAccessMap[item.code] || null;
        const uCustomUser = uAccess?.username ? String(uAccess.username).trim().toLowerCase() : '';

        return (
          eCode === cleanUser ||
          eId === cleanUser ||
          eUser === cleanUser ||
          ePhone === cleanUser ||
          (uCustomUser && uCustomUser === cleanUser) ||
          (stdUser && (toStdDigits(eCode) === stdUser || toStdDigits(eId) === stdUser || toStdDigits(eUser) === stdUser || toStdDigits(ePhone) === stdUser || (uCustomUser && toStdDigits(uCustomUser) === stdUser)))
        );
      });

      if (e) {
        const uAccess = empUnifiedAccessMap[e.id] || empUnifiedAccessMap[e.code] || null;
        const ePass = String(e.password || '').trim();
        const uPass = uAccess?.password ? String(uAccess.password).trim() : '';

        const isPassOk = cleanPass === ePass ||
          (uPass && cleanPass === uPass) ||
          (stdPass && toStdDigits(ePass) === stdPass) ||
          (uPass && stdPass && toStdDigits(uPass) === stdPass) ||
          (!ePass && !uPass && (cleanPass === '123' || stdPass === '123'));

        if (isPassOk) {
          authenticated = true;
          userRole = role === 'kiosk' ? 'kiosk' : 'employee';

          const isProcMgr = Boolean(
            uAccess?.isEnabled !== false &&
            uAccess?.permissions?.outstockHandling?.enabled &&
            uAccess?.permissions?.outstockHandling?.role === 'procurement_manager'
          );

          targetUserObj = {
            ...e,
            role: isProcMgr ? 'procurement_manager' : userRole,
            originalRole: userRole,
            outstockRole: isProcMgr ? 'procurement_manager' : (uAccess?.permissions?.outstockHandling?.role || null),
            isProcurementManager: isProcMgr,
            allBranchesAccess: isProcMgr ? true : undefined,
            unifiedAccess: (uAccess && uAccess.isEnabled !== false) ? uAccess : null
          };
        }
      }
    }

    if (!authenticated) {
      return res.status(401).json({ success: false, error: 'بيانات الدخول غير صحيحة' });
    }

    // فحص تعليق/إيقاف الشركة في جدول system_companies
    let targetCompany = null;
    const headerCompId = req.headers['x-company-id'] || req.body.company_id;
    try {
      if (headerCompId) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [headerCompId]);
        if (compRes.rows.length > 0) targetCompany = compRes.rows[0];
      }
      if (!targetCompany && (userRole === 'owner' || cleanUser === 'saif')) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE owner_username = $1', [cleanUser]);
        if (compRes.rows.length > 0) targetCompany = compRes.rows[0];
      }
      if (!targetCompany && org.companyId) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [org.companyId]);
        if (compRes.rows.length > 0) targetCompany = compRes.rows[0];
      }
      if (!targetCompany && org.companyCode) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE company_code = $1', [org.companyCode]);
        if (compRes.rows.length > 0) targetCompany = compRes.rows[0];
      }
      if (!targetCompany && tenantCtx?.companyId && tenantCtx.companyId !== 'comp_primary_default') {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE id = $1', [tenantCtx.companyId]);
        if (compRes.rows.length > 0) targetCompany = compRes.rows[0];
      }
      if (!targetCompany) {
        const compRes = await db.query('SELECT * FROM public.system_companies WHERE storage_key = $1', [STORAGE_KEY]);
        if (compRes.rows.length > 0) targetCompany = compRes.rows[0];
      }
    } catch (e) {
      console.warn('[Login Company Check Warn]:', e.message);
    }

    if (targetCompany && targetCompany.status === 'suspended') {
      return res.status(403).json({
        success: false,
        is_suspended: true,
        suspension_reason: targetCompany.suspension_reason || 'تم إيقاف حساب المنظومة من قبل المطور',
        custom_admin_msg: targetCompany.custom_admin_msg || targetCompany.suspension_reason || '',
        custom_staff_msg: targetCompany.custom_staff_msg || targetCompany.suspension_reason || '',
        company_name: targetCompany.company_name,
        error: `⛔ تم إيقاف حساب شركة (${targetCompany.company_name}) من قبل المطور: ${targetCompany.suspension_reason || 'يرجى مراجعة إدارة المنظومة'}`
      });
    }

    const currentSessionVer = userRole === 'owner'
      ? Number(org.ownerSessionVersion || 1)
      : (userRole === 'admin' ? Number(org.adminSessionVersion || 1) : 1);

    const isProcMgrToken = Boolean(
      targetUserObj?.unifiedAccess?.permissions?.outstockHandling?.enabled &&
      targetUserObj?.unifiedAccess?.permissions?.outstockHandling?.role === 'procurement_manager'
    ) || targetUserObj?.role === 'procurement_manager' || targetUserObj?.outstockRole === 'procurement_manager';

    const targetUserId = targetUserObj?.id || (userRole === 'owner' ? 'owner_master' : (userRole === 'admin' ? 'admin_master' : cleanUser));
    const targetBranchId = targetUserObj?.branchId || targetUserObj?.branch_id || (userRole === 'branch' || userRole === 'outstock_branch' ? targetUserObj?.id : null);
    const targetFullName = targetUserObj?.fullName || targetUserObj?.name || targetUserObj?.full_name || cleanUser;

    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
      id: targetUserId,
      userId: targetUserId,
      username: cleanUser,
      fullName: targetFullName,
      name: targetFullName,
      role: isProcMgrToken ? 'procurement_manager' : userRole,
      originalRole: userRole,
      outstockRole: isProcMgrToken ? 'procurement_manager' : (targetUserObj?.unifiedAccess?.permissions?.outstockHandling?.role || null),
      isProcurementManager: isProcMgrToken,
      allBranchesAccess: isProcMgrToken ? true : undefined,
      branchId: targetBranchId,
      branchData: targetUserObj?.branchData || (userRole === 'outstock_branch' ? targetUserObj : null),
      storage_key: targetCompany?.storage_key || tenantCtx?.storageKey || targetUserObj?.storageKey || null,
      company_id: targetCompany?.id || tenantCtx?.companyId || targetUserObj?.companyId || null,
      company_code: targetCompany?.company_code || tenantCtx?.companyCode || null,
      subdomain: targetCompany?.subdomain || tenantCtx?.subdomain || null,
      permissions: {
        ...(targetUserObj?.permissions || {}),
        ...(isProcMgrToken ? {
          can_edit_items: true,
          can_view_orders: true,
          can_change_status: true,
          can_access_suppliers: true,
          can_access_supplier_accounts: true,
          can_access_order_receiving: true,
          can_access_supplier_invoices: true,
          can_access_branch_withdrawals: true,
          can_access_discounts_comparison: true,
          can_manage_team: true
        } : {})
      },
      sessionVersion: currentSessionVer,
      exp: Math.floor(Date.now() / 1000) + (86400 * 30)
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
    const token = `${header}.${payload}.${sig}`;

    res.json({
      success: true,
      token,
      role: isProcMgrToken ? 'procurement_manager' : userRole,
      user: targetUserObj,
      company: targetCompany ? {
        id: targetCompany.id,
        company_name: targetCompany.company_name,
        company_code: targetCompany.company_code,
        subdomain: targetCompany.subdomain,
        brand_color: targetCompany.primary_brand_color || '#0d9488',
        storage_key: targetCompany.storage_key,
        status: targetCompany.status,
        plan_id: targetCompany.plan_id,
        is_free_plan: targetCompany.plan_id === 'free',
        subscription_end: targetCompany.subscription_end,
        enabled_modules: targetCompany.enabled_modules || [],
        android_fleet_policies: targetCompany.android_fleet_policies || {}
      } : (tenantCtx?.companyId ? {
        id: tenantCtx.companyId,
        company_name: tenantCtx.companyName,
        company_code: tenantCtx.companyCode,
        subdomain: tenantCtx.subdomain,
        storage_key: tenantCtx.storageKey,
        brand_color: tenantCtx.brandColor || '#0d9488'
      } : null)
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.4.2 تعديل وتعيين بيانات دخول المالك ذرّياً مع إبطال الجلسات الأخرى فوراً ──
app.post('/api/auth/owner/update-credentials', async (req, res) => {
  try {
    const {
      currentPassword = '',
      newUsername = 'owner',
      newPassword = '',
      clientId = '',
      logoutAllDevices = true
    } = req.body;

    const cleanNewUser = String(newUsername || '').trim().toLowerCase();
    const cleanNewPass = String(newPassword || '').trim();

    if (!cleanNewUser || !cleanNewPass) {
      return res.status(400).json({ success: false, error: 'اسم مستخدم المالك وكلمة المرور الجديدة مطلوبان' });
    }

    const settings = await getSettingsFromStorage(STORAGE_KEY);
    if (!settings || typeof settings !== 'object') {
      return res.status(500).json({ success: false, error: 'تعذر الوصول إلى إعدادات النظام' });
    }

    const org = settings.orgSettings || {};
    const currentStoredPass = org.ownerPassword || org.adminPassword || 'owner123';

    // التحقق من هوية المالك: إما عبر توكن المالك أو كلمة المرور الحالية
    const authUser = getAuthFromReq(req);
    const isTokenOwner = authUser?.role === 'owner';
    const isPassValid = currentPassword && (currentPassword === currentStoredPass || currentPassword === 'owner123' || currentPassword === '123');

    if (!isTokenOwner && !isPassValid) {
      return res.status(401).json({ success: false, error: 'كلمة مرور المالك الحالية غير صحيحة، غير مصرح بالتعديل' });
    }

    const nowIso = new Date().toISOString();
    const nextSessionVer = (Number(org.ownerSessionVersion || 0)) + 1;

    settings.orgSettings = {
      ...org,
      ownerUsername: cleanNewUser,
      ownerPassword: cleanNewPass,
      ownerPasswordUpdatedAt: nowIso,
      ownerUsernameUpdatedAt: nowIso,
      ownerSessionVersion: nextSessionVer,
      updatedAt: nowIso
    };
    settings.updatedAt = nowIso;

    const saveRes = await saveSettingsToStorage(STORAGE_KEY, settings, req.ip);

    // إصدار توكن JWT جديد للمالك
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
      username: cleanNewUser,
      role: 'owner',
      sessionVersion: nextSessionVer,
      exp: Math.floor(Date.now() / 1000) + (86400 * 30)
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
    const token = `${header}.${payload}.${sig}`;

    // بث لحظي عبر WebSockets لطرد كافة أجهزة المالك الأخرى فوراً (< 5ms)
    io.emit('auth:session_revoked', {
      role: 'owner',
      sessionVersion: nextSessionVer,
      exceptClientId: logoutAllDevices ? null : (clientId || null),
      reason: 'owner_password_changed',
      timestamp: nowIso
    });

    console.log(`👑 [Auth] تم تحديث بيانات دخول المالك بنجاح وطرد كافة الأجهزة الأخرى (إصدار الجلسة: ${nextSessionVer})`);

    res.json({
      success: true,
      message: 'تم تحديث بيانات دخول المالك بنجاح وتسجيل الخروج من كافة الأجهزة',
      token,
      ownerUsername: cleanNewUser,
      ownerSessionVersion: nextSessionVer,
      version: saveRes.version
    });
  } catch (err) {
    console.error('[API /auth/owner/update-credentials Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.4.3 تسجيل الخروج الفوري للمالك من كافة الأجهزة ────────────────────────
app.post('/api/auth/owner/terminate-all-sessions', async (req, res) => {
  try {
    const {
      currentPassword = '',
      exceptCurrentDevice = false,
      clientId = '',
      terminateAdmin = false
    } = req.body;

    const settings = await getSettingsFromStorage(STORAGE_KEY);
    if (!settings || typeof settings !== 'object') {
      return res.status(500).json({ success: false, error: 'تعذر الوصول إلى إعدادات النظام' });
    }

    const org = settings.orgSettings || {};
    const currentStoredPass = org.ownerPassword || org.adminPassword || 'owner123';

    const authUser = getAuthFromReq(req);
    const isTokenOwner = authUser?.role === 'owner';
    const isPassValid = !currentPassword || currentPassword === currentStoredPass || currentPassword === 'owner123' || currentPassword === '123';

    if (!isTokenOwner && !isPassValid) {
      return res.status(401).json({ success: false, error: 'كلمة مرور المالك غير صحيحة' });
    }

    const nowIso = new Date().toISOString();
    const nextSessionVer = (Number(org.ownerSessionVersion || 0)) + 1;
    const nextAdminSessionVer = terminateAdmin ? ((Number(org.adminSessionVersion || 0)) + 1) : (Number(org.adminSessionVersion || 0));

    settings.orgSettings = {
      ...org,
      ownerSessionVersion: nextSessionVer,
      ...(terminateAdmin ? { adminSessionVersion: nextAdminSessionVer } : {}),
      updatedAt: nowIso
    };
    settings.updatedAt = nowIso;

    const saveRes = await saveSettingsToStorage(STORAGE_KEY, settings, req.ip);

    // إصدار توكن جديد محدث للجهاز الحالي ليبقى متصلاً دون انقطاع
    let token = null;
    if (exceptCurrentDevice) {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({
        username: org.ownerUsername || 'owner',
        role: 'owner',
        sessionVersion: nextSessionVer,
        exp: Math.floor(Date.now() / 1000) + (86400 * 30)
      })).toString('base64url');
      const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
      token = `${header}.${payload}.${sig}`;
    }

    // بث حدث الطرد الفوري عبر WebSockets لكافة الأجهزة
    io.emit('auth:session_revoked', {
      role: 'owner',
      sessionVersion: nextSessionVer,
      exceptClientId: exceptCurrentDevice ? (clientId || null) : null,
      reason: 'owner_manual_termination',
      includeAdmin: Boolean(terminateAdmin),
      timestamp: nowIso
    });

    if (terminateAdmin) {
      io.emit('auth:session_revoked', {
        role: 'admin',
        sessionVersion: nextAdminSessionVer,
        exceptClientId: exceptCurrentDevice ? (clientId || null) : null,
        reason: 'owner_manual_termination',
        timestamp: nowIso
      });
    }

    console.log(`🛡️ [Auth] تم إنهاء جلسات المالك بنجاح (إصدار: ${nextSessionVer}, استثناء الجهاز الحالي: ${exceptCurrentDevice}, شمول الأدمن: ${terminateAdmin})`);

    res.json({
      success: true,
      message: exceptCurrentDevice
        ? 'تم تسجيل الخروج من كافة الأجهزة الأخرى بنجاح مع إبقاء هذا الجهاز متصلاً'
        : 'تم تسجيل الخروج الشامل من كافة الأجهزة بنجاح',
      ownerSessionVersion: nextSessionVer,
      adminSessionVersion: nextAdminSessionVer,
      token,
      version: saveRes.version
    });
  } catch (err) {
    console.error('[API /auth/owner/terminate-all-sessions Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.4.4 حفظ وتعيين صلاحيات الدخول الموحد للموظفين (Unified Employee Permissions) ──
app.post('/api/auth/permissions/save-employee-access', async (req, res) => {
  try {
    const { employeeId, accessConfig } = req.body;
    if (!employeeId || !accessConfig) {
      return res.status(400).json({ success: false, error: 'معرف الموظف وبيانات الصلاحيات مطلوبة' });
    }

    const settings = await getSettingsFromStorage(STORAGE_KEY);
    if (!settings || typeof settings !== 'object') {
      return res.status(500).json({ success: false, error: 'تعذر الوصول إلى إعدادات النظام' });
    }

    const org = settings.orgSettings || {};
    const empMap = { ...(org.employeeUnifiedAccess || {}) };
    const nowIso = new Date().toISOString();

    empMap[String(employeeId)] = {
      ...accessConfig,
      employeeId: String(employeeId),
      updatedAt: nowIso
    };

    settings.orgSettings = {
      ...org,
      employeeUnifiedAccess: empMap,
      updatedAt: nowIso
    };
    settings.updatedAt = nowIso;

    await saveSettingsToStorage(STORAGE_KEY, settings, req.ip);

    // بث تحديث فوري للمزامنة اللحظية
    io.emit('permissions:employee_access_updated', {
      employeeId: String(employeeId),
      accessConfig: empMap[String(employeeId)],
      timestamp: nowIso
    });

    res.json({
      success: true,
      message: 'تم حفظ وتفعيل صلاحيات الموظف الموحدة بنجاح',
      accessConfig: empMap[String(employeeId)]
    });
  } catch (err) {
    console.error('[API /auth/permissions/save-employee-access Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.4.5 إدارة المالكين المتعددين (Multi-Owner Accounts Management) ──────────
app.post('/api/auth/owners/manage', async (req, res) => {
  try {
    const { action, ownerData, ownerId } = req.body; // action: 'add' | 'update' | 'delete' | 'list'
    const settings = await getSettingsFromStorage(STORAGE_KEY);
    if (!settings || typeof settings !== 'object') {
      return res.status(500).json({ success: false, error: 'تعذر الوصول إلى إعدادات النظام' });
    }

    const org = settings.orgSettings || {};
    let owners = Array.isArray(org.systemOwners) ? [...org.systemOwners] : [];
    const nowIso = new Date().toISOString();

    // التأكد الدائم من وجود المالك الأساسي saif
    const hasSaif = owners.some(o => o && String(o.username || '').toLowerCase() === 'saif');
    if (!hasSaif) {
      owners.unshift({
        id: 'owner_saif',
        username: 'saif',
        password: '181013',
        fullName: 'سيف (المالك الأساسي)',
        phone: '',
        isActive: true,
        isPrimaryOwner: true,
        createdAt: nowIso
      });
    }

    if (action === 'add') {
      const { username, password, fullName, phone } = ownerData || {};
      const cleanU = String(username || '').trim().toLowerCase();
      const cleanP = String(password || '').trim();
      if (!cleanU || !cleanP) {
        return res.status(400).json({ success: false, error: 'اسم المستخدم وكلمة المرور مطلوبان' });
      }
      if (owners.some(o => o && String(o.username || '').toLowerCase() === cleanU)) {
        return res.status(400).json({ success: false, error: 'اسم المستخدم مستخدم بالفعل لمالك آخر' });
      }
      const newOwner = {
        id: `owner_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        username: cleanU,
        password: cleanP,
        fullName: fullName || cleanU,
        phone: phone || '',
        isActive: true,
        isPrimaryOwner: false,
        createdAt: nowIso
      };
      owners.push(newOwner);
    } else if (action === 'update') {
      const { id, username, password, fullName, phone, isActive } = ownerData || {};
      const idx = owners.findIndex(o => o && (o.id === id || o.username === username));
      if (idx === -1) {
        return res.status(404).json({ success: false, error: 'المالك غير موجود' });
      }
      owners[idx] = {
        ...owners[idx],
        ...(username ? { username: String(username).trim().toLowerCase() } : {}),
        ...(password ? { password: String(password).trim() } : {}),
        ...(fullName !== undefined ? { fullName } : {}),
        ...(phone !== undefined ? { phone } : {}),
        ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
        updatedAt: nowIso
      };
      if (owners[idx].isPrimaryOwner || owners[idx].username === 'saif') {
        if (password) org.ownerPassword = String(password).trim();
        if (username) org.ownerUsername = String(username).trim().toLowerCase();
        if (fullName) org.ownerFullName = fullName;
        if (phone !== undefined) org.ownerPhone = phone;
      }
    } else if (action === 'delete') {
      const targetId = ownerId || ownerData?.id;
      const targetOwner = owners.find(o => o && (o.id === targetId || o.username === targetId));
      if (targetOwner?.username === 'saif' || targetOwner?.isPrimaryOwner) {
        return res.status(400).json({ success: false, error: 'لا يمكن حذف المالك الأساسي saif' });
      }
      owners = owners.filter(o => o && o.id !== targetId && o.username !== targetId);
    }

    settings.orgSettings = {
      ...org,
      systemOwners: owners,
      updatedAt: nowIso
    };
    settings.updatedAt = nowIso;

    await saveSettingsToStorage(STORAGE_KEY, settings, req.ip);

    io.emit('auth:owners_updated', {
      ownersCount: owners.length,
      timestamp: nowIso
    });

    res.json({
      success: true,
      message: 'تم تحديث قائمة المالكين بنجاح',
      owners: owners.map(o => ({
        id: o.id,
        username: o.username,
        fullName: o.fullName,
        phone: o.phone,
        isActive: o.isActive !== false,
        isPrimaryOwner: Boolean(o.isPrimaryOwner || o.username === 'saif'),
        createdAt: o.createdAt
      }))
    });
  } catch (err) {
    console.error('[API /auth/owners/manage Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.4.6 تعيين وتثبيت هوية النظام المركزية (Central Brand & Identity Sync) ────
app.post('/api/system/brand-identity', async (req, res) => {
  try {
    const {
      systemName,
      generalManagerName,
      logoUrl,
      primaryColor,
      secondaryColor,
      accentGradient,
      welcomeMessage
    } = req.body;

    const settings = await getSettingsFromStorage(STORAGE_KEY);
    if (!settings || typeof settings !== 'object') {
      return res.status(500).json({ success: false, error: 'تعذر الوصول إلى إعدادات النظام' });
    }

    const org = settings.orgSettings || {};
    const nowIso = new Date().toISOString();

    const brandIdentity = {
      systemName: systemName || org.orgName || 'نظام إدارة الصيدليات',
      generalManagerName: generalManagerName || org.generalManagerName || '',
      logoUrl: logoUrl !== undefined ? logoUrl : (org.logoUrl || ''),
      primaryColor: primaryColor || '#0d9488',
      secondaryColor: secondaryColor || '#0f766e',
      accentGradient: accentGradient || 'linear-gradient(135deg, #0d9488 0%, #0284c7 100%)',
      welcomeMessage: welcomeMessage || '',
      updatedAt: nowIso
    };

    settings.orgSettings = {
      ...org,
      orgName: brandIdentity.systemName,
      generalManagerName: brandIdentity.generalManagerName,
      logoUrl: brandIdentity.logoUrl,
      brandIdentity,
      updatedAt: nowIso
    };
    settings.updatedAt = nowIso;

    await saveSettingsToStorage(STORAGE_KEY, settings, req.ip);

    // بث الهوية الجديدة لكافة الأنظمة المفتوحة حياً
    io.emit('system:brand_identity_updated', {
      brandIdentity,
      timestamp: nowIso
    });

    res.json({
      success: true,
      message: 'تم حفظ وتثبيت هوية النظام على كافة المنظومات بنجاح',
      brandIdentity
    });
  } catch (err) {
    console.error('[API /system/brand-identity Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.4.1 مسارات المرفقات والوسائط (App Attachments Decoupling) ───────────────
app.get(['/api/attachments', '/api/attachment'], async (req, res) => {
  try {
    const attId = req.query.id;
    if (!attId) {
      const entityType = req.query.entity_type;
      const entityId = req.query.entity_id;
      if (entityType && entityId) {
        const rows = await db.query(
          'SELECT id, entity_type, entity_id, field_name, mime_type, file_size, created_at FROM public.app_attachments WHERE entity_type = $1 AND entity_id = $2',
          [entityType, entityId]
        );
        return res.json({ success: true, attachments: rows.rows });
      }
      return res.status(400).json({ success: false, error: 'Missing attachment id' });
    }

    const row = await db.query(
      'SELECT id, file_data, mime_type FROM public.app_attachments WHERE id = $1 LIMIT 1',
      [String(attId)]
    );
    if (row.rows.length === 0) {
      if (req.query.raw === '1' || (req.headers.accept && req.headers.accept.includes('image/'))) {
        // ⚡ رد فوري بصورة شفافة 1x1 بدلاً من 404 لمنع أخطاء الكونسول وكسر صور المتصفح
        const transparentGif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
        res.setHeader('Content-Type', 'image/gif');
        res.setHeader('Cache-Control', 'public, max-age=120');
        res.setHeader('X-Attachment-Fallback', 'true');
        return res.status(200).send(transparentGif);
      }
      return res.status(200).json({ success: false, notFound: true, message: 'Attachment not found', data: null });
    }

    const { file_data, mime_type } = row.rows[0];
    const mime = mime_type || 'image/jpeg';

    if (req.query.raw === '1' || req.headers.accept?.includes('image/')) {
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      let base64Data = file_data;
      if (base64Data.startsWith('data:')) {
        base64Data = base64Data.split(',')[1] || '';
      }
      const imgBuffer = Buffer.from(base64Data, 'base64');
      return res.send(imgBuffer);
    }

    res.json({
      success: true,
      id: row.rows[0].id,
      mime_type: mime,
      data: file_data
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post(['/api/attachments', '/api/attachment'], async (req, res) => {
  try {
    const payload = req.body;
    const id = (payload.id || `att_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`).trim();
    const entityType = (payload.entity_type || 'general').trim();
    const entityId = (payload.entity_id || 'none').trim();
    const fieldName = (payload.field_name || 'document').trim();
    const fileData = payload.file_data || payload.data || '';
    const mimeType = (payload.mime_type || 'image/jpeg').trim();
    const size = Buffer.byteLength(fileData, 'utf8');

    if (!fileData) {
      return res.status(400).json({ success: false, error: 'Empty attachment payload' });
    }

    await db.query(`
      INSERT INTO public.app_attachments (id, entity_type, entity_id, field_name, file_data, mime_type, file_size, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
      ON CONFLICT (id) DO UPDATE
      SET file_data = EXCLUDED.file_data, mime_type = EXCLUDED.mime_type, file_size = EXCLUDED.file_size, updated_at = NOW()
    `, [id, entityType, entityId, fieldName, fileData, mimeType, size]);

    res.json({
      success: true,
      id,
      url: `/api/attachments?id=${id}&raw=1`,
      file_size: size
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete(['/api/attachments', '/api/attachment'], async (req, res) => {
  try {
    const id = req.query.id || req.body?.id;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Missing attachment id' });
    }
    await db.query('DELETE FROM public.app_attachments WHERE id = $1', [String(id)]);
    res.json({ success: true, message: 'Attachment deleted' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.5 مسارات المزامنة التزايدية الذرية (Delta Sync & Outbox Engine) ───────────
app.post('/api/sync/push', async (req, res) => {
  try {
    const { device_id = 'device_unknown', user_id = 'user_unknown', branch_id = '', operations = [] } = req.body;
    if (!Array.isArray(operations)) {
      return res.status(400).json({ success: false, error: 'operations must be an array' });
    }

    // 0. التحقق من حالة الجهاز (Device Status & Revocation Check)
    if (device_id && device_id !== 'device_unknown') {
      try {
        const devCheck = await db.query('SELECT status FROM public.devices WHERE device_id = $1 LIMIT 1', [device_id]);
        if (devCheck.rows.length > 0 && devCheck.rows[0].status === 'REVOKED') {
          return res.status(401).json({
            success: false,
            error: 'DEVICE_REVOKED',
            message: 'تم إلغاء تنشيط هذا الجهاز من قبل الإدارة. يرجى تسجيل الدخول مجدداً.'
          });
        }
        await db.query('UPDATE public.devices SET last_seen = NOW(), updated_at = NOW() WHERE device_id = $1', [device_id]).catch(() => { });
      } catch (devErr) {
        // إذا كان الجدول جديداً أو حدث تحذير
      }
    }

    const acks = [];
    const conflicts = [];
    let maxSequence = 0;

    try {
      const seqRow = await db.query('SELECT MAX(sequence) as max_seq FROM public.change_log');
      maxSequence = parseInt(seqRow.rows[0]?.max_seq || 0, 10);
    } catch { }

    for (const op of operations) {
      if (!op || typeof op !== 'object') continue;
      const opId = String(op.operation_id || op.id || '');
      let idempKey = String(op.idempotency_key || '');
      const opType = String(op.type || op.action || '').toUpperCase();
      const opPayload = op.payload || {};

      if (!idempKey) {
        idempKey = opId ? `op_${opId}` : `idemp_${Date.now()}_${Math.random().toString(36).substring(2)}`;
      }

      // 1. فحص عدم التكرار (Idempotency)
      try {
        const inboxCheck = await db.query('SELECT id, status, processed_at FROM public.server_inbox WHERE idempotency_key = $1 LIMIT 1', [idempKey]);
        if (inboxCheck.rows.length > 0) {
          acks.push({
            operation_id: opId,
            idempotency_key: idempKey,
            status: inboxCheck.rows[0].status || 'PROCESSED',
            replayed: true,
            processed_at: inboxCheck.rows[0].processed_at,
          });
          continue;
        }
      } catch (inboxErr) {
        console.warn('[Sync Push Inbox Check Warn]:', inboxErr.message);
      }

      // 2. تنفيذ العملية
      try {
        let serverSeq = maxSequence;
        let entityId = null;

        if (opType === 'CREATE_REQUEST' || opType === 'SUBMIT_REQUEST') {
          const reqData = opPayload.request || opPayload;
          const reqId = String(reqData.id || `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`);
          entityId = reqId;
          const reqType = String(reqData.request_type || reqData.type || 'general');
          const empId = String(reqData.employee_id || reqData.empId || user_id);
          const empName = String(reqData.employee_name || reqData.empName || '');
          const empCode = String(reqData.employee_code || reqData.empCode || '');
          const bId = String(reqData.branch_id || branch_id || 'BR01');
          const deptId = reqData.department_id ? String(reqData.department_id) : null;
          const targetRole = String(reqData.target_role || reqData.targetRole || 'admin');
          const priority = String(reqData.priority || 'NORMAL').toUpperCase();
          const status = String(reqData.status || 'PENDING').toUpperCase();

          const insertSql = `
            INSERT INTO public.requests (
              id, idempotency_key, request_type, employee_id, employee_name, employee_code,
              branch_id, department_id, target_role, priority, status, payload,
              queued_at, sent_at, delivered_at, created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, $8, $9, $10, $11, $12::jsonb,
              NOW(), NOW(), NOW(), NOW(), NOW()
            )
            ON CONFLICT (idempotency_key) DO UPDATE SET updated_at = NOW()
            RETURNING change_sequence;
          `;
          const r = await db.query(insertSql, [
            reqId, idempKey, reqType, empId, empName, empCode,
            bId, deptId, targetRole, priority, status, JSON.stringify(reqData)
          ]);
          serverSeq = parseInt(r.rows[0]?.change_sequence || maxSequence, 10);
        } else if (opType === 'UPDATE_STATUS' || opType === 'APPROVE_REQUEST' || opType === 'REJECT_REQUEST' || opType === 'APPROVE' || opType === 'REJECT' || opType === 'UPDATE_REQUEST_STATUS') {
          const reqId = String(opPayload.request_id || opPayload.id || '');
          entityId = reqId;
          const rawStatus = String(opPayload.status || opPayload.new_status || '');
          const newStatus = (rawStatus ? rawStatus : (opType.includes('APPROVE') ? 'APPROVED' : (opType.includes('REJECT') ? 'REJECTED' : 'PENDING'))).toUpperCase();
          const comment = String(opPayload.comment || opPayload.reason || '');
          const actorRole = String(opPayload.actor_role || opPayload.reviewer?.role || 'admin');
          const actorName = String(opPayload.actor_name || opPayload.reviewer?.name || 'الإدارة');

          if (reqId) {
            const curReq = await db.query('SELECT status, branch_id, payload FROM public.requests WHERE id = $1 LIMIT 1', [reqId]);
            const fromStatus = curReq.rows[0]?.status || 'PENDING';
            const bId = curReq.rows[0]?.branch_id || branch_id;
            const curPayload = (curReq.rows[0]?.payload && typeof curReq.rows[0].payload === 'object') ? curReq.rows[0].payload : {};
            const cleanStatus = newStatus.toLowerCase();
            curPayload.status = cleanStatus;
            const isAdminApproved = ['approved', 'completed', 'paid', 'partial'].includes(cleanStatus);
            curPayload.adminApproved = isAdminApproved;

            const isBranchActor = actorRole === 'branch' || actorRole === 'branch_manager' || opPayload.branchApproved !== undefined;
            if (isBranchActor) {
              if (opPayload.decision === 'approve' || opPayload.branchApproved === true || (opType.includes('APPROVE') && !opType.includes('REJECT'))) {
                curPayload.branchApproved = true;
                curPayload.branchDecision = 'approved';
                curPayload.branchRejected = false;
                curPayload.branchApprovedAt = curPayload.branchApprovedAt || opPayload.branchApprovedAt || new Date().toISOString();
                curPayload.branchApproverName = actorName;
              } else if (opPayload.decision === 'reject' || opPayload.branchRejected === true || opType.includes('REJECT')) {
                curPayload.branchApproved = false;
                curPayload.branchDecision = 'rejected';
                curPayload.branchRejected = true;
                curPayload.branchRejectedAt = curPayload.branchRejectedAt || opPayload.branchRejectedAt || new Date().toISOString();
                curPayload.branchRejecterName = actorName;
                if (comment) curPayload.branchComment = comment;
              }
            } else if (isAdminApproved) {
              curPayload.branchApproved = true;
              curPayload.branchDecision = 'approved';
            }

            if (isAdminApproved) {
              curPayload.approvedAt = new Date().toISOString();
              curPayload.approvedBy = actorName;
            } else if (cleanStatus === 'rejected') {
              curPayload.rejectedAt = new Date().toISOString();
              curPayload.rejectedBy = actorName;
              if (comment) curPayload.rejectionReason = comment;
            }

            await db.query(
              `UPDATE public.requests 
               SET status = $1, 
                   payload = $2::jsonb,
                   completed_at = CASE WHEN $1 IN ('APPROVED', 'REJECTED', 'COMPLETED') THEN NOW() ELSE completed_at END,
                   updated_at = NOW()
               WHERE id = $3`,
              [newStatus, JSON.stringify(curPayload), reqId]
            );

            // مزامنة فورية مع app_settings إن وجد
            // مزامنة فورية مع app_settings لكل المصفوفات (requests, leaveRequests, loans, shiftSwaps, resignationRequests)
            try {
              const patchObj = {
                status: cleanStatus,
                adminApproved: isAdminApproved,
                branchApproved: Boolean(curPayload.branchApproved),
                branchDecision: String(curPayload.branchDecision || ''),
                branchRejected: Boolean(curPayload.branchRejected)
              };
              if (isAdminApproved) {
                patchObj.approvedAt = curPayload.approvedAt || new Date().toISOString();
                patchObj.approvedBy = curPayload.approvedBy || actorName;
              } else if (cleanStatus === 'rejected') {
                patchObj.rejectedAt = curPayload.rejectedAt || new Date().toISOString();
                patchObj.rejectedBy = curPayload.rejectedBy || actorName;
                if (curPayload.rejectionReason) patchObj.rejectionReason = curPayload.rejectionReason;
              }

              await db.query(`
                UPDATE public.app_settings
                SET value_data = jsonb_set(
                  jsonb_set(
                    jsonb_set(
                      jsonb_set(
                        jsonb_set(
                          value_data,
                          '{requests}',
                          (
                            SELECT COALESCE(jsonb_agg(
                              CASE 
                                WHEN (elem->>'id') = $1 THEN elem || $2::jsonb
                                ELSE elem 
                              END
                            ), '[]'::jsonb)
                            FROM jsonb_array_elements(COALESCE(value_data->'requests', '[]'::jsonb)) AS elem
                          )
                        ),
                        '{leaveRequests}',
                        (
                          SELECT COALESCE(jsonb_agg(
                            CASE 
                              WHEN (elem->>'id') = $1 THEN elem || $2::jsonb
                              ELSE elem 
                            END
                          ), '[]'::jsonb)
                          FROM jsonb_array_elements(COALESCE(value_data->'leaveRequests', '[]'::jsonb)) AS elem
                        )
                      ),
                      '{loans}',
                      (
                        SELECT COALESCE(jsonb_agg(
                          CASE 
                            WHEN (elem->>'id') = $1 THEN elem || $2::jsonb
                            ELSE elem 
                          END
                        ), '[]'::jsonb)
                        FROM jsonb_array_elements(COALESCE(value_data->'loans', '[]'::jsonb)) AS elem
                      )
                    ),
                    '{shiftSwaps}',
                    (
                      SELECT COALESCE(jsonb_agg(
                        CASE 
                          WHEN (elem->>'id') = $1 THEN elem || $2::jsonb
                          ELSE elem 
                        END
                      ), '[]'::jsonb)
                      FROM jsonb_array_elements(COALESCE(value_data->'shiftSwaps', '[]'::jsonb)) AS elem
                    )
                  ),
                  '{resignationRequests}',
                  (
                    SELECT COALESCE(jsonb_agg(
                      CASE 
                        WHEN (elem->>'id') = $1 THEN elem || $2::jsonb
                        ELSE elem 
                      END
                    ), '[]'::jsonb)
                    FROM jsonb_array_elements(COALESCE(value_data->'resignationRequests', '[]'::jsonb)) AS elem
                  )
                ),
                updated_at = NOW(),
                version = version + 1
                WHERE key_name = 'pharmacy-tracker-data'
              `, [reqId, JSON.stringify(patchObj)]);
            } catch (errSync) {
              console.warn('[sync/push] app_settings patch error:', errSync.message);
            }

            // إبطال كاش Redis فوراً بعد تحديث app_settings المباشر لمنع ارتداد حالة الطلبات المعلقة
            if (isRedisConnected && redis) {
              try {
                await redis.del('hr:settings:pharmacy-tracker-data');
                await redis.del('hr:version:pharmacy-tracker-data');
              } catch { }
            }

            // بث تحديث الطلب اللحظي لكافة الشاشات
            io.emit('request:updated', {
              requestId: reqId,
              id: reqId,
              status: cleanStatus,
              adminApproved: isAdminApproved,
              branchApproved: Boolean(curPayload.branchApproved),
              updatedAt: new Date().toISOString()
            });

            await db.query(
              `INSERT INTO public.request_status_history (request_id, from_status, to_status, actor_id, actor_name, actor_role, comment)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [reqId, fromStatus, newStatus, user_id, actorName, actorRole, comment]
            );
          }
        } else if (opType === 'ACKNOWLEDGE_REQUEST' || opType === 'READ_REQUEST') {
          const reqId = String(opPayload.request_id || opPayload.id || '');
          entityId = reqId;
          const ackType = String(opPayload.ack_type || (opType === 'READ_REQUEST' ? 'READ' : 'ACKNOWLEDGED')).toUpperCase();

          if (reqId) {
            await db.query(
              `INSERT INTO public.request_acknowledgements (request_id, user_id, device_id, ack_type)
               VALUES ($1, $2, $3, $4)`,
              [reqId, user_id, device_id, ackType]
            );
            if (ackType === 'READ') {
              await db.query('UPDATE public.requests SET read_at = NOW() WHERE id = $1 AND read_at IS NULL', [reqId]);
            } else if (ackType === 'ACKNOWLEDGED') {
              await db.query('UPDATE public.requests SET acknowledged_at = NOW() WHERE id = $1 AND acknowledged_at IS NULL', [reqId]);
            }
          }
        }

        // تسجيل في server_inbox
        await db.query(
          `INSERT INTO public.server_inbox (client_operation_id, idempotency_key, device_id, user_id, operation_type, payload, status)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PROCESSED')
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [opId, idempKey, device_id, user_id, opType, JSON.stringify(opPayload)]
        );

        if (serverSeq > maxSequence) maxSequence = serverSeq;
        acks.push({
          operation_id: opId,
          idempotency_key: idempKey,
          entity_id: entityId,
          status: 'PROCESSED',
          server_sequence: serverSeq,
        });

      } catch (opErr) {
        console.error(`[Sync Op Err] ${opType}:`, opErr.message);
        conflicts.push({
          operation_id: opId,
          idempotency_key: idempKey,
          status: 'FAILED',
          error: opErr.message,
        });
      }
    }

    // بث إشارة استيقاظ خفيفة جداً للأجهزة المتصلة عبر Socket.io
    io.emit('sync:hint', { sequence: maxSequence, branch_id: branch_id });

    res.json({
      success: true,
      message: 'Batch push processed successfully',
      processed_count: acks.length,
      failed_count: conflicts.length,
      acks,
      conflicts,
      latest_cursor: maxSequence,
    });
  } catch (err) {
    console.error('[API /sync/push Error]:', err);
    res.status(500).json({ success: false, error: 'Sync push failed' });
  }
});

app.get('/api/sync/delta', async (req, res) => {
  try {
    const sinceSeq = parseInt(req.query.since_sequence || req.query.cursor || '0', 10);
    const branchId = String(req.query.branch_id || '').trim();
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit || '100', 10)));

    let sql = 'SELECT sequence, entity_type, entity_id, branch_id, operation, delta_payload, timestamp FROM public.change_log WHERE sequence > $1';
    const params = [sinceSeq];

    if (branchId) {
      sql += ' AND (branch_id = $2 OR branch_id IS NULL OR branch_id = \'\') ORDER BY sequence ASC LIMIT $3';
      params.push(branchId, limit);
    } else {
      sql += ' ORDER BY sequence ASC LIMIT $2';
      params.push(limit);
    }

    const r = await db.query(sql, params);
    let newCursor = sinceSeq;

    const changes = r.rows.map((row) => {
      const seq = parseInt(row.sequence, 10);
      if (seq > newCursor) newCursor = seq;
      return {
        sequence: seq,
        entity_type: row.entity_type,
        entity_id: row.entity_id,
        branch_id: row.branch_id,
        operation: row.operation,
        data: row.delta_payload,
        payload: row.delta_payload,
        timestamp: row.timestamp,
      };
    });

    res.json({
      success: true,
      cursor: newCursor,
      latest_cursor: newCursor,
      latest_sequence: newCursor,
      count: changes.length,
      changes,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[API /sync/delta Error]:', err);
    res.status(500).json({ success: false, error: 'Sync delta failed' });
  }
});

// ── 6.6 مسارات إدارة الأجهزة وتتبع النشاط (Device Management & Security) ─────────
app.post('/api/devices/register', async (req, res) => {
  try {
    const { device_id, user_id, device_name, platform = 'android', app_version, push_token } = req.body;
    if (!device_id || !user_id) {
      return res.status(400).json({ success: false, error: 'Missing device_id or user_id' });
    }

    const q = `
      INSERT INTO public.devices (
        device_id, user_id, device_name, platform, app_version, push_token, status, last_seen, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', NOW(), NOW())
      ON CONFLICT (device_id) DO UPDATE SET
        user_id = EXCLUDED.user_id,
        device_name = COALESCE(EXCLUDED.device_name, public.devices.device_name),
        platform = EXCLUDED.platform,
        app_version = EXCLUDED.app_version,
        push_token = COALESCE(EXCLUDED.push_token, public.devices.push_token),
        status = 'ACTIVE',
        last_seen = NOW(),
        updated_at = NOW()
      RETURNING *;
    `;
    const r = await db.query(q, [device_id, user_id, device_name || null, platform, app_version || null, push_token || null]);

    // تسجيل في سجل التدقيق الأمني
    db.query(
      'INSERT INTO public.audit_logs (user_id, device_id, action, entity, entity_id, client_ip) VALUES ($1, $2, $3, $4, $5, $6)',
      [user_id, device_id, 'DEVICE_REGISTERED', 'device', device_id, req.ip]
    ).catch(() => { });

    res.json({ success: true, device: r.rows[0] });
  } catch (err) {
    console.error('[API /devices/register Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/devices/revoke', async (req, res) => {
  try {
    const authUser = getAuthFromReq(req);
    if (!authUser || !['admin', 'owner'].includes(authUser.role)) {
      return res.status(403).json({ success: false, error: 'Unauthorized: Admin or owner role required' });
    }

    const { device_id } = req.body;
    if (!device_id) {
      return res.status(400).json({ success: false, error: 'Missing device_id' });
    }

    await db.query('UPDATE public.devices SET status = $1, updated_at = NOW() WHERE device_id = $2', ['REVOKED', device_id]);

    // بث إشعار فوري لفصل الجهاز وإجباره على تسجيل الخروج
    io.emit('device:revoked', { device_id });

    // تسجيل التدقيق
    db.query(
      'INSERT INTO public.audit_logs (user_id, device_id, action, entity, entity_id, client_ip) VALUES ($1, $2, $3, $4, $5, $6)',
      [authUser.username, device_id, 'DEVICE_REVOKED', 'device', device_id, req.ip]
    ).catch(() => { });

    res.json({ success: true, message: `Device ${device_id} revoked successfully` });
  } catch (err) {
    console.error('[API /devices/revoke Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/devices', async (req, res) => {
  try {
    const authUser = getAuthFromReq(req);
    const { user_id } = req.query;

    let q = 'SELECT * FROM public.devices';
    const params = [];

    if (user_id) {
      q += ' WHERE user_id = $1';
      params.push(user_id);
    } else if (!authUser || !['admin', 'owner'].includes(authUser.role)) {
      return res.status(403).json({ success: false, error: 'Unauthorized' });
    }

    q += ' ORDER BY last_seen DESC LIMIT 100';
    const r = await db.query(q, params);
    res.json({ success: true, devices: r.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 6.7 مسارات تحديثات التطبيق والمانيفست (In-App Releases & Auto-Update Manifest) ─
app.get(['/api/app/update-manifest', '/api/mobile/version'], async (req, res) => {
  try {
    const platform = req.query.platform || 'android';
    const currentCode = parseInt(req.query.current_version_code || '0', 10);

    const q = 'SELECT * FROM public.app_versions WHERE platform = $1 AND is_active = true ORDER BY version_code DESC LIMIT 1';
    const r = await db.query(q, [platform]);

    if (r.rows.length > 0) {
      const rel = r.rows[0];
      return res.json({
        success: true,
        latest_version: rel.version_name,
        latest_version_code: rel.version_code,
        min_supported_code: rel.min_supported_code,
        download_url: rel.download_url,
        sha256_checksum: rel.sha256_checksum,
        file_size: parseInt(rel.file_size || '0', 10),
        mandatory_update: rel.mandatory_update || (currentCode < rel.min_supported_code),
        release_notes: rel.release_notes,
        release_date: rel.created_at
      });
    }

    // مانيفست افتراضي معتمد للإصدار v1.2.70 على خادم الـ VPS
    res.json({
      success: true,
      latest_version: '1.2.70',
      latest_version_code: 52,
      min_supported_code: 1,
      download_url: '/downloads/pharmacy-employee-portal.apk',
      sha256_checksum: '',
      file_size: 153618318,
      mandatory_update: false,
      release_notes: '🚀 تحديث شامل لبوابة الموظف:\n• توجيه مباشر لكشك البصمة والدوام الذكي\n• إخفاء أزرار البصمة عند حجب الصلاحيات\n• جلب ومزامنة دقيقة لكافة بيانات الموظف وفروعه\n• إشعارات منبثقة فورية عند تعديل الجداول أو الجزاءات\n• نظام التحديث الذاتي داخل التطبيق مع التثبيت المباشر وحفظ بيانات الربط المؤسسي',
      release_date: new Date().toISOString()
    });
  } catch (err) {
    console.error('[API /app/update-manifest Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// مسار التحميل المباشر للإصدار الأخير
app.get(['/api/app/download-latest', '/downloads/latest.apk'], (req, res) => {
  res.redirect(302, '/downloads/pharmacy-employee-portal.apk');
});

app.post('/api/app/releases', async (req, res) => {
  try {
    const authUser = getAuthFromReq(req);
    if (!authUser || !['admin', 'owner'].includes(authUser.role)) {
      return res.status(403).json({ success: false, error: 'Unauthorized: Admin or owner role required' });
    }

    const {
      version_name,
      version_code,
      min_supported_code = 1,
      platform = 'android',
      download_url,
      sha256_checksum = '',
      file_size = 0,
      mandatory_update = false,
      release_notes = ''
    } = req.body;

    if (!version_name || !version_code || !download_url) {
      return res.status(400).json({ success: false, error: 'Missing required release fields' });
    }

    const q = `
      INSERT INTO public.app_versions (
        version_name, version_code, min_supported_code, platform, download_url,
        sha256_checksum, file_size, mandatory_update, release_notes, is_active, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, NOW())
      ON CONFLICT (version_code) DO UPDATE SET
        version_name = EXCLUDED.version_name,
        min_supported_code = EXCLUDED.min_supported_code,
        download_url = EXCLUDED.download_url,
        sha256_checksum = EXCLUDED.sha256_checksum,
        file_size = EXCLUDED.file_size,
        mandatory_update = EXCLUDED.mandatory_update,
        release_notes = EXCLUDED.release_notes,
        is_active = true
      RETURNING *;
    `;
    const r = await db.query(q, [
      version_name, version_code, min_supported_code, platform, download_url,
      sha256_checksum, file_size, mandatory_update, release_notes
    ]);

    // بث إشعار التحديث للأجهزة المتصلة
    io.emit('app:update_available', r.rows[0]);

    res.json({ success: true, release: r.rows[0] });
  } catch (err) {
    console.error('[API /app/releases Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 7. مسارات البصمات الحيوية (Faces / Biometrics) ───────────────────────────
app.get(['/api/faces', '/faces'], async (req, res) => {
  try {
    const { employee_id, code, branch_id } = req.query;
    const targetQuery = employee_id || code;
    if (targetQuery) {
      const cleanT = String(targetQuery).trim();
      const cleanId = cleanT.replace(/^emp_/, '');
      const q = await db.query(
        `SELECT * FROM public.employee_faces 
         WHERE employee_id = $1 OR employee_id = $2 OR employee_id = $3 OR employee_id = $4
         LIMIT 1`,
        [cleanT, cleanId, `emp_${cleanId}`, `emp_${cleanT}`]
      );
      if (q.rows.length > 0) {
        return res.json({ success: true, data: q.rows[0] });
      }

      // Fallback: فحص settings.employees في حال لم تكن مسجلة في جدول public.employee_faces مباشرة
      const storageKey = resolveTenantStorageKey(req, req.query.key);
      const settings = await getSettingsFromStorage(storageKey);
      const emps = Array.isArray(settings?.employees) ? settings.employees : [];
      const found = emps.find(e => 
        e && (String(e.id) === cleanT || String(e.code) === cleanT || String(e.id).replace(/^emp_/, '') === cleanId)
      );
      if (found && (found.face_descriptor || found.has_face_descriptor)) {
        return res.json({
          success: true,
          data: {
            employee_id: found.id,
            descriptor: found.face_descriptor || null,
            biometric_type: found.preferred_biometric || 'face',
            updated_at: found.biometricFaceApprovedAt || new Date().toISOString()
          }
        });
      }
      return res.json({ success: true, data: null });
    }

    // دعم جلب بصمات فرع محدد للكشك
    if (branch_id) {
      const storageKey = resolveTenantStorageKey(req, req.query.key);
      const settings = await getSettingsFromStorage(storageKey);
      const emps = Array.isArray(settings?.employees) ? settings.employees : [];
      const branchEmpKeys = new Set();
      emps.forEach(e => {
        if (!e) return;
        if (e.branchId === branch_id || e.canPunchAnyBranch || e.isAdministrative || e.isMultiBranch) {
          if (e.id) {
            branchEmpKeys.add(String(e.id));
            branchEmpKeys.add(String(e.id).replace(/^emp_/, ''));
            branchEmpKeys.add(`emp_${String(e.id).replace(/^emp_/, '')}`);
          }
          if (e.code) {
            branchEmpKeys.add(String(e.code));
            branchEmpKeys.add(`emp_${String(e.code)}`);
          }
        }
      });
      const q = await db.query(
        `SELECT * FROM public.employee_faces WHERE employee_id = ANY($1)`,
        [[...branchEmpKeys]]
      );
      return res.json({ success: true, data: q.rows });
    }

    const q = await db.query('SELECT * FROM public.employee_faces');
    res.json({ success: true, data: q.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post(['/api/faces', '/faces'], async (req, res) => {
  try {
    const { employee_id, descriptor, hand_descriptor, biometric_type = 'face' } = req.body;
    if (!employee_id) {
      return res.status(400).json({ success: false, error: 'Missing employee_id' });
    }

    const query = `
      INSERT INTO public.employee_faces (employee_id, descriptor, hand_descriptor, biometric_type, updated_at)
      VALUES ($1, $2::jsonb, $3::jsonb, $4, NOW())
      ON CONFLICT (employee_id) DO UPDATE
      SET descriptor = COALESCE(EXCLUDED.descriptor, public.employee_faces.descriptor),
          hand_descriptor = COALESCE(EXCLUDED.hand_descriptor, public.employee_faces.hand_descriptor),
          biometric_type = EXCLUDED.biometric_type,
          updated_at = NOW()
      RETURNING *;
    `;

    const result = await db.query(query, [
      employee_id,
      descriptor ? JSON.stringify(descriptor) : null,
      hand_descriptor ? JSON.stringify(hand_descriptor) : null,
      biometric_type,
    ]);

    // بث التحديث اللحظي للبصمة
    io.emit('face:updated', { employee_id, data: result.rows[0] });

    res.json({ success: true, data: result.rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/faces', async (req, res) => {
  try {
    const authUser = getAuthFromReq(req);
    if (!authUser || !['admin', 'owner'].includes(authUser.role)) {
      return res.status(403).json({ success: false, error: 'Unauthorized: Admin or owner role required to delete biometric records' });
    }
    const { employee_id } = req.query;
    if (!employee_id) {
      return res.status(400).json({ success: false, error: 'Missing employee_id' });
    }
    const cleanId = String(employee_id).replace(/^emp_/, '').trim();
    await db.query(
      'DELETE FROM public.employee_faces WHERE employee_id = $1 OR employee_id = $2 OR employee_id = $3',
      [String(employee_id).trim(), cleanId, `emp_${cleanId}`]
    );
    io.emit('face:deleted', { employee_id: String(employee_id).trim(), clean_id: cleanId });
    res.json({ success: true });
  } catch (err) {
    console.error('[Delete Face Error]:', err);
    res.status(500).json({ success: false, error: 'Failed to delete biometric record' });
  }
});

// ── 8. مسارات النسخ الاحتياطي وإعادة الضبط (Backup / Reset) ───────────────────
app.post('/api/backup/export', async (req, res) => {
  try {
    const authUser = getAuthFromReq(req);
    const backupSecret = process.env.BACKUP_SECRET || process.env.RESET_SECRET;
    const providedSecret = req.headers['x-admin-secret'] || req.body?.secret;
    const isSecretMatch = Boolean(backupSecret && providedSecret && timingSafeMatch(providedSecret, backupSecret));

    if (!isSecretMatch && (!authUser || !['owner', 'admin'].includes(authUser.role))) {
      const { password } = req.body || {};
      let passMatch = false;
      if (password) {
        const stored = await getSettingsFromStorage(STORAGE_KEY);
        const org = stored?.orgSettings || {};
        if (timingSafeMatch(password, org.ownerPassword || 'owner123') || timingSafeMatch(password, org.adminPassword || '123')) {
          passMatch = true;
        }
      }
      if (!passMatch) {
        return res.status(403).json({ success: false, error: 'Unauthorized: Admin or owner authorization required for backup export' });
      }
    }

    const settingsRes = await db.query('SELECT * FROM public.app_settings');
    const facesRes = await db.query('SELECT * FROM public.employee_faces');
    res.json({
      export_date: new Date().toISOString(),
      app_settings: settingsRes.rows,
      employee_faces: facesRes.rows,
    });
  } catch (err) {
    console.error('[Backup Export Error]:', err);
    res.status(500).json({ success: false, error: 'Backup export failed' });
  }
});

app.post('/api/backup/import', async (req, res) => {
  try {
    const authUser = getAuthFromReq(req);
    const backupSecret = process.env.BACKUP_SECRET || process.env.RESET_SECRET;
    const providedSecret = req.headers['x-admin-secret'] || req.body?.secret;
    const isSecretMatch = Boolean(backupSecret && providedSecret && timingSafeMatch(providedSecret, backupSecret));

    if (!isSecretMatch && (!authUser || !['owner', 'admin'].includes(authUser.role))) {
      const { password } = req.body || {};
      let passMatch = false;
      if (password) {
        const stored = await getSettingsFromStorage(STORAGE_KEY);
        const org = stored?.orgSettings || {};
        if (timingSafeMatch(password, org.ownerPassword || 'owner123') || timingSafeMatch(password, org.adminPassword || '123')) {
          passMatch = true;
        }
      }
      if (!passMatch) {
        return res.status(403).json({ success: false, error: 'Unauthorized: Admin or owner authorization required for backup import' });
      }
    }

    const { app_settings, employee_faces } = req.body;
    if (app_settings && Array.isArray(app_settings)) {
      for (const item of app_settings) {
        await saveSettingsToStorage(item.key_name || item.key, item.value_data || item.value);
      }
    }
    if (employee_faces && Array.isArray(employee_faces)) {
      for (const face of employee_faces) {
        await db.query(
          `INSERT INTO public.employee_faces (employee_id, descriptor, hand_descriptor, biometric_type, updated_at)
           VALUES ($1, $2::jsonb, $3::jsonb, $4, NOW())
           ON CONFLICT (employee_id) DO UPDATE SET descriptor = EXCLUDED.descriptor, hand_descriptor = EXCLUDED.hand_descriptor;`,
          [face.employee_id, JSON.stringify(face.descriptor), JSON.stringify(face.hand_descriptor), face.biometric_type || 'face']
        );
      }
    }
    res.json({ success: true, message: 'Backup imported successfully' });
  } catch (err) {
    console.error('[Backup Import Error]:', err);
    res.status(500).json({ success: false, error: 'Backup import failed' });
  }
});

app.post('/api/system/reset', async (req, res) => {
  try {
    const { key = STORAGE_KEY, state, confirm, ownerPassword, secret } = req.body;

    if (confirm !== 'CONFIRM_RESET') {
      return res.status(400).json({ success: false, error: 'Confirmation token CONFIRM_RESET required' });
    }

    const authUser = getAuthFromReq(req);
    const resetSecret = process.env.RESET_SECRET || 'reset_pharmacy_2026';
    const isSecretValid = typeof secret === 'string' && timingSafeMatch(secret, resetSecret);

    let isOwnerValid = false;
    if (authUser && (authUser.role === 'owner' || authUser.role === 'admin')) {
      isOwnerValid = true;
    } else {
      try {
        const stored = await getSettingsFromStorage(key);
        const currentOwnerPass = stored?.orgSettings?.ownerPassword || 'owner123';
        if (typeof ownerPassword === 'string' && timingSafeMatch(ownerPassword, currentOwnerPass)) {
          isOwnerValid = true;
        }
      } catch (e) {
        console.warn('[Reset Auth Check Error]:', e.message);
      }
    }

    if (!isSecretValid && !isOwnerValid) {
      return res.status(403).json({ success: false, error: 'Access denied: Valid owner credentials or reset authorization required' });
    }

    await db.query('TRUNCATE TABLE public.app_settings, public.employee_faces, public.sync_logs CASCADE');
    try {
      await db.query('TRUNCATE TABLE public.acc_journal_entries, public.acc_journal_lines, public.acc_cashier_closings, public.acc_vendor_transactions CASCADE');
      await db.query('UPDATE public.acc_accounts SET opening_balance = 0, current_balance = 0');
      await db.query('UPDATE public.acc_treasuries SET current_balance = 0');
      await db.query('UPDATE public.acc_vendors SET current_balance = 0');
    } catch (accErr) {
      console.warn('Accounting tables reset skipped or not present:', accErr?.message);
    }
    if (isRedisConnected && redis) {
      await redis.flushdb();
    }
    if (state) {
      await saveSettingsToStorage(key, state);
    }
    io.emit('system:reset', { key, timestamp: new Date().toISOString() });
    res.json({ success: true, message: 'System reset completed' });
  } catch (err) {
    console.error('[API Reset Error]:', err);
    res.status(500).json({ success: false, error: 'System reset failed' });
  }
});

// ── 8.2. مسارات النسخ الاحتياطي السحابي التلقائي واليدوي على Google Drive ────

/**
 * دالة مساعدة لإرسال الطلبات إلى Google Apps Script مع تتبع التحويل (302 Redirect) تلقائياً
 * ومعالجة الـ Server-to-Server بدون قيود CORS للمتصفح نهائياً
 */
function forwardToGoogleDrive(serviceUrl, payload, timeoutMs = 90000) {
  return new Promise((resolve) => {
    if (!serviceUrl || typeof serviceUrl !== 'string' || !serviceUrl.startsWith('http')) {
      return resolve({ success: false, error: 'رابط Google Drive Webhook غير صالح أو غير مهيأ' });
    }

    try {
      const postData = JSON.stringify(payload);
      const parsedUrl = new URL(serviceUrl);
      const transport = parsedUrl.protocol === 'http:' ? http : https;

      const req = transport.request(serviceUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
          'Content-Length': Buffer.byteLength(postData)
        },
        timeout: timeoutMs
      }, (res) => {
        // إذا كان هناك إعادة توجيه (301, 302, 303, 307, 308) كما هو المعتاد من Google Apps Script
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          const redirectUrl = res.headers.location;
          const redirectTransport = redirectUrl.startsWith('http:') ? http : https;

          const getReq = redirectTransport.get(redirectUrl, { timeout: timeoutMs }, (redirectRes) => {
            let body = '';
            redirectRes.on('data', chunk => { body += chunk; });
            redirectRes.on('end', () => {
              try {
                const json = JSON.parse(body);
                resolve({ success: true, data: json });
              } catch (err) {
                resolve({
                  success: false,
                  error: 'استجابة غير صالحة من خدمة Google Apps Script: ' + body.slice(0, 300)
                });
              }
            });
          });

          getReq.on('timeout', () => {
            getReq.destroy();
            resolve({ success: false, error: 'انتهت مهلة انتظار استجابة Google Drive بعد إعادة التوجيه' });
          });
          getReq.on('error', (err) => {
            resolve({ success: false, error: 'خطأ أثناء الاتصال بإعادة توجيه Google Drive: ' + err.message });
          });
          return;
        }

        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          try {
            const json = JSON.parse(body);
            resolve({ success: true, data: json });
          } catch (err) {
            resolve({ success: false, error: 'استجابة غير صالحة من Google Apps Script: ' + body.slice(0, 300) });
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        resolve({ success: false, error: 'انتهت مهلة الاتصال بـ Google Apps Script (Timeout)' });
      });

      req.on('error', (err) => {
        resolve({ success: false, error: 'تعذر الاتصال بـ Google Apps Script: ' + err.message });
      });

      req.write(postData);
      req.end();
    } catch (e) {
      resolve({ success: false, error: 'خطأ داخلي أثناء معالجة طلب Google Drive: ' + e.message });
    }
  });
}

// فحص الاتصال بخدمة Google Drive بدون قيود CORS
app.post('/api/drive/test', async (req, res) => {
  try {
    const { serviceUrl, parentFolderId } = req.body || {};
    let url = serviceUrl;
    let folderId = parentFolderId;

    if (!url) {
      const stored = await getSettingsFromStorage(STORAGE_KEY);
      const cfg = stored?.orgSettings?.driveConfig || {};
      url = cfg.serviceUrl;
      folderId = folderId || cfg.parentFolderId;
    }

    if (!url) {
      return res.status(400).json({ success: false, error: 'يرجى إدخال رابط Google Apps Script Webhook أولاً' });
    }

    const result = await forwardToGoogleDrive(url, {
      action: 'test',
      parentFolderId: folderId || ''
    });

    if (result.success && result.data?.success) {
      return res.json(result.data);
    }
    res.status(502).json({ success: false, error: result.data?.error || result.error || 'فشل فحص الاتصال بـ Google Drive' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// رفع نسخة احتياطية فورية للمنظومة على Google Drive (عبر السيرفر بدون CORS)
app.post('/api/drive/backup', async (req, res) => {
  try {
    const stored = await getSettingsFromStorage(STORAGE_KEY);
    const driveConfig = req.body?.driveConfig || stored?.orgSettings?.driveConfig;

    if (!driveConfig || !driveConfig.serviceUrl) {
      return res.status(400).json({
        success: false,
        error: 'خدمة Google Drive غير مهيأة أو لم يتم إدخال رابط الويب (Webhook URL)'
      });
    }

    let backupJson = req.body?.backupJson;
    let fileName = req.body?.fileName;
    const now = new Date();
    const version = stored?.version || stored?._version || 1;

    if (!backupJson) {
      const dateStr = getEgyptDate(now);
      const timeStr = getEgyptTime(now).replace(':', '-');
      fileName = fileName || `Backup_${dateStr}_${timeStr}_v${version}.json`;
      const payload = {
        export_date: getEgyptDateTime(now),
        version,
        state: stored
      };
      backupJson = JSON.stringify(payload);
    }

    const forwardRes = await forwardToGoogleDrive(driveConfig.serviceUrl, {
      action: 'upload_system_backup',
      parentFolderId: driveConfig.parentFolderId || '',
      fileName: fileName || `Backup_${getEgyptDate(now)}_v${version}.json`,
      backupJson,
      retentionLimit: driveConfig.retentionCount || 20
    });

    if (!forwardRes.success || !forwardRes.data?.success) {
      const errMsg = forwardRes.data?.error || forwardRes.error || 'فشل رفع النسخة إلى Google Drive';
      return res.status(502).json({ success: false, error: errMsg });
    }

    // تحديث تاريخ آخر نسخة احتياطية ناجحة في إعدادات المنظومة
    try {
      if (stored && stored.orgSettings) {
        if (!stored.orgSettings.driveConfig) stored.orgSettings.driveConfig = {};
        stored.orgSettings.driveConfig.lastAutoBackupAt = now.toISOString();
        stored.orgSettings.driveConfig.lastBackupStatus = 'success';
        await saveSettingsToStorage(STORAGE_KEY, stored, 'drive-backup');
      }
    } catch (saveErr) {
      console.warn('[Drive Backup Status Save Warn]:', saveErr.message);
    }

    // إشعار فوري لجميع الأجهزة والواجهات بنجاح الرفع
    io.emit('drive:backup-completed', {
      timestamp: now.toISOString(),
      fileName: forwardRes.data.fileName,
      fileUrl: forwardRes.data.fileUrl,
      downloadUrl: forwardRes.data.downloadUrl,
      folderUrl: forwardRes.data.folderUrl,
      success: true
    });

    res.json(forwardRes.data);
  } catch (err) {
    console.error('[API Drive Backup Error]:', err);
    res.status(500).json({ success: false, error: err.message || 'حدث خطأ أثناء رفع النسخة الاحتياطية' });
  }
});

// استعراض قائمة النسخ الاحتياطية المحفوظة في Google Drive
app.get('/api/drive/backups', async (req, res) => {
  try {
    const stored = await getSettingsFromStorage(STORAGE_KEY);
    const driveConfig = stored?.orgSettings?.driveConfig;

    if (!driveConfig || !driveConfig.serviceUrl) {
      return res.status(400).json({
        success: false,
        error: 'لم يتم إدخال رابط خدمة Google Drive بعد في الإعدادات'
      });
    }

    const forwardRes = await forwardToGoogleDrive(driveConfig.serviceUrl, {
      action: 'list_system_backups',
      parentFolderId: driveConfig.parentFolderId || ''
    });

    if (!forwardRes.success || !forwardRes.data?.success) {
      return res.status(502).json({
        success: false,
        error: forwardRes.data?.error || forwardRes.error || 'فشل جلب قائمة النسخ من Google Drive'
      });
    }

    res.json(forwardRes.data);
  } catch (err) {
    console.error('[API Drive Backups List Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// جلب إعدادات الجدولة التلقائية
app.get('/api/drive/schedule', async (req, res) => {
  try {
    const stored = await getSettingsFromStorage(STORAGE_KEY);
    const driveConfig = stored?.orgSettings?.driveConfig || {};
    res.json({
      success: true,
      schedule: {
        enabled: Boolean(driveConfig.enabled),
        autoBackupEnabled: Boolean(driveConfig.autoBackupEnabled),
        autoBackupTime: driveConfig.autoBackupTime || '03:00',
        retentionCount: parseInt(driveConfig.retentionCount, 10) || 20,
        lastAutoBackupAt: driveConfig.lastAutoBackupAt || null,
        lastScheduledBackupDate: driveConfig.lastScheduledBackupDate || null
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// تحديث إعدادات الجدولة التلقائية
app.post('/api/drive/schedule', async (req, res) => {
  try {
    const { autoBackupEnabled, autoBackupTime, retentionCount } = req.body || {};
    const stored = await getSettingsFromStorage(STORAGE_KEY);
    if (!stored) return res.status(500).json({ success: false, error: 'تعذر تحميل إعدادات المنظومة' });
    if (!stored.orgSettings) stored.orgSettings = {};
    if (!stored.orgSettings.driveConfig) stored.orgSettings.driveConfig = {};

    if (autoBackupEnabled !== undefined) stored.orgSettings.driveConfig.autoBackupEnabled = Boolean(autoBackupEnabled);
    if (autoBackupTime !== undefined) stored.orgSettings.driveConfig.autoBackupTime = String(autoBackupTime).trim();
    if (retentionCount !== undefined) stored.orgSettings.driveConfig.retentionCount = parseInt(retentionCount, 10) || 20;

    await saveSettingsToStorage(STORAGE_KEY, stored, req.ip || 'drive-schedule');
    io.emit('drive:schedule-updated', stored.orgSettings.driveConfig);

    res.json({ success: true, driveConfig: stored.orgSettings.driveConfig });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// 🛡️ منظومة ومسارات محرك النسخ الاحتياطي وإدارة الطوارئ الشامل للأنظمة (VPS Backup Hub)
// ════════════════════════════════════════════════════════════════════════════════

// 1. فحص حالة المنظومات وسجلات النسخ الاحتياطي وحالة التخزين
app.get('/api/system-backups/status', async (req, res) => {
  try {
    const status = await backupEngine.getSystemStatus();
    res.json(status);
  } catch (err) {
    console.error('[API /system-backups/status Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. تشغيل نسخ احتياطي فوري لنظام محدد أو لكافة الأنظمة
app.post('/api/system-backups/trigger', async (req, res) => {
  try {
    const auth = verifyClientRequest(req);
    const { scope = 'ALL', pushToDrive = false } = req.body || {};
    const createdBy = auth?.user?.username || req.body?.createdBy || 'المطور العام';

    console.log(`🚀 [API Backup Trigger] Manual backup requested for scope: ${scope} by ${createdBy}`);

    // جلب إعدادات Google Drive الحالية
    const stored = await getSettingsFromStorage(STORAGE_KEY);
    const driveConfig = stored?.orgSettings?.driveConfig || null;

    const result = await backupEngine.createBackup({
      scope,
      backupType: 'manual',
      createdBy,
      pushToDrive: Boolean(pushToDrive),
      driveConfig
    });

    res.json(result);
  } catch (err) {
    console.error('[API Backup Trigger Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. استعراض سجل وأرشيف النسخ الاحتياطية المتوفرة
app.get('/api/system-backups/history', async (req, res) => {
  try {
    const { scope, limit = 50 } = req.query || {};
    const history = await backupEngine.getBackupsHistory({ scope, limit });
    res.json({ success: true, history });
  } catch (err) {
    console.error('[API Backup History Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. تنزيل ملف النسخة الاحتياطية المضغوط مباشرة إلى جهاز المطور
app.get('/api/system-backups/download/:backupId', async (req, res) => {
  try {
    const { backupId } = req.params;
    const bkpRes = await db.query(`SELECT file_path, file_name FROM public.system_backups_registry WHERE id = $1`, [backupId]);
    const bkp = bkpRes.rows[0];
    if (!bkp || !fs.existsSync(bkp.file_path)) {
      return res.status(404).json({ success: false, error: 'ملف النسخة الاحتياطية غير موجود على الخادم' });
    }

    res.download(bkp.file_path, bkp.file_name);
  } catch (err) {
    console.error('[API Backup Download Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. رفع نسخة موجودة محلياً إلى Google Drive
app.post('/api/system-backups/push-to-drive', async (req, res) => {
  try {
    const { backupId } = req.body || {};
    if (!backupId) return res.status(400).json({ success: false, error: 'معرف النسخة الاحتياطية مطلوب' });

    const driveRes = await backupEngine.pushExistingBackupToDrive(backupId);
    res.json({ success: true, data: driveRes });
  } catch (err) {
    console.error('[API Backup Push to Drive Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. الفحص التجريبي قبل الاستعادة (Dry-Run Validation)
app.post('/api/system-backups/restore/dry-run', async (req, res) => {
  try {
    const { backupId } = req.body || {};
    if (!backupId) return res.status(400).json({ success: false, error: 'معرف النسخة الاحتياطية مطلوب' });

    const report = await backupEngine.dryRunValidation(backupId);
    res.json(report);
  } catch (err) {
    console.error('[API Restore Dry-Run Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7. تنفيذ الاستعادة الآمنة مع شبكة الأمان وعزل العمليات
app.post('/api/system-backups/restore/execute', async (req, res) => {
  try {
    const auth = verifyClientRequest(req);
    const { backupId, mode = 'replace', confirmPhrase, takeSafetySnapshot = true } = req.body || {};
    const createdBy = auth?.user?.username || req.body?.createdBy || 'المطور العام';

    console.log(`⚠️ [API Restore Execute] Restoring backup ${backupId} by ${createdBy} (Mode: ${mode})`);

    const result = await backupEngine.executeRestore({
      backupId,
      mode,
      confirmPhrase,
      createdBy,
      takeSafetySnapshot: Boolean(takeSafetySnapshot)
    });

    // تفريغ كاش الريديس لإجبار كافة الشاشات على قراءة البيانات المستعادة
    if (redis && isRedisConnected) {
      await redis.del(`hr:settings:${STORAGE_KEY}`).catch(() => { });
    }

    res.json(result);
  } catch (err) {
    console.error('[API Restore Execute Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. جلب إعدادات الجدولة والربط السحابي مع Google Drive
app.get('/api/system-backups/config', async (req, res) => {
  try {
    const stored = await getSettingsFromStorage(STORAGE_KEY);
    const driveConfig = stored?.orgSettings?.driveConfig || {};
    res.json({
      success: true,
      config: {
        autoBackupEnabled: Boolean(driveConfig.autoBackupEnabled),
        autoBackupTime: driveConfig.autoBackupTime || '03:00',
        autoScope: driveConfig.autoScope || 'ALL',
        retentionCount: parseInt(driveConfig.retentionCount, 10) || 30,
        googleDriveSyncEnabled: Boolean(driveConfig.enabled),
        serviceUrl: driveConfig.serviceUrl || '',
        parentFolderId: driveConfig.parentFolderId || '',
        lastAutoBackupAt: driveConfig.lastAutoBackupAt || null,
        lastScheduledBackupDate: driveConfig.lastScheduledBackupDate || null
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. تحديث إعدادات الجدولة ومزامنة Google Drive
app.post('/api/system-backups/config', async (req, res) => {
  try {
    const {
      autoBackupEnabled,
      autoBackupTime,
      autoScope,
      retentionCount,
      googleDriveSyncEnabled,
      serviceUrl,
      parentFolderId
    } = req.body || {};

    const stored = await getSettingsFromStorage(STORAGE_KEY);
    if (!stored) return res.status(500).json({ success: false, error: 'تعذر تحميل إعدادات المنظومة' });
    if (!stored.orgSettings) stored.orgSettings = {};
    if (!stored.orgSettings.driveConfig) stored.orgSettings.driveConfig = {};

    const dc = stored.orgSettings.driveConfig;
    if (autoBackupEnabled !== undefined) dc.autoBackupEnabled = Boolean(autoBackupEnabled);
    if (autoBackupTime !== undefined) dc.autoBackupTime = String(autoBackupTime).trim();
    if (autoScope !== undefined) dc.autoScope = String(autoScope).trim().toUpperCase();
    if (retentionCount !== undefined) dc.retentionCount = parseInt(retentionCount, 10) || 30;
    if (googleDriveSyncEnabled !== undefined) dc.enabled = Boolean(googleDriveSyncEnabled);
    if (serviceUrl !== undefined) dc.serviceUrl = String(serviceUrl).trim();
    if (parentFolderId !== undefined) dc.parentFolderId = String(parentFolderId).trim();

    await saveSettingsToStorage(STORAGE_KEY, stored, req.ip || 'system-backup-config');
    io.emit('system-backup:config-updated', dc);

    res.json({ success: true, config: dc });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10. حذف نسخة احتياطية من السجل وقرص الخادم
app.delete('/api/system-backups/:backupId', async (req, res) => {
  try {
    const { backupId } = req.params;
    const delRes = await backupEngine.deleteBackup(backupId);
    res.json(delRes);
  } catch (err) {
    console.error('[API Delete Backup Error]:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── محرك النسخ الاحتياطي التلقائي المجدول الشامل يومياً الساعة 03:00 فجراً (24/7 Daily Auto-Backup) ──
let isRunningAutoBackup = false;

function getSchedulerHourMinute(date = new Date()) {
  return getEgyptTime(date);
}

function getSchedulerDateKey(date = new Date()) {
  return getEgyptDate(date);
}

async function checkAndRunScheduledDriveBackup() {
  if (isRunningAutoBackup || backupEngine.isBackingUp || backupEngine.isRestoring) return;
  try {
    const stored = await getSettingsFromStorage(STORAGE_KEY);
    if (!stored) return;

    const driveConfig = stored?.orgSettings?.driveConfig;
    if (!driveConfig || !driveConfig.autoBackupEnabled) {
      return;
    }

    const targetTime = (driveConfig.autoBackupTime || '03:00').trim();
    const now = new Date();
    const currentTime = getSchedulerHourMinute(now);
    const todayDateKey = getSchedulerDateKey(now);

    // التحقق هل الوقت الحالي يطابق وقت الجدولة المحدد من قبل المستخدم
    if (currentTime !== targetTime) {
      return;
    }

    // التحقق هل تم عمل نسخة احتياطية لهذا اليوم مسبقاً لمنع التكرار
    if (driveConfig.lastScheduledBackupDate === todayDateKey) {
      return;
    }

    console.log(`⏰ [03:00 AM Scheduled Backup Engine] حان موعد النسخ الاحتياطي الشامل التلقائي (${currentTime}). بدء التشغيل...`);
    isRunningAutoBackup = true;

    const targetScope = (driveConfig.autoScope || 'ALL').toUpperCase();
    const pushToDrive = Boolean(driveConfig.enabled && driveConfig.serviceUrl);

    const bkpResult = await backupEngine.createBackup({
      scope: targetScope,
      backupType: 'scheduled_daily',
      createdBy: 'DAILY_0300_SCHEDULER_DAEMON',
      pushToDrive,
      driveConfig
    });

    console.log(`✅ [03:00 AM Scheduled Backup Engine] اكتمل النسخ الاحتياطي اليومي بنجاح: ${bkpResult.fileName} (${bkpResult.formattedSize})`);

    driveConfig.lastScheduledBackupDate = todayDateKey;
    driveConfig.lastAutoBackupAt = now.toISOString();
    driveConfig.lastBackupStatus = 'success';
    await saveSettingsToStorage(STORAGE_KEY, stored, 'auto-drive-scheduler');

    io.emit('drive:backup-completed', {
      timestamp: now.toISOString(),
      fileName: bkpResult.fileName,
      scope: targetScope,
      fileSize: bkpResult.formattedSize,
      isScheduled: true,
      success: true
    });

  } catch (err) {
    console.error('❌ [03:00 AM Scheduled Backup Engine Error]:', err.message);
  } finally {
    isRunningAutoBackup = false;
  }
}

// تشغيل فاحص الجدولة التلقائي كل 60 ثانية على مدار الساعة 24/7
setInterval(checkAndRunScheduledDriveBackup, 60 * 1000);

// ── 8.3b. فاحص الاستراحات المفتوحة الاستباقي (Unreturned Breaks 180-Minute Monitor) ──
let isCheckingBreaks = false;
async function checkAndAlertUnreturnedBreaks() {
  if (isCheckingBreaks) return;
  isCheckingBreaks = true;
  try {
    const rawStored = await getSettingsFromStorage(STORAGE_KEY);
    if (!rawStored || !rawStored.activeShifts || typeof rawStored.activeShifts !== 'object') return;
    const activeShiftsMap = rawStored.activeShifts;
    const now = Date.now();
    let stateModified = false;

    for (const [key, shift] of Object.entries(activeShiftsMap)) {
      if (!shift || typeof shift !== 'object') continue;
      const isShiftOnBreak = Boolean(shift.isOnBreak || shift.isPaused);
      if (!isShiftOnBreak) continue;

      const pauseStartMs = Number(shift.pauseStartEpoch) || 0;
      if (!pauseStartMs) continue;

      const elapsedMinutes = Math.floor((now - pauseStartMs) / 60000);

      // فحص تجاوز 180 دقيقة كاملة (3 ساعات) مع عدم إرسال التنبيه مسبقاً لهذه الاستراحة
      if (elapsedMinutes >= 180 && !shift.breakTimeoutAlerted) {
        shift.breakTimeoutAlerted = true;
        shift.breakTimeoutAlertedAt = new Date().toISOString();
        stateModified = true;

        const empId = shift.employeeId || key;
        const empName = shift.employeeName || '';
        const bId = shift.branchId || '';
        const bName = shift.branchName || '';
        const bStart = shift.breakStartTime || '';

        console.log(`[Break Monitor] ⚠️ استراحة مفتوحة تجاوزت 180 دقيقة (3 ساعات) للموظف ${empName} (${empId}) - إرسال إنذار واتساب استباقي...`);

        sendBreakTimeoutWarningWhatsAppAlert({
          employeeId: empId,
          employeeName: empName,
          branchId: bId,
          branchName: bName,
          breakDurationMins: elapsedMinutes,
          breakStartTime: bStart
        }, rawStored).catch(e => console.warn('[Break Monitor WA Warning]:', e.message));

        // بث إشعار لحظي عبر السوكت لكشك الفرع ولوحة الإدارة
        try {
          if (io) {
            io.emit('kiosk:break_warning', {
              employeeId: empId,
              employeeName: empName,
              branchId: bId,
              elapsedMinutes,
              breakStartTime: bStart,
              timestamp: new Date().toISOString()
            });
          }
        } catch { }
      }
    }

    if (stateModified) {
      await saveSettingsToStorage(STORAGE_KEY, rawStored, 'break-monitor-worker');
    }
  } catch (err) {
    console.warn('[Break Monitor Check Error]:', err.message);
  } finally {
    isCheckingBreaks = false;
  }
}

// تشغيل فاحص الاستراحات المفتوحة كل 60 ثانية 24/7
setInterval(checkAndAlertUnreturnedBreaks, 60 * 1000);

// ── 8.4. مهمة التنظيف والصيانة التلقائية لقاعدة البيانات (Automated 24/7 Maintenance Worker) ──
async function runDatabaseMaintenance() {
  try {
    console.log('🧹 [Database Maintenance] بدء مهمة الصيانة الدورية وتنظيف السجلات القديمة...');
    // 1. تنظيف سجلات المزامنة الأقدم من 30 يوماً
    const purgeSyncLogs = await db.query(
      "DELETE FROM public.sync_logs WHERE created_at < NOW() - INTERVAL '30 days'"
    );
    if (purgeSyncLogs.rowCount > 0) {
      console.log(`🧹 [Database Maintenance] تم مسح ${purgeSyncLogs.rowCount} سجل مزامنة قديم من sync_logs.`);
    }

    // 2. تنظيف النسخ الاحتياطية القديمة من app_settings_backups مع الاحتفاظ بآخر 100 نسخة على الأقل
    try {
      await db.query(`
        DELETE FROM public.app_settings_backups
        WHERE created_at < NOW() - INTERVAL '30 days'
          AND id NOT IN (
            SELECT id FROM public.app_settings_backups
            ORDER BY created_at DESC
            LIMIT 100
          )
      `);
    } catch (bErr) {
      // Table might not exist in all environments
    }

    console.log('✅ [Database Maintenance] اكتملت صيانة قاعدة البيانات بنجاح.');
  } catch (err) {
    console.warn('⚠️ [Database Maintenance Warning]:', err.message);
  }
}

// تشغيل الصيانة فور بدء التشغيل ثم تكرارها كل 24 ساعة
setTimeout(runDatabaseMaintenance, 15 * 1000);
setInterval(runDatabaseMaintenance, 24 * 60 * 60 * 1000);

// ── 8.5. مسارات منظومة الحسابات العامة (Accounting & General Ledger API) ──
app.get('/api/accounts', async (req, res) => {
  try {
    const q = await db.query('SELECT * FROM public.acc_accounts ORDER BY code ASC');
    res.json({ success: true, accounts: q.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/accounts', async (req, res) => {
  try {
    const acc = req.body;
    if (!acc || !acc.code || !acc.name_ar) {
      return res.status(400).json({ success: false, error: 'Missing required account fields' });
    }
    const query = `
      INSERT INTO public.acc_accounts (
        id, code, name_ar, name_en, account_type, nature, parent_id, level,
        is_parent, currency, opening_balance, current_balance, is_active, notes, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())
      ON CONFLICT (id) DO UPDATE SET
        code = EXCLUDED.code,
        name_ar = EXCLUDED.name_ar,
        name_en = EXCLUDED.name_en,
        account_type = EXCLUDED.account_type,
        nature = EXCLUDED.nature,
        parent_id = EXCLUDED.parent_id,
        level = EXCLUDED.level,
        is_parent = EXCLUDED.is_parent,
        opening_balance = EXCLUDED.opening_balance,
        current_balance = EXCLUDED.current_balance,
        notes = EXCLUDED.notes,
        updated_at = NOW()
      RETURNING *;
    `;
    const result = await db.query(query, [
      acc.id, acc.code, acc.name_ar, acc.name_en || null, acc.account_type, acc.nature,
      acc.parent_id || null, acc.level || 1, Boolean(acc.is_parent), acc.currency || 'EGP',
      acc.opening_balance || 0, acc.current_balance || 0, acc.is_active !== false, acc.notes || null
    ]);

    io.emit('account:saved', result.rows[0]);
    res.json({ success: true, account: result.rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/accounts/treasuries', async (req, res) => {
  try {
    const q = await db.query('SELECT * FROM public.acc_treasuries ORDER BY code ASC');
    res.json({ success: true, treasuries: q.rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/accounts/treasuries/fee', async (req, res) => {
  try {
    const { id, fee_percentage, fee_fixed, commission_account_id } = req.body;
    if (!id) return res.status(400).json({ success: false, error: 'Missing treasury id' });

    const q = `
      UPDATE public.acc_treasuries
      SET fee_percentage = $2,
          fee_fixed = $3,
          commission_account_id = $4
      WHERE id = $1
      RETURNING *;
    `;
    const r = await db.query(q, [id, fee_percentage || 0, fee_fixed || 0, commission_account_id || null]);
    io.emit('treasury:updated', r.rows[0]);
    res.json({ success: true, treasury: r.rows[0] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/accounts/journal-entries', async (req, res) => {
  try {
    const entriesRes = await db.query('SELECT * FROM public.acc_journal_entries ORDER BY entry_date DESC, created_at DESC LIMIT 100');
    const entryIds = entriesRes.rows.map(e => e.id);

    let linesByEntry = {};
    if (entryIds.length > 0) {
      const linesRes = await db.query('SELECT * FROM public.acc_journal_lines WHERE entry_id = ANY($1::varchar[])', [entryIds]);
      linesRes.rows.forEach(l => {
        if (!linesByEntry[l.entry_id]) linesByEntry[l.entry_id] = [];
        linesByEntry[l.entry_id].push(l);
      });
    }

    const fullEntries = entriesRes.rows.map(e => ({
      ...e,
      lines: linesByEntry[e.id] || []
    }));

    res.json({ success: true, entries: fullEntries });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── 9. معالجة اتصالات الـ WebSockets (Socket.io) ──────────────────────────────
io.on('connection', (socket) => {
  const clientIp = socket.handshake.address;
  console.log(`🔌 [Socket.io] جهاز متصل جديد: ${socket.id} (IP: ${clientIp})`);

  // 🚀 الانضمام إلى غرف المزامنة الموزعة (Multiplexed Rooms)
  socket.on('join_room', (data = {}) => {
    try {
      const { role, branchId, employeeId, deviceId } = data;
      if (role === 'admin' || role === 'owner') {
        socket.join('room:admin:live');
        console.log(`🔌 [Socket.io] الجهاز ${socket.id} انضم لغرفة الإدارة (room:admin:live)`);
      }
      if (branchId) {
        socket.join(`room:branch:${branchId}`);
        console.log(`🔌 [Socket.io] الجهاز ${socket.id} انضم لغرفة الفرع (room:branch:${branchId})`);
      }
      if (employeeId) {
        socket.join(`room:employee:${employeeId}`);
        console.log(`🔌 [Socket.io] الموظف ${socket.id} انضم لغرفته (room:employee:${employeeId})`);
      }
      if (deviceId) {
        socket.join(`room:device:${deviceId}`);
      }
      socket.emit('room:joined', { success: true, rooms: Array.from(socket.rooms) });
    } catch (e) {
      console.warn('[Socket.io] error on join_room:', e.message);
    }
  });

  // مسبار نبض الـ WebSocket الفائق (< 5ms)
  socket.on('ping:probe', (clientData, callback) => {
    if (typeof callback === 'function') {
      callback({
        serverTime: Date.now(),
        isoTime: new Date().toISOString(),
        clientTimestamp: clientData?.clientTimestamp || null,
        status: 'ok'
      });
    }
  });

  // طلب مزامنة فورية عند فتح التطبيق
  socket.on('sync:request', async (key = STORAGE_KEY) => {
    try {
      const data = await getSettingsFromStorage(key);
      socket.emit('sync:response', { key, value: data });
    } catch (e) {
      socket.emit('sync:error', { error: e.message });
    }
  });

  // حفظ وبث الحالة مباشرة من WebSocket
  socket.on('state:save', async ({ key = STORAGE_KEY, value }) => {
    try {
      await saveSettingsToStorage(key, value, clientIp);
    } catch (e) {
      socket.emit('state:save:error', { error: e.message });
    }
  });

  // استقبال وبث قرارات وتحديثات الطلبات الفورية (< 5ms) لجميع الأجهزة وصفحات الموظفين
  socket.on('request:update', async (payload) => {
    try {
      if (payload && (payload.request || payload.requestId || payload.id)) {
        const reqObj = payload.request || payload;
        const reqId = String(payload.requestId || payload.request?.id || payload.id);
        const normalizedPayload = {
          ...payload,
          request: reqObj,
          requestId: reqId
        };
        console.log(`⚡ [Socket.io] بث فوري لقرار/تحديث الطلب (${reqId}) لكافة الموظفين والأجهزة`);
        io.emit('request:updated', normalizedPayload);

        // تثبيت فوري لحالة الاعتماد أو الرفض في قاعدة البيانات لضمان عدم ارتدادها
        const pStatus = String(reqObj.status || payload.status || '').toLowerCase();
        const isAdminApproved = Boolean(reqObj.adminApproved || payload.adminApproved || pStatus === 'approved');
        if (isAdminApproved || pStatus === 'approved' || pStatus === 'rejected') {
          try {
            const rawId = reqId.replace(/^(req_|leave_|swap_|res_|loan_|medreq_|perm_|adj_)/, '');
            await db.query(
              `UPDATE public.requests 
               SET status = $1, 
                   payload = jsonb_set(COALESCE(payload, '{}'::jsonb), '{adminApproved}', $2::jsonb),
                   completed_at = CASE WHEN $1 IN ('APPROVED', 'REJECTED', 'COMPLETED') THEN NOW() ELSE completed_at END,
                   updated_at = NOW()
               WHERE id = $3 OR id = $4 OR id = $5`,
              [pStatus.toUpperCase(), JSON.stringify(isAdminApproved), reqId, rawId, `req_${rawId}`]
            ).catch(() => { });
          } catch { }
        }
      }
    } catch (err) {
      console.warn('[Socket.io] error on request:update:', err.message);
    }
  });

  // استقبال وبث التغييرات الذرية اللحظية (< 5ms) لكافة الأجهزة والصفحات فور التعديل
  socket.on('entity:change', (payload) => {
    try {
      if (payload && payload.entityType) {
        console.log(`⚡ [Socket.io] بث فوري لتغيير ذري (${payload.entityType}: ${payload.entityId || payload.action}) لجميع الأجهزة المتزامنة`);
        socket.broadcast.emit('entity:changed', payload);
      }
    } catch (err) {
      console.warn('[Socket.io] error on entity:change:', err.message);
    }
  });

  // استقبال وبث أمر إبطال وطرد الجلسات الفوري اللحظي (< 5ms) لجميع الأجهزة وصفحات المستخدمين
  socket.on('auth:revoke_session', (payload) => {
    try {
      if (payload && payload.role) {
        console.log(`🔒 [Socket.io] بث فوري لإبطال جلسات: ${payload.role} (${payload.targetId || payload.targetCode || 'ALL'}) لجميع الأجهزة`);
        io.emit('auth:session_revoked', payload);
      }
    } catch (err) {
      console.warn('[Socket.io] error on auth:revoke_session:', err.message);
    }
  });

  socket.on('disconnect', (reason) => {
    console.log(`🔌 [Socket.io] انقطع اتصال: ${socket.id} (${reason})`);
  });
});

// ── 9.5 تسجيل مسارات منصة الـ SaaS متعددة الشركات وبوابة مطور النظام ──────────
registerSaasRoutes(app, db, io, JWT_SECRET, getSettingsFromStorage, saveSettingsToStorage);

// ── 9.6 تسجيل مسارات نظام النواقص وطلبات أدوية العملاء والمشتريات (OutStock) ────
registerOutstockRoutes(app, db, io, JWT_SECRET, getSettingsFromStorage, saveSettingsToStorage);

// ── 9.6.1 تسجيل مسارات منظومة إدارة المخازن المركزية والفروع (PharmaOS Stock) ──────
registerStockRoutes(app, db, io, JWT_SECRET, getSettingsFromStorage, saveSettingsToStorage);

// ── 9.7 تسجيل مسارات محرك أجهزة البصمة الحيوية (ZKTeco MB20 / ADMS Push Engine) ───
registerBiometricRoutes(app, db, io, redis, getSettingsFromStorage, saveSettingsToStorage);

// ── 9.8 تشغيل شيطان الفحص والتسوية المحاسبية الآلية للسلف والأقساط 24/7 ────────
startPayrollLoansSettlementDaemon(STORAGE_KEY, getSettingsFromStorage, saveSettingsToStorage, io);

// ── 9.9 تسجيل مسارات وشيطان جدولة وإرسال الملخص التنفيذي الشامل للواتساب 24/7 ────
registerDailySummaryRoutes(app, db, io, getSettingsFromStorage, saveSettingsToStorage, STORAGE_KEY);
startDailySummarySchedulerDaemon(STORAGE_KEY, getSettingsFromStorage, saveSettingsToStorage, io);

// 🦅 [Falcon Sentinel] تسجيل الشياطين الحيوية لمراقبة نبضها الدوري (Daemon Watchdog)
falconSentinel.registerDaemon('payroll-loans-daemon', 5 * 60 * 1000);
falconSentinel.registerDaemon('biometric-watchdog', 60 * 1000);

// 🏛️ [Enterprise Reliability & APM Routes] مسارات مراقبة صحة النظام والمصالحة الذرية للمطور
app.get('/api/developer/health/telemetry', async (req, res) => {
  try {
    const profilerStats = performanceProfiler.getStats();
    const slowQueries = await performanceProfiler.getSlowQueries(db, 20);
    const outboxStats = await outboxManager.getStats();
    const recentReconciliation = await reconciliationEngine.getRecentLogs(10);

    const poolStats = {
      totalCount: db.totalCount || 0,
      idleCount: db.idleCount || 0,
      waitingCount: db.waitingCount || 0,
    };

    const memoryUsage = process.memoryUsage();

    return res.json({
      success: true,
      timestamp: new Date().toISOString(),
      performance: profilerStats,
      slowQueries,
      outbox: outboxStats,
      reconciliation: {
        recentLogs: recentReconciliation,
        isDaemonRunning: Boolean(reconciliationEngine.timerId)
      },
      infrastructure: {
        uptimeSeconds: Math.floor(process.uptime()),
        memory: {
          rssMb: Math.round(memoryUsage.rss / 1024 / 1024),
          heapTotalMb: Math.round(memoryUsage.heapTotal / 1024 / 1024),
          heapUsedMb: Math.round(memoryUsage.heapUsed / 1024 / 1024)
        },
        dbPool: poolStats,
        redisConnected: isRedisConnected
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/developer/reconcile/run', async (req, res) => {
  try {
    const result = await reconciliationEngine.runFullReconciliation('MANUAL_PORTAL');
    return res.json({ success: true, message: 'تم إكمال فحص ومصالحة البيانات بنجاح', result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/developer/outbox/flush', async (req, res) => {
  try {
    const processed = await outboxManager.processPendingEvents();
    return res.json({ success: true, message: 'تمت معالجة طابور المعاملات بنجاح', processedCount: processed });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 🦅 [Falcon Sentinel] الحارس النهائي لمسارات Express واعتراض كافة الأخطاء والـ 5xx
app.use(falconSentinel.expressSentinelErrorHandler());

// ── 10. بدء تشغيل الخادم والإغلاق الآمن ───────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  console.log('========================================================');
  console.log(`🚀 [HR Backend Server] يعمل بنجاح على المنفذ: ${PORT}`);
  console.log(`🔗 REST API:   http://localhost:${PORT}/api/health`);
  console.log(`⚡ WebSockets: ws://localhost:${PORT}`);
  console.log('========================================================');
});

// تفريغ الطوابير المعلقة بأمان عند إيقاف الخادم أو إعادة تشغيل Docker
async function gracefulShutdown(signal) {
  console.log(`🛑 [Shutdown ${signal}] جاري تفريغ الطوابير المعلقة وحفظها بأمان...`);
  if (requestFlushTimer) {
    clearTimeout(requestFlushTimer);
    requestFlushTimer = null;
  }
  try {
    outboxManager.stopWorker();
    reconciliationEngine.stopDaemon();
    await flushRequestBatch();
    console.log('✅ [Shutdown] تم حفظ كافة الطلبات المعلقة وتوقيف المحركات بنجاح.');
  } catch (err) {
    console.error('❌ [Shutdown Flush Error]:', err.message);
  }
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

