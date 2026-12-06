#!/usr/bin/env node
/**
 * E3-3 : FAUX FOURNISSEUR local, pour REPETER la recette hors ligne.
 *
 * Il parle le meme protocole que le runtime du produit : OpenAI-compatible
 * (`/v1/models`, `/v1/chat/completions` en flux SSE et en reponse simple) et il
 * repond aux deux protocoles de l'agent :
 *   - `BLOC FICHIER: <chemin>` quand la question demande un fichier
 *     (chantier E3-1, un fichier a la fois) ;
 *   - une reponse courte en francais sinon (les tours "modele").
 *
 * Il ne remplace JAMAIS le modele du client : il sert a verifier que la recette
 * sait enchainer les etapes sur une machine sans runtime. La preuve sur le PC
 * se fait avec `--provider` pointant sur le vrai runtime.
 *
 *   node scripts/e3/faux-fournisseur.js --port 7788
 *
 * ASCII only.
 */
'use strict';

const http = require('http');

function arg(nom, defaut) {
  const i = process.argv.indexOf('--' + nom);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : defaut;
}
const PORT = Number(arg('port', '7788'));
const NCtx = Number(arg('nctx', '4096'));
const DELAI = Number(arg('delai', '0'));

function contenu(chemin) {
  if (/\.json$/.test(chemin)) return '{\n  "nom": "demo",\n  "version": "1.0.0"\n}\n';
  if (/\.css$/.test(chemin)) return ':root { --accent: #1f6feb; }\n';
  if (/\.md$/.test(chemin)) return '# Projet\n\nDocumentation minimale.\n';
  // .jsx = composant (JSX) ; .js = module CommonJS. Un `export` dans un .js
  // casse `node --check` sur Node 18 (la verification du produit le refuse a
  // juste titre) : le faux fournisseur doit produire du code valide.
  if (/\.jsx$/.test(chemin)) return 'export default function Vue() {\n  return (\n    <main>\n      <h1>Stock</h1>\n    </main>\n  );\n}\n';
  if (/\.js$/.test(chemin)) return 'const donnees = [];\n\nfunction lireTout() {\n  return donnees.slice();\n}\n\nmodule.exports = { lireTout };\n';
  if (/\.py$/.test(chemin)) return 'def lire():\n    return []\n';
  if (/\.dart$/.test(chemin)) return 'void main() {}\n';
  return 'const donnees = [];\n\nfunction lireTout() {\n  return donnees.slice();\n}\n\nmodule.exports = { lireTout };\n';
}

function reponse(question) {
  // La fiche du chantier (E3-1) dit "FICHIER : <chemin>" ; le protocole guide
  // demande "BLOC FICHIER: <chemin>". On accepte les deux.
  const m = /(?:BLOC\s+)?FICHIER\s*:\s*([^\n]+)/i.exec(question);
  if (m) {
    const chemin = m[1].trim().split(/\s+/)[0].replace(/[`'"]/g, '');
    return 'BLOC FICHIER: ' + chemin + '\n' + contenu(chemin) + 'FIN BLOC';
  }
  if (/que sais-tu faire/i.test(question)) return 'Voici la liste des capacites du moteur (voir le registre).';
  if (/explique ce projet/i.test(question)) {
    return 'Resume : projet de demonstration avec un README et un dossier docs. ' +
      'Les commandes du moteur repondent sans modele ; le modele sert aux explications.';
  }
  return 'Reponse du faux fournisseur : demande comprise.';
}

const serveur = http.createServer((req, res) => {
  let brut = '';
  req.on('data', (c) => { brut += c; });
  req.on('end', () => {
    const json = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.url === '/health') return json(200, { status: 'ok' });
    if (req.url === '/v1/models') {
      return json(200, { object: 'list', data: [{ id: 'faux-e3-3', object: 'model', n_ctx: NCtx }] });
    }
    if (req.url !== '/v1/chat/completions') return json(404, { error: 'route inconnue' });
    let body = null;
    try { body = JSON.parse(brut); } catch (_) { return json(400, { error: 'json invalide' }); }
    const question = ((body && body.messages) || []).map((x) => String(x.content || '')).join('\n');
    const texte = reponse(question);
    const usage = { prompt_tokens: Math.ceil(question.length / 4), completion_tokens: Math.ceil(texte.length / 4) };
    const ecrire = () => {
      if (!body.stream) {
        return json(200, { id: 'faux', object: 'chat.completion', model: body.model || 'faux',
          usage,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: texte } }] });
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      const morceaux = texte.match(/[\s\S]{1,120}/g) || [''];
      let i = 0;
      const suivant = () => {
        if (i >= morceaux.length) {
          res.write('data: ' + JSON.stringify({ id: 'faux', object: 'chat.completion.chunk', model: body.model || 'faux',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }) + '\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write('data: ' + JSON.stringify({ id: 'faux', object: 'chat.completion.chunk', model: body.model || 'faux',
          choices: [{ index: 0, delta: { content: morceaux[i] }, finish_reason: null }] }) + '\n\n');
        i += 1;
        setTimeout(suivant, DELAI);
      };
      suivant();
    };
    ecrire();
  });
});

serveur.listen(PORT, '127.0.0.1', () => {
  console.log('faux fournisseur E3-3 sur http://127.0.0.1:' + PORT + ' (n_ctx=' + NCtx + ')');
});
