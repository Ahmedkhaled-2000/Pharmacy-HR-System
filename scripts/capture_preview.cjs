const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const outputPath = 'C:\\Users\\Ahmed Khaled\\.gemini\\antigravity\\brain\\ab8402ed-43d6-4472-8399-d28728c5d0fb\\flutter_app_preview.png';

console.log('Capturing preview screenshot from http://localhost:8085 ...');
try {
  execSync(`"${chromePath}" --headless=new --screenshot="${outputPath}" --window-size=480,960 --virtual-time-budget=9000 http://localhost:8085`, {
    stdio: 'inherit'
  });
  if (fs.existsSync(outputPath)) {
    const stat = fs.statSync(outputPath);
    console.log(`Preview screenshot captured successfully: ${stat.size} bytes at ${outputPath}`);
  } else {
    console.error('Screenshot file was not generated.');
  }
} catch (e) {
  console.error('Error capturing screenshot:', e.message);
}
