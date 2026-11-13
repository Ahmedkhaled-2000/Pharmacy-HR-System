import fs from 'fs';

async function sanitizeDb() {
  console.log('1. Fetching current live state from VPS...');
  const res = await fetch('http://169.58.214.20:5000/api/settings?key=pharmacy-tracker-data');
  const json = await res.json();
  const state = typeof json.value === 'string' ? JSON.parse(json.value) : json.value;

  console.log(`Current shifts count: ${state.shifts?.length || 0}`);

  // Backup original shifts
  fs.writeFileSync('backup_shifts_before_sanitize.json', JSON.stringify(state.shifts, null, 2));
  console.log('Backup saved to backup_shifts_before_sanitize.json.');

  let sanitizedCount = 0;
  const sanitizedShifts = (state.shifts || []).map(s => {
    if (!s || !s.date || s.status === 'cancelled' || s.isCancelled) return s;
    const timeIn = s.timeIn;
    const timeOut = s.timeOut;
    const hasRealTimeOut = Boolean(timeOut && timeOut !== '—' && !timeOut.includes('غير مسجل') && !timeOut.includes('قيد العمل'));
    if (!timeIn || !hasRealTimeOut) return s;

    const [inH, inM] = timeIn.split(':').map(Number);
    const [outH, outM] = timeOut.split(':').map(Number);
    let diffMins = (outH * 60 + outM) - (inH * 60 + inM);
    if (diffMins < 0) diffMins += 24 * 60;
    const breakHours = parseFloat(s.breakHours) || 0;
    const rawElapsed = Math.max(0, Math.round(((diffMins / 60) - breakHours) * 100) / 100);

    const oldHours = parseFloat(s.hours) || 0;
    const oldReg = parseFloat(s.regularHours) || 0;
    const oldOt = parseFloat(s.overtimeHours) || 0;
    const oldCredited = Math.max(oldHours, oldReg + oldOt);

    if (oldCredited > rawElapsed + 0.05) {
      sanitizedCount++;
      let newReg = oldReg;
      if (newReg > rawElapsed) {
        newReg = rawElapsed;
      }
      let newOt = Math.max(0, Math.round((rawElapsed - newReg) * 100) / 100);
      const newHours = Math.round((newReg + newOt) * 100) / 100;

      return {
        ...s,
        hours: newHours,
        workHours: newHours,
        regularHours: newReg,
        overtimeHours: newOt,
        actualWorkedHours: rawElapsed
      };
    }
    return s;
  });

  console.log(`Sanitized ${sanitizedCount} shifts where credited hours exceeded physical biometric punch duration.`);

  console.log('2. Pushing sanitized shifts slice to VPS with authorized device token...');
  const postRes = await fetch('http://169.58.214.20:5000/api/settings/slice', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-device-token': 'admin-sync-tool-authorized'
    },
    body: JSON.stringify({
      key: 'pharmacy-tracker-data',
      sliceKey: 'shifts',
      sliceValue: sanitizedShifts
    })
  });

  const postJson = await postRes.json();
  console.log('Slice save response:', postJson);
  console.log('DB Sanitization complete! ✅');
}

sanitizeDb();
