import https from 'https';

const isDryRun = process.argv.includes('--dry-run');
const agent = new https.Agent({ rejectUnauthorized: false });
const baseUrl = 'https://169-58-214-20.sslip.io';

console.log(`\n======================================================`);
console.log(`🔄 ENTERPRISE LATE PENALTIES ATTRIBUTION & HEALING ENGINE`);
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
  console.log('1. جاري تحميل بيانات المنظومة الحية من خادم VPS...');
  const res = await fetchJson(`${baseUrl}/api/settings`);
  const state = res.value || res.data?.value || res.data || res;
  console.log(`  تم تحميل: ${state.employees?.length || 0} موظف، ${state.shifts?.length || 0} وردية، ${state.lateIncidents?.length || 0} واقعة تأخير.`);

  const {
    recalculateEmployeeCycleLateness,
    isVariableScheduleEmployee
  } = await import('../src/utils/latePenaltyEngine.js');
  const { getCycleDateRange } = await import('../src/utils/periodEngine.js');

  const employees = state.employees || [];
  const shifts = state.shifts || [];
  const rawIncidents = state.lateIncidents || [];

  console.log('\n2. فحص وتدقيق كافة الموظفين الذين أصابتهم مشكلة الخلط بين الإلغاء الإداري والسماح اللائحي...');
  
  const affectedEmployees = new Map();
  let totalMisclassifiedIncidents = 0;
  let totalRealAdminCancellations = 0;

  // فحص الشفتات وتنقية latePenaltyExempt الخاطئ
  let sanitizedShifts = shifts.map(s => {
    if (!s) return s;
    const hasAdminExempt = s.latePenaltyWaived === true || (s.latePenaltyExempt === true && (s.modifiedBy || (s.waiveReason && !s.waiveReason.includes('سماح تلقائي'))));
    if (s.latePenaltyExempt && !hasAdminExempt) {
      return {
        ...s,
        latePenaltyExempt: false
      };
    }
    return s;
  });

  // فحص الوقائع الحالية
  rawIncidents.forEach(inc => {
    if (!inc) return;
    const isSysPolicyGrace = (
      inc.waiverSource === 'system_policy' ||
      inc.waiverType === 'system' ||
      String(inc.cancellationReason || '').includes('سماح تلقائي من النظام') ||
      String(inc.overrideReason || '').includes('سماح تلقائي من النظام') ||
      (!inc.modifiedBy && !inc.cancelledBy && !inc.isManualOverride && String(inc.cancellationReason || '').includes('سماح'))
    );

    const isMisclassified = (inc.status === 'cancelled' || inc.actionLabel === 'إلغاء بقرار الإدارة') && isSysPolicyGrace;

    if (isMisclassified) {
      totalMisclassifiedIncidents++;
      const empKey = String(inc.employeeCode || inc.employeeId);
      if (!affectedEmployees.has(empKey)) {
        affectedEmployees.set(empKey, {
          name: inc.employeeName,
          code: inc.employeeCode,
          misclassifiedCount: 0,
          dates: []
        });
      }
      const record = affectedEmployees.get(empKey);
      record.misclassifiedCount++;
      record.dates.push(inc.date);
    } else if (inc.status === 'cancelled' || inc.waiverType === 'admin') {
      totalRealAdminCancellations++;
    }
  });

  console.log(`\n📊 تقرير الفحص والتدقيق الأولي:`);
  console.log(`  - إجمالي الوقائع التي نسبها السيستم خطأً للإدارة: ${totalMisclassifiedIncidents} واقعة`);
  console.log(`  - إجمالي الإلغاءات الإدارية البشرية الحقيقية الموثقة: ${totalRealAdminCancellations} واقعة`);
  console.log(`  - عدد الموظفين المصابين بالخلل: ${affectedEmployees.size} موظفاً\n`);

  console.log(`قائمة الموظفين المتأثرين وتفاصيل الوقائع المنسوبة خطأً:`);
  affectedEmployees.forEach((data, code) => {
    console.log(`  • كود ${code} - ${data.name}: عدد ${data.misclassifiedCount} واقعة في التواريخ: [${data.dates.slice(0, 5).join(', ')}${data.dates.length > 5 ? '...' : ''}]`);
  });

  // 3. إعادة الاحتساب النظيف عبر المحرك المطور
  console.log('\n3. إعادة الاحتساب الشامل والذري لكافة الموظفين عبر المحرك المصحح...');
  const cyclesToReconcile = ['2026-11', '2026-12'];
  let currentState = {
    ...state,
    shifts: sanitizedShifts
  };
  let allReconciledIncidents = [];

  const range11 = getCycleDateRange('2026-11', state.orgSettings);
  const range12 = getCycleDateRange('2026-12', state.orgSettings);
  const minDate = range11.startDate;
  const maxDate = range12.endDate;

  const unaffectedIncidents = rawIncidents.filter(inc => {
    if (!inc || !inc.date) return false;
    return inc.date < minDate || inc.date > maxDate;
  });

  const targetEmployees = employees.filter(e => !isVariableScheduleEmployee(e));

  for (const cycleMonth of cyclesToReconcile) {
    const cycleRange = getCycleDateRange(cycleMonth, state.orgSettings);
    const cycleFilterFn = (d) => d && d >= cycleRange.startDate && d <= cycleRange.endDate;

    console.log(`  معالجة دورة ${cycleMonth} (${cycleRange.startDate} إلى ${cycleRange.endDate})...`);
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
        console.warn(`    ⚠️ خطأ أثناء احتساب الموظف ${emp.code || emp.id}:`, err.message);
      }
    }

    const realAdminsInCycle = cycleIncidents.filter(i => (i.status === 'cancelled' || i.waiverType === 'admin') && i.waiverSource !== 'system_policy');
    const systemGracesInCycle = cycleIncidents.filter(i => i.waiverSource === 'system_policy' || (i.actionType === 'grace' && (i.deductionMinutes === 0 || !i.deductionMinutes)));
    const activeDedsInCycle = cycleIncidents.filter(i => i.status !== 'cancelled' && i.actionType !== 'grace' && (parseFloat(i.deductionMinutes) > 0 || parseFloat(i.penaltyAmount) > 0));

    console.log(`    -> تم توليد ${cycleIncidents.length} واقعة لدورة ${cycleMonth}:`);
    console.log(`       👔 قرارات إدارية يدوية حقيقية: ${realAdminsInCycle.length}`);
    console.log(`       🤖 سماح لائحي تلقائي من النظام: ${systemGracesInCycle.length}`);
    console.log(`       ⚖️ جزاءات وخصومات فعلية سارية: ${activeDedsInCycle.length}`);

    allReconciledIncidents.push(...cycleIncidents);
  }

  const finalIncidents = [...unaffectedIncidents, ...allReconciledIncidents];

  if (isDryRun) {
    console.log(`\n[DRY RUN COMPLETE] تمت المحاكاة بنجاح دون كتابة أي تغييرات على السيرفر.`);
    return;
  }

  console.log('\n4. رفع ونشر الشرائح المنقاة إلى خادم VPS...');
  const slicesToApply = {
    lateIncidents: finalIncidents,
    shifts: currentState.shifts,
    requests: currentState.requests
  };

  const sliceRes = await postJson(`${baseUrl}/api/settings/slice`, {
    slices: slicesToApply,
    source: 'heal_late_incidents_attribution'
  });

  console.log('  استجابة خادم VPS:', sliceRes);

  console.log('\n5. تم اكتمال المعالجة بنجاح تام وتمييز كافة القرارات الإدارية عن السماح التلقائي!');
}

main().catch(console.error);
