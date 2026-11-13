const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const svgPath = path.resolve(__dirname, '..', 'pharma_employee_app', 'web', 'icons', 'app_icon.svg');
const out512 = path.resolve(__dirname, '..', 'pharma_employee_app', 'web', 'icons', 'Icon-512.png');
const out192 = path.resolve(__dirname, '..', 'pharma_employee_app', 'web', 'icons', 'Icon-192.png');

console.log('Rendering high-res PNG icons from SVG...');
try {
  const fileUrl = 'file:///' + svgPath.replace(/\\/g, '/');
  execSync(`"${chromePath}" --headless=new --screenshot="${out512}" --window-size=512,512 --default-background-color=00000000 "${fileUrl}"`, { stdio: 'inherit' });
  execSync(`"${chromePath}" --headless=new --screenshot="${out192}" --window-size=192,192 --default-background-color=00000000 "${fileUrl}"`, { stdio: 'inherit' });
  console.log('✅ Icons generated successfully!');
} catch (e) {
  console.error('Error generating icons:', e.message);
}

