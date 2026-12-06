'use strict';
/**
 * E2-1 : FOURNISSEUR DU CLIENT (API compatible OpenAI, serveur interne).
 *
 * Trois gestes, tous mesurables :
 *   1. TEST DE CONNEXION : GET /v1/models, avec la cle du trousseau.
 *   2. SONDE DE CAPACITE : un vrai appel de chat avec UNE definition d'outil.
 *      On regarde ce que le serveur renvoie, pas ce qu'il promet :
 *        - tool_calls present                 -> appels d'outils NATIFS : oui
 *        - 200 sans tool_calls                -> natifs : non (le modele ignore)
 *        - 400/422 sur le champ "tools"       -> natifs : non (serveur refuse)
 *        - contexte annonce lu dans /v1/models (n_ctx, context_length, max_model_len)
 *        - vitesse = tokens de sortie / seconde (null si le serveur ne dit rien)
 *   3. CHOIX DU PROTOCOLE : natifs si la sonde le prouve, texte guide sinon.
 *
 * Contraintes produit :
 *   - la cle ne sort JAMAIS du trousseau : ce module recoit un apiKey deja lu,
 *     ne l'ecrit nulle part, et ne le journalise pas (masque par journal.js) ;
 *   - le fournisseur n'est jamais actif par defaut (enabled !== true => il faut
 *     un acte explicite pour s'en servir) ;
 *   - en mode etanche, un hote interne n'est joignable que si l'administrateur
 *     l'a autorise (voir utils/netGuard.js : allow_internal) ;
 *   - aucune promesse de performance : si la sonde ne mesure pas, on ecrit null.
 *
 * ASCII only, stdlib seulement.
 */

const http = require('http');
const https = require('https');

function joinUrl(base, p) {
  const b = String(base || '').replace(/\/+$/, '');
  return b + (p.charAt(0) === '/' ? p : '/' + p);
}

function lib(url) { return url.protocol === 'https:' ? https : http; }

function headersFor(cfg) {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (cfg && cfg.apiKey) h.Authorization = 'Bearer ' + cfg.apiKey;
  return h;
}

function normalize(raw) {
  const cfg = raw || {};
  let u = null;
  try { u = new URL(String(cfg.baseUrl || '')); } catch (_) { u = null; }
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
    return { ok: false, code: 'bad_config', error: 'baseUrl http(s) requise pour le fournisseur.' };
  }
  return {
    ok: true,
    config: {
      baseUrl: u.href.replace(/\/+$/, ''),
      host: u.hostname,
      model: cfg.model ? String(cfg.model) : null,
      apiKey: cfg.apiKey ? String(cfg.apiKey) : null,
      type: cfg.type === 'local' ? 'local' : 'externe',
      // jamais actif par defaut
      enabled: cfg.enabled === true,
      timeoutMs: Math.max(1000, Math.min(30000, Number(cfg.timeoutMs) || 8000)),
    },
  };
}

function request(urlStr, opts, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let url = null;
    try { url = new URL(urlStr); } catch (_) {
      finish({ ok: false, code: 'bad_url', error: 'URL invalide.' });
      return;
    }
    const started = Date.now();
    let req = null;
    try {
      req = lib(url).request(url, {
        method: opts.method || 'GET', headers: opts.headers || {}, timeout: timeoutMs,
      }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; if (body.length > 262144) { try { res.destroy(); } catch (_) {} } });
        res.on('end', () => {
          let data = null;
          try { data = body ? JSON.parse(body) : null; } catch (_) { data = null; }
          finish({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode,
            data: data, brut: body.slice(0, 400), ms: Date.now() - started });
        });
      });
      req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
      req.on('error', (e) => finish({ ok: false, code: (e && e.code) || 'network',
        sealed: !!(e && e.sealed), error: String((e && e.message) || e).slice(0, 200),
        ms: Date.now() - started }));
      if (opts.body) req.write(JSON.stringify(opts.body));
      req.end();
    } catch (e) {
      finish({ ok: false, code: (e && e.code) || 'exception',
        error: String((e && e.message) || e).slice(0, 200), ms: Date.now() - started });
    }
  });
}

function contexteAnnonce(details, model) {
  const list = (details && Array.isArray(details.data)) ? details.data : [];
  for (const d of list) {
    if (!d || typeof d !== 'object') continue;
    if (model && d.id && d.id !== model) continue;
    const v = d.n_ctx || d.context_length || d.max_model_len || d.context_window;
    if (typeof v === 'number' && isFinite(v)) return v;
  }
  return null;
}

/** 1. Test de connexion : rien d'autre qu'une lecture de /v1/models. */
async function testConnection(rawCfg, opts) {
  const o = opts || {};
  const n = normalize(rawCfg);
  if (!n.ok) return n;
  const cfg = n.config;
  const r = await request(joinUrl(cfg.baseUrl, '/v1/models'),
    { method: 'GET', headers: headersFor(cfg) }, cfg.timeoutMs);
  if (!r.ok && !r.status) {
    return { ok: false, code: r.code || 'network', error: r.error, ms: r.ms,
      sealed: !!r.sealed };
  }
  if (!r.ok) {
    return { ok: false, code: 'http_' + r.status, error: 'HTTP ' + r.status + ' sur /v1/models',
      ms: r.ms, brut: r.brut };
  }
  const items = (r.data && Array.isArray(r.data.data)) ? r.data.data : [];
  const modeles = items.map((m) => (m && m.id) || null).filter(Boolean);
  return {
    ok: true, ms: r.ms, host: cfg.host, modele: cfg.model,
    modeles: modeles.slice(0, 20), nbModeles: modeles.length,
    contexteAnnonce: contexteAnnonce(r.data, cfg.model),
    note: modeles.length ? null : 'le serveur repond mais n annonce aucun modele',
  };
}

const PING_TOOL = {
  type: 'function',
  function: {
    name: 'sudo_ping',
    description: 'Renvoie le nombre fourni. Outil de test de capacite, sans effet.',
    parameters: {
      type: 'object',
      properties: { nombre: { type: 'integer', description: 'un entier' } },
      required: ['nombre'],
    },
  },
};

/**
 * 2. Sonde de capacite : un appel reel, court, avec une seule definition d'outil.
 * On ne demande pas au modele s'il sait faire : on regarde s'il le fait.
 */
async function probeCapabilities(rawCfg, opts) {
  const o = opts || {};
  const n = normalize(rawCfg);
  if (!n.ok) return n;
  const cfg = n.config;
  if (!cfg.model && !o.model) {
    return { ok: false, code: 'no_model', error: 'aucun modele indique pour la sonde.' };
  }
  const model = cfg.model || String(o.model);
  const corps = {
    model: model,
    messages: [{ role: 'user', content: 'Appelle l outil sudo_ping avec nombre=1. Ne reponds rien d autre.' }],
    tools: [PING_TOOL],
    tool_choice: 'auto',
    max_tokens: 64,
    temperature: 0,
    stream: false,
  };
  const r = await request(joinUrl(cfg.baseUrl, '/v1/chat/completions'),
    { method: 'POST', headers: headersFor(cfg), body: corps }, o.timeoutMs || cfg.timeoutMs);
  if (!r.ok && !r.status) {
    return { ok: false, code: r.code || 'network', error: r.error, ms: r.ms, sealed: !!r.sealed,
      outilsNatifs: null };
  }
  const texte = String(r.brut || '');
  // Serveur qui refuse le champ "tools" : les appels natifs ne sont pas disponibles.
  if (r.status === 400 || r.status === 422 || r.status === 501) {
    const parleOutils = /tool/i.test(texte);
    return {
      ok: true, outilsNatifs: false, ms: r.ms, tokensParSeconde: null, contexteAnnonce: null,
      preuve: 'HTTP ' + r.status + (parleOutils ? ' : le serveur refuse le champ tools'
        : ' : requete refusee, appels natifs non prouves'),
      modele: model,
    };
  }
  if (!r.ok) {
    return { ok: false, code: 'http_' + r.status, error: 'HTTP ' + r.status + ' sur /v1/chat/completions',
      brut: r.brut, ms: r.ms, outilsNatifs: null };
  }
  const choix = r.data && Array.isArray(r.data.choices) ? r.data.choices[0] : null;
  const msg = (choix && choix.message) || {};
  const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const finish = (choix && choix.finish_reason) || '';
  const natifs = calls.length > 0 || finish === 'tool_calls';
  const usage = (r.data && r.data.usage) || {};
  const sortie = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : null;
  const sec = r.ms > 0 ? r.ms / 1000 : null;
  const tps = (sortie != null && sec) ? Math.round((sortie / sec) * 10) / 10 : null;
  return {
    ok: true,
    outilsNatifs: natifs,
    modele: model,
    ms: r.ms,
    tokensParSeconde: tps,
    contexteAnnonce: contexteAnnonce(null, null),
    preuve: natifs
      ? 'tool_calls=[' + calls.map((c) => (c && c.function && c.function.name) || '?').join(',') +
        '] finish_reason=' + (finish || 'n/a')
      : '200 sans tool_calls (finish_reason=' + (finish || 'n/a') + ')',
    appelObserve: {
      name: natifs && calls[0] && calls[0].function ? calls[0].function.name : null,
      arguments: natifs && calls[0] && calls[0].function ? String(calls[0].function.arguments || '').slice(0, 80) : null,
    },
  };
}

/**
 * 3. Choix automatique du protocole, puis profil "externe" pour le modele.
 * Le protocole natif n'est retenu que si la sonde l'a PROUVE.
 */
async function chooseProtocol(rawCfg, opts) {
  const test = await testConnection(rawCfg, opts);
  if (!test.ok) {
    return { ok: false, protocole: 'texte_guide', raison: 'connexion impossible : ' +
      (test.error || test.code || 'inconnu'), test: test };
  }
  const sonde = await probeCapabilities(rawCfg, opts);
  if (!sonde.ok) {
    return { ok: false, protocole: 'texte_guide',
      raison: 'sonde impossible : ' + (sonde.error || sonde.code || 'inconnu'), test: test, sonde: sonde };
  }
  const ctx = sonde.contexteAnnonce || test.contexteAnnonce || null;
  const protocole = sonde.outilsNatifs === true ? 'outils_natifs' : 'texte_guide';
  return {
    ok: true,
    protocole: protocole,
    raison: sonde.outilsNatifs === true
      ? 'sonde : ' + sonde.preuve + ' -> appels d outils natifs'
      : 'sonde : ' + sonde.preuve + ' -> texte guide (aucun appel natif prouve)',
    test: test,
    sonde: sonde,
    contexteAnnonce: ctx,
    vitesse: sonde.tokensParSeconde,
  };
}

module.exports = { normalize, testConnection, probeCapabilities, chooseProtocol, PING_TOOL, joinUrl };
