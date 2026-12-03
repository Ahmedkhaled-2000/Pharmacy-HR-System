/**
 * Comprehensive verification test suite for:
 * - server/saas-billing-helpers.js (scrypt, quoting, discounts, affiliates, provisioning, SQL sanitization)
 * - server/saas-manager.js (auth backdoor removal, RBAC, IDOR prevention, authoritative pricing, dunning, telemetry impact, ticket SLA)
 * - Frontend/Backend static secret-leak guards
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const serverRequire = createRequire(new URL('../server/package.json', import.meta.url));
const express = serverRequire('express');

import {
  PLAN_DEFAULT_PRICES,
  hashPasswordScrypt,
  verifyPasswordScrypt,
  sanitizeNumericParam,
  calculateDiscountAmountPure,
  isDiscountEligibleForCompany,
  calculateAuthoritativeQuote,
  calculateAffiliateCommission,
  buildTenantStorageKey,
  buildSubdomainSlug,
  buildInitialTenantState,
  sanitizeSqlIdentifier
} from '../server/saas-billing-helpers.js';

import { registerSaasRoutes, generateJwtToken } from '../server/saas-manager.js';

let passed = 0;
let failed = 0;

async function runCase(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`❌ FAIL: ${name}\n   -> ${err.message}`);
  }
}

await runCase('1. Scrypt hashing verifies valid passwords & rejects wrong/empty inputs', () => {
  const hash = hashPasswordScrypt('Sovereign!2026');
  assert.ok(hash.startsWith('scrypt:'));
  assert.equal(verifyPasswordScrypt('Sovereign!2026', hash), true);
  assert.equal(verifyPasswordScrypt('developer123', hash), false);
  assert.equal(verifyPasswordScrypt('', hash), false);
  assert.equal(verifyPasswordScrypt('abc', 'abc'), true);
  assert.equal(verifyPasswordScrypt('abd', 'abc'), false);
});

await runCase('2. Authoritative quoting ignores zero DB placeholders & handles custom/free/discounts cleanly', () => {
  const starterZeroDb = calculateAuthoritativeQuote({
    planId: 'starter',
    planRow: { id: 'starter', base_price: 0 },
    durationMonths: 3
  });
  assert.equal(starterZeroDb.monthlyPrice, PLAN_DEFAULT_PRICES.starter);
  assert.equal(starterZeroDb.grossAmount, 1350);
  assert.equal(starterZeroDb.netAmount, 1350);

  const proWithPct = calculateAuthoritativeQuote({
    planId: 'pro',
    planRow: { id: 'pro', base_price: 850 },
    durationMonths: 2,
    discount: { discount_type: 'percentage', discount_value: 20 }
  });
  assert.equal(proWithPct.grossAmount, 1700);
  assert.equal(proWithPct.discountAmount, 340);
  assert.equal(proWithPct.netAmount, 1360);

  const customMod = calculateAuthoritativeQuote({
    planId: 'custom',
    durationMonths: 1,
    modulesCatalog: [
      { module_id: 'dashboard', price_monthly: 200 },
      { module_id: 'payroll', price_monthly: 350 }
    ],
    selectedModuleIds: ['dashboard', 'payroll']
  });
  assert.equal(customMod.netAmount, 550);

  const freePlan = calculateAuthoritativeQuote({ planId: 'free', durationMonths: 12 });
  assert.equal(freePlan.netAmount, 0);
  assert.equal(freePlan.isFree, true);
  assert.equal(calculateDiscountAmountPure(500, 'fixed', 9999), 500);
});

await runCase('3. Discount eligibility, affiliate commission & SQL allowlist guards', () => {
  assert.equal(isDiscountEligibleForCompany({ is_active: true, max_uses: 10, used_count: 10 }).valid, false);
  assert.equal(isDiscountEligibleForCompany({ is_active: true, target_company_id: 'comp_b' }, 'comp_a').valid, false);
  assert.equal(isDiscountEligibleForCompany({ is_active: true, target_company_id: 'all', used_count: 1, max_uses: 5 }, 'comp_a').valid, true);
  assert.equal(calculateAffiliateCommission({ netAmount: 1360, commissionPercent: 15 }), 204);
  assert.equal(sanitizeNumericParam('', null), null);
  assert.equal(sanitizeNumericParam('0', null), 0);
  assert.equal(sanitizeNumericParam('abc', 10), 10);

  const allowed = new Set(['employees', 'app_settings']);
  assert.equal(sanitizeSqlIdentifier('app_settings', allowed), 'app_settings');
  assert.throws(() => sanitizeSqlIdentifier('app_settings; DROP TABLE users;', allowed));
  assert.throws(() => sanitizeSqlIdentifier('unknown_table', allowed));
});

await runCase('4. Provisioning generates safe ASCII keys & omits legacy admin/123 credentials', () => {
  const key = buildTenantStorageKey('صيدلية الأمل', 'comp_123456');
  assert.ok(/^[a-z0-9_]+$/.test(key), `Storage key must be ASCII-safe: ${key}`);
  const sub = buildSubdomainSlug('المتحدة', 'comp_abcdef');
  assert.ok(/^[a-z0-9]+$/.test(sub));

  const state = buildInitialTenantState({
    companyName: 'صيدلية الأمل',
    companyCode: 'AMAL-1',
    companyId: 'comp_123',
    ownerUsername: 'DrAhmed',
    ownerPassword: 'StrongPassword99',
    planId: 'pro',
    enabledModules: ['dashboard', 'payroll'],
    branches: [{ id: 'br_1', name: 'الفرع الرئيسي', code: 'BR-01' }]
  });
  assert.equal(state.orgSettings.ownerUsername, 'drahmed');
  assert.equal(state.orgSettings.adminPassword, undefined);
  assert.equal(state.branches.length, 1);
});

await runCase('5. Mounted saas-manager enforces scrypt auth, RBAC, IDOR, authoritative pricing & grace=0', async () => {
  const secret = 'test_jwt_secret_key_for_saas_suite_2026';
  const storedDevHash = hashPasswordScrypt('VerifiedStrongPass#2026');
  const savedQueries = [];

  const mockDb = {
    query: async (sql, params = []) => {
      savedQueries.push({ sql: String(sql), params });
      const text = String(sql);

      if (text.includes('CREATE TABLE') || text.includes('ALTER TABLE') || text.includes('INSERT INTO public.system_plans') || text.includes('INSERT INTO public.system_modules') || text.includes('INSERT INTO public.developer_system_config')) {
        return { rows: [], rowCount: 0 };
      }
      if (text.includes("WHERE config_key = 'auth_credentials'")) {
        return {
          rows: [{
            config_value: {
              username: 'developer',
              password_hash: storedDevHash
            }
          }]
        };
      }
      if (text.includes('SELECT * FROM public.system_companies WHERE id = $1')) {
        if (params[0] === 'comp_alpha') {
          return {
            rows: [{
              id: 'comp_alpha',
              company_name: 'Alpha Pharmacy',
              company_code: 'ALP-1',
              storage_key: 'tenant_alp_1',
              plan_id: 'pro',
              status: 'active',
              grace_period_days: 7
            }]
          };
        }
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('SELECT * FROM public.system_tickets WHERE id = $1 AND company_id = $2')) {
        return { rows: [], rowCount: 0 }; // comp_alpha cannot access comp_beta's ticket
      }
      if (text.includes('FROM public.system_plans WHERE id = $1')) {
        return { rows: [{ id: 'pro', base_price: 850, included_modules: ['dashboard', 'payroll'] }] };
      }
      if (text.includes('FROM public.system_discounts')) {
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('SELECT id FROM public.system_companies WHERE company_code = $1 OR owner_username = $2')) {
        return { rows: [], rowCount: 0 };
      }
      if (text.includes('INSERT INTO public.system_companies')) {
        return { rows: [{ id: params[0], company_code: params[2], storage_key: params[3], grace_period_days: params[13] }] };
      }
      if (text.includes('SELECT * FROM public.system_companies') && text.includes("plan_id != 'free'")) {
        return {
          rows: [{
            id: 'comp_alpha',
            company_name: 'Alpha Pharmacy',
            company_code: 'ALP-1',
            phone: '201012345678',
            plan_id: 'pro',
            status: 'active',
            subscription_end: new Date(Date.now() + 2 * 86400000).toISOString(),
            grace_period_days: 5
          }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  const mockIo = {
    emit: () => {},
    to: () => ({ emit: () => {} })
  };

  const app = express();
  app.use(express.json());
  registerSaasRoutes(
    app,
    mockDb,
    mockIo,
    secret,
    async () => null,
    async () => {}
  );

  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 5a. Legacy backdoor rejected
    const backdoorRes = await fetch(`${baseUrl}/api/developer/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'developer', password: 'developer123' })
    });
    assert.equal(backdoorRes.status, 401);

    const legacy2Res = await fetch(`${baseUrl}/api/developer/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'developer', password: 'Dev@Admin#2026!' })
    });
    assert.equal(legacy2Res.status, 401);

    // 5b. Valid scrypt developer login succeeds
    const validLoginRes = await fetch(`${baseUrl}/api/developer/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'developer', password: 'VerifiedStrongPass#2026' })
    });
    assert.equal(validLoginRes.status, 200);
    const loginData = await validLoginRes.json();
    assert.equal(loginData.success, true);
    assert.ok(loginData.token);

    // 5c. Developer endpoint rejects unauthenticated (401) & tenant user (403)
    const unauthDunning = await fetch(`${baseUrl}/api/developer/billing/run-dunning`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dry_run: true })
    });
    assert.equal(unauthDunning.status, 401);

    const tenantToken = generateJwtToken({ role: 'owner', company_id: 'comp_alpha', storage_key: 'tenant_alp_1' }, secret, 3600);
    const forbiddenImpact = await fetch(`${baseUrl}/api/developer/telemetry/impact`, {
      headers: { Authorization: `Bearer ${tenantToken}` }
    });
    assert.equal(forbiddenImpact.status, 403);

    // 5d. Tenant IDOR blocked (comp_alpha token cannot view comp_beta subscription or reply to another tenant's ticket)
    const idorSubRes = await fetch(`${baseUrl}/api/tenant/subscription-details?company_id=comp_beta`, {
      headers: { Authorization: `Bearer ${tenantToken}` }
    });
    assert.equal(idorSubRes.status, 403);

    const idorTicketRes = await fetch(`${baseUrl}/api/tenant/tickets/tkt_other/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tenantToken}` },
      body: JSON.stringify({ message: 'hijack' })
    });
    assert.equal(idorTicketRes.status, 404);

    // 5e. Authoritative Dunning Dry Run succeeds for Developer token
    const dunningRes = await fetch(`${baseUrl}/api/developer/billing/run-dunning`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loginData.token}` },
      body: JSON.stringify({ dry_run: true, send_whatsapp: false })
    });
    assert.equal(dunningRes.status, 200);
    const dunningData = await dunningRes.json();
    assert.equal(dunningData.success, true);
    assert.equal(dunningData.candidates.length, 1);
    assert.equal(dunningData.candidates[0].company_id, 'comp_alpha');
    assert.equal(dunningData.candidates[0].sent, false);
    assert.equal(dunningData.reminded_count, 0);

    // 5f. Register company ignores client calculated_amount tampering and persists authoritative quote
    const regRes = await fetch(`${baseUrl}/api/auth/register-company`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        company_name: 'Tamper Guard Pharmacy',
        company_code: 'GUARD-1',
        phone: '01099887766',
        owner_username: 'owner_guard',
        owner_password: 'Password!99',
        plan_id: 'pro',
        months: 2,
        calculated_amount: 1, // Attempted price tampering
        payment_proof_url: 'data:image/png;base64,iVBORw0KGgo='
      })
    });
    assert.equal(regRes.status, 200);
    const regData = await regRes.json();
    assert.equal(regData.success, true);
    assert.equal(regData.pending_verification, true);
    const renewalInsert = savedQueries.find((q) => q.sql.includes('INSERT INTO public.system_renewal_requests'));
    assert.ok(renewalInsert, 'Must insert verification request when payment_proof_url provided');
    assert.equal(renewalInsert.params[8], 1700, 'Must bill 2 * 850 = 1700 instead of tampered 1');

    // 5g. POST /api/developer/companies preserves grace_period_days = 0
    savedQueries.length = 0;
    const createCompRes = await fetch(`${baseUrl}/api/developer/companies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${loginData.token}` },
      body: JSON.stringify({
        company_name: 'Zero Grace Pharmacy',
        company_code: 'ZERO-0',
        owner_username: 'owner_zero',
        owner_password: 'ZeroPass!2026',
        plan_id: 'pro',
        subscription_months: 1,
        grace_period_days: 0
      })
    });
    assert.equal(createCompRes.status, 200);
    const compInsert = savedQueries.find((q) => q.sql.includes('INSERT INTO public.system_companies'));
    assert.ok(compInsert);
    assert.equal(compInsert.params[11], 0, 'grace_period_days=0 must not be coerced to 7');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

await runCase('6. Static guard confirms zero hardcoded developer passwords/backdoors leaked', () => {
  const clientFiles = [
    path.resolve('src/routes/AppRoutes.jsx'),
    path.resolve('src/utils/apiClient.js'),
    path.resolve('src/components/developer/DeveloperAuthGate.jsx')
  ];
  for (const filePath of clientFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(content.includes('developer123'), false, `Hardcoded developer123 found in ${filePath}`);
    assert.equal(content.includes('Dev@Admin#2026!'), false, `Hardcoded Dev@Admin#2026! found in ${filePath}`);
    assert.equal(content.includes('Dev@Master#2026'), false, `Hardcoded Dev@Master#2026 found in ${filePath}`);
  }
  const serverFiles = [
    path.resolve('server/saas-manager.js'),
    path.resolve('server/hr-backend.js')
  ];
  for (const filePath of serverFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(content.includes('developer123'), false, `Backdoor developer123 found in ${filePath}`);
    assert.equal(content.includes('Dev@Admin#2026!'), false, `Backdoor Dev@Admin#2026! found in ${filePath}`);
  }
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
