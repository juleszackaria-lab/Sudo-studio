# Fonctionnalités : un panneau, une phrase, un fichier source

Sudo Studio compte **16 panneaux** dans l'extension. Chaque section ci-dessous indique
la commande pour l'ouvrir (palette de commandes VSCodium), l'édition minimale et le
fichier source. Le tableau de synthèse est dans le [README](../README.md#panneaux--éditions).

Les chemins sont relatifs à la racine du dépôt. Les éditions viennent de
[`editions.json`](../editions.json) : Community, Team, Enterprise.

### Doctor : diagnostic système et AutoFix
Diagnostic de l'environnement en temps réel, avec des boutons AutoFix pour les problèmes à correction sûre.
- Commande : `Run System Doctor` (`sudoStudio.runDoctor`) ; `Auto Fix Issues` (`sudoStudio.autoFix`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/DoctorPanel.js`](../sudo-ai-extension/src/panels/DoctorPanel.js), logique dans [`sudo-ai-extension/src/doctor/autoFix.js`](../sudo-ai-extension/src/doctor/autoFix.js)

### SDK Manager : 11 SDK à installer, réparer, désinstaller
Détecte les versions réelles installées, puis lance l'installation, la réparation ou la désinstallation dans un terminal intégré.
Les 11 SDK : nodejs, python, git, docker, flutter, java, rust, go, pip, transformers, android-sdk.
- Commande : `Open SDK Manager Panel` (`sudoStudio.openSDKPanel`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/SDKPanel.js`](../sudo-ai-extension/src/panels/SDKPanel.js)

### SDK Install : installations suivies et journalisées
Panneau séparé du SDK Manager, pour les installations surveillées et journalisées.
- Commande : `⬇ SDK Install` (`sudoStudio.openSdkInstallPanel`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/SDKPanel.js`](../sudo-ai-extension/src/panels/SDKPanel.js) (section « SDK Install »)

### Sudo Agent : modifications du projet avec approbation
Agent qui lit, modifie et exécute dans le projet. Les actions sensibles demandent une approbation, et chaque changement est journalisé.
- Commande : `Sudo Agent: Ouvrir` (`sudoAgent.open`)
- Édition : Team (garde `guardFeature('agent')` dans `extension.js`)
- Source : [`sudo-ai-extension/src/agent/AgentPanel.js`](../sudo-ai-extension/src/agent/AgentPanel.js), moteur dans [`sudo-ai-extension/src/agent/AgentEngine.js`](../sudo-ai-extension/src/agent/AgentEngine.js) et serveur local [`sudo-agent/`](../sudo-agent/README.md)

### Chat IA : discussion avec lecture du projet
Discussion qui lit les fichiers du projet pour répondre, sans les modifier.
- Commande : `Open AI Chat` (`sudoStudio.openChat`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/ChatPanel.js`](../sudo-ai-extension/src/panels/ChatPanel.js)

### Runtime & modèles : catalogue GGUF
Liste des modèles, sélection automatique du meilleur modèle local, téléchargement uniquement sur demande explicite.
- Commande : `Open Runtime & Models Panel` (`sudoStudio.openRuntimePanel`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/RuntimePanel.js`](../sudo-ai-extension/src/panels/RuntimePanel.js)

### DevOps : Dockerfile, compose, CI/CD, Kubernetes
Génère les fichiers d'exploitation à partir de la pile détectée dans le projet, sans backend.
- Commande : `Open DevOps Automation Panel` (`sudoStudio.openDevOpsPanel`)
- Édition : Team (garde `guardFeature('devops')`)
- Source : [`sudo-ai-extension/src/panels/DevOpsPanel.js`](../sudo-ai-extension/src/panels/DevOpsPanel.js)

### Environnements reproductibles : snapshot, export, synchronisation
Capture, exporte et compare l'environnement de développement pour éviter le « ça marche chez moi ».
Le panneau s'ouvre dans toutes les éditions ; le clonage d'environnement est réservé à Team et plus.
- Commande : `Open Reproductible Environments Panel` (`sudoStudio.openEnvironmentPanel`)
- Édition : Community pour l'ouverture ; Team pour le clonage (garde `guardFeature('environment')` sur `cloneEnvironment`)
- Source : [`sudo-ai-extension/src/panels/EnvironmentPanel.js`](../sudo-ai-extension/src/panels/EnvironmentPanel.js)

### Audit de sécurité : accès, secrets, dépendances
Contrôles d'accès, recherche de secrets dans le projet, audit des dépendances vulnérables.
- Commande : `🔒 Security Audit` (`sudoStudio.openSecurityPanel`) ; `🔒 Run Security Audit` (`sudoStudio.runSecurityAudit`)
- Édition : Enterprise (garde `guardFeature('security')`)
- Source : [`sudo-ai-extension/src/panels/SecurityPanel.js`](../sudo-ai-extension/src/panels/SecurityPanel.js)

### Duplication entreprise : duplication à grande échelle
Duplication d'environnements pour un parc de postes.
- Commande : `📋 Enterprise Duplication` (`sudoStudio.openDuplicationPanel`)
- Édition : Enterprise (garde `guardFeature('duplication')`)
- Source : [`sudo-ai-extension/src/panels/DuplicationPanel.js`](../sudo-ai-extension/src/panels/DuplicationPanel.js)

### Gestion centrale : utilisateurs, politiques, configuration
Quatre onglets : utilisateurs, politiques, configuration, journal d'audit.
- Commande : `⚙️ Central Management` (`sudoStudio.openCentralMgmtPanel`)
- Édition : Enterprise (garde `guardFeature('central')`)
- Source : [`sudo-ai-extension/src/panels/CentralMgmtPanel.js`](../sudo-ai-extension/src/panels/CentralMgmtPanel.js)

### Licence : activation hors ligne
Active une clé de licence signée Ed25519 et affiche l'édition obtenue. Procédure de génération des clés : [`LICENSING.md`](../LICENSING.md).
- Commande : `🔑 License Management` (`sudoStudio.openLicensePanel`)
- Édition : Community (aucune garde sur l'ouverture du panneau)
- Source : [`sudo-ai-extension/src/panels/LicensePanel.js`](../sudo-ai-extension/src/panels/LicensePanel.js), vérification dans [`sudo-ai-extension/src/license/license.js`](../sudo-ai-extension/src/license/license.js)

### Fournisseurs IA : local ou compatible OpenAI
Configure le fournisseur local et des fournisseurs compatibles OpenAI, teste la connexion, active le filtre de secrets.
- Commande : `AI Providers` (`sudoStudio.openProvidersPanel`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/ProvidersPanel.js`](../sudo-ai-extension/src/panels/ProvidersPanel.js)

### Analyse de projet : stack, dépendances, qualité
Analyse locale du workspace (stack, dépendances, sécurité, qualité, architecture). Les recommandations IA passent par le runtime local.
- Commande : `Analyze Project (Full Panel)` (`sudoStudio.openAnalysisPanel`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/ProjectAnalysisPanel.js`](../sudo-ai-extension/src/panels/ProjectAnalysisPanel.js)

### Journaux techniques : visualiseur unifié
Affiche les journaux des composants (backend, superviseur, runtime, agent). Format et emplacements : [`docs/LOGS.md`](LOGS.md).
- Commande : `Sudo : Voir les journaux` (`sudoStudio.openLogsViewer`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/LogsPanel.js`](../sudo-ai-extension/src/panels/LogsPanel.js)

### Extensions d'agent : MCP, skills, commandes, agents, règles
Une page, cinq onglets, chacun avec un guide de trois étapes.
- Commande : `Open Agent Extensions Page` (`sudoStudio.openAgentExtensions`)
- Édition : Community
- Source : [`sudo-ai-extension/src/panels/AgentExtensionsPanel.js`](../sudo-ai-extension/src/panels/AgentExtensionsPanel.js)
