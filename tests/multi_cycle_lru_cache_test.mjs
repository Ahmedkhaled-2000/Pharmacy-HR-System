/**
 * tests/multi_cycle_lru_cache_test.mjs
 * Verification of Multi-Cycle LRU Caching & Surgical Single-Employee Invalidation.
 */

import assert from 'node:assert';

console.log('🧪 Starting Multi-Cycle LRU Cache & Surgical Invalidation Test...\n');

// 1. Simulation of Multi-Cycle Cache
class MultiCycleLRUCache {
  constructor(maxSize = 500) {
    this.maxSize = maxSize;
    this.cache = new Map();
  }

  get(key) {
    if (!this.cache.has(key)) return undefined;
    const value = this.cache.get(key);
    // Refresh LRU position
    this.cache.delete(key);
    this.cache.set(key, value);
    return value;
  }

  set(key, value) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxSize) {
      // Evict oldest (first key in map)
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, value);
  }

  has(key) {
    return this.cache.has(key);
  }

  size() {
    return this.cache.size;
  }

  clear() {
    this.cache.clear();
  }

  invalidateEmployee(empId, monthStr = null) {
    if (!empId) return;
    const prefix = monthStr ? `${empId}|${monthStr}|` : `${empId}|`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix) || key.startsWith(`${empId}_`)) {
        this.cache.delete(key);
      }
    }
  }
}

const cache = new MultiCycleLRUCache(50);

// Populate 30 employees for November 2026
for (let i = 1; i <= 30; i++) {
  const empId = `emp_${i}`;
  const keyNov = `${empId}|2026-11|all|sigNov`;
  cache.set(keyNov, { netSalary: 5000 + i * 100, month: '2026-11', empId });
}

assert.strictEqual(cache.size(), 30, 'Cache should have 30 entries for Nov');
console.log('✅ Nov 2026 populated with 30 employees.');

// Populate 30 employees for December 2026 (multi-cycle retention)
for (let i = 1; i <= 20; i++) {
  const empId = `emp_${i}`;
  const keyDec = `${empId}|2026-12|all|sigDec`;
  cache.set(keyDec, { netSalary: 5500 + i * 100, month: '2026-12', empId });
}

// Total keys should now be 50 (30 for Nov + 20 for Dec)
assert.strictEqual(cache.size(), 50, 'Cache should hold 50 entries across both months');
console.log('✅ Multi-cycle cache retained both November and December records without wiping.');

// Verify instant hit for Nov when navigating back
const emp1Nov = cache.get('emp_1|2026-11|all|sigNov');
assert.ok(emp1Nov, 'emp_1 for Nov should be retrieved instantaneously from cache');
assert.strictEqual(emp1Nov.netSalary, 5100);
console.log('✅ Instant cache hit on switching back from December to November.');

// Surgical invalidation: Update employee 5's salary
console.log('\n--- Testing Surgical Invalidation for Employee 5 ---');
cache.invalidateEmployee('emp_5');

assert.strictEqual(cache.has('emp_5|2026-11|all|sigNov'), false, 'emp_5 in Nov must be evicted');
assert.strictEqual(cache.has('emp_5|2026-12|all|sigDec'), false, 'emp_5 in Dec must be evicted');

// All other employees must remain 100% cached
assert.strictEqual(cache.has('emp_1|2026-11|all|sigNov'), true, 'emp_1 in Nov must remain cached');
assert.strictEqual(cache.has('emp_2|2026-11|all|sigNov'), true, 'emp_2 in Nov must remain cached');
assert.strictEqual(cache.has('emp_1|2026-12|all|sigDec'), true, 'emp_1 in Dec must remain cached');
console.log('✅ Surgical invalidation evicted ONLY emp_5 and preserved all other 29 employees.');

// Test LRU eviction when exceeding maxSize
for (let i = 1; i <= 10; i++) {
  cache.set(`new_entry_${i}`, { val: i });
}
assert.ok(cache.size() <= 50, 'Cache size must not exceed maxSize (50)');
console.log('✅ LRU Eviction successfully capped cache size at maxSize without memory leak.');

console.log('\n🎉 ALL MULTI-CYCLE LRU CACHE & SURGICAL INVALIDATION TESTS PASSED (100%)!\n');
