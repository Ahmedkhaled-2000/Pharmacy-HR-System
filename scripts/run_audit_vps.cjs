const { execSync } = require('child_process');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

const script = `
(async () => {
  try {
    const falconHealthAuditor = (await import('/app/server/code-server-auditor.js')).default;
    const auditRes = await falconHealthAuditor.runFullAudit({ trigger: 'MANUAL_TEST', silentIfHealthy: true });
    if (auditRes.report) {
      console.log('AUDIT RESULT STATUS:', auditRes.report.status);
      console.log('SUMMARY:', auditRes.report.summary_ar);
      console.log('ISSUES FOUND:', (auditRes.report.code_issues?.length || 0) + (auditRes.report.schema_issues?.length || 0) + (auditRes.report.infra_issues?.length || 0));
      if (auditRes.report.code_issues?.length > 0) console.log('Code Issues:', auditRes.report.code_issues);
      if (auditRes.report.schema_issues?.length > 0) console.log('Schema Issues:', auditRes.report.schema_issues);
      if (auditRes.report.infra_issues?.length > 0) console.log('Infra Issues:', auditRes.report.infra_issues);
    } else {
      console.log('Audit Res:', auditRes);
    }
  } catch (e) {
    console.error('Audit execution error:', e);
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-backend-server node"`).toString();
console.log(out);
