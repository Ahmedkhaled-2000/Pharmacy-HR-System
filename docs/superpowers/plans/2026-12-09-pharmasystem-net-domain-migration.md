# `pharmasystem.net` Domain Migration & IP Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Migrate all active systems from `169-58-214-20.sslip.io` and `pharmacore.site` to `https://pharmasystem.net` with temporary zero-breakage dual-domain support and strict IP access blocking (`169.58.214.20` permitted strictly for ZKTeco biometric ADMS paths + SSH port 22).

**Architecture:** Issue Let's Encrypt SSL for `pharmasystem.net` + `www.pharmasystem.net` on the VPS; move Docker `hr-backend-server` to `127.0.0.1:5001:5000` behind Nginx listening on `80`, `443`, and `5000` so ports `80`/`5000` allow only biometric ADMS paths on raw IP while `443` rejects raw IP via `ssl_reject_handshake`; migrate PostgreSQL/Redis and add silent origin migration in Web `localStorage` and Flutter `FlutterSecureStorage`.

**Tech Stack:** Nginx, Certbot, Docker Compose, Node.js/Express, React/Vite, Flutter/Dart, Electron, WinUI 3 C#, PostgreSQL 16, Redis 7.

**Spec:** [2026-12-09-pharmasystem-net-domain-migration-design.md](file:///i:/Project/HR%20last/HR%20New/docs/superpowers/specs/2026-12-09-pharmasystem-net-domain-migration-design.md)

## Global Constraints
- Zero downtime: do not drop active WhatsApp sessions (`whatsapp-auth-data`), biometric ADMS ingestion (`/iclock/*`, `/cdata`, etc. on ports 80 & 5000), or existing mobile/desktop clients during the transition period.
- Preserve custom live DB billing rows: keep `pm_instapay = 'ahmedka7led@instapay'` and `system_invoice_settings` (`PharmaSystem SaaS Solutions`, `ahmed.kahled.15.11.2000@gmail.com`) intact in PostgreSQL; update code default `pharmacore@instapay` → `pharmasystem@instapay`.
- Block `169.58.214.20` on ports `80`, `443`, `5000` for all Web/API/WhatsApp paths while allowing ADMS paths on `80`/`5000` and SSH on port `22`.

## Review Focus
1. **Localhost healthcheck breakage:** Moving Docker `hr-backend-server` off `0.0.0.0:5000` must still allow `http://127.0.0.1:5000/api/health` (used by `deploy_all.cjs`) via Nginx `listen 127.0.0.1:5000` or `allow 127.0.0.1` on Nginx `:5000`.
2. **Existing mobile devices (`FlutterSecureStorage`):** Old provisioned devices stored `https://169-58-214-20.sslip.io/api/` — both silent migration on startup AND keeping `/api/`, `/socket.io/`, `/downloads/` alive on `sslip.io` prevent lockouts.
3. **Browser `localStorage` stickiness:** Cached `pharmacy_system_url`, `app_custom_cloud_api_url`, `pharmacy_gmail_config` must auto-migrate from `sslip.io`/`pharmacore.site`/`169.58.214.20` to `https://pharmasystem.net`.
4. **Biometric USB config & Sentinel:** Keep `169.58.214.20` for ZKTeco machine `ServerIP` / ADMS proxy, while updating Sentinel internet health check host to `pharmasystem.net`.
5. **WhatsApp interactive links:** Keep `/api/` working on `sslip.io` temporarily so previously sent WhatsApp decision links remain valid while new messages emit `https://pharmasystem.net`.

---

### Task 1: Live VPS Pre-Flight Backup & SSL Certificate Issuance
- [ ] Backup live PostgreSQL (`pg_dump`), Nginx config, and VPS `docker-compose.yml`.
- [ ] Issue Let's Encrypt certificate for `pharmasystem.net` and `www.pharmasystem.net` via `certbot certonly --webroot -w /var/www/html -d pharmasystem.net -d www.pharmasystem.net` without touching active Nginx until cert is verified.

### Task 2: Codebase Migration — Backend, Web, Desktop, Mobile, Sentinel & Tests
- [ ] Update `.env`, `docker-compose.yml`, `scripts/docker-compose.new-vps.yml`, `vercel.json`, `index.html`.
- [ ] Update `server/*.js` (`hr-backend.js`, `outstock-procurement-wa-control.js`, `request-whatsapp-notifier.js`, `saas-manager.js`, `code-server-auditor.js`, `error-sentinel.js`, `biometric-manager.js`).
- [ ] Update `src/` (`apiClient.js`, `socketClient.js`, `systemUrlHelper.js` with `localStorage` migration, `nativeAppUpdater.js`, `FaceVerificationOverlay.jsx`, `WhatsAppCenterModule.jsx`, `BiometricDevicesCard.jsx`, `AndroidAppDownloadCard.jsx`, `GmailConfigCard.jsx`, `LocalBiometricInspectorModal.jsx`, `AndroidFleetControlModal.jsx`, `DeveloperPortalView.jsx`, `TenantAuthSettingsModule.jsx`, `SubscriptionBillingCard.jsx`, `whatsappRequestTemplates.js`), plus `public/docs/setup-guide.html` and `RELEASE-GUIDE.md`.
- [ ] Update `electron/main.cjs`, `src-windows/` C# files & tests, `scripts/biometric_branch_sentinel.mjs`, `tools/biometric-sentinel/`, `android/` legacy Java service, active `scripts/` HTTP references, and `tests/*.mjs`.
- [ ] Update `pharma_employee_app/` (`ApiClient`, silent `OriginMigration` in `api_client.dart` + `device_provisioning_service.dart`, `device_provisioning_screen.dart`, unit tests, bump version to `v1.2.89` Build `72`).

### Task 3: Local Verification Suite & Builds
- [ ] Run `node --check` on modified backend scripts, `node --test` on domain/whatsapp/outstock tests, `npx oxlint --quiet src`, `npm run build` (`vite build`), `flutter analyze` & `flutter test`, and build signed Android APK `v1.2.89` (Build `72`).

### Task 4: Nginx IP Isolation, Port 5000 Guard & VPS Deployment
- [ ] Update `scripts/nginx-pharma-new.conf` with strict IP blocking on 80/443/5000 (ADMS paths allowed on 80 & 5000, `127.0.0.1` allowed on 5000, `ssl_reject_handshake on` on 443 default_server), `pharmasystem.net` primary block, `www` → apex redirect, and `169-58-214-20.sslip.io` temporary Zero-Breakage block.
- [ ] Update live VPS `docker-compose.yml` (`127.0.0.1:5001:5000` + `PUBLIC_APP_URL`/`PUBLIC_SYSTEM_URL=https://pharmasystem.net`), deploy Nginx config (`nginx -t && systemctl reload nginx`), deploy backend + frontend + APK.

### Task 5: Live PostgreSQL & Redis Migration
- [ ] Update `system_auth_settings.root_domain`, `system_companies.vps_server_url`, `app_settings` JSONB URLs (preserving `pm_instapay = 'ahmedka7led@instapay'` and `system_invoice_settings`), and sync/refresh Redis cache (`hr:settings:*`).

### Task 6: Live End-to-End Verification & Graphify Update
- [ ] Verify via `curl` and `playwright-cli` on `pharmasystem.net`, `www.pharmasystem.net`, `169-58-214-20.sslip.io` (302 on `/` + 200 on `/api/health`), `169.58.214.20` blocked on `80`/`443`/`5000` for Web/API, and `169.58.214.20` ADMS biometric routes `200 OK` on both `80` and `5000`.
- [ ] Run `graphify update .` and update `GEMINI.md` changelog.
