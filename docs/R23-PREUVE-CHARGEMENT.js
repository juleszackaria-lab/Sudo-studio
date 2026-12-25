// Preuve R23-1 de bout en bout : faux runtime HTTP "en chargement" puis "pret",
// vrai runTurn. Execute le vrai code de l agent.
const http = require('http');
const fs = require('fs'), os = require('os'), path = require('path');
const { runTurn } = require('/home/user/push-main/sudo-agent/src/loop.js');
const { createStore } = require('/home/user/push-main/sudo-agent/src/store.js');
const prov = require('/home/user/push-main/sudo-agent/src/providers.js').normalizeConfig;

let pret = false; const t0 = Date.now();
const srv = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const ec = Math.round((Date.now() - t0) / 1000);
    if (ec >= 6) pret = true;
    return res.end(JSON.stringify({ model: { state: pret ? 'ready' : 'loading', loaded: pret, loading: !pret, loading_seconds: ec },
      system: { ram_available_gb: 3.1, ram_sufficient: true } }));
  }
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(pret ? { data: [{ id: 'm' }] } : { data: [] }));
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'pret, je reponds' } }] }));
});
srv.listen(6140, '127.0.0.1', async () => {
  const st = createStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'att-')) });
  const cfg = prov({ type: 'local', baseUrl: 'http://127.0.0.1:6140', model: 'm' }).config;
  const s = st.create({ title: 't', projectRoot: '/tmp' });
  const ev = [];
  const r = await runTurn({ store: st, provider: cfg, sessionId: s.id, prompt: 'bonjour', config: cfg, corr: 'c',
    runs: new Map(), onEvent: (e) => ev.push(e), tools: false, probeTimeoutMs: 800, preProbe: undefined });
  const msgs = ev.filter((e) => e.type === 'model.loading' || (e.type === 'status' && /Chargement/.test(e.text || ''))).map((e) => e.text || e.message);
  console.log('types d evenements emis : ' + JSON.stringify(ev.map((e) => e.type)));
  const md = ev.find((e) => e.type === 'message.done');
  console.log('message.done : ' + JSON.stringify({ texte: String((md && (md.text || md.content)) || '').slice(0, 80) }));
  const done = ev.find((e) => e.type === 'turn.done');
  console.log('turn.done : ' + JSON.stringify({ status: done && done.status, raison: done && done.reason, texte: String((done && done.text) || '').slice(0, 60) }));
  console.log('messages affiches pendant l attente : ' + JSON.stringify(msgs));
  console.log('issue du tour : ' + r.status + ' | ' + String(r.reason || '').slice(0, 60));
  const dernier = (st.get(s.id).messages.filter((m) => m.role === 'assistant').slice(-1)[0] || {}).content || '';
  console.log('reponse stockee : ' + JSON.stringify(String(dernier).slice(0, 60)));
  srv.close(); process.exit(0);
});
