#!/usr/bin/env node
/**
 * p72-stub.js - P72 : faux fournisseur OpenAI, local, pour le banc du paquet
 * installe (scripts/agent-p72.ps1).
 *
 * Pourquoi il existe : le banc doit pouvoir tourner SANS runtime de modele.
 * Le job de paquet vert (agent-e2e.js) fait deja exactement cela - il lance le
 * serveur installe avec un fournisseur STUB qui repond /v1/models. Sans ce
 * stub, le banc pointait un runtime absent : le serveur repondait 502 avant
 * meme de laisser parler le chemin rapide, et tout paraissait casse.
 *
 * Ce que ce fichier NE fait PAS : il ne prouve aucun modele. Il repond
 * "stub" a toute question. C'est pour cela que T12 (vraie question) reste
 * SKIP dans le banc : aucun chiffre n'est invente.
 *
 * Sortie : une ligne JSON {"port":N} sur stdout, puis le serveur tourne
 * jusqu'a SIGTERM. ASCII only.
 */
'use strict';

const http = require('http');

const srv = http.createServer((req, res) => {
  const url = String(req.url || '/');
  if (req.method === 'GET' && url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-p72', object: 'model' }] }));
    return;
  }
  if (req.method === 'POST' && url === '/v1/chat/completions') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      // Aucune lecture du prompt : le stub ne simule pas un modele, il evite
      // seulement au banc de dependre d'un runtime.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'stub-p72',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'stub' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      }));
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end('{}');
});

srv.listen(0, '127.0.0.1', () => {
  const port = srv.address().port;
  try { process.stdout.write(JSON.stringify({ port: port }) + '\n'); } catch (_) {}
});

process.on('SIGTERM', () => { try { srv.close(); } catch (_) {} process.exit(0); });
process.on('SIGINT', () => { try { srv.close(); } catch (_) {} process.exit(0); });
