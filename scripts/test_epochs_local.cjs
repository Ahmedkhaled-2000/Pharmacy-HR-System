const { execSync } = require('child_process');
const fs = require('fs');

const nodeScript = `
const { parseDevicePunchEpoch, calculatePunchMinutesDiff } = require('./server/egypt-time.js');

const shiftStartDate = '2026-11-09';
const shiftStartTime = '11:01';
const datePart = '2026-11-09';
const timePart = '23:02';

const safePunchEpoch1 = parseDevicePunchEpoch('2026-11-09 11:01:39');
const safePunchEpoch2 = parseDevicePunchEpoch('2026-11-09 23:02:42');

console.log('safePunchEpoch1:', safePunchEpoch1);
console.log('safePunchEpoch2:', safePunchEpoch2);

const shiftStartEpoch = safePunchEpoch1;
const diffMins = Math.round((safePunchEpoch2 - shiftStartEpoch) / 60000);
console.log('diffMins by epoch:', diffMins);
console.log('diffMins by func:', calculatePunchMinutesDiff(shiftStartDate, shiftStartTime, datePart, timePart));
`;

fs.writeFileSync('test_epochs.cjs', nodeScript);
const output = execSync('node test_epochs.cjs').toString();
console.log(output);
fs.unlinkSync('test_epochs.cjs');

