const { request } = require('node:https');
const { createInterface } = require('node:readline');
const { url, token, ca } = JSON.parse(process.env.WLB_CONNECTION);
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const { id } = JSON.parse(line);
  const fail = () => {
    if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Check WorldlineBox address, certificate and authorization.' } });
  };
  const req = request(url + '/mcp', {
    method: 'POST', ca, servername: 'wlb-companions.local', signal: AbortSignal.timeout(60000),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
  }, res => {
    let data = '';
    res.setEncoding('utf8');
    res.on('data', chunk => { data += chunk; });
    res.on('error', fail);
    res.on('end', () => {
      if (res.statusCode !== 200) return fail();
      try { send(JSON.parse(data)); } catch { fail(); }
    });
  });
  req.on('error', fail);
  req.end(line);
});
