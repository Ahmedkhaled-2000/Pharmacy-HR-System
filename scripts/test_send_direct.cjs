const { execSync } = require('child_process');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

const script = `
(async () => {
  try {
    const r = await fetch('http://127.0.0.1:3100/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'dev_master',
        phone: '201080739315',
        message: 'Test message to 201080739315 from dev_master'
      })
    });
    const d = await r.json();
    console.log('Result from sending to 201080739315 via dev_master:', d);
  } catch (e) {
    console.error('Error:', e);
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-whatsapp-server node"`).toString();
console.log(out);

