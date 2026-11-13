import assert from 'assert';
import express from 'express';
import { generateJwtToken, registerSaasRoutes } from '../server/saas-manager.js';

console.log('🧪 Starting Multi-Tenant Authentication & Mobile Provisioning Simulation Suite...\n');

const JWT_SECRET = 'TEST_SECRET_KEY_123456';
const devToken = generateJwtToken({ role: 'developer', username: 'dev_admin' }, JWT_SECRET);

const mockDb = {
  authSettings: {
    id: 'global_auth_config',
    company_code_mode: 'optional',
    enable_phone_global_login: true,
    enable_workspace_switcher: true,
    enable_subdomain_routing: true,
    enable_mobile_tenant_binding: true,
    root_domain: 'pharmacore.site'
  },
  companies: [
    {
      id: 'comp_primary_default',
      company_name: 'صيدليات الأمل',
      company_code: 'COMP-PRIMARY',
      subdomain: 'alamal',
      pairing_short_code: 'AMAL-9421',
      primary_brand_color: '#0d9488',
      android_fleet_policies: { require_biometrics: true, allow_kiosk_mode: true },
      status: 'active'
    },
    {
      id: 'comp_alhayat_2',
      company_name: 'مجموعة صيدليات الحياة',
      company_code: 'COMP-HAYAT',
      subdomain: 'alhayat',
      pairing_short_code: 'HAYAT-3810',
      primary_brand_color: '#2563eb',
      android_fleet_policies: { require_biometrics: false, allow_kiosk_mode: true },
      status: 'active'
    }
  ],
  devices: [],

  async query(sql, params = []) {
    const s = sql.trim();
    if (s.includes('FROM public.system_auth_settings')) {
      return { rows: [this.authSettings] };
    }
    if (s.includes('system_auth_settings') && (s.includes('INSERT') || s.includes('UPDATE'))) {
      if (params[0]) this.authSettings.company_code_mode = params[0];
      if (params[1] !== undefined) this.authSettings.enable_phone_global_login = params[1];
      if (params[2] !== undefined) this.authSettings.enable_workspace_switcher = params[2];
      if (params[3] !== undefined) this.authSettings.enable_subdomain_routing = params[3];
      if (params[4] !== undefined) this.authSettings.enable_mobile_tenant_binding = params[4];
      if (params[5]) this.authSettings.root_domain = params[5];
      return { rows: [this.authSettings] };
    }
    if (s.includes('FROM public.system_companies WHERE id = $1')) {
      const c = this.companies.find(comp => comp.id === params[0]);
      return { rows: c ? [c] : [] };
    }
    if (s.includes('FROM public.system_companies') && s.includes('UPPER(pairing_short_code)')) {
      const val = (params[0] || '').toUpperCase();
      const c = this.companies.find(comp => 
        (comp.pairing_short_code || '').toUpperCase() === val ||
        (comp.company_code || '').toUpperCase() === val ||
        (comp.subdomain || '').toUpperCase() === val
      );
      return { rows: c ? [c] : [] };
    }
    if (s.includes('FROM public.system_companies') && s.includes('LOWER(subdomain)')) {
      const c = this.companies.find(comp => (comp.subdomain || '').toLowerCase() === (params[0] || '').toLowerCase());
      return { rows: c ? [c] : [] };
    }
    if (s.includes('FROM public.system_companies')) {
      return { rows: this.companies };
    }
    if (s.includes('INSERT INTO public.system_mobile_devices')) {
      const dev = {
        id: params[0],
        company_id: params[1],
        device_fingerprint: params[2],
        device_model: params[3],
        app_version: params[4],
        status: 'active',
        pairing_method: params[6],
        ip_address: params[7],
        created_at: new Date().toISOString()
      };
      this.devices.push(dev);
      return { rows: [dev] };
    }
    if (s.includes('FROM public.system_mobile_devices WHERE device_fingerprint = $1')) {
      const d = this.devices.find(dev => dev.device_fingerprint === params[0]);
      return { rows: d ? [d] : [] };
    }
    if (s.includes('FROM public.system_mobile_devices WHERE id = $1')) {
      const d = this.devices.find(dev => dev.id === params[0]);
      return { rows: d ? [d] : [] };
    }
    if (s.includes('system_mobile_devices') && s.includes('SELECT')) {
      const rows = this.devices.map(d => {
        const comp = this.companies.find(c => c.id === d.company_id);
        return { ...d, company_name: comp?.company_name, company_code: comp?.company_code, subdomain: comp?.subdomain };
      });
      return { rows };
    }
    if (s.includes('UPDATE public.system_mobile_devices SET status = $1')) {
      const dev = this.devices.find(d => d.id === params[1]);
      if (dev) dev.status = params[0];
      return { rows: dev ? [dev] : [] };
    }
    return { rows: [] };
  }
};

const mockIo = {
  emit: () => {}
};

async function runSimulation() {
  const app = express();
  app.use(express.json());

  registerSaasRoutes(app, mockDb, mockIo, JWT_SECRET, () => ({ branches: [] }), () => {});

  const server = app.listen(0);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  console.log(`📡 Local Test Server running on port ${port}...\n`);

  try {
    // 1. Test GET /api/system/auth-settings
    console.log('Test 1: Public Tenant Auth Settings Endpoint...');
    const r1 = await fetch(`${baseUrl}/api/system/auth-settings`);
    const d1 = await r1.json();
    assert.strictEqual(d1.success, true);
    assert.strictEqual(d1.settings.company_code_mode, 'optional');
    assert.strictEqual(d1.settings.enable_subdomain_routing, true);
    console.log('✅ GET /api/system/auth-settings returned valid settings:', {
      mode: d1.settings.company_code_mode,
      subdomain_routing: d1.settings.enable_subdomain_routing
    });

    // 2. Test PUT /api/developer/auth-settings
    console.log('\nTest 2: Developer Updating Auth Policies...');
    const r2 = await fetch(`${baseUrl}/api/developer/auth-settings`, {
      method: 'PUT',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${devToken}`
      },
      body: JSON.stringify({
        company_code_mode: 'required',
        enable_phone_global_login: true,
        enable_workspace_switcher: true,
        enable_subdomain_routing: true,
        enable_mobile_tenant_binding: true,
        root_domain: 'pharmacore.site'
      })
    });
    const d2 = await r2.json();
    assert.strictEqual(d2.success, true);
    assert.strictEqual(mockDb.authSettings.company_code_mode, 'required');
    console.log('✅ PUT /api/developer/auth-settings updated mode to:', mockDb.authSettings.company_code_mode);

    // 3. Test GET /api/developer/companies/:id/provision-token
    console.log('\nTest 3: Generating Mobile Provisioning Token & Magic Link...');
    const r3 = await fetch(`${baseUrl}/api/developer/companies/comp_alhayat_2/provision-token`, {
      headers: { 'Authorization': `Bearer ${devToken}` }
    });
    const d3 = await r3.json();
    assert.strictEqual(d3.success, true);
    const shortCode = d3.pairing_short_code || d3.pairingShortCode;
    const qrPayload = d3.qr_payload || d3.qrPayload;
    const magicLink = d3.magic_link || d3.magicLink;
    assert(shortCode, 'Must return pairing_short_code');
    assert(qrPayload, 'Must return qr_payload');
    assert(magicLink, 'Must return magic_link');
    console.log(`✅ Provisioning token generated:`);
    console.log(`   - Short Code: ${shortCode}`);
    console.log(`   - Subdomain: ${d3.subdomain}`);
    console.log(`   - Magic Link: ${magicLink}`);

    // 4. Test POST /api/provision/pair
    console.log('\nTest 4: Android Device One-Time Pairing Handshake...');
    const testFp = 'ANDROID-SIM-DEVICE-001';
    const r4 = await fetch(`${baseUrl}/api/provision/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairingCode: shortCode,
        deviceFingerprint: testFp,
        deviceModel: 'Samsung Knox Handheld',
        appVersion: '2.5.0'
      })
    });
    const d4 = await r4.json();
    assert.strictEqual(d4.success, true);
    assert.strictEqual(d4.company.id, 'comp_alhayat_2');
    assert.strictEqual(d4.company.name, 'مجموعة صيدليات الحياة');
    assert.strictEqual(mockDb.devices.length, 1);
    console.log(`✅ Mobile device paired and stored: ${d4.device.fingerprint} -> ${d4.company.name}`);

    // 5. Test GET /api/developer/mobile-devices
    console.log('\nTest 5: Developer Listing Mobile Devices...');
    const r5 = await fetch(`${baseUrl}/api/developer/mobile-devices`, {
      headers: { 'Authorization': `Bearer ${devToken}` }
    });
    const d5 = await r5.json();
    assert.strictEqual(d5.success, true);
    assert.strictEqual(d5.devices.length, 1);
    console.log(`✅ Developer Portal fetched ${d5.devices.length} registered mobile devices`);

    // 6. Test Remote Management: POST /api/developer/mobile-devices/:id/action (Block device)
    console.log('\nTest 6: Developer Remote Management (Block Device)...');
    const deviceId = mockDb.devices[0].id;
    const r6 = await fetch(`${baseUrl}/api/developer/mobile-devices/${deviceId}/action`, {
      method: 'POST',
      headers: { 
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${devToken}`
      },
      body: JSON.stringify({ action: 'block' })
    });
    const d6 = await r6.json();
    assert.strictEqual(d6.success, true);
    assert.strictEqual(mockDb.devices[0].status, 'blocked');
    console.log('✅ Remote device status updated to:', mockDb.devices[0].status);

    // 7. Verify Blocked Device pairing / authentication rejection
    console.log('\nTest 7: Verification of Blocked Device Access Control...');
    const r7 = await fetch(`${baseUrl}/api/provision/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairingCode: shortCode,
        deviceFingerprint: testFp
      })
    });
    const d7 = await r7.json();
    assert.strictEqual(d7.success, false);
    assert(d7.error && d7.error.includes('حظر'), 'Error should indicate device is blocked');
    console.log(`✅ Blocked device rejected as expected: "${d7.error}"`);

    console.log('\n🎉 ALL 7 END-TO-END MULTI-TENANT SIMULATION TESTS PASSED 100%!');
  } finally {
    server.close();
  }
}

runSimulation().catch(err => {
  console.error('❌ Simulation Test Failed:', err);
  process.exit(1);
});
