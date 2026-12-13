/**
 * 🚇 نفق ADMS المحلي المشفّر (Local ADMS-over-HTTPS Proxy)
 * يستقبل طلبات ZKTeco ADMS محلياً على LAN (منفذ 5080) ويمررها فوراً عبر HTTPS 443 إلى السيرفر السحابي
 * لتجاوز أي حظر أو TCP RST من مزود الإنترنت على المنافذ غير المشفّرة (80 / 5000).
 */

const http = require('http');
const https = require('https');

function forwardAdmsRequest({ hosts, port = 443, method, reqPath, headers, bodyBuf, protocol = 'https:', timeoutMs = 15000 }) {
  const tryHost = (host) => new Promise((resolve) => {
    const lib = protocol === 'http:' ? http : https;
    const fwdHeaders = { ...headers };
    delete fwdHeaders.host;
    delete fwdHeaders.connection;
    fwdHeaders.host = host;
    fwdHeaders['x-sentinel-adms-proxy'] = '1';
    if (bodyBuf && bodyBuf.length > 0) {
      fwdHeaders['content-length'] = String(bodyBuf.length);
    }

    const req = lib.request({
      hostname: host,
      port,
      path: reqPath,
      method,
      rejectUnauthorized: false,
      headers: fwdHeaders,
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          ok: true,
          statusCode: res.statusCode || 200,
          headers: res.headers,
          body: Buffer.concat(chunks)
        });
      });
    });

    req.on('error', (err) => resolve({ ok: false, error: err.message }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Upstream timeout' }); });
    if (bodyBuf && bodyBuf.length > 0) req.write(bodyBuf);
    req.end();
  });

  return (async () => {
    let last = { ok: false, error: 'No upstream hosts' };
    for (const host of hosts) {
      const r = await tryHost(host);
      if (r.ok && r.statusCode < 500) return r;
      last = r;
    }
    return last;
  })();
}

function startAdmsProxyServer({
  listenPort = 5080,
  listenHost = '0.0.0.0',
  getHosts,
  upstreamPort = 443,
  upstreamProtocol = 'https:',
  onForward = null,
  onError = null
} = {}) {
  const server = http.createServer((req, res) => {
    const reqUrl = String(req.url || '/');
    if (reqUrl === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'pharma-sentinel-adms-proxy', port: listenPort }));
      return;
    }

    if (!/^\/(iclock|cdata|getrequest|devicecmd|fdata|ping|querydata)/i.test(reqUrl)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const bodyChunks = [];
    req.on('data', (c) => bodyChunks.push(c));
    req.on('end', async () => {
      try {
        const bodyBuf = Buffer.concat(bodyChunks);
        const hosts = typeof getHosts === 'function' ? getHosts() : ['pharmasystem.net'];
        const remoteIp = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
        const headers = {
          ...req.headers,
          ...(remoteIp ? { 'x-forwarded-for': remoteIp, 'x-real-ip': remoteIp } : {})
        };
        const result = await forwardAdmsRequest({
          hosts,
          port: upstreamPort,
          protocol: upstreamProtocol,
          method: req.method || 'GET',
          reqPath: reqUrl,
          headers,
          bodyBuf
        });

        if (!result.ok) {
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end(`BAD GATEWAY: ${result.error || 'Upstream unreachable'}`);
          if (onError) onError(result.error || 'Upstream unreachable', reqUrl);
          return;
        }

        const respHeaders = { 'Content-Type': result.headers['content-type'] || 'text/plain; charset=utf-8' };
        if (result.headers['date']) respHeaders['Date'] = result.headers['date'];
        res.writeHead(result.statusCode, respHeaders);
        res.end(result.body);

        if (onForward) {
          onForward({ method: req.method, path: reqUrl, statusCode: result.statusCode, bytes: bodyBuf.length, remoteIp });
        }
      } catch (err) {
        try {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('PROXY ERROR');
        } catch {}
        if (onError) onError(err.message, reqUrl);
      }
    });
  });

  server.on('error', (err) => {
    if (onError) onError(err.message, 'server');
  });

  return new Promise((resolve) => {
    server.listen(listenPort, listenHost, () => {
      const addr = server.address();
      resolve({ ok: true, server, port: addr && typeof addr === 'object' ? addr.port : listenPort });
    });
    server.once('error', (err) => {
      resolve({ ok: false, server: null, error: err.message });
    });
  });
}

module.exports = {
  forwardAdmsRequest,
  startAdmsProxyServer
};
