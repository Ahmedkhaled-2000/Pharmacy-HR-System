const { execSync } = require('child_process');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

const script = `
(async () => {
  try {
    const r = await fetch('http://127.0.0.1:5000/api/sentinel/wa-incoming', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'branch_1789278073821',
        senderPhone: '201080739315',
        senderLid: '219468919754781',
        senderJid: '219468919754781@lid',
        message: 'Audit'
      })
    });
    const d = await r.json();
    console.log('API RESPONSE:');
    console.log(JSON.stringify(d, null, 2));
  } catch (e) {
    console.error('Error:', e);
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-backend-server node"`).toString();
console.log(out);

