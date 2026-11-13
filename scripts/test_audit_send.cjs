const { execSync } = require('child_process');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

const script = `
(async () => {
  try {
    const falconSentinel = (await import('/app/server/error-sentinel.js')).default;
    const cfg = await falconSentinel.getDeveloperConfig();
    console.log('DEV CONFIG:');
    console.log('- wa_alerts_enabled:', cfg?.wa_alerts_enabled);
    console.log('- developer_phone:', cfg?.developer_phone);
    console.log('- developer_phones:', cfg?.developer_phones);

    console.log('\\nTESTING sendDeveloperWhatsApp with cfg.developer_phone:');
    const res = await falconSentinel.sendDeveloperWhatsApp(cfg?.developer_phone, 'Test audit message from script');
    console.log('sendDeveloperWhatsApp result:', res);

  } catch (e) {
    console.error('Error:', e);
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-backend-server node"`).toString();
console.log(out);

