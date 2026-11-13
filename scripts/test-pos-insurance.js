/**
 * scripts/test-pos-insurance.js
 * اختبار التحقق من محرك حسابات التأمين واستبعاد مستحضرات التجميل
 */
import assert from 'node:assert';
import { calculateInsuranceSplit } from '../src/services/posInsuranceService.js';

console.log('====================================================');
console.log('🧪 POS INSURANCE & CO-PAY ENGINE: UNIT TESTS');
console.log('====================================================\n');

// Test Cart:
// 1. Medication (Paracetamol): 100 EGP
// 2. Medication (Antibiotic): 200 EGP
// 3. Cosmetics (Sunscreen Cream): 150 EGP
const cart = [
  { productId: 'm1', tradeNameAr: 'بانادول أقراص', category: 'أدوية', lineTotal: 100.00 },
  { productId: 'm2', tradeNameAr: 'أوجمنتين 1 جم', category: 'أدوية', lineTotal: 200.00 },
  { productId: 'c1', tradeNameAr: 'كريم واقي شمس', category: 'تجميل', lineTotal: 150.00 }
];

// Syndicate Policy: 20% co-pay
const policy = {
  id: 'pol_test_synd',
  name: 'نقابة المهندسين (تحمل 20%)',
  copay_percent: 20.00,
  max_claim_limit: 500.00
};

console.log('▶️ [1/3] Testing Insurance Co-pay & Cosmetics Exclusion...');
const split = calculateInsuranceSplit(cart, policy);

// Total is 450 EGP
assert.strictEqual(split.subtotal, 450);
// Covered medications: 100 + 200 = 300 EGP
assert.strictEqual(split.coveredSubtotal, 300);
// Excluded cosmetics: 150 EGP
assert.strictEqual(split.excludedSubtotal, 150);

// Patient copay on medications: 20% of 300 = 60 EGP
// Patient pays 100% of cosmetics = 150 EGP
// Total Patient Payable: 60 + 150 = 210 EGP
assert.strictEqual(split.patientTotal, 210);

// Insurance covered: 80% of 300 = 240 EGP
assert.strictEqual(split.insuranceTotal, 240);
console.log('  ✅ Cosmetics strictly excluded from coverage; patient pays 210 EGP, insurance covers 240 EGP.\n');

console.log('▶️ [2/3] Testing Ceiling / Claim Limit Enforcement...');
const cappedPolicy = {
  id: 'pol_capped',
  name: 'تأمين بسقف محدد',
  copay_percent: 10.00, // 90% insurance = 270 EGP
  max_claim_limit: 200.00 // Cap at 200 EGP
};

const cappedSplit = calculateInsuranceSplit(cart, cappedPolicy);
assert.strictEqual(cappedSplit.insuranceTotal, 200, 'Insurance must be capped at 200 EGP');
// 300 total medication: insurance covers 200 -> patient covers 100 + 150 cosmetics = 250 EGP
assert.strictEqual(cappedSplit.patientTotal, 250, 'Patient must absorb the overflow beyond ceiling');
console.log('  ✅ Claim ceiling overflow successfully shifted to patient share.\n');

console.log('▶️ [3/3] Testing Null / Disabled Policy Handling...');
const nullSplit = calculateInsuranceSplit(cart, null);
assert.strictEqual(nullSplit.hasInsurance, false);
assert.strictEqual(nullSplit.patientTotal, 450);
assert.strictEqual(nullSplit.insuranceTotal, 0);
console.log('  ✅ Null policy defaults to 100% patient total with zero crash.\n');

console.log('====================================================');
console.log('🎉 ALL 3 INSURANCE & CO-PAY ENGINE TESTS PASSED 100%!');
console.log('====================================================');

