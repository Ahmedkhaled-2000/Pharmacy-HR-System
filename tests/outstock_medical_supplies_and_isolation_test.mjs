import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeOutstockItemType,
  getOutstockItemTypeMeta,
  hasMedicalSuppliesPermission,
  hasPaperworkPermission
} from '../src/utils/outstockItemTypeHelper.js';
import { normalizeOutstockItemType as normalizeBackendItemType } from '../server/eda-drugeye-catalog.js';

let passed = 0;
const totalTests = 9;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    console.error(`❌ FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

test('1. Frontend & Backend normalizeOutstockItemType classify all 4 types identically', () => {
  assert.equal(normalizeOutstockItemType('cosmetics'), 'cosmetics');
  assert.equal(normalizeOutstockItemType('مستحضرات تجميل'), 'cosmetics');
  assert.equal(normalizeOutstockItemType('medical_supplies'), 'medical_supplies');
  assert.equal(normalizeOutstockItemType('مستلزمات طبية'), 'medical_supplies');
  assert.equal(normalizeOutstockItemType('paperwork'), 'paperwork');
  assert.equal(normalizeOutstockItemType('stationery'), 'paperwork');
  assert.equal(normalizeOutstockItemType('ورقيات ومطبوعات'), 'paperwork');
  assert.equal(normalizeOutstockItemType('medication'), 'medication');
  assert.equal(normalizeOutstockItemType(''), 'medication');
  assert.equal(normalizeOutstockItemType({ category: 'المستلزمات الطبية' }), 'medical_supplies');
  assert.equal(normalizeOutstockItemType({ category: 'الورقيات والمطبوعات' }), 'paperwork');
  assert.equal(normalizeOutstockItemType({ item_type: 'cosmetics' }), 'cosmetics');

  assert.equal(normalizeBackendItemType('cosmetics'), 'cosmetics');
  assert.equal(normalizeBackendItemType('medical_supplies'), 'medical_supplies');
  assert.equal(normalizeBackendItemType('paperwork'), 'paperwork');
  assert.equal(normalizeBackendItemType('', 'المستلزمات الطبية', 'مستلزمات طبية'), 'medical_supplies');
  assert.equal(normalizeBackendItemType('', 'الورقيات والمطبوعات', 'ورقيات'), 'paperwork');
  assert.equal(normalizeBackendItemType('medication'), 'medication');
});

test('2. getOutstockItemTypeMeta returns distinct badges & pure-light color tokens for all 4 types', () => {
  const cosm = getOutstockItemTypeMeta('cosmetics');
  assert.equal(cosm.type, 'cosmetics');
  assert.ok(cosm.badgeLabel.includes('مستحضر'));

  const supplies = getOutstockItemTypeMeta('medical_supplies');
  assert.equal(supplies.type, 'medical_supplies');
  assert.ok(supplies.badgeLabel.includes('مستلزمات'));

  const paper = getOutstockItemTypeMeta('paperwork');
  assert.equal(paper.type, 'paperwork');
  assert.ok(paper.badgeLabel.includes('ورقيات'));

  const med = getOutstockItemTypeMeta('medication');
  assert.equal(med.type, 'medication');
  assert.ok(med.badgeLabel.includes('دوائي'));
});

test('3. can_view_medical_supplies & can_view_paperwork are false by default for procurement officers & enabled for manager/owner', () => {
  // Default procurement officer -> false for both
  assert.equal(hasMedicalSuppliesPermission({ role: 'procurement_officer', permissions: {} }), false);
  assert.equal(hasPaperworkPermission({ role: 'procurement_officer', permissions: {} }), false);
  assert.equal(hasPaperworkPermission({ role: 'outstock_procurement_officer', permissions: { can_view_orders: true } }), false);

  // Explicitly granted independently
  assert.equal(hasMedicalSuppliesPermission({ role: 'procurement_officer', permissions: { can_view_medical_supplies: true } }), true);
  assert.equal(hasPaperworkPermission({ role: 'procurement_officer', permissions: { can_view_medical_supplies: true } }), false);
  assert.equal(hasPaperworkPermission({ role: 'procurement_officer', permissions: { can_view_paperwork: true } }), true);

  // Cosmetics officer -> always false
  assert.equal(hasMedicalSuppliesPermission({ role: 'cosmetics_officer', permissions: { can_view_medical_supplies: true, category_scope: 'cosmetics' } }), false);
  assert.equal(hasPaperworkPermission({ role: 'cosmetics_officer', permissions: { can_view_paperwork: true, category_scope: 'cosmetics' } }), false);

  // Manager & Owner -> always true
  assert.equal(hasMedicalSuppliesPermission({ role: 'procurement_manager', permissions: {} }), true);
  assert.equal(hasPaperworkPermission({ role: 'procurement_manager', permissions: {} }), true);
  assert.equal(hasPaperworkPermission({ role: 'owner', permissions: {} }), true);
});

test('4. NewCustomerOrderModal includes medical_supplies & paperwork WITHOUT auto-selecting itemType inside handleMedicationSelect', () => {
  const modalSrc = fs.readFileSync(path.resolve('src/components/outstock/pharmacy/NewCustomerOrderModal.jsx'), 'utf8');
  const selectMatch = modalSrc.match(/const handleMedicationSelect = [\s\S]*?\n  \};/);
  assert.ok(selectMatch, 'handleMedicationSelect should exist');
  assert.equal(/itemType\s*:/.test(selectMatch[0]), false, 'handleMedicationSelect must NOT auto-assign itemType');
  assert.ok(modalSrc.includes("'medical_supplies'"), 'NewCustomerOrderModal must include medical_supplies button');
  assert.ok(modalSrc.includes("'paperwork'"), 'NewCustomerOrderModal must include paperwork button');
});

test('5. ProcurementOrdersTab removes medication_and_supplies pill, uses 3-way combined filter as default & adds paperwork filter', () => {
  const procSrc = fs.readFileSync(path.resolve('src/components/outstock/procurement/ProcurementOrdersTab.jsx'), 'utf8');
  assert.equal(procSrc.includes("setCategoryFilter('medication_and_supplies')"), false, 'Old medication_and_supplies button must be removed');
  assert.ok(procSrc.includes("medication_supplies_paperwork"), 'Combined 3-way filter must exist');
  assert.ok(procSrc.includes("setCategoryFilter('paperwork')"), 'Paperwork filter button must exist');
  assert.ok(procSrc.includes("setCategoryFilter('medication_supplies_paperwork')"), '3-way filter button must exist');
});

test('6. ProcurementUnavailableTab uses categoryScope, filters cosmetics strictly, supports paperwork & renders badge', () => {
  const unavailSrc = fs.readFileSync(path.resolve('src/components/outstock/procurement/ProcurementUnavailableTab.jsx'), 'utf8');
  assert.ok(unavailSrc.includes('categoryScope = null'));
  assert.ok(unavailSrc.includes("if (isCosmeticsScope) {\n        if (itemType !== 'cosmetics') return false;"));
  assert.ok(unavailSrc.includes('canViewPaperwork'));
  assert.equal(unavailSrc.includes('value="medication_and_supplies"'), false, 'Old medication_and_supplies option must be removed');
  assert.ok(unavailSrc.includes('typeMeta.badgeLabel'));
});

test('7. Server outstock-manager.js enforces isolation & suspended medical_supplies / paperwork permissions at SQL level', () => {
  const srvSrc = fs.readFileSync(path.resolve('server/outstock-manager.js'), 'utf8');
  assert.ok(srvSrc.includes('ADD COLUMN IF NOT EXISTS item_type VARCHAR(50)'));
  assert.ok(srvSrc.includes('resolveUserOutstockAccessFlags'));
  assert.ok(srvSrc.includes('buildItemTypeSqlFilter'));
  assert.ok(srvSrc.includes('can_view_medical_supplies'));
  assert.ok(srvSrc.includes('can_view_paperwork'));
  assert.ok(srvSrc.includes("medication_supplies_paperwork"));
  assert.ok(srvSrc.includes('[ورقيات 📄]'));
});

test('8. PaperworkProductModal exists, allows free open units (no fixed unit preset select), and integrates with Catalog', () => {
  const pwSrc = fs.readFileSync(path.resolve('src/components/outstock/common/PaperworkProductModal.jsx'), 'utf8');
  const ownerSrc = fs.readFileSync(path.resolve('src/components/outstock/owner/OwnerMedicationsPricingTab.jsx'), 'utf8');
  assert.equal(pwSrc.includes('SUPPLY_UNITS'), false, 'Paperwork card must NOT restrict unit options');
  assert.equal(pwSrc.includes('PAPERWORK_UNITS'), false, 'Paperwork card must NOT define fixed paperwork unit list');
  assert.ok(pwSrc.includes("item_type: 'paperwork'"));
  assert.ok(ownerSrc.includes('PaperworkProductModal'));
  assert.ok(ownerSrc.includes("setNewItemType('paperwork')"));
});

test('9. ProcurementTeamTab persists can_view_paperwork defaulting to false and enabled per member', () => {
  const teamSrc = fs.readFileSync(path.resolve('src/components/outstock/procurement/ProcurementTeamTab.jsx'), 'utf8');
  assert.ok(teamSrc.includes('can_view_paperwork: false'));
  assert.ok(teamSrc.includes('صلاحية ظهور أصناف الورقيات والمطبوعات'));
});

console.log(`\n🎉 Summary: ${passed}/${totalTests} tests passed.`);
