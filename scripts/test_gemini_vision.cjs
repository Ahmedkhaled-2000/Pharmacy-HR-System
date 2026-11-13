const { execSync } = require('child_process');

const remoteScript = `
const key = "AQ.Ab8RN6LsOoYNOF8twVI_z6bnGD3lxYkAhj5mwe8wBTuS-J8twg";
const m = 'gemini-3.5-flash';

async function testVision() {
  try {
    const buf = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAAElFTkSuQmCC', 'base64');
    const validB64 = buf.toString('base64');
    const url = \`https://generativelanguage.googleapis.com/v1beta/models/\${m}:generateContent?key=\${key}\`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: "ماذا يوجد في هذه الصورة؟" },
              {
                inlineData: {
                  mimeType: "image/png",
                  data: validB64
                }
              }
            ]
          }
        ]
      })
    });
    const txt = await res.text();
    console.log('VISION_TEST status:', res.status, 'resp:', txt.slice(0, 300));
  } catch (e) {
    console.error('VISION_TEST ERROR:', e.message);
  }
}
testVision();
`;

try {
  const b64 = Buffer.from(remoteScript).toString('base64');
  const cmd = `ssh -i vps-p-spark-1803.pem -o StrictHostKeyChecking=no admin@169.58.214.20 "sudo docker exec hr-backend-server node -e \\"eval(Buffer.from('${b64}', 'base64').toString('utf8'))\\""`;
  const out = execSync(cmd).toString();
  console.log(out);
} catch (e) {
  console.error(e.message);
}
