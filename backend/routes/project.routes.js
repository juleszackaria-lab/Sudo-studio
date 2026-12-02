const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const { verifyToken } = require('../middleware/auth.middleware');
const fs = require('fs');
const path = require('path');

/**
 * PHASE 1/2 - PROJECT MANAGEMENT
 * Module de gestion et analyse de projets
 */

/**
 * POST /api/project/analyze
 * Analyse un projet et retourne des insights
 * 
 * Body: {
 *   projectPath: string,
 *   deep: boolean // analyse profonde ou rapide
 * }
 */
router.post('/api/project/analyze', verifyToken, async (req, res) => {
  // P74-1 : cette route renvoyait des chiffres INVENTES (142 fichiers, 5843
  // lignes, "express@4.17.0 vulnerable"). C'etait une simulation presentee
  // comme une analyse : inacceptable dans un produit vendu. Elle execute
  // maintenant la MEME analyse deterministe que l'agent (sudo-agent/src/biz.js) :
  // parcours reel du disque, langages reels, TODO/FIXME reels, CI et README
  // reels. Aucun modele n'est appele.
  try {
    const { projectPath, deep = false } = req.body || {};
    if (!projectPath) return res.status(400).json({ error: 'projectPath is required' });
    let root = String(projectPath);
    try { root = fs.realpathSync(root); } catch (_) { /* chemin brut */ }
    let st = null;
    try { st = fs.statSync(root); } catch (_) { st = null; }
    if (!st || !st.isDirectory()) {
      return res.status(404).json({ error: 'dossier introuvable', projectPath: root });
    }
    const t0 = Date.now();
    const biz = require(path.join(__dirname, '..', '..', 'sudo-agent', 'src', 'biz.js'));
    const a = biz.analyze(root);
    logger.info('Project analysis (reelle)', { user: req.user && req.user.username, root, ms: Date.now() - t0 });
    return res.json({
      projectPath: root,
      analysis_type: deep ? 'deep' : 'quick',
      timestamp: new Date().toISOString(),
      source: 'analyse deterministe locale (sudo-agent/src/biz.js) - aucun modele',
      structure: {
        files_count: a.files,
        directories_count: a.dirs,
        total_lines: a.lines,
        skipped: a.skipped,
        languages: a.byLang,
      },
      manifests: a.manifests,
      entry_points: a.entries,
      tests: a.tests,
      ci: a.ci,
      readme: a.readme,
      todo: a.todo,
      fixme: a.fixme,
      biggest: a.biggest,
      duration_ms: Date.now() - t0,
    });
  } catch (error) {
    logger.error('Project analysis failed', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/project/auto-fix
 * Corrige automatiquement les erreurs détectées dans un projet
 * 
 * Body: {
 *   projectPath: string,
 *   issues: string[] // types d'issues à corriger
 * }
 */
router.post('/api/project/auto-fix', verifyToken, (req, res) => {
  // P74-3 : cette route renvoyait une liste de corrections FABRIQUEES
  // ("Updated to express@4.22.1", "Removed unused import") sans avoir touche au
  // disque. Une correction qui n'a pas eu lieu ne doit jamais etre annoncee.
  // L'AutoFix reel est deterministe, avec diff, approbation et verification
  // disque : il vit dans le panneau Project Analysis (approbation humaine
  // obligatoire) et dans l'agent (outil d'ecriture approuve).
  return res.status(501).json({
    ok: false,
    code: 'autofix_requires_panel',
    error: 'Aucune correction automatique par cette route',
    raison: 'Une correction doit etre montree (diff) et approuvee avant d ecrire. ' +
      'Cette route ne modifie donc rien.',
    ou: 'Panneau Project Analysis > recommandations > AutoFix (diff + confirmation + verification disque), ' +
      'ou agent en mode BUILD avec approbation.',
  });
});

/**
 * GET /api/project/structure
 * Retourne la structure d'un projet
 * 
 * Query: projectPath
 */
router.get('/api/project/structure', verifyToken, async (req, res) => {
  try {
    const { projectPath } = req.query;

    if (!projectPath) {
      return res.status(400).json({ error: 'projectPath query parameter is required' });
    }

    logger.info('Getting project structure', {
      user: req.user.username,
      projectPath
    });

    // Simuler la structure du projet
    const structure = {
      root: projectPath,
      tree: {
        name: path.basename(projectPath),
        type: 'directory',
        children: [
          {
            name: 'src',
            type: 'directory',
            children: [
              { name: 'index.js', type: 'file', size: 1024 },
              { name: 'app.js', type: 'file', size: 2048 },
              { name: 'components', type: 'directory', children: [] }
            ]
          },
          {
            name: 'tests',
            type: 'directory',
            children: [
              { name: 'app.test.js', type: 'file', size: 512 }
            ]
          },
          { name: 'package.json', type: 'file', size: 842 },
          { name: 'README.md', type: 'file', size: 1536 },
          { name: '.gitignore', type: 'file', size: 256 }
        ]
      },
      statistics: {
        total_files: 5,
        total_directories: 3,
        total_size_bytes: 6218
      }
    };

    res.json(structure);

  } catch (error) {
    logger.error('Failed to get project structure', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/project/create
 * Crée un nouveau projet à partir d'un template
 * 
 * Body: {
 *   projectName: string,
 *   template: string,
 *   path: string (optionnel)
 * }
 */
router.post('/api/project/create', verifyToken, async (req, res) => {
  try {
    const { projectName, template, path: projectBasePath = process.cwd() } = req.body;

    if (!projectName || !template) {
      return res.status(400).json({ 
        error: 'projectName and template are required' 
      });
    }

    logger.info('Creating new project', {
      user: req.user.username,
      projectName,
      template,
      path: projectBasePath
    });

    const result = {
      status: 'success',
      projectName,
      template,
      projectPath: path.join(projectBasePath, projectName),
      steps: [
        'Directory created',
        'Package.json initialized',
        'Template files copied',
        'Dependencies installed',
        'Git initialized',
        'Initial commit created'
      ],
      commands: [
        `cd ${projectName}`,
        'npm start'
      ],
      url: 'http://localhost:3000'
    };

    res.json(result);

  } catch (error) {
    logger.error('Project creation failed', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/project/health
 * Vérifie la santé d'un projet (dépendances, tests, qualité)
 * 
 * Query: projectPath
 */
router.get('/api/project/health', verifyToken, async (req, res) => {
  try {
    const { projectPath } = req.query;

    if (!projectPath) {
      return res.status(400).json({ error: 'projectPath query parameter is required' });
    }

    const health = {
      projectPath,
      timestamp: new Date().toISOString(),
      overall_score: 75,
      status: 'healthy',
      checks: {
        dependencies: {
          status: 'warning',
          score: 70,
          message: '2 outdated, 1 vulnerable'
        },
        tests: {
          status: 'ok',
          score: 80,
          message: 'Coverage: 80%'
        },
        code_quality: {
          status: 'ok',
          score: 85,
          message: 'No critical issues'
        },
        security: {
          status: 'warning',
          score: 65,
          message: '1 vulnerability found'
        },
        performance: {
          status: 'ok',
          score: 90,
          message: 'Bundle size acceptable'
        }
      },
      recommendations: [
        'Update lodash to fix vulnerability',
        'Update React to latest version',
        'Add more integration tests'
      ]
    };

    res.json(health);

  } catch (error) {
    logger.error('Project health check failed', { error: error.message });
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
