/**
 * scripts/test-pos-atomic-deduction.js
 * اختبار التحقق الذري من خصم التشغيلات ودفتر الأستاذ لنقاط البيع (FEFO & Atomic Ledger Invariants)
 */
import assert from 'node:assert';
import crypto from 'node:crypto';

console.log('====================================================');
console.log('🧪 PHARMAOS POS & STOCK: ATOMIC DEDUCTION UNIT TESTS');
console.log('====================================================\n');

// 1. محاكاة عميل قاعدة بيانات متوافق مع PG لمعالجة اختبارات المعاملات الذرية
class MockPgClient {
  constructor() {
    this.batches = new Map();
    this.balances = new Map();
    this.ledger = [];
    this.inTransaction = false;
  }

  async query(sql, params = []) {
    const s = sql.trim().toUpperCase();

    if (s.startsWith('BEGIN')) {
      this.inTransaction = true;
      return { rows: [] };
    }
    if (s.startsWith('COMMIT') || s.startsWith('ROLLBACK')) {
      this.inTransaction = false;
      return { rows: [] };
    }

    // 1. SELECT from inventory_batches
    if (s.includes('FROM PUBLIC.INVENTORY_BATCHES') && s.includes('WHERE ID = $1')) {
      const batchId = params[0];
      const b = this.batches.get(batchId);
      return { rows: b ? [{ ...b }] : [] };
    }

    // 2. SELECT available batches FEFO
    if (s.includes('FROM PUBLIC.INVENTORY_BALANCES B') && s.includes('ORDER BY')) {
      const locId = params[0];
      const medId = params[1];
      const rows = [];
      for (const [key, bal] of this.balances.entries()) {
        if (bal.location_id === locId && bal.medication_id === medId && bal.quantity_on_hand > 0) {
          const batch = this.batches.get(bal.batch_id) || {};
          rows.push({
            balance_id: key,
            batch_id: bal.batch_id,
            quantity_on_hand: bal.quantity_on_hand,
            expiry_date: batch.expiry_date || '2099-12-31',
            cost_price: batch.cost_price || 0
          });
        }
      }
      rows.sort((a, b) => new Date(a.expiry_date) - new Date(b.expiry_date));
      return { rows };
    }

    // 3. INSERT INTO inventory_ledger
    if (s.includes('INSERT INTO PUBLIC.INVENTORY_LEDGER')) {
      const [
        transactionId, idempotencyKey, movementType, locationId,
        medicationId, batchId, numQty, numUnitCost, numTotalCost,
        documentType, documentNumber, documentId, sourceBranchId,
        targetBranchId, performedById, performedByName,
        performedByRole, notes
      ] = params;

      const exists = this.ledger.find(entry => entry.idempotency_key === idempotencyKey);
      if (exists) {
        return { rows: [] }; // ON CONFLICT DO NOTHING -> 0 rows returned
      }

      const newId = this.ledger.length + 1;
      this.ledger.push({
        id: newId,
        transaction_id: transactionId,
        idempotency_key: idempotencyKey,
        movement_type: movementType,
        location_id: locationId,
        medication_id: medicationId,
        batch_id: batchId,
        quantity_base: numQty,
        unit_cost: numUnitCost,
        total_cost: numTotalCost,
        document_type: documentType,
        document_number: documentNumber,
        notes
      });
      return { rows: [{ id: newId }] };
    }

    // 4. INSERT INTO inventory_balances (UPSERT)
    if (s.includes('INSERT INTO PUBLIC.INVENTORY_BALANCES')) {
      const [balanceId, locationId, medicationId, batchId, numQty, numUnitCost] = params;
      const key = `${locationId}_${medicationId}_${batchId || 'default'}`;
      let current = this.balances.get(key) || {
        id: balanceId,
        location_id: locationId,
        medication_id: medicationId,
        batch_id: batchId,
        quantity_on_hand: 0,
        avg_unit_cost: 0
      };

      current.quantity_on_hand = parseFloat((current.quantity_on_hand + numQty).toFixed(4));
      current.avg_unit_cost = numUnitCost || current.avg_unit_cost;
      this.balances.set(key, current);
      return { rows: [{ id: balanceId }] };
    }

    // 5. Check allow_negative_stock
    if (s.includes('SELECT ALLOW_NEGATIVE_STOCK FROM PUBLIC.INVENTORY_LOCATIONS')) {
      return { rows: [{ allow_negative_stock: true }] };
    }

    return { rows: [] };
  }
}

// استيراد الدوال المركزية
import { deductStockAtomic, recordLedgerMovement } from '../server/stock-manager.js';

async function runTestSuite() {
  const client = new MockPgClient();
  const testMedId = 'med_paracetamol_500';
  const testBatchId1 = 'batch_para_2027';
  const testBatchId2 = 'batch_para_2028';
  const testLocId = 'loc_branch_main';

  // Seed batches
  client.batches.set(testBatchId1, {
    id: testBatchId1,
    medication_id: testMedId,
    batch_number: 'B2027-01',
    expiry_date: '2027-06-01',
    cost_price: 15.00
  });

  client.batches.set(testBatchId2, {
    id: testBatchId2,
    medication_id: testMedId,
    batch_number: 'B2028-09',
    expiry_date: '2028-09-01',
    cost_price: 16.50
  });

  // Seed initial balances: 5 in Batch 1, 10 in Batch 2
  await recordLedgerMovement(client, {
    idempotencyKey: 'init_b1',
    movementType: 'initial_balance',
    locationId: testLocId,
    medicationId: testMedId,
    batchId: testBatchId1,
    quantityBase: 5,
    unitCost: 15.00,
    documentType: 'receipt',
    documentNumber: 'REC-001'
  });

  await recordLedgerMovement(client, {
    idempotencyKey: 'init_b2',
    movementType: 'initial_balance',
    locationId: testLocId,
    medicationId: testMedId,
    batchId: testBatchId2,
    quantityBase: 10,
    unitCost: 16.50,
    documentType: 'receipt',
    documentNumber: 'REC-002'
  });

  console.log('▶️ [1/4] Testing Specified Batch Deduction...');
  const res1 = await deductStockAtomic(client, {
    locationId: testLocId,
    medicationId: testMedId,
    quantity: 2,
    specifiedBatchId: testBatchId1,
    documentType: 'pos_invoice',
    documentNumber: 'INV-1001',
    idempotencyKey: 'pos_deduct_test_1',
    allowNegative: true
  });

  assert.strictEqual(res1.success, true);
  assert.strictEqual(res1.deducted, 2);
  const balB1 = client.balances.get(`${testLocId}_${testMedId}_${testBatchId1}`).quantity_on_hand;
  assert.strictEqual(balB1, 3, 'Batch 1 quantity must decrease from 5 to 3');
  console.log('  ✅ Specific batch deduction verified (5 - 2 = 3).\n');

  console.log('▶️ [2/4] Testing Idempotency Protection against Double-Deduction...');
  const resDup = await deductStockAtomic(client, {
    locationId: testLocId,
    medicationId: testMedId,
    quantity: 2,
    specifiedBatchId: testBatchId1,
    documentType: 'pos_invoice',
    documentNumber: 'INV-1001',
    idempotencyKey: 'pos_deduct_test_1', // SAME idempotency key
    allowNegative: true
  });

  const balB1AfterDup = client.balances.get(`${testLocId}_${testMedId}_${testBatchId1}`).quantity_on_hand;
  assert.strictEqual(balB1AfterDup, 3, 'Idempotent re-run must NOT reduce quantity below 3');
  console.log('  ✅ Idempotency strictly prevented double-deduction.\n');

  console.log('▶️ [3/4] Testing FEFO Automatic Allocation when Batch is Unspecified...');
  // Need to deduct 4 units: Batch 1 has 3 left (expires 2027), Batch 2 has 10 left (expires 2028)
  // FEFO must allocate 3 from Batch 1, and 1 from Batch 2
  const resFefo = await deductStockAtomic(client, {
    locationId: testLocId,
    medicationId: testMedId,
    quantity: 4,
    specifiedBatchId: null, // FEFO auto
    documentType: 'pos_invoice',
    documentNumber: 'INV-1002',
    idempotencyKey: 'pos_deduct_test_fefo',
    allowNegative: true
  });

  assert.strictEqual(resFefo.success, true);
  assert.strictEqual(resFefo.deducted, 4);
  const balB1AfterFefo = client.balances.get(`${testLocId}_${testMedId}_${testBatchId1}`).quantity_on_hand;
  const balB2AfterFefo = client.balances.get(`${testLocId}_${testMedId}_${testBatchId2}`).quantity_on_hand;
  assert.strictEqual(balB1AfterFefo, 0, 'Batch 1 (nearest expiry) must be completely depleted (0 left)');
  assert.strictEqual(balB2AfterFefo, 9, 'Batch 2 must supply remaining 1 unit (10 - 1 = 9 left)');
  console.log('  ✅ FEFO allocation prioritized nearest expiry batch.\n');

  console.log('▶️ [4/4] Testing Fractional Unit Conversion (Strips & Tablets)...');
  const packSize = 3; // 3 strips per pack
  const stripsSold = 1;
  const baseQty = stripsSold / packSize; // 0.3333333333333333
  const resFractional = await deductStockAtomic(client, {
    locationId: testLocId,
    medicationId: testMedId,
    quantity: baseQty,
    specifiedBatchId: testBatchId2,
    documentType: 'pos_invoice',
    documentNumber: 'INV-1003',
    idempotencyKey: 'pos_deduct_test_fractional',
    allowNegative: true
  });

  assert.strictEqual(resFractional.success, true);
  const balB2AfterFractional = client.balances.get(`${testLocId}_${testMedId}_${testBatchId2}`).quantity_on_hand;
  const expectedFractional = parseFloat((9 - baseQty).toFixed(4));
  assert.strictEqual(balB2AfterFractional, expectedFractional, `Expected ${expectedFractional}, got ${balB2AfterFractional}`);
  console.log(`  ✅ Fractional unit deduction verified (9 - 1/3 = ${expectedFractional}).\n`);

  console.log('====================================================');
  console.log('🎉 ALL 4 ATOMIC DEDUCTION & FEFO INVARIANT TESTS PASSED!');
  console.log('====================================================');
}

runTestSuite().catch(err => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
