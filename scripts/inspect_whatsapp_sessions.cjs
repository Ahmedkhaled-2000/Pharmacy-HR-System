const { execSync } = require('child_process');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

const script = `
const http = require('http');
http.get('http://127.0.0.1:3100/sessions', (r) => {
  let d = '';
  r.on('data', c => d += c);
  r.on('end', () => console.log('WHATSAPP SESSIONS:', d));
}).on('error', e => console.log('Error:', e.message));
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-whatsapp-server node"`).toString();
console.log(out);

