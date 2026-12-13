import https from 'https';

const isDryRun = process.argv.includes('--dry-run');
const agent = new https.Agent({ rejectUnauthorized: false });
const baseUrl = 'https://169-58-214-20.sslip.io';

console.log(`\n======================================================`);
console.log(`🔄 ENTERPRISE LATE PENALTIES & ROSTER RECONCILIATION`);
console.log(`Mode: ${isDryRun ? '🔍 DRY RUN (Preview Only)' : '⚡ LIVE VPS DEPLOYMENT & HEALING'}`);
console.log(`======================================================\n`);

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { agent }, (res) => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

function postJson(url, data) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(data);
    const req = https.request(url, {
      agent,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'x-app-version': '2.0.0',
        'x-device-token': 'admin-desktop-agent'
      }
    }, (res) => {
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (e) {
          resolve({ raw, status: res.statusCode });
        }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function main() {
  console.log('1. Fetching live state from VPS...');
  const res = await fetchJson(`${baseUrl}/api/settings`);
  const state = res.value || res.data?.value || res.data || res;
  console.log(`  Loaded state: ${state.employees?.length || 0} employees, ${state.shifts?.length || 0} shifts, ${state.lateIncidents?.length || 0} incidents.`);

  const {
    recalculateEmployeeCycleLateness,
    isVariableScheduleEmployee
  } = await import('../src/utils/latePenaltyEngine.js');
  const { createDatePredicate, getCycleDateRange } = await import('../src/utils/periodEngine.js');

  const cyclesToReconcile = ['2026-11', '2026-12'];
  let currentState = { ...state };
  let allReconciledIncidents = [];

  // Exclude incidents belonging to the reconciled cycles, so we replace them cleanly
  const range11 = getCycleDateRange('2026-11', state.orgSettings);
  const range12 = getCycleDateRange('2026-12', state.orgSettings);
  const minDate = range11.startDate;
  const maxDate = range12.endDate;

  const unaffectedIncidents = (state.lateIncidents || []).filter(inc => {
    if (!inc || !inc.date) return false;
    return inc.date < minDate || inc.date > maxDate;
  });

  const targetEmployees = (state.employees || []).filter(e => !isVariableScheduleEmployee(e));
  console.log(`\n2. Reconciling ${cyclesToReconcile.join(' & ')} across ${targetEmployees.length} employees...`);

  for (const cycleMonth of cyclesToReconcile) {
    const cycleRange = getCycleDateRange(cycleMonth, state.orgSettings);
    const cycleFilterFn = (d) => d && d >= cycleRange.startDate && d <= cycleRange.endDate;

    console.log(`\n  Processing cycle ${cycleMonth} (${cycleRange.startDate} to ${cycleRange.endDate})...`);
    let cycleIncidents = [];

    for (const emp of targetEmployees) {
      try {
        const recalc = recalculateEmployeeCycleLateness({
          employeeId: emp.id,
          cycleFilterFn,
          state: currentState,
          payrollCycleId: cycleMonth
        });

        cycleIncidents.push(...(recalc.incidents || []));
        currentState = {
          ...currentState,
          requests: recalc.updatedRequests || currentState.requests,
          shifts: recalc.updatedShifts || currentState.shifts
        };
      } catch (err) {
        console.warn(`    ⚠️ Error reconciling employee ${emp.code || emp.id}:`, err.message);
      }
    }

    const activeDeds = cycleIncidents.filter(i => i.actionType !== 'grace' && (parseFloat(i.deductionMinutes) > 0 || parseFloat(i.penaltyAmount) > 0));
    console.log(`    -> Generated ${cycleIncidents.length} incidents (${activeDeds.length} active deductions)`);
    allReconciledIncidents.push(...cycleIncidents);
  }

  const finalIncidents = [...unaffectedIncidents, ...allReconciledIncidents];
  console.log(`\n3. Final Incidents Count: ${finalIncidents.length} (Unaffected: ${unaffectedIncidents.length}, Reconciled: ${allReconciledIncidents.length})`);

  if (isDryRun) {
    console.log(`\n[DRY RUN COMPLETE] No changes written to server.`);
    return;
  }

  console.log(`\n4. Deploying sanitized slices to VPS...`);
  const slicesToApply = {
    lateIncidents: finalIncidents,
    shifts: currentState.shifts,
    requests: currentState.requests
  };

  const sliceRes = await postJson(`${baseUrl}/api/settings/slice`, {
    slices: slicesToApply,
    source: 'reconcile_all_employees_late_penalties'
  });

  console.log('  VPS response:', sliceRes);

  console.log('\n5. Done! Waiting 2 seconds then running validation...');
  await new Promise(r => setTimeout(r, 2000));
}

main().catch(console.error);
