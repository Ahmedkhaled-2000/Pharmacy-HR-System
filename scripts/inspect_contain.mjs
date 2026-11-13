import fs from 'fs';

const content = fs.readFileSync('src/index.css', 'utf8');
const lines = content.split('\n');

lines.forEach((l, idx) => {
  if (l.includes('contain') || l.includes('content-visibility') || l.includes('KeepAlive') || l.includes('keep-alive')) {
    console.log(`${idx + 1}: ${l}`);
  }
});

