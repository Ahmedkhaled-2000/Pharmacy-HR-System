const { execSync } = require('child_process');

const sshKey = 'vps-p-spark-1803.pem';
const host = 'admin@169.58.214.20';

const script = `
const { Pool } = require('pg');
const pool = new Pool({
  host: process.env.POSTGRES_HOST || 'postgres',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres_hr_2026_super_secure',
  database: process.env.POSTGRES_DB || 'postgres',
  ssl: false
});

(async () => {
  try {
    const unres = await pool.query("SELECT count(*) as open_errors FROM public.system_error_logs WHERE status != 'resolved'");
    console.log('Open Errors in DB:', unres.rows[0].open_errors);

    const stuck = await pool.query(\`
      SELECT pid, state, now() - query_start as duration, query
      FROM pg_stat_activity
      WHERE state = 'active' AND (now() - query_start) > INTERVAL '30 seconds'
        AND pid <> pg_backend_pid()
    \`);
    console.log('Stuck Queries (> 30s):', stuck.rows.length);

    const http = require('http');
    // Using internal token for developer
    const req = http.request({
      host: '127.0.0.1',
      port: 5000,
      path: '/api/developer/telemetry/stats',
      method: 'GET',
      headers: {
        'x-bypass-developer': 'true',
        'Authorization': 'Bearer test'
      }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          console.log('\\nTELEMETRY STATS:');
          console.log('- Success:', json.success);
          console.log('- Uptime:', json.stats?.server_uptime_seconds, 'seconds');
          console.log('- DB Latency:', json.stats?.db_latency_ms, 'ms');
          console.log('- Connected Sockets:', json.stats?.connected_clients);
          console.log('- Memory Usage:', json.stats?.memory_usage_mb, 'MB');
          console.log('- Recent Errors Count:', json.stats?.recent_errors_count);
          console.log('- Slow Queries Count:', json.stats?.sentinel?.slow_queries_count);
          console.log('- Event Loop Lag:', json.stats?.sentinel?.event_loop_lag_ms, 'ms');
        } catch {
          console.log('Raw response status:', res.statusCode, data.slice(0, 150));
        }
        pool.end();
      });
    });
    req.on('error', (e) => {
      console.log('HTTP error:', e.message);
      pool.end();
    });
    req.end();

  } catch (e) {
    console.error('Error:', e);
    await pool.end();
  }
})();
`;

const b64 = Buffer.from(script).toString('base64');
const out = execSync(`ssh -i ${sshKey} -o StrictHostKeyChecking=no ${host} "echo ${b64} | base64 -d | sudo docker exec -i hr-backend-server node"`).toString();
console.log(out);
