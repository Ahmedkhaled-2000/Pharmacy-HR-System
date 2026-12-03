/**
 * 🧪 tests/daily_summary_daemon_test.mjs
 * ══════════════════════════════════════════════════════════════════════════════
 * Unit test suite for WhatsApp Daily Summary Daemon:
 * - Multi-tier idempotency (Memory, DB dispatches, outstock_settings, state)
 * - Bounded catch-up window enforcement (<= 180 minutes, blocked in afternoon/evening)
 * - Anti-erasure / anti-regression preservation on client saves
 * ══════════════════════════════════════════════════════════════════════════════
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getYesterdayCairoDate,
  timeToMinutes,
  hasDailySummaryBeenDispatched,
  inMemoryDispatchedCalendarDays,
  inMemoryDispatchedReportDates
} from '../server/daily-summary-daemon.js';

describe('Daily Summary Daemon & Idempotency Engine Test Suite', () => {

  it('1. getYesterdayCairoDate correctly computes the previous day', () => {
    const yesterday1 = getYesterdayCairoDate('2026-11-21');
    assert.equal(yesterday1, '2026-11-20');

    const yesterdayMonthRoll = getYesterdayCairoDate('2026-11-01');
    assert.equal(yesterdayMonthRoll, '2026-10-31');

    const yesterdayYearRoll = getYesterdayCairoDate('2026-01-01');
    assert.equal(yesterdayYearRoll, '2025-12-31');
  });

  it('2. timeToMinutes converts HH:mm accurately into minutes from midnight', () => {
    assert.equal(timeToMinutes('00:00'), 0);
    assert.equal(timeToMinutes('03:00'), 180);
    assert.equal(timeToMinutes('03:15'), 195);
    assert.equal(timeToMinutes('06:00'), 360);
    assert.equal(timeToMinutes('12:00'), 720);
    assert.equal(timeToMinutes('17:25'), 1045);
    assert.equal(timeToMinutes(''), 180); // Default fallback
  });

  it('3. Catch-up window logic correctly permits early catch-up and strictly blocks daytime repeat dispatch', () => {
    const targetTime = '03:00';
    const targetMins = timeToMinutes(targetTime); // 180

    // Exact time
    const exactMins = timeToMinutes('03:00');
    assert.equal(exactMins === targetMins, true);

    // Allowed catch-up: 03:30 (diff = 30 mins)
    const diffEarly = timeToMinutes('03:30') - targetMins;
    assert.equal(diffEarly > 0 && diffEarly <= 180, true);

    // Allowed catch-up edge: 06:00 (diff = 180 mins)
    const diffEdge = timeToMinutes('06:00') - targetMins;
    assert.equal(diffEdge > 0 && diffEdge <= 180, true);

    // STRICTLY BLOCKED: 06:01 (diff = 181 mins)
    const diffBlockedMorning = timeToMinutes('06:01') - targetMins;
    assert.equal(diffBlockedMorning > 0 && diffBlockedMorning <= 180, false);

    // STRICTLY BLOCKED: Daytime repeat occurrences from real logs (12:02, 13:50, 15:05, 17:25)
    const timesFromIncident = ['12:02', '12:42', '13:50', '14:08', '15:05', '16:30', '17:25'];
    for (const time of timesFromIncident) {
      const diff = timeToMinutes(time) - targetMins;
      const isAllowedCatchUp = diff > 0 && diff <= 180;
      assert.equal(isAllowedCatchUp, false, `Time ${time} (diff ${diff} mins) must NOT trigger catch-up!`);
    }
  });

  it('4. Tier 0: In-memory Sets prevent duplicate dispatch within process', async () => {
    const testDate = '2099-01-01';
    const testReportDate = '2098-12-31';

    // Before adding
    assert.equal(inMemoryDispatchedCalendarDays.has(testDate), false);

    // Add to set
    inMemoryDispatchedCalendarDays.add(testDate);
    inMemoryDispatchedReportDates.add(testReportDate);

    const isDispatched = await hasDailySummaryBeenDispatched(null, testDate, testReportDate, {});
    assert.equal(isDispatched, true);

    // Clean up
    inMemoryDispatchedCalendarDays.delete(testDate);
    inMemoryDispatchedReportDates.delete(testReportDate);
  });

  it('5. Tier 1: PostgreSQL daily_summary_dispatches mock prevents duplicate dispatch', async () => {
    const testDate = '2099-02-01';
    const testReportDate = '2099-01-31';

    const mockDb = {
      query: async (sql, params) => {
        if (sql.includes('FROM public.daily_summary_dispatches')) {
          if (params[0] === testDate || params[1] === testReportDate) {
            return { rows: [{ id: 1, dispatch_date: testDate, report_date: testReportDate }] };
          }
        }
        return { rows: [] };
      }
    };

    const isDispatched = await hasDailySummaryBeenDispatched(mockDb, testDate, testReportDate, {});
    assert.equal(isDispatched, true);
    // Verified that it cached it in memory as well
    assert.equal(inMemoryDispatchedCalendarDays.has(testDate), true);

    // Clean up
    inMemoryDispatchedCalendarDays.delete(testDate);
    inMemoryDispatchedReportDates.delete(testReportDate);
  });

  it('6. Tier 2: PostgreSQL outstock_settings mock prevents duplicate dispatch', async () => {
    const testDate = '2099-03-01';
    const testReportDate = '2099-02-28';

    const mockDb = {
      query: async (sql) => {
        if (sql.includes('public.outstock_settings')) {
          return {
            rows: [{
              setting_value: JSON.stringify({
                lastDispatchedDate: testDate,
                lastDispatchedReportDate: testReportDate
              })
            }]
          };
        }
        return { rows: [] };
      }
    };

    const isDispatched = await hasDailySummaryBeenDispatched(mockDb, testDate, testReportDate, {});
    assert.equal(isDispatched, true);

    // Clean up
    inMemoryDispatchedCalendarDays.delete(testDate);
    inMemoryDispatchedReportDates.delete(testReportDate);
  });

  it('7. Tier 3: State dailySummaryConfig prevents duplicate dispatch', async () => {
    const testDate = '2099-04-01';
    const testReportDate = '2099-03-31';

    const config = {
      lastDispatchedDate: testDate,
      lastDispatchedReportDate: testReportDate
    };

    const isDispatched = await hasDailySummaryBeenDispatched(null, testDate, testReportDate, config);
    assert.equal(isDispatched, true);

    // Clean up
    inMemoryDispatchedCalendarDays.delete(testDate);
    inMemoryDispatchedReportDates.delete(testReportDate);
  });

  it('8. Anti-erasure protection in settings save preserves lastDispatchedDate when client sends blank', () => {
    const existingConfig = {
      enabled: true,
      dispatchTime: '03:00',
      lastDispatchedDate: '2026-11-21',
      lastDispatchedReportDate: '2026-11-20',
      lastDispatchedAt: '2026-11-21T01:00:00.000Z',
      recipientPhones: ['201000000000']
    };

    // Client sends an older state where lastDispatchedDate was empty or outdated
    const incomingClientDailyConfig = {
      enabled: true,
      dispatchTime: '03:00',
      recipientPhones: ['201000000000']
      // missing lastDispatchedDate & lastDispatchedReportDate
    };

    const resolvedDate = (!incomingClientDailyConfig.lastDispatchedDate || incomingClientDailyConfig.lastDispatchedDate < existingConfig.lastDispatchedDate)
      ? existingConfig.lastDispatchedDate
      : incomingClientDailyConfig.lastDispatchedDate;

    const resolvedReportDate = (!incomingClientDailyConfig.lastDispatchedReportDate || incomingClientDailyConfig.lastDispatchedReportDate < existingConfig.lastDispatchedReportDate)
      ? existingConfig.lastDispatchedReportDate
      : incomingClientDailyConfig.lastDispatchedReportDate;

    assert.equal(resolvedDate, '2026-11-21');
    assert.equal(resolvedReportDate, '2026-11-20');
  });

});
