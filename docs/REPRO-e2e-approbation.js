// Reproduction locale (Linux) du test P31-d "agent e2e on the installed product"
// de scripts/smoke/agent-e2e.js, avec `node` au lieu de SudoStudio.exe.
// Meme stub scripte, memes appels API, meme approbation. But : comprendre
// pourquoi "e2e-approve FAIL want resumed TERMINE, got ECHEC" depuis R1+R23.
'use strict';
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs'); const http = require('http'); const os = require('os'); const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
const TOKEN = crypto.randomBytes(32).toString('hex');

const script = [
  { content: '', tool_calls: [{ id: 'call-1', type: 'function',
    function: { name: 'write', arguments: JSON.stringify({ file: 'hello.txt', content: 'bonjour e2e\n' }) } }] },
  { content: '', tool_calls: [{ id: 'call-2', type: 'function',
    function: { name: 'done', arguments: JSON.stringify({ summary: 'hello.txt demande, approbation requise' }) } }] },
  { content: 'termine.', tool_calls: [] },
];

let appel = 0;
// Stub IDENTIQUE a celui de scripts/smoke/agent-e2e.js : 404 partout ailleurs.
const stub = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ data: [{ id: 'scripted-e2e' }] }));
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const step = script[Math.min(appel, script.length - 1)];
      appel++;
      console.log('   [stub] chat #' + appel + ' -> ' + JSON.stringify(step.tool_calls ? step.tool_calls.map((t) => t.function.name) : 'texte'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: step.content, tool_calls: step.tool_calls } }] }));
    });
    return;
  }
  res.writeHead(404); res.end('{}');
});

function api(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method, timeout: 30000,
      headers: Object.assign({ Authorization: 'Bearer ' + TOKEN }, payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) },
      (res) => { let raw = ''; res.on('data', (c) => { raw += c; });
        res.on('end', () => { let b = null; try { b = raw ? JSON.parse(raw) : null; } catch (_) { b = { _raw: raw.slice(0, 200) }; } resolve({ status: res.statusCode, body: b }); }); });
    req.on('error', reject);
    if (payload) req.write(payload); req.end();
  });
}
function sse(port, p, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', timeout: 60000,
      headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Accept: 'text/event-stream' } },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) { let r = ''; res.on('data', (c) => { r += c; }); res.on('end', () => reject(new Error('HTTP ' + res.statusCode + ' ' + r.slice(0, 200)))); return; }
        let buf = '', cur = 'message'; const vus = [];
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          let i;
          while ((i = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line) continue;
            if (line.indexOf('event:') === 0) { cur = line.slice(6).trim() || 'message'; continue; }
            if (line.indexOf('data:') !== 0) continue;
            let o = null; try { o = JSON.parse(line.slice(5).trim()); } catch (_) { continue; }
            vus.push(cur + (o && o.text ? ':' + String(o.text).slice(0, 40) : (o && o.code ? ':' + o.code : '')));
            if (cur === 'turn.done') { try { res.destroy(); } catch (_) {} resolve({ status: o.status, reason: o.reason, vus, brut: o }); return; }
            if (cur === 'turn.error') { try { res.destroy(); } catch (_) {} reject(new Error('turn.error ' + (o.error || '') + ' | vus=' + JSON.stringify(vus))); return; }
            cur = 'message';
          }
        });
        res.on('end', () => reject(new Error('stream ended sans turn.done | vus=' + JSON.stringify(vus))));
        res.on('error', reject);
      });
    req.on('error', reject); req.write(payload); req.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const stubUrl = 'http://127.0.0.1:' + stub.address().port;
  const proj = path.join(OUT, 'test-proj'); fs.mkdirSync(proj, { recursive: true });
  const child = spawn('node', [path.join(ROOT, 'sudo-agent/src/server.js')], {
    env: Object.assign({}, process.env, {
      SUDO_AGENT_TOKEN: TOKEN, SUDO_AGENT_PORT: '0',
      SUDO_AGENT_PROVIDER: JSON.stringify({ type: 'local', baseUrl: stubUrl, model: 'scripted-e2e' }),
      SUDO_STUDIO_HOME: path.join(OUT, 'home'), SUDO_AGENT_STORE: path.join(OUT, 'store'), SUDO_STUDIO_LOGS: path.join(OUT, 'logs'),
      SUDO_P70_FASTPATH: '', // comme la CI : vide
    }), stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; child.stderr.on('data', (c) => { err += c; });
  const hs = await new Promise((resolve) => {
    let out = '';
    const to = setTimeout(() => resolve(null), 20000);
    child.stdout.on('data', (c) => { out += c; const nl = out.indexOf('\n'); if (nl !== -1) { clearTimeout(to); resolve(out.slice(0, nl)); } });
    child.on('exit', (code) => { clearTimeout(to); resolve('EXIT:' + code); });
  });
  console.log('handshake : ' + String(hs).slice(0, 120));
  const port = JSON.parse(hs.trim()).port;
  console.log('health : ' + JSON.stringify((await api(port, 'GET', '/health')).body).slice(0, 120));
  const s = await api(port, 'POST', '/sessions', { title: 'p31-ci', projectRoot: proj });
  const sid = s.body.id || (s.body.session && s.body.session.id);
  console.log('session : ' + sid);

  const t1p = sse(port, '/sessions/' + sid + '/messages', { prompt: 'ajoute un module de calcul au projet' });
  let reqId = null;
  for (let i = 0; i < 200 && !reqId; i++) {
    const q = await api(port, 'GET', '/sessions/' + sid + '/approvals');
    if (q.status === 200 && q.body && q.body.pending && q.body.pending.length) reqId = q.body.pending[0].id;
    else await sleep(50);
  }
  console.log('e2e-turn1 : approbation demandee = ' + !!reqId + ' | hello.txt ecrit avant ? ' + fs.existsSync(path.join(proj, 'hello.txt')));
  const dec = await api(port, 'POST', '/sessions/' + sid + '/approvals', { requestId: reqId, decision: 'once' });
  console.log('approbation : HTTP ' + dec.status + ' ' + JSON.stringify(dec.body).slice(0, 100));
  try {
    const t1 = await t1p;
    console.log('TOUR 1 -> status=' + t1.status + ' reason=' + JSON.stringify(t1.reason) + ' | evenements=' + JSON.stringify(t1.vus));
    console.log('   hello.txt existe ? ' + fs.existsSync(path.join(proj, 'hello.txt')) +
      (fs.existsSync(path.join(proj, 'hello.txt')) ? ' contenu=' + JSON.stringify(fs.readFileSync(path.join(proj, 'hello.txt'), 'utf8')) : ''));
  } catch (e) { console.log('TOUR 1 -> ERREUR ' + e.message.slice(0, 300)); }
  const sess = await api(port, 'GET', '/sessions/' + sid);
  console.log('derniers messages : ' + JSON.stringify(((sess.body && sess.body.messages) || []).slice(-3).map((m) => m.role + ':' + String(m.content).slice(0, 90))));
  console.log('journal agent (extrait) :');
  try {
    const j = fs.readFileSync(path.join(OUT, 'logs', 'agent.jsonl'), 'utf8').trim().split('\n').slice(-14);
    for (const l of j) console.log('   ' + l.slice(0, 220));
  } catch (e) { console.log('   (' + e.message + ')'); }
  if (err.trim()) console.log('stderr : ' + err.trim().slice(0, 400));
  try { child.kill('SIGKILL'); stub.close(); } catch (_) {}
})().catch((e) => { console.log('ERREUR', e && e.stack); process.exit(1); });
