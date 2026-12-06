'use strict';
/**
 * E3-1 : SQUELETTES DE PROJET, SANS MODELE.
 *
 * Cinq modeles integres : Next.js minimal, API Node/Express, Flutter,
 * Python/FastAPI, site statique. Le moteur ecrit ces fichiers lui-meme : aucun
 * appel au modele, aucune installation. Les commandes d'installation sont
 * PROPOSEES (avec leur raison) et jamais lancees sans approbation explicite ;
 * hors ligne, la proposition le dit.
 *
 * Regles :
 *   - un fichier existant n'est JAMAIS ecrase (sauf opts.ecraser === true) ;
 *   - les chemins sont confines a la racine du projet (pas de .., pas d absolu) ;
 *   - chaque fichier ecrit est rendu avec sa taille, pour le registre.
 *
 * ASCII only.
 */

const fs = require('fs');
const path = require('path');

// --------------------------------------------------------------- modeles
const MODELES = {
  'nextjs': {
    libelle: 'Next.js minimal (app router)',
    fichiers: {
      'package.json': JSON.stringify({
        name: 'app', version: '0.1.0', private: true,
        scripts: { dev: 'next dev', build: 'next build', start: 'next start', test: 'node --test' },
        dependencies: { next: '14.2.0', react: '18.3.1', 'react-dom': '18.3.1' },
      }, null, 2) + '\n',
      'app/layout.jsx': "export const metadata = { title: 'Application' };\n\nexport default function RootLayout({ children }) {\n  return (\n    <html lang=\"fr\">\n      <body>{children}</body>\n    </html>\n  );\n}\n",
      'app/page.jsx': "export default function Page() {\n  return (\n    <main>\n      <h1>Application</h1>\n    </main>\n  );\n}\n",
      'app/globals.css': ':root {\n  --accent: #1f6feb;\n}\n\nbody {\n  font-family: system-ui, sans-serif;\n  margin: 0;\n  padding: 0;\n}\n',
      'lib/store.js': "// Etat de l application, sans dependance externe.\nconst etat = {};\n\nfunction lire(cle) {\n  return etat[cle];\n}\n\nfunction ecrire(cle, valeur) {\n  etat[cle] = valeur;\n  return valeur;\n}\n\nmodule.exports = { lire, ecrire };\n",
      'README.md': '# Application\n\nProjet cree par Sudo Studio (squelette Next.js).\n',
    },
    commandes: [{ commande: 'npm install', pourquoi: 'installe next, react et react-dom' }],
    jalons: ['build', 'test'],
  },
  'api-node': {
    libelle: 'API Node/Express minimale',
    fichiers: {
      'package.json': JSON.stringify({
        name: 'api', version: '0.1.0', private: true, type: 'commonjs',
        scripts: { start: 'node server.js', dev: 'node server.js', test: 'node --test' },
        dependencies: { express: '4.19.2' },
      }, null, 2) + '\n',
      'server.js': "const express = require('express');\nconst routes = require('./routes');\n\nconst app = express();\napp.use(express.json());\napp.use(routes);\n\nconst port = process.env.PORT || 3000;\napp.listen(port, () => {\n  console.log('API sur http://127.0.0.1:' + port);\n});\n\nmodule.exports = app;\n",
      'routes/index.js': "const express = require('express');\nconst routeur = express.Router();\n\nrouteur.get('/sante', (req, res) => {\n  res.json({ ok: true });\n});\n\nmodule.exports = routeur;\n",
      'README.md': '# API\n\nProjet cree par Sudo Studio (squelette API Node/Express).\n',
    },
    commandes: [{ commande: 'npm install', pourquoi: 'installe express' }],
    jalons: ['test'],
  },
  'flutter': {
    libelle: 'Application Flutter minimale',
    fichiers: {
      'pubspec.yaml': 'name: app\nenvironment:\n  sdk: ">=3.0.0 <4.0.0"\ndependencies:\n  flutter:\n    sdk: flutter\n',
      'lib/main.dart': "import 'package:flutter/material.dart';\n\nvoid main() => runApp(const App());\n\nclass App extends StatelessWidget {\n  const App({super.key});\n\n  @override\n  Widget build(BuildContext context) {\n    return const MaterialApp(home: EcranAccueil());\n  }\n}\n\nclass EcranAccueil extends StatelessWidget {\n  const EcranAccueil({super.key});\n\n  @override\n  Widget build(BuildContext context) {\n    return const Scaffold(body: Center(child: Text('Application')));\n  }\n}\n",
      'README.md': '# Application Flutter\n\nProjet cree par Sudo Studio (squelette Flutter).\n',
    },
    commandes: [{ commande: 'flutter pub get', pourquoi: 'resout les dependances Flutter' }],
    jalons: ['analyze'],
  },
  'python-fastapi': {
    libelle: 'Python / FastAPI minimale',
    fichiers: {
      'requirements.txt': 'fastapi==0.111.0\nuvicorn==0.30.1\n',
      'app/__init__.py': '',
      'app/main.py': 'from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get("/sante")\ndef sante():\n    return {"ok": True}\n',
      'tests/__init__.py': '',
      'tests/test_sante.py': 'from app.main import sante\n\n\ndef test_sante():\n    assert sante() == {"ok": True}\n',
      'README.md': '# API Python\n\nProjet cree par Sudo Studio (squelette FastAPI).\n',
    },
    commandes: [{ commande: 'pip install -r requirements.txt', pourquoi: 'installe fastapi et uvicorn' }],
    jalons: ['tests'],
  },
  'statique': {
    libelle: 'Site statique (HTML/CSS/JS)',
    fichiers: {
      'index.html': '<!doctype html>\n<html lang="fr">\n  <head>\n    <meta charset="utf-8">\n    <meta name="viewport" content="width=device-width, initial-scale=1">\n    <title>Application</title>\n    <link rel="stylesheet" href="style.css">\n  </head>\n  <body>\n    <main id="app"></main>\n    <script src="app.js"></script>\n  </body>\n</html>\n',
      'style.css': ':root {\n  --accent: #1f6feb;\n}\n\nbody {\n  font-family: system-ui, sans-serif;\n  margin: 0;\n}\n',
      'app.js': "// Point d entree de l application.\nconst app = document.getElementById('app');\n\nif (app) {\n  app.textContent = 'Application';\n}\n",
      'README.md': '# Site statique\n\nProjet cree par Sudo Studio (squelette statique).\n',
    },
    commandes: [],
    jalons: [],
  },
};

function cheminSain(root, rel) {
  const r = String(rel || '').replace(/\\/g, '/');
  if (!r || r.indexOf('\0') !== -1) return { ok: false, raison: 'chemin vide' };
  if (/^([a-zA-Z]:)?\//.test(r)) return { ok: false, raison: 'chemin absolu refuse' };
  if (r.split('/').indexOf('..') !== -1) return { ok: false, raison: 'remontee .. refusee' };
  const abs = path.resolve(root, r);
  const racine = path.resolve(root);
  if (abs !== racine && abs.indexOf(racine + path.sep) !== 0) return { ok: false, raison: 'hors du projet' };
  return { ok: true, abs: abs, rel: r };
}

/** Cree le squelette. Rend { ok, ecrits, ignores, erreurs, commandes, jalons }. */
function creer(root, type, opts) {
  const o = opts || {};
  const modele = MODELES[type];
  if (!modele) return { ok: false, erreur: 'type de projet inconnu : ' + type, connus: Object.keys(MODELES) };
  const ecrits = [];
  const ignores = [];
  const erreurs = [];
  for (const rel of Object.keys(modele.fichiers)) {
    const c = cheminSain(root, rel);
    if (!c.ok) { erreurs.push(rel + ' : ' + c.raison); continue; }
    try {
      const existe = fs.existsSync(c.abs);
      if (existe && o.ecraser !== true) { ignores.push(rel); continue; }
      fs.mkdirSync(path.dirname(c.abs), { recursive: true });
      fs.writeFileSync(c.abs, modele.fichiers[rel], 'utf8');
      ecrits.push({ chemin: rel, octets: Buffer.byteLength(modele.fichiers[rel]) });
    } catch (e) {
      erreurs.push(rel + ' : ' + String((e && e.message) || e).slice(0, 120));
    }
  }
  return {
    ok: erreurs.length === 0,
    type: type, libelle: modele.libelle,
    ecrits: ecrits, ignores: ignores, erreurs: erreurs,
    // Aucune installation : une PROPOSITION avec sa raison, a approuver.
    commandes: (modele.commandes || []).map((c) => Object.assign({}, c, {
      approuvee: false, lancee: false,
      note: o.horsLigne ? 'impossible hors ligne : a lancer quand la connexion revient' : 'a approuver avant execution',
    })),
    jalons: modele.jalons || [],
  };
}

/** Liste des fichiers du modele (pour le plan, sans ecrire). */
function fichiersDuModele(type) {
  const m = MODELES[type];
  return m ? Object.keys(m.fichiers) : [];
}

module.exports = { MODELES, creer, fichiersDuModele, cheminSain };
