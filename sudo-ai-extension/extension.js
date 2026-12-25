/**
 * SUDO STUDIO - COMPLETE ENTERPRISE AI PLATFORM
 * Version finale avec tous les panels, providers, et fonctionnalités connectées
 */

const vscode = require('vscode');
const fs     = require('fs');
const path   = require('path');
const axios  = require('axios');
const { installAxiosConnRetry } = require('./src/utils/httpRetry');
installAxiosConnRetry(axios);
const { spawn } = require('child_process');
const { getBackendService } = require('./src/services/BackendService');
const { getStateManager } = require('./src/services/StateManager');

// Providers (P47: single "Sudo Studio" tree view; all other sidebar
// views deleted, their panels and commands intact)
const licCore = require('./src/license/license'); // P11: edition gates
const { SudoStudioProvider } = require('./src/providers/SudoStudioProvider'); // P47: grouped nav tree

// Panels
const { ChatPanel }            = require('./src/panels/ChatPanel');
const { DoctorPanel }          = require('./src/panels/DoctorPanel');
const { SDKPanel, SdkInstallPanel } = require('./src/panels/SDKPanel');
const { RuntimePanel }         = require('./src/panels/RuntimePanel');
const { ProvidersPanel }       = require('./src/panels/ProvidersPanel');
const { setExtensionContext }  = require('./src/services/extensionContext');
const { getAIProviderService } = require('./src/services/AIProviderService');
const { DevOpsPanel }          = require('./src/panels/DevOpsPanel');
const { ProjectAnalysisPanel } = require('./src/panels/ProjectAnalysisPanel');
const { EnvironmentPanel }     = require('./src/panels/EnvironmentPanel');
// Enterprise Panels (Phase 2)
const { SecurityPanel }        = require('./src/panels/SecurityPanel');
const { DuplicationPanel }     = require('./src/panels/DuplicationPanel');
const { CentralMgmtPanel }     = require('./src/panels/CentralMgmtPanel');
const { LicensePanel }         = require('./src/panels/LicensePanel');
const { LogsPanel }            = require('./src/panels/LogsPanel'); // P21: logs viewer
const { AgentExtensionsPanel } = require('./src/panels/AgentExtensionsPanel'); // P54: Agent Extensions page

// Agent Mode (Mission 2 — autonomous programming agent)
const { AgentPanel }           = require('./src/agent/AgentPanel');
const { setAgentHost }         = require('./src/agent/agentHost'); // P27: panel wiring

// Global instances
let backend, state, context;
let providers = {};
let statusBarItem = null;       // VSCode status bar for AI state
let agentBarItem = null;        // P4: dedicated Sudo Agent button
let runtimePollTimer = null;    // Polls port 6000 every 5s
let runtimeProcess = null;      // Child process for auto-started runtime
let startupProcess = null;      // Child process for start.bat/start.sh
let agentServer = null;         // P24: supervised sudo-agent core server
let agentBarTimer = null;         // P27: agent server state refresh

/**
 * Extension activation - POINT D'ENTREE PRINCIPAL
 * v4.4: Non-blocking - UI loads immediately, backend connects in background
 */
async function activate(ctx) {
    try { setExtensionContext(ctx); } catch (_) { /* secrets bridge */ }
    // R23-7 : chrono de demarrage de l extension (jamais bloquant, aucun reseau).
    let chronoExt = null;
    try {
      const chronoMod = require('../sudo-agent/src/startup');
      chronoExt = new chronoMod.Chrono({ nom: 'extension' });
    } catch (_) { chronoExt = null; }
    const jExtension = chronoExt ? chronoExt.debut('extension') : null;
    context = ctx;
    console.log('Sudo AI extension activating...');
    console.log('Sudo Studio Enterprise - Activation starting...');
    try {
        // P42(4): build identity at the head of the extension-host log.
        // Same appRoot resolution as showBuildInfo (P29e/P35c).
        let mfRoot = null;
        try { if (vscode.env.appRoot) mfRoot = path.resolve(vscode.env.appRoot, '..', '..'); } catch (_) {}
        if (!mfRoot) mfRoot = path.resolve(__dirname, '..', '..');
        // P74-12 : le fichier peut porter un BOM (PowerShell 5.1).
        const mf = JSON.parse(fs.readFileSync(path.join(mfRoot, 'build-manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
        console.log('Sudo Studio build ' + (mf.version || '?') + ' commit ' + (mf.sudo_studio_commit || '?') + ' date ' + (mf.date || '?'));
    } catch (_) { console.log('Sudo Studio build dev (no build-manifest.json)'); }

    try {
        // Initialize core services (synchronous - no network calls)
        backend = getBackendService();
        state = getStateManager();

        // Register all providers IMMEDIATELY (synchronous - loads UI fast)
        registerProviders();

        // Register all commands (synchronous)
        if (chronoExt) { try { chronoExt.fin(jExtension, 'fournisseurs et commandes enregistres'); } catch (_) {} }
        registerCommands();

        // P38-a: reveal the Sudo container once per extension version, so a
        // hidden state kept from a previous version can never hide the robot
        // after an update. Best-effort, never breaks activation.
        try {
            const shownFor = ctx.globalState.get('sudoStudio.containerShownFor');
            let extVersion = 'unknown';
            try { extVersion = String(require('./package.json').version || 'unknown'); } catch (_) {}
            if (shownFor !== extVersion) {
                vscode.commands.executeCommand('workbench.view.extension.sudo-studio').then(
                    () => { try { ctx.globalState.update('sudoStudio.containerShownFor', extVersion); } catch (_) {} },
                    () => { /* reveal failed: retry on next activation (version not stored) */ });
            }
        } catch (_) { /* never breaks activation */ }

        // P21: uniform technical journal (extension side) + session header.
        try {
            const techLog = require('./src/utils/techLog');
            techLog.setTechEnabled(true);
            let extBuild = 'unknown';
            try { extBuild = String(require('./package.json').version || 'unknown'); } catch (_) {}
            const extTech = techLog.createLogger({ component: 'extension' });
            extTech.sessionHeader(techLog.gatherSessionInfo({ build: 'extension-' + extBuild,
                model: 'see runtime panel', ports: { backend: 5000, runtime: 6000 },
                policies: { edition: 'see license panel' } }));
            extTech.info('extension activated', {});
            // P35(d): surface launcher failures recorded by start.bat.
            try {
                const flagPath = path.join(techLog.resolveLogsDir({}), 'startup-errors.txt');
                const flag = fs.readFileSync(flagPath, 'utf8').trim();
                if (flag) {
                    extTech.warn('startup errors from launcher', { flag: flag.slice(0, 500) });
                    vscode.window.showErrorMessage('Sudo Studio: ' + flag.split(/\r?\n/)[0].slice(0, 300), 'Ouvrir les journaux').then((sel) => {
                        if (sel === 'Ouvrir les journaux') vscode.commands.executeCommand('sudoStudio.openLogsFolder');
                    });
                }
            } catch (_) { /* no flag file: clean start */ }
        } catch (_) { /* journal never breaks activation */ }

        // P24/P27: start the Sudo Agent core server (fire-and-forget, never
        // breaks activation) and wire the Agent/Chat panels to it.
        try {
            const { AgentServer } = require('./src/agent/AgentServer');
            let agentLog = console;
            try {
                const techLog = require('./src/utils/techLog');
                agentLog = techLog.createLogger({ component: 'agent' });
            } catch (_) {}
            const svc = getAIProviderService();
            setAgentHost({
                getServer: () => agentServer,
                gateAgent: async () => {
                    const g = licCore.guardFeature('agent');
                    if (!g.allowed) throw new Error(g.message);
                    return svc.getServerProviderConfig();
                },
                gateChat: async () => svc.getServerProviderConfig(),
                relaunch: (reason) => relaunchAgentServer(reason),
                serverState: () => agentServerState(),
            });
            Promise.resolve()
                .then(() => svc.getServerProviderConfig())
                .catch((e) => {
                    try { agentLog.warn('provider fallback to local: ' + String((e && e.message) || e)); } catch (_) {}
                    return { type: 'local', baseUrl: 'http://127.0.0.1:6000', model: '' };
                })
                .then((provider) => {
                    try {
                        if (agentServer) { try { agentServer.stop(); } catch (_) {} }
                        agentServer = AgentServer.launch(agentServerOpts(provider, agentLog));
                    } catch (e) { try { agentLog.error('launch failed: ' + String((e && e.message) || e)); } catch (_) {} }
                })
                .catch(() => {});
        } catch (_) { /* agent server never breaks activation */ }

        // Setup event listeners (synchronous)
        setupEventListeners();

        // Status bar for AI runtime (synchronous)
        setupStatusBar(ctx);

        // P4: dedicated Agent status-bar button (synchronous)
        setupAgentBar(ctx);

        // P74-16 : badge du mode etanche strict (lu sur le backend)
        setupSealedBar(ctx);

        // NON-BLOCKING: Connect to backend after 5s delay
        // Longer delay (5s instead of 2s) to avoid "Extension host did not start"
        // VSCode warning. start.bat already launched backend.exe and runtime.exe.
        // The 5s gives the Extension Host time to fully initialise before any
        // network calls that could block the host process.
        setTimeout(() => {
            initializeBackend().catch(function(err) {
                console.warn('Background backend init (non-fatal):', err.message);
            });
        }, 5000);

        // autoStartRuntime() intentionally disabled:
        // start.bat already launches runtime.exe - no need to spawn again.
        // Calling it here would cause double-launch + 5min polling loop.

        // Show welcome message immediately (does not wait for backend)
        vscode.window.showInformationMessage(
            'Sudo AI pret',
            'Ouvrir Chat', 'Ouvrir Runtime'
        ).then(function(selection) {
            if (selection === 'Ouvrir Chat') openChat();
            else if (selection === 'Ouvrir Runtime') openRuntimePanel();
        });

        console.log('Sudo Studio Enterprise fully activated!');

    } catch (error) {
        console.error('Activation error:', error.message);
        vscode.window.showErrorMessage('Sudo Studio activation failed: ' + error.message);
    }
}

/**
 * Initialize backend connection and check health
 */
async function initializeBackend() {
    // Silent background connection — no error popups to avoid spamming user
    // while start.bat is still booting services.
    // The status bar (pollRuntimeStatus every 5s) shows live state instead.
    try {
        console.log('[Backend] Connecting silently in background...');
        const connected = await backend.initialize();
        if (connected) {
            console.log('[Backend] Connected to backend:5000');
            // Do NOT call checkRuntimeHealth here — it triggers backend to poll
            // all models (qwen, phi, deepseek...) via ECONNREFUSED, flooding logs.
            // Runtime status is tracked by pollRuntimeStatus() on port 6000 directly.
        } else {
            console.warn('[Backend] Backend not yet ready — will retry via polling');
        }
    } catch (error) {
        // Silent — backend may still be starting. pollRuntimeStatus() handles UI.
        console.warn('[Backend] Init error (non-fatal):', error.message);
    }
}

/**
 * Register the single "Sudo Studio" tree view provider (P47).
 */
function registerProviders() {
    console.log('📊 Registering providers...');

    // P47: one grouped tree (Agent, Runtime IA, Projet, Environnement,
    // Duplication, Securite, Outils, Administration, Journaux). All other
    // sidebar views deleted; their panels and commands stay intact.
    providers.sudoStudio = new SudoStudioProvider();
    vscode.window.registerTreeDataProvider('sudoStudio', providers.sudoStudio);

    console.log('✅ All providers registered');
}

/**
 * Register all extension commands
 */
function registerCommands() {
    console.log('⚡ Registering commands...');
    
    const commands = [
        // Dashboard
        ['sudoStudio.openDashboard', openDashboard],
        ['sudoStudio.refreshDashboard', refreshDashboard],
        
        // AI Chat
        ['sudoStudio.openChat', openChat],
        ['sudoStudio.selectModel', selectModel],
        ['sudoStudio.refreshModels', refreshModels],
        ['sudoStudio.clearChatHistory', clearChatHistory],
        
        // Code Actions
        ['sudoStudio.explainCode', explainCode],
        ['sudoStudio.fixCode', fixCode],
        ['sudoStudio.refactorCode', refactorCode],
        ['sudoStudio.generateCode', generateCode],
        ['sudoStudio.generateTests', generateTests],
        ['sudoStudio.addComments', addComments],
        
        // System Doctor
        ['sudoStudio.runDoctor', runDoctor],
        ['sudoStudio.autoFix', autoFix],
        
        // SDK Management
        ['sudoStudio.installSDK', installSDK],
        ['sudoStudio.refreshSDKs', refreshSDKs],
        ['sudoStudio.openSDKPanel', openSDKPanel],
        
        // DevOps
        ['sudoStudio.generateDocker', generateDocker],
        ['sudoStudio.generateDockerCompose', generateDockerCompose],
        ['sudoStudio.generateCICD', generateCICD],
        ['sudoStudio.generateKubernetes', generateKubernetes],
        ['sudoStudio.buildDocker', buildDocker],
        ['sudoStudio.optimizeDocker', optimizeDocker],
        ['sudoStudio.applyTemplate', applyTemplate],
        
        // Environment
        ['sudoStudio.exportEnvironment', exportEnvironment],
        ['sudoStudio.importEnvironment', importEnvironment],
        ['sudoStudio.createSnapshot', createSnapshot],
        ['sudoStudio.backupEnvironment', backupEnvironment],
        ['sudoStudio.restoreEnvironment', restoreEnvironment],
        ['sudoStudio.cloneEnvironment', cloneEnvironment],
        
        // Runtime
        ['sudoStudio.restartRuntime', restartRuntime],
        ['sudoStudio.viewRuntimeLogs', viewRuntimeLogs],
        ['sudoStudio.checkRuntimeHealth', checkRuntimeHealth],
        ['sudoStudio.reloadModel', reloadModel],
        ['sudoStudio.clearRuntimeCache', clearRuntimeCache],
        
        // Project
        ['sudoStudio.analyzeProject', analyzeProject],

        // New Panels (v3)
        ['sudoStudio.openRuntimePanel',      openRuntimePanel],
        ['sudoStudio.openDevOpsPanel',       openDevOpsPanel],
        ['sudoStudio.openAnalysisPanel',     openAnalysisPanel],
        ['sudoStudio.openEnvironmentPanel',  openEnvironmentPanel],

        // Agent Mode (Mission 2)
        ['sudoStudio.openAgentPanel',        openAgentPanel],
        // P4: Sudo Agent (conversation editor tab)
        ['sudoAgent.open',                       openSudoAgent],
        ['sudoAgent.stop',                       stopSudoAgent],

        // Logs (Mission 3 — MISSION FINALE)
        ['sudoStudio.openLogsFolder',        openLogsFolder],
        // P21: diagnostics
        ['sudoStudio.openLogsViewer',        openLogsViewer],
        ['sudoStudio.exportDiagnostics',     exportDiagnostics],

        // Enterprise Panels (Phase 2)
        ['sudoStudio.openSecurityPanel',     openSecurityPanel],
        ['sudoStudio.openDuplicationPanel',  openDuplicationPanel],
        ['sudoStudio.openCentralMgmtPanel',  openCentralMgmtPanel],
        ['sudoStudio.openAuditLog',          openAuditLog],
        ['sudoStudio.openLicensePanel',      openLicensePanel],
        ['sudoStudio.openSdkInstallPanel',   openSdkInstallPanel],
        ['sudoStudio.openProvidersPanel',    openProvidersPanel],
        ['sudoStudio.openAgentExtensions',  openAgentExtensions],
        ['sudoStudio.selectAIProvider',      selectAIProvider],
        ['sudoStudio.runSecurityAudit',      openSecurityPanel],
        ['sudoStudio.cloneEnterprise',       openDuplicationPanel],

        // P29(e): build info
        ['sudoStudio.showBuildInfo',         showBuildInfo],
        // P74-16 : bascule du mode etanche strict (Administration > Politiques
        // a la meme fonction cote backend : POST /api/policies)
        ['sudoStudio.toggleSealedMode',      toggleSealedMode],
        ['sudoStudio.resetLayout',           resetLayout],
    ];
    
    commands.forEach(([commandName, handler]) => {
        const disposable = vscode.commands.registerCommand(commandName, handler);
        context.subscriptions.push(disposable);
    });
    
    console.log(`✅ ${commands.length} commands registered`);
}

/**
 * Setup event listeners for state changes
 */
function setupEventListeners() {
    // Refresh providers on state changes
    state.on('backend:update', () => {
        providers.dashboard?.refresh();
        providers.runtime?.refresh();
    });
    
    state.on('runtime:update', () => {
        providers.dashboard?.refresh();
        providers.runtime?.refresh();
    });
    
    state.on('chat:update', () => {
        providers.chat?.refresh();
    });
    
    state.on('system:update', () => {
        providers.doctor?.refresh();
        providers.sdk?.refresh();
    });
}

// ============================================================================
// AUTO-START RUNTIME — child_process.spawn()
// ============================================================================

/**
 * Auto-starts the Python AI runtime (port 6000) and Node.js backend (port 5000)
 * via start.bat (Windows) or start.sh (Linux/Mac).
 * 
 * Workflow:
 * 1. Check if port 6000 already responding → skip launch if yes
 * 2. Detect OS → select start.bat or start.sh
 * 3. Detect extension root (where start.bat/start.sh lives)
 * 4. Spawn the startup script
 * 5. Poll port 6000 every 3s for up to 120s
 * 6. Show progress in VS Code notifications + status bar
 * 7. On timeout → show clear error with manual instructions
 */
async function autoStartRuntime() {
    try {
        // First: check if runtime already running
        const alreadyUp = await checkPort(6000, 2000);
        if (alreadyUp) {
            console.log('[AutoStart] Runtime already running on port 6000 - skipping launch');
            return;
        }

        // Find the root directory (where start.bat/start.sh lives)
        // Extension is in: <root>/sudo-ai-extension/
        // Start scripts are in: <root>/
        let rootDir = null;
        
        // Try to find root from extension context
        if (context && context.extensionPath) {
            const extPath = context.extensionPath;
            // Extension path might be <root>/sudo-ai-extension
            const parentDir = path.dirname(extPath);
            if (fs.existsSync(path.join(parentDir, 'start.bat')) || 
                fs.existsSync(path.join(parentDir, 'start.sh'))) {
                rootDir = parentDir;
            } else if (fs.existsSync(path.join(extPath, 'start.bat')) || 
                       fs.existsSync(path.join(extPath, 'start.sh'))) {
                rootDir = extPath;
            }
        }
        
        // Fallback: workspace folder
        if (!rootDir && vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
            const wsRoot = vscode.workspace.workspaceFolders[0].uri.fsPath;
            if (fs.existsSync(path.join(wsRoot, 'start.bat')) || 
                fs.existsSync(path.join(wsRoot, 'start.sh'))) {
                rootDir = wsRoot;
            }
        }

        if (!rootDir) {
            console.warn('[AutoStart] Could not find root directory with start scripts');
            // Fall back to launching Python runtime directly
            await autoStartRuntimeDirect();
            return;
        }

        const isWindows = process.platform === 'win32';
        const isMac = process.platform === 'darwin';
        
        let scriptPath, cmd, args;
        
        if (isWindows) {
            scriptPath = path.join(rootDir, 'start.bat');
            if (!fs.existsSync(scriptPath)) {
                await autoStartRuntimeDirect();
                return;
            }
            cmd = 'cmd.exe';
            args = ['/c', scriptPath];
        } else {
            scriptPath = path.join(rootDir, 'start.sh');
            if (!fs.existsSync(scriptPath)) {
                // Make start.sh executable if it exists
                await autoStartRuntimeDirect();
                return;
            }
            // Ensure executable
            try { fs.chmodSync(scriptPath, '755'); } catch(e) {}
            cmd = '/bin/bash';
            args = [scriptPath];
        }

        console.log(`[AutoStart] Launching startup script: ${scriptPath}`);
        
        // Update status bar
        if (statusBarItem) {
            statusBarItem.text = '$(loading~spin) Sudo AI: démarrage...';
            statusBarItem.tooltip = 'Démarrage automatique du runtime IA en cours...';
        }

        // Show notification
        vscode.window.showInformationMessage(
            '⏳ Démarrage du runtime IA Sudo Studio...',
            'Voir les logs'
        ).then(selection => {
            if (selection === 'Voir les logs') {
                const terminal = vscode.window.createTerminal('Sudo Studio Logs');
                terminal.show();
                if (!isWindows) {
                    terminal.sendText(`tail -f "${rootDir}/logs/runtime.log" 2>/dev/null || echo "Logs not yet available"`);
                }
            }
        });

        // Spawn the startup script (detached so it survives if extension host restarts)
        startupProcess = spawn(cmd, args, {
            detached: false,
            stdio: ['ignore', 'pipe', 'pipe'],
            cwd: rootDir,
            windowsHide: false
        });

        startupProcess.stdout && startupProcess.stdout.on('data', (data) => {
            console.log(`[AutoStart] ${data.toString().trim()}`);
        });

        startupProcess.stderr && startupProcess.stderr.on('data', (data) => {
            console.warn(`[AutoStart] STDERR: ${data.toString().trim()}`);
        });

        startupProcess.on('error', (err) => {
            console.error(`[AutoStart] Process error: ${err.message}`);
        });

        startupProcess.on('exit', (code) => {
            console.log(`[AutoStart] Startup script exited with code: ${code}`);
        });

        // Poll port 6000 every 3 seconds for up to 120 seconds
        await pollForRuntime(120);

    } catch (error) {
        console.error('[AutoStart] Error:', error.message);
    }
}

/**
 * Direct Python runtime launch (fallback when start scripts not found)
 * Launches server.enterprise.py directly via python/python3
 */
async function autoStartRuntimeDirect() {
    try {
        // Find server.enterprise.py
        let runtimeScript = null;
        const possiblePaths = [
            path.join(context.extensionPath, '..', 'backend', 'runtime', 'server.enterprise.py'),
            path.join(context.extensionPath, 'backend', 'runtime', 'server.enterprise.py'),
        ];
        
        if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
            const wsRoot = vscode.workspace.workspaceFolders[0].uri.fsPath;
            possiblePaths.push(path.join(wsRoot, 'backend', 'runtime', 'server.enterprise.py'));
        }
        
        for (const p of possiblePaths) {
            if (fs.existsSync(p)) {
                runtimeScript = p;
                break;
            }
        }
        
        if (!runtimeScript) {
            console.warn('[AutoStart] server.enterprise.py not found in expected locations');
            return;
        }

        const isWindows = process.platform === 'win32';
        const pythonCmd = isWindows ? 'python' : 'python3';
        const runtimeDir = path.dirname(runtimeScript);

        console.log(`[AutoStart] Direct launch: ${pythonCmd} ${runtimeScript}`);
        
        if (statusBarItem) {
            statusBarItem.text = '$(loading~spin) Sudo AI: démarrage direct...';
        }

        runtimeProcess = spawn(pythonCmd, [runtimeScript, '--port', '6000'], {
            detached: false,
            stdio: ['ignore', 'pipe', 'pipe'],
            cwd: runtimeDir
        });

        runtimeProcess.stdout && runtimeProcess.stdout.on('data', (data) => {
            const msg = data.toString().trim();
            console.log(`[Runtime] ${msg}`);
        });

        runtimeProcess.stderr && runtimeProcess.stderr.on('data', (data) => {
            const msg = data.toString().trim();
            if (msg) console.warn(`[Runtime] ${msg}`);
        });

        runtimeProcess.on('error', (err) => {
            console.error(`[Runtime] Process error: ${err.message}`);
            if (err.code === 'ENOENT') {
                vscode.window.showErrorMessage(
                    // R23-6 : le nom affiche a l ecran est celui du produit (Sudo Studio), pas VS Code.
                    '❌ Python non trouvé. Installez Python 3.11+ puis relancez Sudo Studio.',
                    'Télécharger Python'
                ).then(sel => {
                    if (sel === 'Télécharger Python') {
                        vscode.env.openExternal(vscode.Uri.parse('https://python.org/downloads'));
                    }
                });
            }
        });

        runtimeProcess.on('exit', (code) => {
            console.log(`[Runtime] Process exited with code: ${code}`);
            if (code !== 0 && statusBarItem) {
                statusBarItem.text = '$(x) Sudo AI: hors ligne';
                statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
            }
        });

        // Poll for runtime
        await pollForRuntime(120);
        
    } catch (error) {
        console.error('[AutoStart Direct] Error:', error.message);
    }
}

/**
 * Check if a port is responding (HTTP GET /health or /)
 */
async function checkPort(port, timeoutMs = 3000) {
    try {
        const urls = [`http://127.0.0.1:${port}/health`, `http://127.0.0.1:${port}/`];
        for (const url of urls) {
            try {
                await axios.get(url, { timeout: timeoutMs });
                return true;
            } catch (e) {
                if (e.response) return true; // Got a response (even error) = port is open
            }
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * Poll port 6000 every 3s for up to maxSeconds
 * Updates status bar with progress
 */
async function pollForRuntime(maxSeconds) {
    const startTime = Date.now();
    const maxMs = maxSeconds * 1000;
    let elapsed = 0;

    console.log(`[AutoStart] Polling port 6000 for up to ${maxSeconds}s...`);

    while (elapsed < maxMs) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        elapsed = Date.now() - startTime;

        const isUp = await checkPort(6000, 2000);
        
        if (isUp) {
            console.log('[AutoStart] ✅ Runtime ready on port 6000!');
            
            if (statusBarItem) {
                statusBarItem.text = '$(loading~spin) Sudo AI: chargement modèle...';
                statusBarItem.tooltip = 'Runtime IA démarré - chargement du modèle...';
                statusBarItem.backgroundColor = undefined;
            }

            vscode.window.showInformationMessage(
                '✅ Sudo Studio prêt ! Le runtime IA répond sur le port 6000.',
                'Ouvrir Chat'
            ).then(sel => {
                if (sel === 'Ouvrir Chat') openChat();
            });

            // Trigger model download if needed
            setTimeout(() => autoEnsureModelDownload(), 2000);
            return;
        }

        // Update progress
        const elapsedSec = Math.round(elapsed / 1000);
        const pct = Math.round((elapsed / maxMs) * 100);
        
        if (statusBarItem) {
            statusBarItem.text = `$(loading~spin) Sudo AI: démarrage ${elapsedSec}s...`;
            statusBarItem.tooltip = `Démarrage en cours... ${elapsedSec}/${maxSeconds}s écoulés`;
        }

        console.log(`[AutoStart] Still waiting... ${elapsedSec}s elapsed`);
    }

    // Timeout reached
    console.error('[AutoStart] ❌ Timeout: runtime not responding after 120s');
    
    if (statusBarItem) {
        statusBarItem.text = '$(x) Sudo AI: timeout';
        statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        statusBarItem.tooltip = 'Démarrage échoué - voir message d\'erreur';
    }

    const isWindows = process.platform === 'win32';
    vscode.window.showErrorMessage(
        '❌ Runtime IA non démarré après 120 secondes.',
        'Lancer manuellement', 'Aide'
    ).then(sel => {
        if (sel === 'Lancer manuellement') {
            const terminal = vscode.window.createTerminal('Sudo Studio Runtime');
            terminal.show();
            if (isWindows) {
                terminal.sendText('cd /d "%~dp0" && start.bat');
            } else {
                terminal.sendText('cd "$(dirname "$0")" && ./start.sh');
            }
        } else if (sel === 'Aide') {
            vscode.window.showInformationMessage(
                'Pour démarrer manuellement:\n' +
                '• Windows: double-cliquez sur start.bat\n' +
                '• Linux/Mac: ./start.sh\n' +
                '• Manuel: cd backend/runtime && python3 server.enterprise.py',
                { modal: true }
            );
        }
    });
}

// ============================================================================
// STATUS BAR + AUTO MODEL DOWNLOAD
// ============================================================================

/**
 * Creates a persistent status bar item at the bottom of VSCode showing
 * the AI runtime state in real-time.
 */
// P4 (g): always-visible Agent button in the status bar.
// P27: observable agent-server state for the status bar + panels.
function agentServerState() {
    if (!agentServer) return { status: 'starting', detail: 'not started yet' };
    try { return agentServer.state(); }
    catch (e) { return { status: 'error', detail: String((e && e.message) || e) }; }
}

// P31(a+c): agent server paths. extensionDir lets AgentServer derive the
// install root (context.extensionPath); journalPath is the agent journal
// file shown in the panel when the server fails.
function agentServerOpts(provider, agentLog) {
    const opts = { provider, logger: agentLog };
    try { if (context && context.extensionPath) opts.extensionDir = context.extensionPath; } catch (_) {}
    try { if (agentLog && typeof agentLog.base === 'string') opts.journalPath = agentLog.base + '.log'; } catch (_) {}
    // P33(c): single logs folder for the agent child (AgentServer maps it to SUDO_STUDIO_LOGS).
    try { opts.logsDir = require('./src/utils/techLog').resolveLogsDir({}); } catch (_) {}
    return opts;
}

// P27: stop + relaunch the agent server (provider/model switch, manual
// Relancer). Config errors propagate (clear panel message, no silent
// fallback: the user explicitly asked for this provider).
async function relaunchAgentServer(reason) {
    if (agentServer) { try { agentServer.stop(); } catch (_) {} }
    agentServer = null;
    const { AgentServer } = require('./src/agent/AgentServer');
    let agentLog = console;
    try {
        const techLog = require('./src/utils/techLog');
        agentLog = techLog.createLogger({ component: 'agent' });
    } catch (_) {}
    const provider = await getAIProviderService().getServerProviderConfig();
    try { agentLog.info('relaunch agent server (' + (reason || 'manual') + ')', {}); } catch (_) {}
    agentServer = AgentServer.launch(agentServerOpts(provider, agentLog));
    refreshAgentBar();
    return agentServerState();
}

function refreshAgentBar() {
    if (!agentBarItem) return;
    const st = agentServerState();
    if (st.status === 'ready') {
        agentBarItem.text = '$(comment-discussion) Agent';
        agentBarItem.tooltip = 'Sudo Agent - serveur pret (' + st.detail +
            ') - ouvrir la conversation (Ctrl+Alt+A)';
    } else if (st.status === 'starting') {
        agentBarItem.text = '$(loading~spin) Agent: demarrage...';
        agentBarItem.tooltip = 'Sudo Agent - demarrage du serveur (' + st.detail + ')';
    } else if (st.status === 'stopped') {
        agentBarItem.text = '$(circle-slash) Agent: arrete';
        agentBarItem.tooltip = 'Sudo Agent - serveur arrete. Ouvrez le panneau Agent pour le relancer.';
    } else {
        agentBarItem.text = '$(error) Agent: erreur';
        agentBarItem.tooltip = 'Sudo Agent - ' + (st.detail || 'erreur') +
            '. Ouvrez le panneau Agent pour relancer.';
    }
}

function setupAgentBar(ctx) {
    agentBarItem = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Right, 101
    );
    agentBarItem.command = 'sudoAgent.open';
    agentBarItem.text = '$(comment-discussion) Agent';
    agentBarItem.tooltip = 'Sudo Agent — ouvrir la conversation (Ctrl+Alt+A)';
    agentBarItem.show();
    ctx.subscriptions.push(agentBarItem);
    if (agentBarTimer) { try { clearInterval(agentBarTimer); } catch (_) {} }
    agentBarTimer = setInterval(() => { try { refreshAgentBar(); } catch (_) {} }, 5000);
    refreshAgentBar();
}

// ---------------------------------------------------------------- P74-16
// Mode etanche strict : badge permanent + bascule. L'etat de reference est
// celui du backend (POST/GET /api/policies), jamais un reglage local qui
// pourrait mentir sur ce que le moteur fait reellement.
let sealedBarItem = null;
let sealedTimer = null;

async function fetchSealedStatus() {
    const httpMod = require('http');
    return new Promise((resolve) => {
        const req = httpMod.get('http://127.0.0.1:5000/api/policies/status', { timeout: 2500 }, (res) => {
            let b = '';
            res.on('data', (c) => (b += c));
            res.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve(null); } });
        });
        req.on('error', () => resolve(null));
        req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(null); });
    });
}

async function refreshSealedBar() {
    if (!sealedBarItem) return null;
    const st = await fetchSealedStatus();
    if (!st) {
        sealedBarItem.text = '$(shield) Etanche: inconnu';
        sealedBarItem.tooltip = 'Backend injoignable : etat du mode etanche non lisible';
        return null;
    }
    if (st.sealed_mode) {
        sealedBarItem.text = '$(shield) Etanche: ON (' + (st.blocked_count || 0) + ')';
        sealedBarItem.tooltip = 'MODE ETANCHE STRICT ACTIF : toute connexion hors 127.0.0.1 est refusee.\n' +
            'Blocages : ' + (st.blocked_count || 0) + '\nJournal : ' + (st.audit_log || '') +
            '\nCliquez pour desactiver (Administration > Politiques).';
    } else {
        sealedBarItem.text = '$(shield) Etanche: off';
        sealedBarItem.tooltip = 'Mode etanche strict desactive : le produit peut joindre Internet.\n' +
            'Blocages depuis le demarrage : ' + (st.blocked_count || 0) + '\nCliquez pour activer.';
    }
    return st;
}

function setupSealedBar(ctx) {
    sealedBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
    sealedBarItem.command = 'sudoStudio.toggleSealedMode';
    sealedBarItem.text = '$(shield) Etanche: ...';
    sealedBarItem.tooltip = 'Mode etanche strict (Sudo Studio)';
    sealedBarItem.show();
    ctx.subscriptions.push(sealedBarItem);
    if (sealedTimer) { try { clearInterval(sealedTimer); } catch (_) {} }
    sealedTimer = setInterval(() => { refreshSealedBar().catch(() => {}); }, 5000);
    refreshSealedBar().catch(() => {});
}

async function toggleSealedMode() {
    const cur = await fetchSealedStatus();
    if (!cur) {
        vscode.window.showErrorMessage('Mode etanche : backend injoignable sur 127.0.0.1:5000, ' +
            'etat non modifie (aucune valeur affichee au hasard).');
        return;
    }
    const target = !cur.sealed_mode;
    const body = JSON.stringify({ sealed_mode: target, reason: 'bascule interface' });
    const ok = await new Promise((resolve) => {
        const httpMod = require('http');
        const req = httpMod.request({
            host: '127.0.0.1', port: 5000, path: '/api/policies', method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
            timeout: 4000,
        }, (res) => { res.on('data', () => {}); res.on('end', () => resolve(res.statusCode === 200)); });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(false); });
        req.write(body); req.end();
    });
    if (!ok) { vscode.window.showErrorMessage('Mode etanche : le backend a refuse le changement.'); return; }
    await refreshSealedBar();
    vscode.window.showInformationMessage(target
        ? 'Mode etanche strict ACTIVE : plus aucune connexion hors 127.0.0.1.'
        : 'Mode etanche strict desactive : le produit peut de nouveau joindre Internet.');
}

function setupStatusBar(ctx) {
    statusBarItem = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Right, 100
    );
    statusBarItem.command = 'sudoStudio.openRuntimePanel';
    statusBarItem.text   = '$(loading~spin) Sudo AI...';
    statusBarItem.tooltip = 'Sudo Studio AI Runtime — cliquez pour ouvrir';
    statusBarItem.show();
    ctx.subscriptions.push(statusBarItem);

    // Poll runtime every 5 seconds
    runtimePollTimer = setInterval(() => pollRuntimeStatus(), 5000);
    pollRuntimeStatus(); // immediate first check
}

// Track consecutive failures to avoid "hors ligne" flash during startup
let _runtimeOfflineCount = 0;
const _OFFLINE_THRESHOLD = 3; // show "hors ligne" only after 3 consecutive failures

async function pollRuntimeStatus() {
    try {
        const _ap = getAIProviderService().getActive();
        if (_ap && _ap.type !== 'local') {
            statusBarItem.text = '$(globe) Mode connect\u00e9 : ' + _ap.name;
            statusBarItem.tooltip = 'Fournisseur cloud actif : ' + _ap.name + ' (' + _ap.model + ')\nCliquez pour g\u00e9rer les fournisseurs';
            statusBarItem.command = 'sudoStudio.openProvidersPanel';
            statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
            return;
        }
        statusBarItem.command = 'sudoStudio.openRuntimePanel';
    } catch (_) { /* fall through to runtime status */ }
    if (!statusBarItem) return;
    try {
        const r = await axios.get('http://127.0.0.1:6000/health', { timeout: 2500 });
        _runtimeOfflineCount = 0; // reset on success
        const d = r.data;
        const m = d.model || {};
        if (m.loaded) {
            const short = (m.name || 'IA').split('/').pop().substring(0, 20);
            statusBarItem.text    = `$(check) Sudo AI: ${short}`;
            statusBarItem.tooltip = `IA prete · ${m.name} · ${m.device || 'cpu'}\nCliquez pour ouvrir Runtime`;
            statusBarItem.backgroundColor = undefined;
        } else if (m.loading) {
            const pct = m.download_progress || 0;
            statusBarItem.text    = `$(loading~spin) Sudo AI: chargement ${pct}%`;
            statusBarItem.tooltip = `Chargement modele ${m.name || 'TinyLlama'} - ${pct}%\nCliquez pour ouvrir Runtime`;
            statusBarItem.backgroundColor = undefined;
        } else {
            // Runtime up but model not started yet (just launched)
            statusBarItem.text    = '$(loading~spin) Sudo AI: demarrage modele...';
            statusBarItem.tooltip = 'Runtime actif - demarrage du modele en cours\nCliquez pour ouvrir Runtime';
            statusBarItem.backgroundColor = undefined;
        }
        // Refresh runtime provider tree
        if (providers.runtime && providers.runtime.refresh) providers.runtime.refresh();
    } catch (_) {
        _runtimeOfflineCount++;
        if (_runtimeOfflineCount >= _OFFLINE_THRESHOLD) {
            // Only show "hors ligne" after 3 consecutive failures (15s)
            // This prevents false "hors ligne" during startup
            statusBarItem.text    = '$(x) Sudo AI: hors ligne';
            statusBarItem.tooltip = 'Runtime hors ligne (port 6000)\nVerifiez que runtime.exe est lance';
            statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        } else {
            // During startup grace period — show loading instead
            statusBarItem.text    = '$(loading~spin) Sudo AI: demarrage...';
            statusBarItem.tooltip = `Runtime en cours de demarrage (${_runtimeOfflineCount}/${_OFFLINE_THRESHOLD})...`;
            statusBarItem.backgroundColor = undefined;
        }
    }
}

/**
 * On activation: if runtime is reachable but no model is loaded,
 * automatically trigger model download with user notification.
 */
async function autoEnsureModelDownload() {
    try {
        const r = await axios.get('http://127.0.0.1:6000/health', { timeout: 3000 });
        const m = r.data.model || {};
        if (!m.loaded && !m.loading) {
            // Runtime is up but no model — auto-trigger download
            await axios.post('http://127.0.0.1:6000/download',
                { model: 'TinyLlama/TinyLlama-1.1B-Chat-v1.0' },
                { timeout: 5000 }
            );
            vscode.window.showInformationMessage(
                '⬇️ Sudo AI: Téléchargement de TinyLlama (~600MB) démarré automatiquement.',
                'Voir progression'
            ).then(sel => {
                if (sel === 'Voir progression') openRuntimePanel();
            });
            // Update status bar
            if (statusBarItem) {
                statusBarItem.text    = '$(loading~spin) Sudo AI: téléchargement...';
                statusBarItem.tooltip = 'Téléchargement TinyLlama 1.1B en cours...';
                statusBarItem.backgroundColor = undefined;
            }
        }
    } catch (_) {
        // Runtime offline — not an error, start.bat may still be booting
    }
}

// ============================================================================
// COMMAND HANDLERS - Dashboard
// ============================================================================

function openDashboard() {
    vscode.window.showInformationMessage(
        '📊 Dashboard Overview',
        'Open Chat', 'Run Doctor', 'Manage SDKs'
    ).then(selection => {
        if (selection === 'Open Chat') openChat();
        else if (selection === 'Run Doctor') runDoctor();
        else if (selection === 'Manage SDKs') openSDKPanel();
    });
}

function refreshDashboard() {
    providers.dashboard?.refresh();
    vscode.window.showInformationMessage('Dashboard refreshed');
}

// ============================================================================
// COMMAND HANDLERS - AI Chat
// ============================================================================

function openChat() {
    ChatPanel.createOrShow(context.extensionUri, context);
}

async function selectModel(modelName) {
    if (!modelName) {
        // Show model picker
        try {
            const models = await backend.listModels();
            const modelNames = models.map(m => m.name || m);
            const selected = await vscode.window.showQuickPick(modelNames, {
                placeHolder: 'Select AI model'
            });
            if (selected) {
                state.updateChatState({ currentModel: selected });
                vscode.window.showInformationMessage(`Model changed to: ${selected}`);
            }
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to list models: ${error.message}`);
        }
    } else {
        state.updateChatState({ currentModel: modelName });
        vscode.window.showInformationMessage(`Model changed to: ${modelName}`);
    }
}

async function refreshModels() {
    try {
        const models = await backend.listModels();
        vscode.window.showInformationMessage(`Found ${models.length} models`);
        providers.chat?.refresh();
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to refresh models: ${error.message}`);
    }
}

function clearChatHistory() {
    state.clearChatHistory();
    vscode.window.showInformationMessage('Chat history cleared');
}

// ============================================================================
// COMMAND HANDLERS - Code Actions
// ============================================================================

async function explainCode() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showWarningMessage('No code selected');
        return;
    }
    
    const selection = editor.selection;
    const code = editor.document.getText(selection);
    
    if (!code) {
        vscode.window.showWarningMessage('Please select code to explain');
        return;
    }
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'AI is analyzing code...',
            cancellable: false
        }, async () => {
            return await backend.sendChatMessage(
                `Explain this code:\n\n\`\`\`\n${code}\n\`\`\``,
                'default'
            );
        });
        
        // Open chat panel with result
        ChatPanel.createOrShow(context.extensionUri, context);
        
        vscode.window.showInformationMessage('Code explanation ready in chat');
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to explain code: ${error.message}`);
    }
}

async function fixCode() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    
    const selection = editor.selection;
    const code = editor.document.getText(selection);
    
    if (!code) {
        vscode.window.showWarningMessage('Please select code to fix');
        return;
    }
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'AI is fixing code...',
            cancellable: false
        }, async () => {
            return await backend.sendChatMessage(
                `Fix any bugs or issues in this code and provide the corrected version:\n\n\`\`\`\n${code}\n\`\`\``,
                'default'
            );
        });
        
        ChatPanel.createOrShow(context.extensionUri, context);
        vscode.window.showInformationMessage('Code fix ready in chat');
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to fix code: ${error.message}`);
    }
}

async function refactorCode() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    
    const selection = editor.selection;
    const code = editor.document.getText(selection);
    
    if (!code) {
        vscode.window.showWarningMessage('Please select code to refactor');
        return;
    }
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'AI is refactoring code...',
            cancellable: false
        }, async () => {
            return await backend.sendChatMessage(
                `Refactor this code for better readability and performance:\n\n\`\`\`\n${code}\n\`\`\``,
                'default'
            );
        });
        
        ChatPanel.createOrShow(context.extensionUri, context);
        vscode.window.showInformationMessage('Refactored code ready in chat');
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to refactor code: ${error.message}`);
    }
}

async function generateCode() {
    const description = await vscode.window.showInputBox({
        prompt: 'Describe the code you want to generate',
        placeHolder: 'E.g., Create a REST API endpoint for user authentication'
    });
    
    if (!description) return;
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'AI is generating code...',
            cancellable: false
        }, async () => {
            return await backend.sendChatMessage(
                `Generate code for: ${description}`,
                'default'
            );
        });
        
        ChatPanel.createOrShow(context.extensionUri, context);
        vscode.window.showInformationMessage('Generated code ready in chat');
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to generate code: ${error.message}`);
    }
}

async function generateTests() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    
    const selection = editor.selection;
    const code = editor.document.getText(selection);
    
    if (!code) {
        vscode.window.showWarningMessage('Please select code to generate tests for');
        return;
    }
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'AI is generating tests...',
            cancellable: false
        }, async () => {
            return await backend.sendChatMessage(
                `Generate comprehensive unit tests for this code:\n\n\`\`\`\n${code}\n\`\`\``,
                'default'
            );
        });
        
        ChatPanel.createOrShow(context.extensionUri, context);
        vscode.window.showInformationMessage('Tests generated in chat');
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to generate tests: ${error.message}`);
    }
}

async function addComments() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    
    const selection = editor.selection;
    const code = editor.document.getText(selection);
    
    if (!code) {
        vscode.window.showWarningMessage('Please select code to add comments');
        return;
    }
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'AI is adding comments...',
            cancellable: false
        }, async () => {
            return await backend.sendChatMessage(
                `Add comprehensive comments and documentation to this code:\n\n\`\`\`\n${code}\n\`\`\``,
                'default'
            );
        });
        
        ChatPanel.createOrShow(context.extensionUri, context);
        vscode.window.showInformationMessage('Commented code ready in chat');
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to add comments: ${error.message}`);
    }
}

// ============================================================================
// COMMAND HANDLERS - System Doctor
// ============================================================================

async function runDoctor() {
    DoctorPanel.createOrShow(context.extensionUri);
}

async function autoFix(issueType, issue) {
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `AutoFixing: ${issueType}...`,
            cancellable: false
        }, async () => {
            return await backend.autoFix(issueType, issue);
        });
        
        if (result.success) {
            vscode.window.showInformationMessage(`✅ Fixed: ${result.message}`);
        } else {
            vscode.window.showWarningMessage(`⚠️ Fix failed: ${result.message}`);
        }
        
    } catch (error) {
        vscode.window.showErrorMessage(`❌ AutoFix error: ${error.message}`);
    }
}

// ============================================================================
// COMMAND HANDLERS - SDK Management
// ============================================================================

function openSDKPanel() {
    SDKPanel.createOrShow(context.extensionUri);
}

async function installSDK(sdkName) {
    if (!sdkName) {
        sdkName = await vscode.window.showInputBox({
            prompt: 'Enter SDK name to install',
            placeHolder: 'E.g., Node.js, Python, Flutter, Java'
        });
    }
    
    if (!sdkName) return;
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Installing ${sdkName}...`,
            cancellable: false
        }, async () => {
            return await backend.installSDK(sdkName);
        });
        
        if (result.success) {
            vscode.window.showInformationMessage(`✅ ${sdkName} installed successfully`);
            refreshSDKs();
        } else {
            vscode.window.showWarningMessage(`⚠️ Installation failed: ${result.message}`);
        }
        
    } catch (error) {
        vscode.window.showErrorMessage(`❌ Install error: ${error.message}`);
    }
}

async function refreshSDKs() {
    try {
        await backend.listSDKs();
        providers.sdk?.refresh();
        vscode.window.showInformationMessage('SDK list refreshed');
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to refresh SDKs: ${error.message}`);
    }
}

// ============================================================================
// COMMAND HANDLERS - DevOps
// ============================================================================

async function generateDocker() {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
        vscode.window.showWarningMessage('No workspace folder open');
        return;
    }
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Generating Dockerfile...',
            cancellable: false
        }, async () => {
            return await backend.generateDocker(workspaceFolder.uri.fsPath);
        });
        
        if (result.success) {
            vscode.window.showInformationMessage(
                `✅ Dockerfile generated`,
                'View File'
            ).then(selection => {
                if (selection === 'View File') {
                    vscode.workspace.openTextDocument(result.file_path).then(doc => {
                        vscode.window.showTextDocument(doc);
                    });
                }
            });
        }
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to generate Dockerfile: ${error.message}`);
    }
}

async function generateDockerCompose() {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) return;
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Generating docker-compose.yml...',
            cancellable: false
        }, async () => {
            return await backend.generateDockerCompose(workspaceFolder.uri.fsPath);
        });
        
        if (result.success) {
            vscode.window.showInformationMessage(`✅ docker-compose.yml generated`);
        }
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to generate docker-compose: ${error.message}`);
    }
}

async function generateCICD(platform = 'github') {
    { const g = licCore.guardFeature('cicd'); if (!g.allowed) { vscode.window.showWarningMessage(g.message); return; } }
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) return;
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Generating ${platform} CI/CD...`,
            cancellable: false
        }, async () => {
            return await backend.generateCICD(workspaceFolder.uri.fsPath, platform);
        });
        
        if (result.success) {
            vscode.window.showInformationMessage(`✅ ${platform} CI/CD generated`);
        }
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to generate CI/CD: ${error.message}`);
    }
}

async function generateKubernetes(type = 'deployment') {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) return;
    
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: `Generating Kubernetes ${type}...`,
            cancellable: false
        }, async () => {
            return await backend.generateKubernetes(workspaceFolder.uri.fsPath, type);
        });
        
        if (result.success) {
            vscode.window.showInformationMessage(`✅ Kubernetes ${type} generated`);
        }
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to generate Kubernetes: ${error.message}`);
    }
}

// ============================================================================
// D1 - DEVOPS REEL (plus aucune commande "coming soon")
// Le backend construit la commande exacte, l'utilisateur voit le plan et
// approuve ; l'execution est journalisee cote backend (runs/ + audit.jsonl).
// ============================================================================

function devopsProjectDir() {
    const f = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    if (!f) {
        vscode.window.showWarningMessage('Ouvrez un dossier de projet avant de lancer une operation DevOps.');
        return null;
    }
    return f.uri.fsPath;
}

function devopsErrorText(e) {
    const b = e && e.response && e.response.data;
    if (b && b.error) return String(b.error);
    return String((e && e.message) || e);
}

function planToMarkdown(plan) {
    const lignes = [];
    lignes.push('# Plan DevOps (rien n\'est encore execute)');
    lignes.push('');
    lignes.push('**Commande exacte** : `' + plan.command.tool + ' ' + (plan.command.args || []).join(' ') + '`');
    lignes.push('');
    lignes.push('- Dossier : `' + plan.command.cwd + '`');
    if (plan.files && plan.files.length) lignes.push('- Fichiers : ' + plan.files.map((f) => '`' + f + '`').join(', '));
    if (plan.ports && plan.ports.length) lignes.push('- Ports : ' + plan.ports.join(', '));
    if (plan.volumes && plan.volumes.length) lignes.push('- Volumes : ' + plan.volumes.join(', '));
    if (plan.removes && plan.removes.length) lignes.push('- **Supprime** : ' + plan.removes.join(', '));
    if (plan.dry_run_available) lignes.push('- Essai a blanc possible : ' + (plan.dry_run_hint || 'oui'));
    lignes.push('');
    lignes.push('Approbation **a usage unique**, valable jusqu\'a ' + plan.expires_at + '.');
    return lignes.join('\n');
}

async function showPlan(plan, titre) {
    const doc = await vscode.workspace.openTextDocument({ content: planToMarkdown(plan), language: 'markdown' });
    await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
    const choix = await vscode.window.showWarningMessage(
        titre + ' — ' + plan.summary,
        { modal: true, detail: plan.command.tool + ' ' + (plan.command.args || []).join(' ') },
        'Approuver et executer');
    return choix === 'Approuver et executer';
}

async function devopsPlanAndRun(op, params, titre, canned) {
    const backend = getBackendService();
    let plan;
    try {
        const r = await backend.devopsPlan(op, params);
        if (!r || !r.success || !r.plan) {
            vscode.window.showErrorMessage('Plan refuse : ' + ((r && r.error) || 'raison inconnue'));
            return null;
        }
        plan = r.plan;
    } catch (e) {
        vscode.window.showErrorMessage('Backend injoignable ou plan refuse : ' + devopsErrorText(e));
        return null;
    }
    if (op !== 'dockerfile.measure') {
        const ok = await showPlan(plan, titre);
        if (!ok) { vscode.window.showInformationMessage('Operation annulee (rien n a ete execute).'); return null; }
    }
    try {
        const res = await backend.devopsExecute(plan);
        if (res && res.success) {
            vscode.window.showInformationMessage(titre + ' : termine (code ' + res.exitCode + ', ' +
                Math.round((res.durationMs || 0) / 100) / 10 + ' s).');
        } else if (res && res.rollback && res.rollback.executed) {
            vscode.window.showWarningMessage(titre + ' : sante en echec, retour arriere ' +
                (res.rollback.ok ? 'execute' : 'en echec') + '.');
        } else {
            vscode.window.showErrorMessage(titre + ' : echec — ' + ((res && res.error) || 'voir le journal du run'));
        }
        return res;
    } catch (e) {
        vscode.window.showErrorMessage(titre + ' : echec — ' + devopsErrorText(e));
        return null;
    }
}

async function buildDocker() {
    const cwd = devopsProjectDir();
    if (!cwd) return;
    const nom = path.basename(cwd).toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'app';
    const tag = await vscode.window.showInputBox({
        prompt: 'Nom et version de l image a construire',
        value: nom + ':local',
        validateInput: (v) => (/^[a-z0-9]([a-z0-9._\/-]*)(:[a-zA-Z0-9._-]{1,128})?$/.test(v) ? null : 'nom d image invalide'),
    });
    if (!tag) return;
    await devopsPlanAndRun('docker.build', { cwd, tag }, 'Construire l image Docker');
}

async function optimizeDocker() {
    const cwd = devopsProjectDir();
    if (!cwd) return;
    const backend = getBackendService();
    let a;
    try {
        a = await backend.devopsDockerfileAnalyze({ cwd });
    } catch (e) {
        vscode.window.showErrorMessage('Analyse impossible : ' + devopsErrorText(e));
        return;
    }
    if (!a || !a.success) {
        vscode.window.showErrorMessage('Analyse impossible : ' + ((a && a.error) || 'Dockerfile introuvable'));
        return;
    }
    const constats = (a.findings || []).map((f) => '- [' + f.severity + '] ' + f.message);
    const md = ['# Dockerfile : ' + a.file, '', 'Score deterministe : **' + a.score + '/100**', '',
        '## Constats (regles fixes, aucun modele)', ...(constats.length ? constats : ['- aucun constat'])];
    if (a.proposal && a.proposal.diff) {
        md.push('', '## Correction proposee (diff)', '```diff', a.proposal.diff, '```');
        if (a.proposal.note) md.push('', '_' + a.proposal.note + '_');
    } else if (a.proposal && a.proposal.refused) {
        md.push('', 'Aucune correction proposee : ' + a.proposal.refused);
    }
    const doc = await vscode.workspace.openTextDocument({ content: md.join('\n'), language: 'markdown' });
    await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });

    const choix = await vscode.window.showQuickPick([
        { label: 'Appliquer le Dockerfile propose', id: 'apply' },
        { label: 'Mesurer avant / apres (2 constructions reelles)', id: 'measure' },
        { label: 'Fermer', id: 'close' },
    ], { placeHolder: 'Dockerfile : score ' + a.score + '/100, ' + (a.findings || []).length + ' constat(s)' });
    if (!choix || choix.id === 'close') return;

    if (choix.id === 'measure') {
        // Mesure honnete : le candidat est ecrit dans .sudo-devops/ (jamais a la
        // racine), puis les DEUX tailles viennent de vraies constructions.
        if (!a.proposal || !a.proposal.candidate) {
            vscode.window.showWarningMessage('Aucun Dockerfile candidat a mesurer.');
            return;
        }
        const dossier = path.join(cwd, '.sudo-devops');
        fs.mkdirSync(dossier, { recursive: true });
        const candidat = path.join(dossier, 'Dockerfile.proposed');
        fs.writeFileSync(candidat, a.proposal.candidate, 'utf8');
        const avant = await devopsPlanAndRun('dockerfile.measure', { cwd, tag: 'sudo-mesure-avant:' + Date.now() },
            'Mesure AVANT (Dockerfile actuel)');
        const apres = await devopsPlanAndRun('dockerfile.measure',
            { cwd, tag: 'sudo-mesure-apres:' + Date.now(), dockerfile: '.sudo-devops/Dockerfile.proposed' },
            'Mesure APRES (Dockerfile propose)');
        if (avant && avant.measured && apres && apres.measured) {
            vscode.window.showInformationMessage('Taille mesuree : avant ' + avant.size_mb + ' Mo, apres ' +
                apres.size_mb + ' Mo (' + (apres.size_bytes - avant.size_bytes >= 0 ? '+' : '') +
                Math.round((apres.size_bytes - avant.size_bytes) / 104857.6) / 10 + ' Mo).');
        } else {
            vscode.window.showWarningMessage('Taille non mesuree (Docker absent ou construction en echec) : ' +
                ((avant && avant.error) || (apres && apres.error) || 'raison inconnue'));
        }
        return;
    }

    if (choix.id === 'apply') {
        if (!a.proposal || !a.proposal.candidate) return;
        const ok = await vscode.window.showWarningMessage(
            'Remplacer ' + a.file + ' par le Dockerfile propose ?',
            { modal: true, detail: 'Une sauvegarde sera ecrite a cote (.sudo-devops/Dockerfile.bak).' }, 'Remplacer');
        if (ok !== 'Remplacer') return;
        const dossier = path.join(cwd, '.sudo-devops');
        fs.mkdirSync(dossier, { recursive: true });
        fs.copyFileSync(a.file, path.join(dossier, 'Dockerfile.bak'));
        fs.writeFileSync(a.file, a.proposal.candidate, 'utf8');
        vscode.window.showInformationMessage('Dockerfile remplace (sauvegarde : .sudo-devops/Dockerfile.bak). ' +
            'La taille n est pas encore mesuree : utilisez "Mesurer avant / apres".');
    }
}

async function applyTemplate(templateType) {
    vscode.window.showInformationMessage(`Applying ${templateType} template - Coming soon`);
}

// ============================================================================
// COMMAND HANDLERS - Environment  (LOCAL implementation — no backend needed)
// All operations write/read JSON snapshots to ~/.sudo_studio/snapshots/
// ============================================================================

/** Return the path to the snapshots directory, creating it if needed. */
function getSnapshotsDir() {
    const base = path.join(
        process.env.USERPROFILE || process.env.HOME || require('os').homedir(),
        '.sudo_studio', 'snapshots'
    );
    if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true });
    return base;
}

/** Collect current environment data into a plain JS object. */
function collectEnvData(label) {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || '';
    const runtimeState = state.getRuntimeState ? state.getRuntimeState() : {};
    const backendState = state.getBackendState ? state.getBackendState() : {};

    const envVars = {};
    ['PATH','NODE_ENV','JAVA_HOME','ANDROID_HOME','FLUTTER_ROOT',
     'PYTHONPATH','GOPATH','CARGO_HOME'].forEach(k => {
        if (process.env[k]) envVars[k] = process.env[k];
    });

    return {
        label:          label || 'snapshot',
        timestamp:      new Date().toISOString(),
        sudoStudioVer:  '1.0.0',
        workspace:      workspaceRoot,
        envVars,
        runtimeState,
        backendState,
        platform:       process.platform,
        nodeVersion:    process.version,
    };
}

async function exportEnvironment() {
    try {
        const saveUri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(
                path.join(
                    vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath ||
                    require('os').homedir(),
                    `sudo-env-${Date.now()}.json`
                )
            ),
            filters: { 'Environment JSON': ['json'] }
        });
        if (!saveUri) return;

        const data = collectEnvData('manual-export');
        fs.writeFileSync(saveUri.fsPath, JSON.stringify(data, null, 2), 'utf8');

        vscode.window.showInformationMessage(
            `✅ Environment exported to ${path.basename(saveUri.fsPath)}`,
            'Open File'
        ).then(sel => {
            if (sel === 'Open File') {
                vscode.workspace.openTextDocument(saveUri.fsPath)
                    .then(doc => vscode.window.showTextDocument(doc));
            }
        });
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to export environment: ${error.message}`);
    }
}

async function importEnvironment() {
    const fileUri = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        filters: { 'Environment JSON': ['json'] }
    });
    if (!fileUri || fileUri.length === 0) return;

    try {
        const raw  = fs.readFileSync(fileUri[0].fsPath, 'utf8');
        const data = JSON.parse(raw);

        if (!data.timestamp || !data.sudoStudioVer) {
            vscode.window.showWarningMessage('⚠️ File does not appear to be a Sudo Studio environment snapshot.');
            return;
        }

        // Apply runtime / backend state if present
        if (data.runtimeState && Object.keys(data.runtimeState).length) {
            state.updateRuntimeState(data.runtimeState);
        }

        const snapshotAge = Math.round(
            (Date.now() - new Date(data.timestamp).getTime()) / 1000 / 60
        );

        vscode.window.showInformationMessage(
            `✅ Environment imported (snapshot from ${snapshotAge} min ago, workspace: ${data.workspace || 'n/a'})`
        );
        providers.dashboard?.refresh();
        providers.runtime?.refresh();
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to import environment: ${error.message}`);
    }
}

async function createSnapshot() {
    const name = await vscode.window.showInputBox({
        prompt: 'Snapshot name (letters, digits, hyphens)',
        placeHolder: 'before-major-update',
        validateInput: v => /^[\w\-]+$/.test(v) ? null : 'Use only letters, digits, hyphens'
    });
    if (!name) return;

    try {
        const dir  = getSnapshotsDir();
        const ts   = new Date().toISOString().replace(/[:.]/g, '-');
        const file = path.join(dir, `${name}_${ts}.json`);
        const data = collectEnvData(name);
        fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');

        vscode.window.showInformationMessage(
            `✅ Snapshot "${name}" saved`,
            'View Snapshots'
        ).then(sel => {
            if (sel === 'View Snapshots') {
                vscode.workspace.openTextDocument(file)
                    .then(doc => vscode.window.showTextDocument(doc));
            }
        });
        providers.environment?.refresh();
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to create snapshot: ${error.message}`);
    }
}

async function backupEnvironment() {
    // Alias: auto-named snapshot stored in ~/.sudo_studio/snapshots/
    try {
        const dir  = getSnapshotsDir();
        const ts   = new Date().toISOString().replace(/[:.]/g, '-');
        const file = path.join(dir, `backup_${ts}.json`);
        const data = collectEnvData('auto-backup');
        fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
        vscode.window.showInformationMessage(`✅ Backup saved: ${path.basename(file)}`);
        providers.environment?.refresh();
    } catch (error) {
        vscode.window.showErrorMessage(`Backup failed: ${error.message}`);
    }
}

async function restoreEnvironment() {
    try {
        const dir = getSnapshotsDir();
        const files = fs.existsSync(dir)
            ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().reverse()
            : [];

        if (files.length === 0) {
            vscode.window.showWarningMessage('No snapshots found. Create one first with "Create Snapshot".');
            return;
        }

        const selected = await vscode.window.showQuickPick(
            files.map(f => ({ label: f, description: path.join(dir, f) })),
            { placeHolder: 'Select snapshot to restore' }
        );
        if (!selected) return;

        const raw  = fs.readFileSync(selected.description, 'utf8');
        const data = JSON.parse(raw);

        if (data.runtimeState && Object.keys(data.runtimeState).length) {
            state.updateRuntimeState(data.runtimeState);
        }

        vscode.window.showInformationMessage(
            `✅ Restored snapshot "${selected.label}" (created: ${data.timestamp || 'unknown'})`
        );
        providers.dashboard?.refresh();
        providers.runtime?.refresh();
        providers.environment?.refresh();
    } catch (error) {
        vscode.window.showErrorMessage(`Restore failed: ${error.message}`);
    }
}

async function cloneEnvironment() {
    { const g = licCore.guardFeature('environment'); if (!g.allowed) { vscode.window.showWarningMessage(g.message); return; } }
    // Export current env to a new file, then let user choose destination
    try {
        const saveUri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(
                path.join(
                    require('os').homedir(),
                    `sudo-env-clone-${Date.now()}.json`
                )
            ),
            filters: { 'Environment JSON': ['json'] }
        });
        if (!saveUri) return;

        const data = collectEnvData('clone');
        fs.writeFileSync(saveUri.fsPath, JSON.stringify(data, null, 2), 'utf8');
        vscode.window.showInformationMessage(
            `✅ Environment cloned to ${path.basename(saveUri.fsPath)}. ` +
            `Share this file and use Import on another machine.`
        );
    } catch (error) {
        vscode.window.showErrorMessage(`Clone failed: ${error.message}`);
    }
}

// ============================================================================
// COMMAND HANDLERS - Runtime
// ============================================================================

async function restartRuntime() {
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Restarting AI Runtime...',
            cancellable: false
        }, async () => {
            return await backend.restartRuntime();
        });
        
        if (result.success) {
            vscode.window.showInformationMessage('✅ Runtime restarted successfully');
            // Refresh runtime status
            setTimeout(() => checkRuntimeHealth(), 2000);
        }
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to restart runtime: ${error.message}`);
    }
}

async function viewRuntimeLogs() {
    try {
        const logs = await backend.getRuntimeLogs();
        const doc = await vscode.workspace.openTextDocument({
            content: logs.join('\n'),
            language: 'log'
        });
        vscode.window.showTextDocument(doc);
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to get runtime logs: ${error.message}`);
    }
}

async function checkRuntimeHealth() {
    try {
        const health = await backend.checkRuntimeHealth();
        // During runtime startup the backend may report no status yet:
        // show a startup message instead of "unknown".
        let status = health.status;
        if (!status || status === 'unknown') {
            status = 'demarrage / chargement du modele...';
        }
        const modelLoaded = health.model_loaded || health.model?.loaded || false;
        const modelName = health.loaded_model || health.model?.name || 'none';
        
        state.updateRuntimeState({
            status: status,
            modelLoaded: modelLoaded,
            modelName: modelName
        });
        
        vscode.window.showInformationMessage(
            `Runtime: ${status} | Model: ${modelLoaded ? modelName : 'none'}`
        );
        
    } catch (error) {
        vscode.window.showErrorMessage(`Health check failed: ${error.message}`);
    }
}

async function reloadModel() {
    try {
        const result = await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Reloading AI model...',
            cancellable: false
        }, async () => {
            return await backend.reloadModel();
        });
        
        if (result.success) {
            vscode.window.showInformationMessage('✅ Model reloaded successfully');
            checkRuntimeHealth();
        }
        
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to reload model: ${error.message}`);
    }
}

async function clearRuntimeCache() {
    try {
        const result = await backend.clearRuntimeCache();
        if (result.success) {
            vscode.window.showInformationMessage('✅ Runtime cache cleared');
        }
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to clear cache: ${error.message}`);
    }
}

// ============================================================================
// COMMAND HANDLERS - Project
// ============================================================================

async function analyzeProject() {
    // Open the full Project Analysis Panel (works locally, no backend needed)
    ProjectAnalysisPanel.createOrShow(context.extensionUri);
}

// ============================================================================
// COMMAND HANDLERS - New Panels v3
// ============================================================================

function openRuntimePanel() {
    RuntimePanel.createOrShow(context.extensionUri);
}

function openProvidersPanel() {
    ProvidersPanel.createOrShow(context.extensionUri);
}

function openAgentExtensions() {
    AgentExtensionsPanel.createOrShow(context.extensionUri);
}

async function selectAIProvider() {
    try {
        const svc = getAIProviderService();
        const list = svc.listProviders();
        const pick = await vscode.window.showQuickPick(
            list.providers.map(p => ({ label: (p.id === list.activeId ? '$(check) ' : '') + p.name, description: p.type === 'local' ? 'hors ligne' : p.baseUrl, detail: p.model, id: p.id })),
            { placeHolder: 'Fournisseur IA actif (agent + chat)' }
        );
        if (!pick) return;
        const r = svc.setActive(pick.id);
        if (!r.ok) vscode.window.showErrorMessage(r.error);
        else vscode.window.showInformationMessage('Fournisseur actif : ' + pick.label.replace('$(check) ', ''));
    } catch (e) { vscode.window.showErrorMessage(e.message); }
}

function openDevOpsPanel() {
    { const g = licCore.guardFeature('devops'); if (!g.allowed) { vscode.window.showWarningMessage(g.message); return; } }
    DevOpsPanel.createOrShow(context.extensionUri);
}

function openAnalysisPanel() {
    ProjectAnalysisPanel.createOrShow(context.extensionUri);
}

function openEnvironmentPanel() {
    // Pass auth token from backend service if available
    const authToken = backend ? backend.authToken : null;
    EnvironmentPanel.createOrShow(context.extensionUri, authToken);
}

// ── Agent Mode ────────────────────────────────────────────────────────────────
// P4: open/focus the Sudo Agent conversation tab.
function openSudoAgent() {
    console.log('[EXT] openSudoAgent() called');
    AgentPanel.createOrShow(context.extensionUri);
}

// P4: stop the running agent (if any).
function stopSudoAgent() {
    if (AgentPanel.currentPanel) AgentPanel.currentPanel.stopAgent();
}

function openAgentPanel() {
    { const g = licCore.guardFeature('agent'); if (!g.allowed) { vscode.window.showWarningMessage(g.message); return; } }
    console.log('[EXT] openAgentPanel() called');
    const panel = AgentPanel.createOrShow(context.extensionUri);
    console.log('[EXT] AgentPanel.createOrShow() returned:', panel ? 'panel OK' : 'null');
    // Wire 'openChat' message back to ChatPanel — only if this is a fresh panel
    // NOTE: AgentPanel already handles 'startTask', 'stopAgent', etc. via its own
    // onDidReceiveMessage. We only add a listener here for cross-panel navigation.
    // To avoid duplicate listeners, we track whether we've already wired this panel.
    if (panel && !panel._extOpenChatWired) {
        panel._extOpenChatWired = true;
        panel.panel.webview.onDidReceiveMessage(function(m) {
            console.log('[EXT] AgentPanel msg (extension bridge):', m.type);
            if (m.type === 'openChat') {
                console.log('[EXT] openChat requested from Agent — opening ChatPanel');
                ChatPanel.createOrShow(context.extensionUri, context);
            }
        }, null, context.subscriptions);
        console.log('[EXT] AgentPanel openChat bridge wired');
    }
}

// ── Enterprise Panel Handlers ────────────────────────────────────────────────

function openSecurityPanel() {
    { const g = licCore.guardFeature('security'); if (!g.allowed) { vscode.window.showWarningMessage(g.message); return; } }
    SecurityPanel.createOrShow(context.extensionUri);
}

function openDuplicationPanel() {
    { const g = licCore.guardFeature('duplication'); if (!g.allowed) { vscode.window.showWarningMessage(g.message); return; } }
    DuplicationPanel.createOrShow(context.extensionUri);
}

function openCentralMgmtPanel() {
    { const g = licCore.guardFeature('central'); if (!g.allowed) { vscode.window.showWarningMessage(g.message); return; } }
    CentralMgmtPanel.createOrShow(context.extensionUri);
}

function openAuditLog() {
    CentralMgmtPanel.createOrShow(context.extensionUri, 'audit');
}

function openLicensePanel() {
    LicensePanel.createOrShow(context.extensionUri);
}

function openSdkInstallPanel(sdkId) {
    SdkInstallPanel.createOrShow(context.extensionUri, sdkId || null);
}

// ── Open Logs Folder (Mission FINALE — Mission 2B) ───────────────────────────
// P29(e): "Sudo: A propos du build" - shows build-manifest.json (install root).
// P38-a/c: reset the Sudo sidebar to its default state (reveal the robot
// container, collapse the detailed sections). Never throws.
async function resetLayout() {
    try {
        await vscode.commands.executeCommand('workbench.view.extension.sudo-studio');
    } catch (_) { /* container reveal is best-effort */ }
    for (const v of ['sudoStudio']) { // P47: single tree view
        try { await vscode.commands.executeCommand('workbench.actions.treeView.' + v + '.collapseAll'); }
        catch (_) { /* per-view collapse is best-effort */ }
    }
    try { vscode.window.showInformationMessage('Sudo : conteneur affiché, sections repliées.'); }
    catch (_) { /* notification is best-effort */ }
}

function showBuildInfo() {
    // H1-E3 : version produit unique (generee depuis version.json).
    let pv = { PRODUCT_NAME: 'Sudo Studio', PRODUCT_VERSION: '0.0.0-dev', PRODUCT_CHANNEL: 'dev' };
    try { pv = require('./src/productVersion'); } catch (_) {}
    let text = pv.PRODUCT_NAME + ' ' + pv.PRODUCT_VERSION + ' (' + pv.PRODUCT_CHANNEL +
        ') - developpement, aucun build-manifest.json';
    try {
        // P35(c): the live extension may live outside the install root
        // (%LOCALAPPDATA%\SudoStudio\extensions\sudo-ai). Prefer the app
        // root (vscode.env.appRoot = {install}\resources\app).
        let root = null;
        try {
            const appRoot = vscode.env.appRoot;
            if (appRoot) root = path.resolve(appRoot, '..', '..');
        } catch (_) {}
        if (!root) root = path.resolve(__dirname, '..', '..');
        const mf = JSON.parse(fs.readFileSync(path.join(root, 'build-manifest.json'), 'utf8'));
        const nFiles = mf.files ? Object.keys(mf.files).length : 0;
        text = 'Sudo Studio build ' + (mf.version || '?') +
            ' | commit ' + (mf.sudo_studio_commit || mf.commit || '?') + ' | date ' + (mf.date || '?') +
            ' | files: ' + nFiles;
    } catch (_) { /* dev layout: keep default text */ }
    vscode.window.showInformationMessage(text);
}

function openLogsFolder() {
    const path = require('path');
    const fs   = require('fs');

    // P21: single unified logs folder (%LOCALAPPDATA%\SudoStudio\logs on Windows).
    let logsPath = null;
    try {
        const techLog = require('./src/utils/techLog');
        logsPath = techLog.resolveLogsDir({});
        try { fs.mkdirSync(logsPath, { recursive: true }); } catch (e) {}
    } catch (_) { logsPath = null; }

    if (logsPath) {
        // Open the folder in the OS file manager (Windows Explorer, Finder, Nautilus)
        vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(logsPath))
            .then(undefined, () => {
                // Fallback: show an informational message with the path
                vscode.window.showInformationMessage(
                    'Logs folder: ' + logsPath,
                    'Copy Path'
                ).then(sel => {
                    if (sel === 'Copy Path') {
                        vscode.env.clipboard.writeText(logsPath);
                    }
                });
            });
    } else {
        vscode.window.showWarningMessage(
            'Logs folder not found. Sudo Studio may not have been started yet.'
        );
    }
}

// ── P21: logs viewer ─────────────────────────────────────────────────────────
function openLogsViewer() {
    LogsPanel.createOrShow(context ? context.extensionUri : undefined);
}

// ── P21: diagnostic export (.zip without secrets or project content) ─────────
async function exportDiagnostics() {
    try {
        const diag = require('./src/utils/diagExport');
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
        const uri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(require('os').homedir() + '/sudo-diagnostic-' + stamp + '.zip'),
            filters: { 'Diagnostic ZIP': ['zip'] },
        });
        if (!uri || !uri.fsPath) return;
        // Best-effort live state first (service calls are async, the bundle build is sync).
        let backendInfo = null;
        let runtimeState = null;
        try { if (backend && backend.checkHealth) backendInfo = await backend.checkHealth().catch(() => null); } catch (_) {}
        try { if (backend && backend.getRuntimeStatus) runtimeState = await backend.getRuntimeStatus().catch(() => null); } catch (_) {}
        const out = diag.exportDiagnosticsZip({
            getExtensionVersion: () => { try { return require('./package.json').version; } catch (_) { return 'unknown'; } },
            // H1-E3 : version PRODUIT (version.json), distincte de la version du
            // composant extension. Les deux apparaissent dans le diagnostic.
            getProductVersion: () => { try { const pv = require('./src/productVersion'); return pv.PRODUCT_VERSION + ' (' + pv.PRODUCT_CHANNEL + ')'; } catch (_) { return 'unknown'; } },
            // P73-D : manifeste de build du PAQUET (SHA des trois composants).
            // Lu a cote de l'extension installee, jamais invente : absent = found:false.
            getBuildManifest: () => {
                const fsx = require('fs');
                const px = require('path');
                const cands = [];
                try { cands.push(px.join(__dirname, '..', 'build-manifest.json')); } catch (_) {}
                try { if (process.env.SUDO_STUDIO_ROOT) cands.push(px.join(process.env.SUDO_STUDIO_ROOT, 'build-manifest.json')); } catch (_) {}
                for (const c of cands) {
                    try {
                        const mf = JSON.parse(fsx.readFileSync(c, 'utf8'));
                        return { found: true, path: c, version: mf.version, date: mf.date,
                            sudo_studio_commit: mf.sudo_studio_commit, components: mf.components, files: mf.files };
                    } catch (_) { /* candidat suivant */ }
                }
                return { found: false, tried: cands };
            },
            getBackendInfo: () => backendInfo,
            getRuntimeState: () => runtimeState,
            getProductVersion: () => { try { return require('./src/productVersion').PRODUCT_VERSION; } catch (_) { return 'unknown'; } },
            getConfig: () => {
                const cfg = {};
                try {
                    const props = ((require('./package.json').contributes || {}).configuration || {}).properties || {};
                    const conf = vscode.workspace.getConfiguration('sudoStudio');
                    for (const full of Object.keys(props)) {
                        const key = full.startsWith('sudoStudio.') ? full.slice('sudoStudio.'.length) : full;
                        try { cfg[key] = conf.get(key); } catch (_) {}
                    }
                } catch (_) {}
                return cfg;
            },
        }, uri.fsPath);
        try {
            const techLog = require('./src/utils/techLog');
            techLog.sharedLog('extension').info('diagnostic export', { outPath: uri.fsPath, bytes: out.bytes, files: out.files.length });
        } catch (_) {}
        vscode.window.showInformationMessage('Diagnostic exported (' + out.files.length + ' files, ' + Math.round(out.bytes / 1024) + ' KB)', 'Open Folder')
            .then((sel) => { if (sel === 'Open Folder') vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(uri.fsPath)); });
    } catch (e) {
        vscode.window.showErrorMessage('Diagnostic export failed: ' + (e && e.message ? e.message : e));
    }
}

// ============================================================================
// Extension deactivation
// ============================================================================

function deactivate() {
    if (runtimePollTimer) { clearInterval(runtimePollTimer); runtimePollTimer = null; }
    if (agentBarTimer) { clearInterval(agentBarTimer); agentBarTimer = null; }
    if (statusBarItem)    { statusBarItem.dispose(); statusBarItem = null; }
    // Kill auto-started processes on extension deactivation
    if (agentServer)      { try { agentServer.stop(); } catch(e) {} agentServer = null; }
    if (runtimeProcess)   { try { runtimeProcess.kill(); } catch(e) {} runtimeProcess = null; }
    if (startupProcess)   { try { startupProcess.kill(); } catch(e) {} startupProcess = null; }
    console.log('Sudo Studio deactivated');
}

module.exports = {
    activate,
    deactivate
};
