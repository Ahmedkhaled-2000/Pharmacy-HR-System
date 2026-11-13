const fs = require('fs');
const path = require('path');

function checkFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);

  let braceDepth = 0;
  let funcBraceDepth = -1;
  let componentName = null;
  let topLevelReturnLine = -1;
  const violations = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Check for component declaration
    const compMatch = trimmed.match(/^(?:export\s+default\s+)?function\s+([A-Z]\w*)/);
    if (compMatch) {
      componentName = compMatch[1];
      funcBraceDepth = braceDepth;
      topLevelReturnLine = -1;
    }

    // Count braces
    const openBraces = (line.match(/\{/g) || []).length;
    const closeBraces = (line.match(/\}/g) || []).length;

    // Check if we are at top-level of component function
    if (componentName && funcBraceDepth !== -1 && braceDepth === funcBraceDepth + 1) {
      // Check for top-level early return
      if (
        (trimmed.startsWith('if (!isOpen') || trimmed.startsWith('if (!open') || trimmed.startsWith('if (!emp')) &&
        trimmed.includes('return')
      ) {
        topLevelReturnLine = i + 1;
      }

      // Check for hooks at top level after an early return
      if (topLevelReturnLine !== -1 && i + 1 > topLevelReturnLine) {
        if (/^\s*(?:const|let|var)?\s*\[?[^=]*\]?\s*=?\s*use(?:State|Effect|Memo|Callback|Ref|Context)\s*\(/.test(trimmed)) {
          violations.push({
            component: componentName,
            returnLine: topLevelReturnLine,
            hookLine: i + 1,
            hookText: trimmed
          });
        }
      }
    }

    braceDepth += openBraces - closeBraces;
    if (funcBraceDepth !== -1 && braceDepth <= funcBraceDepth) {
      componentName = null;
      funcBraceDepth = -1;
      topLevelReturnLine = -1;
    }
  }

  if (violations.length > 0) {
    console.log(`\n🚨 Violations found in ${filePath}:`);
    violations.forEach(v => {
      console.log(`  Component: ${v.component}`);
      console.log(`  Top-level return at line ${v.returnLine}`);
      console.log(`  Hook called at line ${v.hookLine}: ${v.hookText}`);
    });
  }
}

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && e.name !== 'node_modules' && e.name !== 'dist' && e.name !== '.git') {
      walk(full);
    } else if (e.isFile() && (e.name.endsWith('.jsx') || e.name.endsWith('.js'))) {
      checkFile(full);
    }
  }
}

walk('src');
console.log('\nAudit complete!');

