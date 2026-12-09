/**
 * SUDO STUDIO - BACKEND SERVICE
 * Gère toutes les communications avec le backend enterprise
 */

const axios = require('axios');
const { installAxiosConnRetry } = require('../utils/httpRetry');
installAxiosConnRetry(axios);
const vscode = require('vscode');

class BackendService {
    constructor() {
        this.baseUrl = 'http://localhost:5000';
        this.runtimeUrl = 'http://127.0.0.1:6000';
        this.authToken = null;
        this.connected = false;
        this.statusCallbacks = [];
    }

    /**
     * Initialize connection to backend
     */
    async initialize() {
        const config = vscode.workspace.getConfiguration('sudoAi');
        this.baseUrl = config.get('backendUrl', 'http://localhost:5000');
        
        try {
            await this.login();
            await this.checkHealth();
            this.connected = true;
            this.notifyStatusChange({ connected: true, healthy: true });
            return true;
        } catch (error) {
            console.error('Backend initialization failed:', error);
            this.connected = false;
            this.notifyStatusChange({ connected: false, error: error.message });
            return false;
        }
    }

    /**
     * Jeton d'API du backend.
     *
     * P74-8 : plus AUCUN identifiant livre avec le produit. L'ancien code
     * envoyait admin / admin123 (ecrit dans le source) puis retombait sur la
     * chaine 'default-dev-token'. Ici, le jeton est celui de CETTE
     * installation : fichier "%LOCALAPPDATA%\SudoStudio\backend\token",
     * cree par le backend au premier demarrage (0600), lisible seulement par
     * l'utilisateur de la machine.
     *
     * Si le fichier n'existe pas encore (backend pas demarre), on ne fabrique
     * rien : le prochain appel reessaiera.
     */
    _readLocalToken() {
        if (this.authToken) return this.authToken;
        try {
            const fsx = require('fs');
            const px = require('path');
            const osx = require('os');
            const base = process.env.LOCALAPPDATA || px.join(osx.homedir(), 'AppData', 'Local');
            const root = process.env.SUDO_STUDIO_HOME || px.join(base, 'SudoStudio');
            const file = px.join(root, 'backend', 'token');
            const raw = fsx.readFileSync(file, 'utf8').trim();
            if (raw) { this.authToken = raw; return raw; }
        } catch (_) { /* pas encore de jeton : on ne devine rien */ }
        return null;
    }

    async login() {
        const tok = this._readLocalToken();
        if (tok) return tok;
        // Le jeton local n'est pas encore ecrit : on ne se connecte PAS avec un
        // compte invente, on rend la main pour que l'appelant reessaie.
        this.authToken = null;
        return null;
    }

    /**
     * Check backend health
     */
    async checkHealth() {
        try {
            const response = await axios.get(`${this.baseUrl}/api/system/health`, {
                timeout: 3000
            });
            return response.data;
        } catch (error) {
            throw new Error('Backend not responding');
        }
    }

    /**
     * Check AI runtime health (10s timeout, 3 tries with backoff).
     * Retries tolerate backend/runtime startup time; returns 'offline'
     * only after all attempts fail.
     */
    async checkRuntimeHealth() {
        const url = `${this.baseUrl}/api/ai/health`;
        let lastError = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                const response = await axios.get(url, {
                    headers: this.getHeaders(),
                    timeout: 10000,
                    validateStatus: () => true
                });
                return response.data;
            } catch (error) {
                lastError = error;
                // Linear backoff: wait 1s, then 2s before retrying.
                if (attempt < 3) {
                    await new Promise(r => setTimeout(r, 1000 * attempt));
                }
            }
        }
        return { status: 'offline', error: lastError ? lastError.message : 'health check failed' };
    }

    /**
     * AI CHAT - Send message
     */
    async sendChatMessage(message, model = 'default', context = '') {
        const response = await axios.post(`${this.baseUrl}/api/ai/chat`, {
            message,
            model,
            context
        }, {
            headers: this.getHeaders(),
            timeout: 60000
        });
        return response.data;
    }

    /**
     * AI MODELS - List available models
     */
    async listModels() {
        try {
            const response = await axios.get(`${this.baseUrl}/api/ai/models`, {
                headers: this.getHeaders(),
                timeout: 5000,
                validateStatus: () => true
            });
            return response.data;
        } catch (error) {
            return { models: [], error: error.message };
        }
    }

    /**
     * DOCTOR - Run system diagnostic
     */
    async runDoctor() {
        const response = await axios.post(`${this.baseUrl}/api/system/doctor`, {}, {
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /**
     * AUTOFIX - Repair system issue
     */
    async autoFix(issueType, params = {}) {
        const response = await axios.post(`${this.baseUrl}/api/system/autofix`, {
            issueType,
            ...params
        }, {
            headers: this.getHeaders(),
            timeout: 120000
        });
        return response.data;
    }

    /**
     * PROJECT ANALYSIS - Analyze current project
     */
    async analyzeProject(projectPath) {
        const response = await axios.post(`${this.baseUrl}/api/project/analyze`, {
            projectPath: projectPath
        }, {
            headers: this.getHeaders(),
            timeout: 60000
        });
        return response.data;
    }

    /**
     * ENVIRONMENT - Get environment info
     * FIX: /api/environment/info doesn't exist → use /api/environment/status
     */
    async getEnvironmentInfo() {
        const response = await axios.get(`${this.baseUrl}/api/environment/status`, {
            headers: this.getHeaders(),
            timeout: 10000
        });
        return response.data;
    }

    /**
     * ENVIRONMENT - Export environment
     */
    async exportEnvironment() {
        const response = await axios.post(`${this.baseUrl}/api/environment/export`, {}, {
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /**
     * SDK INSTALLER - List SDKs
     * FIX: /api/environment/sdks doesn't exist → use /api/sdk/list
     */
    async listSDKs() {
        const response = await axios.get(`${this.baseUrl}/api/sdk/list`, {
            headers: this.getHeaders(),
            timeout: 10000
        });
        return response.data;
    }

    /**
     * SDK INSTALLER - Install SDK
     * FIX: was posting to /api/environment/install with wrong payload schema.
     * Route /api/sdk/install expects { sdk: <id> } where id is 'nodejs','python', etc.
     * Normalize display names (e.g. 'Node.js') to route-accepted ids.
     */
    async installSDK(sdkName) {
        const nameToId = {
            'Node.js': 'nodejs', 'node': 'nodejs', 'nodejs': 'nodejs',
            'Python': 'python', 'python3': 'python',
            'Java': 'java',
            '.NET': 'dotnet', 'dotnet': 'dotnet',
            'Go': 'go', 'golang': 'go',
            'Rust': 'rust',
            'Ruby': 'ruby',
            'PHP': 'php',
            'Docker': 'docker',
            'Git': 'git',
            'Android SDK': 'android', 'android': 'android'
        };
        const sdkId = nameToId[sdkName] || sdkName.toLowerCase().replace(/[^a-z0-9]/g, '');
        const response = await axios.post(`${this.baseUrl}/api/sdk/install`, {
            sdk: sdkId
        }, {
            headers: this.getHeaders(),
            timeout: 600000 // 10 minutes for installation
        });
        return response.data;
    }

    /**
     * DEVOPS - Generate Dockerfile
     * FIX: was missing 'type' field → backend returned 400 'type is required'
     */
    async generateDocker(projectPath, config = {}) {
        const response = await axios.post(`${this.baseUrl}/api/devops/generate`, {
            type: 'dockerfile',
            projectPath,
            ...config
        }, {
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /**
     * D1 - DEVOPS REEL.
     * Toutes ces methodes parlent au backend et ne devinent rien. Les actions
     * qui MODIFIENT l'etat passent par un plan + un jeton d'approbation a
     * usage unique (planDevops puis executeDevops).
     */
    async devopsTools(fresh = false) {
        const r = await axios.get(`${this.baseUrl}/api/devops/tools${fresh ? '?fresh=1' : ''}`,
            { headers: this.getHeaders(), timeout: 15000 });
        return r.data;
    }

    async devopsPlan(op, params) {
        const r = await axios.post(`${this.baseUrl}/api/devops/plan`, { op, params },
            { headers: this.getHeaders(), timeout: 20000 });
        return r.data;
    }

    async devopsExecute(plan) {
        const r = await axios.post(`${this.baseUrl}/api/devops/execute`,
            { plan_id: plan.plan_id, approval_token: plan.approval_token },
            { headers: this.getHeaders(), timeout: 30 * 60 * 1000 });
        return r.data;
    }

    async devopsRuns(limit = 20) {
        const r = await axios.get(`${this.baseUrl}/api/devops/runs?limit=${limit}`,
            { headers: this.getHeaders(), timeout: 15000 });
        return r.data;
    }

    async devopsRunDetail(id, lines = 200) {
        const r = await axios.get(`${this.baseUrl}/api/devops/runs/${encodeURIComponent(id)}?lines=${lines}`,
            { headers: this.getHeaders(), timeout: 15000 });
        return r.data;
    }

    async devopsCancel(runId) {
        const r = await axios.post(`${this.baseUrl}/api/devops/cancel`, { run_id: runId },
            { headers: this.getHeaders(), timeout: 10000 });
        return r.data;
    }

    async devopsRead(kind, body) {
        const map = {
            images: '/api/devops/docker/images',
            ps: '/api/devops/docker/ps',
            logs: '/api/devops/docker/logs',
            stats: '/api/devops/docker/stats',
        };
        const r = await axios.post(`${this.baseUrl}${map[kind]}`, body || {},
            { headers: this.getHeaders(), timeout: 60000 });
        return r.data;
    }

    async devopsComposeConfig(body) {
        const r = await axios.post(`${this.baseUrl}/api/devops/docker/compose/config`, body,
            { headers: this.getHeaders(), timeout: 60000 });
        return r.data;
    }

    async devopsDockerfileAnalyze(body) {
        const r = await axios.post(`${this.baseUrl}/api/devops/dockerfile/analyze`, body,
            { headers: this.getHeaders(), timeout: 30000 });
        return r.data;
    }

    async devopsK8s(body) {
        const r = await axios.post(`${this.baseUrl}/api/devops/k8s/contexts`, body || {},
            { headers: this.getHeaders(), timeout: 30000 });
        return r.data;
    }

    async devopsTargets() {
        const r = await axios.get(`${this.baseUrl}/api/devops/targets`,
            { headers: this.getHeaders(), timeout: 15000 });
        return r.data;
    }

    async devopsPipeline(body) {
        const r = await axios.post(`${this.baseUrl}/api/devops/pipeline/generate`, body,
            { headers: this.getHeaders(), timeout: 60000 });
        return r.data;
    }

    /**
     * DEVOPS - Generate CI/CD pipeline
     * FIX: was missing 'type' field; map platform to correct type value
     */
    async generateCICD(projectPath, platform = 'github') {
        const typeMap = { 'github': 'github-actions', 'gitlab': 'gitlab-ci' };
        const type = typeMap[platform] || 'github-actions';
        const response = await axios.post(`${this.baseUrl}/api/devops/generate`, {
            type,
            projectPath
        }, {
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /**
     * DEVOPS - Generate docker-compose.yml
     * FIX: was 'compose' → backend switch only handles 'docker-compose'
     */
    async generateDockerCompose(projectPath, config = {}) {
        const response = await axios.post(`${this.baseUrl}/api/devops/generate`, {
            type: 'docker-compose',
            projectPath,
            ...config
        }, {
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /**
     * DEVOPS - Generate Kubernetes manifests (FIX: was missing — caused crash in generateKubernetes command)
     */
    async generateKubernetes(projectPath, k8sType = 'deployment') {
        const response = await axios.post(`${this.baseUrl}/api/devops/generate`, {
            type: 'kubernetes',
            k8sType,
            projectPath
        }, {
            headers: this.getHeaders(),
            timeout: 30000
        });
        return response.data;
    }

    /**
     * RUNTIME - Manage Python runtime
     */
    async getRuntimeStatus() {
        try {
            const response = await axios.get(`${this.runtimeUrl}/health`, {
                timeout: 3000
            });
            return response.data;
        } catch (error) {
            return { status: 'offline', error: error.message };
        }
    }

    /**
     * Get authentication headers
     */
    getHeaders() {
        return {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.authToken}`
        };
    }

    /**
     * Register status change callback
     */
    onStatusChange(callback) {
        this.statusCallbacks.push(callback);
    }

    /**
     * Notify status change
     */
    notifyStatusChange(status) {
        this.statusCallbacks.forEach(cb => cb(status));
    }

    /**
     * Check if backend is connected
     */
    isConnected() {
        return this.connected;
    }
}

// Singleton instance
let instance = null;

function getBackendService() {
    if (!instance) {
        instance = new BackendService();
    }
    return instance;
}

module.exports = { BackendService, getBackendService };
