const { execSync } = require('child_process');

const script = `
const apiKey = "AQ.Ab8RN6LsOoYNOF8twVI_z6bnGD3lxYkAhj5mwe8wBTuS-J8twg";
const models = [
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite'
];

(async () => {
  for (const m of models) {
    const url = \`https://generativelanguage.googleapis.com/v1beta/models/\${m}:generateContent?key=\${apiKey}\`;
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "hi" }] }]
        }),
        signal: AbortSignal.timeout(10000)
      });
      const txt = await res.text();
      console.log(\`Model \${m}: status \${res.status} (\${Date.now() - t0}ms) -> \${txt.slice(0, 100)}\`);
    } catch (e) {
      console.log(\`Model \${m}: Error (\${Date.now() - t0}ms) -> \${e.message}\`);
    }
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "echo '${b64}' | base64 -d | sudo docker exec -i hr-backend-server node"`;
const out = execSync(cmd).toString();
console.log(out);
